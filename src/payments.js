// Payments, split bills, tips, refunds and online pay-at-table (module 8).
import { createHmac } from 'node:crypto';
import { getDb, tx, audit, J, kvGet } from './db.js';
import { HttpError, emit, sessionDetail, closeSession } from './core.js';
import * as fiscal from './fiscal.js';
import * as alerts from './alerts.js';

const db = () => getDb();

/** Bill state: what is left to pay, per line and in total. */
export function bill(sessionId) {
  const d = sessionDetail(sessionId);
  if (!d) throw new HttpError(404, 'session_not_found');
  const pays = db().prepare(`SELECT p.*, u.name AS by_name FROM payments p LEFT JOIN users u ON u.id = p.created_by WHERE p.session_id = ? ORDER BY p.id`).all(sessionId);
  const paidQty = new Map();
  for (const p of pays.filter((x) => x.status === 'paid' && !x.refund_of)) for (const l of J(p.lines, [])) paidQty.set(l.lineId, (paidQty.get(l.lineId) || 0) + l.qty);
  const paid = pays.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amount, 0); // refunds are negative rows
  const lines = d.orders.flatMap((o) => o.lines).filter((l) => l.status !== 'void').map((l) => ({ ...l, paidQty: paidQty.get(l.id) || 0, openQty: l.qty - (paidQty.get(l.id) || 0) }));
  return {
    session: d, lines, total: d.total, paid, remaining: Math.max(0, d.total - paid),
    fiscalPending: pays.filter((p) => p.status === 'paid' && p.fiscal_status !== 'ok').map((p) => p.id),
    payments: pays.map((p) => ({ id: p.id, amount: p.amount, tip: p.tip, method: p.method, status: p.status, fiscalStatus: p.fiscal_status, fiscalNo: p.fiscal_no,
      fiscalError: p.fiscal_error, label: p.label, by: p.by_name, ts: p.paid_at || p.ts, refundOf: p.refund_of, lines: J(p.lines, []) })),
  };
}

/** Fiscal items for a payment: exact lines when paying by item, otherwise a proportional share per VAT rate. */
function fiscalItems(b, lines, amount) {
  if (lines.length) return lines.map((x) => { const l = b.lines.find((y) => y.id === x.lineId); return { name: l.name, qty: x.qty, price: l.unitPrice, vat: l.vat ?? vatOf(l) }; });
  const byVat = new Map();
  for (const l of b.lines) byVat.set(vatOf(l), (byVat.get(vatOf(l)) || 0) + l.qty * l.unitPrice);
  const total = [...byVat.values()].reduce((a, c) => a + c, 0) || 1;
  let left = amount;
  const out = [...byVat.entries()].map(([vat, v], i, arr) => {
    const part = i === arr.length - 1 ? left : Math.round(amount * v / total);
    left -= part;
    return { name: `Дел од сметка, маса ${b.session.table} (ДДВ ${vat}%)`, qty: 1, price: part, vat };
  });
  return out.filter((x) => x.price > 0);
}
const vatOf = (l) => db().prepare('SELECT vat FROM order_lines WHERE id = ?').get(l.id)?.vat ?? 10;

/**
 * Take a payment. One of: lines [{lineId, qty}] (split by items) or amount (equal split / by amount / everything).
 * PAY-03: every part is its own fiscal receipt. The table closes automatically when nothing is left.
 */
export async function pay(actor, sessionId, { method, amount, lines = [], tip = 0, label, fiscalConfirmed, provider }) {
  const venueId = actor.venue_id;
  if (!['cash', 'card', 'online', 'platform'].includes(method)) throw new HttpError(400, 'bad_method');
  const s = db().prepare("SELECT * FROM table_sessions WHERE id = ? AND venue_id = ? AND status = 'open'").get(sessionId, venueId);
  if (!s) throw new HttpError(409, 'session_not_open');
  const b = bill(sessionId);
  if (b.fiscalPending.length) throw new HttpError(409, 'fiscal_pending', { paymentIds: b.fiscalPending });
  let amt;
  const clean = [];
  if (lines.length) {
    for (const x of lines) {
      const l = b.lines.find((y) => y.id === Number(x.lineId));
      const q = Math.trunc(Number(x.qty));
      if (!l || !(q >= 1) || q > l.openQty) throw new HttpError(400, 'bad_split_line');
      clean.push({ lineId: l.id, qty: q });
    }
    amt = clean.reduce((sum, x) => sum + x.qty * b.lines.find((y) => y.id === x.lineId).unitPrice, 0);
  } else amt = amount == null ? b.remaining : Math.round(Number(amount));
  if (!(amt > 0) || amt > b.remaining) throw new HttpError(400, 'bad_amount', { remaining: b.remaining });
  const tipAmt = Math.max(0, Math.round(Number(tip) || 0));

  const now = Date.now();
  const id = Number(db().prepare(`INSERT INTO payments (venue_id, session_id, amount, tip, method, status, fiscal_status, provider, lines, label, waiter_id, created_by, ts)
    VALUES (?,?,?,?,?,?, 'pending', ?,?,?,?,?,?)`).run(venueId, s.id, amt, tipAmt, method, method === 'online' ? 'pending' : 'paid', provider ?? null,
    JSON.stringify(clean), label ? String(label).slice(0, 40) : null, s.waiter_id, actor.id ?? null, now).lastInsertRowid);
  if (method === 'online') return { paymentId: id, amount: amt, pending: true };
  db().prepare('UPDATE payments SET paid_at = ? WHERE id = ?').run(now, id);
  audit(venueId, actor.id ?? null, 'payment', 'payment', id, { table: b.session.table, amount: amt, tip: tipAmt, method, split: clean.length ? 'items' : amt < b.remaining ? 'amount' : 'full' });
  return finishPaid(actor, id, { items: fiscalItems(b, clean, amt), fiscalConfirmed });
}

async function finishPaid(actor, paymentId, { items, fiscalConfirmed }) {
  const p = db().prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
  try {
    const { number } = await fiscal.issue({ venueId: p.venue_id, paymentId, kind: 'sale', items, method: p.method, total: p.amount, manualConfirmed: fiscalConfirmed });
    db().prepare("UPDATE payments SET fiscal_status = 'ok', fiscal_no = ?, fiscal_error = NULL WHERE id = ?").run(number, paymentId);
  } catch (e) {
    db().prepare("UPDATE payments SET fiscal_status = 'failed', fiscal_error = ? WHERE id = ?").run(String(e.message), paymentId);
    if (e.code !== 'fiscal_confirm_required') alerts.raise(p.venue_id, 'fiscal_failed', `Фискалната сметка не е издадена (плаќање #${paymentId})`, { paymentId, error: e.message }, { severity: 'bad', dedupe: `fiscal:${paymentId}` });
    emit(p.venue_id, 'payment', { sessionId: p.session_id, paymentId, fiscal: 'failed' });
    return { paymentId, fiscal: 'failed', error: e.message, items };
  }
  emit(p.venue_id, 'payment', { sessionId: p.session_id, paymentId, fiscal: 'ok' });
  emit(p.venue_id, 'lines', { status: 'paid' }, (c) => c.kind === 'guest' && c.sessionId === p.session_id);
  return { paymentId, fiscal: 'ok', ...maybeClose(actor, p.session_id) };
}

function maybeClose(actor, sessionId) {
  const b = bill(sessionId);
  if (b.remaining > 0 || b.fiscalPending.length || b.session.status !== 'open') return { closed: false, remaining: b.remaining };
  const methods = [...new Set(b.payments.filter((p) => p.status === 'paid' && !p.refundOf).map((p) => p.method))];
  closeSession({ id: actor.id ?? null, venue_id: actor.venue_id }, sessionId, methods.length === 1 ? methods[0] : methods.length ? 'mixed' : 'none');
  return { closed: true, remaining: 0 };
}

/** Retry / confirm the fiscal receipt of a payment whose receipt failed. */
export async function retryFiscal(user, paymentId, fiscalConfirmed) {
  const p = db().prepare("SELECT * FROM payments WHERE id = ? AND venue_id = ? AND status = 'paid' AND fiscal_status != 'ok'").get(Number(paymentId), user.venue_id);
  if (!p) throw new HttpError(404, 'payment_not_found');
  const b = bill(p.session_id);
  const r = await finishPaid(user, p.id, { items: fiscalItems(b, J(p.lines, []), p.amount), fiscalConfirmed });
  audit(user.venue_id, user.id, 'payment.fiscal_retry', 'payment', p.id, { result: r.fiscal });
  return r;
}

/** Close a table with nothing to pay (e.g. everything voided). */
export function closeEmpty(user, sessionId) {
  const b = bill(sessionId);
  if (b.total > 0 && b.remaining > 0) throw new HttpError(409, 'not_paid', { remaining: b.remaining });
  return maybeClose(user, sessionId);
}

/** PAY-07: refunds only with a manager; creates a fiscal refund receipt and a negative payment row. */
export async function refund(user, paymentId, reason, approver, fiscalConfirmed) {
  const p = db().prepare("SELECT * FROM payments WHERE id = ? AND venue_id = ? AND status = 'paid' AND refund_of IS NULL").get(Number(paymentId), user.venue_id);
  if (!p) throw new HttpError(404, 'payment_not_found');
  if (!reason || String(reason).trim().length < 3) throw new HttpError(400, 'reason_required');
  if (!['owner', 'manager'].includes(user.role) && !approver) throw new HttpError(403, 'approval_required');
  const id = Number(db().prepare(`INSERT INTO payments (venue_id, session_id, amount, tip, method, status, fiscal_status, lines, label, waiter_id, created_by, ts, paid_at, refund_of, refund_reason, approved_by)
    VALUES (?,?,?,?,?, 'paid', 'pending', '[]', 'Поврат', ?,?,?,?,?,?,?)`).run(p.venue_id, p.session_id, -p.amount, -p.tip, p.method, p.waiter_id, user.id, Date.now(), Date.now(), p.id, String(reason).slice(0, 200), approver?.id ?? user.id).lastInsertRowid);
  db().prepare("UPDATE payments SET status = 'refunded' WHERE id = ?").run(p.id);
  audit(user.venue_id, user.id, 'payment.refund', 'payment', p.id, { amount: p.amount, reason, approvedBy: approver?.name ?? user.name });
  alerts.raise(user.venue_id, 'refund', `Поврат ${p.amount} ден. (${reason})`, { paymentId: p.id }, { dedupe: `refund:${p.id}` });
  try {
    const { number } = await fiscal.issue({ venueId: p.venue_id, paymentId: id, kind: 'refund', items: [{ name: `Поврат за ${p.fiscal_no || p.id}`, qty: 1, price: p.amount, vat: 0 }], method: p.method, total: p.amount, manualConfirmed: fiscalConfirmed });
    db().prepare("UPDATE payments SET fiscal_status = 'ok', fiscal_no = ? WHERE id = ?").run(number, id);
  } catch (e) {
    db().prepare("UPDATE payments SET fiscal_status = 'failed', fiscal_error = ? WHERE id = ?").run(String(e.message), id);
  }
  return { refundId: id };
}

// ---------- online pay-at-table (PAY-01). Card data never touches us (PAY-04): the guest pays on the provider's page. ----------
const providerName = () => process.env.PAYMENT_PROVIDER || (process.env.DEMO ? 'demo' : 'none');
export const onlineEnabled = () => providerName() !== 'none';
const sign = (id) => createHmac('sha256', kvGet('secret')).update(`pay:${id}`).digest('base64url').slice(0, 20);

export async function startOnline(venueId, sessionId, { amount, lines, tip }, baseUrl) {
  const prov = providerName();
  if (prov === 'none') throw new HttpError(503, 'online_payments_disabled');
  const r = await pay({ id: null, venue_id: venueId, role: 'guest' }, sessionId, { method: 'online', amount, lines, tip, provider: prov, label: 'Онлајн (гостин)' });
  if (prov === 'demo') return { ...r, redirect: `${baseUrl}/pay/${r.paymentId}?k=${sign(r.paymentId)}` };
  // Real providers (e.g. Monri) are wired here: create the transaction with their API and return their hosted page URL.
  throw new HttpError(501, 'provider_not_implemented');
}
export function onlinePayment(id, k) {
  if (k !== sign(Number(id))) throw new HttpError(404, 'not_found');
  const p = db().prepare('SELECT p.*, t.label AS table_label, v.name AS venue_name FROM payments p JOIN table_sessions s ON s.id = p.session_id JOIN tables t ON t.id = s.table_id JOIN venues v ON v.id = p.venue_id WHERE p.id = ?').get(Number(id));
  if (!p) throw new HttpError(404, 'not_found');
  return p;
}
/** Provider callback (demo: the test page's button). Marks paid, issues the fiscal receipt, maybe closes the table. */
export async function confirmOnline(id, k, ok = true) {
  const p = onlinePayment(id, k);
  if (p.status !== 'pending') return { status: p.status };
  if (!ok) { db().prepare("UPDATE payments SET status = 'failed' WHERE id = ?").run(p.id); return { status: 'failed' }; }
  const b = bill(p.session_id);
  if (p.amount > b.remaining) { db().prepare("UPDATE payments SET status = 'failed', fiscal_error = 'amount_exceeds_remaining' WHERE id = ?").run(p.id); return { status: 'failed' }; }
  db().prepare("UPDATE payments SET status = 'paid', paid_at = ?, provider_ref = ? WHERE id = ?").run(Date.now(), `demo-${p.id}`, p.id);
  audit(p.venue_id, null, 'payment', 'payment', p.id, { table: p.table_label, amount: p.amount, tip: p.tip, method: 'online' });
  const r = await finishPaid({ id: null, venue_id: p.venue_id }, p.id, { items: fiscalItems(b, J(p.lines, []), p.amount), fiscalConfirmed: false });
  emit(p.venue_id, 'call', { type: 'paid', tableId: b.session.tableId, table: b.session.table, sessionId: p.session_id, waiterId: b.session.waiterId, amount: p.amount });
  return { status: 'paid', ...r };
}
