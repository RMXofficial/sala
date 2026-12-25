import { getDb, tx, audit, J, kvGet, kvSet } from './db.js';
import { slipText, escpos, sendToPrinter } from './printer.js';
import { makePricer } from './pricing.js';

// extension points used by later modules (stock deduction, payments) without circular imports
export const hooks = { orderPlacedTx: [], beforeVoid: [], sessionClosing: [] };

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

// ---------- realtime bus (Server-Sent Events) ----------
export const STREAM = Symbol('stream'); // handler return value: response is kept open
const clients = new Set();
export function addClient(c) {
  // a table QR is public: don't let one link hold unlimited open connections
  if (c.kind === 'guest') { const same = [...clients].filter((x) => x.kind === 'guest' && x.tableId === c.tableId); if (same.length >= 30) same[0].res.end(); }
  clients.add(c);
  c.res.on('close', () => clients.delete(c));
}
/** filter(client) decides who gets it; guests only ever see their own table session. */
export function emit(venueId, type, data, filter = (c) => c.kind === 'staff') {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) if (c.venueId === venueId && filter(c)) c.res.write(msg);
}
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25_000).unref();

const toGuests = (sessionId) => (c) => c.kind === 'guest' && c.sessionId === sessionId;

// ---------- menu ----------
export function menu(venueId, { all = false } = {}) {
  const db = getDb();
  const cats = db.prepare(`SELECT * FROM categories WHERE venue_id = ? ${all ? '' : 'AND active = 1'} ORDER BY sort, id`).all(venueId);
  const items = db.prepare(`SELECT * FROM items WHERE venue_id = ? ${all ? '' : 'AND active = 1'} ORDER BY sort, id`).all(venueId);
  return {
    categories: cats.map((c) => ({ id: c.id, name: J(c.name, {}), sort: c.sort, active: !!c.active })),
    items: items.map(itemOut),
  };
}
export function itemOut(i) {
  return {
    id: i.id, categoryId: i.category_id, name: J(i.name, {}), descr: J(i.descr, {}), price: i.price, vat: i.vat,
    stationId: i.station_id, allergens: J(i.allergens, []), diets: J(i.diets, []), modifiers: J(i.modifiers, []),
    image: i.image, available: !!i.available, active: !!i.active, prepMinutes: i.prep_minutes, sort: i.sort,
  };
}
const nameOf = (obj, lang = 'mk') => obj?.[lang] || obj?.mk || obj?.en || Object.values(obj || {})[0] || '';

// ---------- table sessions ----------
export function openSession(table) {
  return getDb().prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(table.id) || null;
}
export function openTable(user, table, guests) {
  const db = getDb();
  return tx(() => {
    const existing = openSession(table);
    if (existing) return existing;
    const now = Date.now();
    const r = db.prepare("INSERT INTO table_sessions (venue_id, table_id, waiter_id, opened_by, guests, opened_at, status) VALUES (?,?,?,?,?,?, 'open')")
      .run(table.venue_id, table.id, user.role === 'waiter' ? user.id : null, user.id, guests || null, now);
    audit(table.venue_id, user.id, 'table.open', 'table', table.id, { session: Number(r.lastInsertRowid), guests });
    return db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(r.lastInsertRowid);
  });
}

// ---------- orders ----------
const RATE = new Map(); // sessionId -> [timestamps] (QRM-08)
function guestRateLimit(sessionId, perMinute = 4) {
  const now = Date.now();
  const arr = (RATE.get(sessionId) || []).filter((t) => now - t < 60_000);
  if (arr.length >= perMinute) throw new HttpError(429, 'too_many_orders');
  arr.push(now); RATE.set(sessionId, arr);
}

function nextOrderNumber(venueId) {
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Skopje' });
  const key = `ordno:${venueId}:${day}`;
  const n = Number(kvGet(key) || 0) + 1;
  kvSet(key, n);
  return { day, n };
}

/**
 * Create an order. Idempotent on uuid (offline waiter queue may resend).
 * lines: [{itemId, qty, mods:[modifierId], note}]
 */
export function placeOrder({ venueId, table, session, source, user, uuid, lines, note }) {
  const db = getDb();
  if (!/^[\w-]{8,64}$/.test(String(uuid || ''))) throw new HttpError(400, 'bad_uuid');
  const dupe = db.prepare('SELECT id FROM orders WHERE uuid = ?').get(uuid);
  if (dupe) return { orderId: dupe.id, duplicate: true };
  if (!Array.isArray(lines) || !lines.length || lines.length > 60) throw new HttpError(400, 'empty_order');
  if (source === 'guest') guestRateLimit(session.id);

  const getItem = db.prepare('SELECT * FROM items WHERE id = ? AND venue_id = ? AND active = 1');
  const pricer = makePricer(venueId, { channel: session.channel || 'dine', zone: table.zone });
  const prepared = lines.map((l) => {
    const it = getItem.get(Number(l.itemId), venueId);
    if (!it) throw new HttpError(400, 'unknown_item');
    if (!it.available) throw new HttpError(409, 'item_unavailable', { itemId: it.id, name: J(it.name, {}) });
    const qty = Math.trunc(Number(l.qty));
    if (!(qty >= 1 && qty <= 50)) throw new HttpError(400, 'bad_qty');
    const allMods = J(it.modifiers, []);
    const mods = [...new Set(l.mods || [])].map((mid) => {
      const m = allMods.find((x) => x.id === mid);
      if (!m) throw new HttpError(400, 'unknown_modifier');
      return m;
    });
    const pr = pricer(it);
    const modsTotal = mods.reduce((s, m) => s + (Number(m.price) || 0), 0);
    return {
      item: it, qty, unit: pr.price + modsTotal, list: pr.list + modsTotal, ruleId: pr.ruleId, ruleName: pr.ruleName, name: nameOf(J(it.name, {})), mods: mods.map((m) => ({ id: m.id, name: nameOf(m.name), price: m.price || 0 })),
      note: String(l.note || '').slice(0, 140) || null,
    };
  });

  const result = tx(() => {
    const { day, n } = nextOrderNumber(venueId);
    const now = Date.now();
    const r = db.prepare('INSERT INTO orders (venue_id, uuid, number, day, session_id, source, waiter_id, note, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(venueId, uuid, n, day, session.id, source, user?.id ?? null, String(note || '').slice(0, 200) || null, now);
    const orderId = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO order_lines (order_id, item_id, name, qty, unit_price, vat, mods, note, station_id, list_price, rule_id, rule_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const stations = new Set();
    for (const p of prepared) {
      ins.run(orderId, p.item.id, p.name, p.qty, p.unit, p.item.vat, JSON.stringify(p.mods), p.note, p.item.station_id, p.list, p.ruleId, p.ruleName);
      stations.add(p.item.station_id);
    }
    // the waiter who sends the first order owns the table if nobody does yet
    if (user?.role === 'waiter' && !session.waiter_id) db.prepare('UPDATE table_sessions SET waiter_id = ? WHERE id = ?').run(user.id, session.id);
    const job = db.prepare("INSERT INTO print_jobs (venue_id, order_id, station_id, status, created_at) VALUES (?,?,?, 'pending', ?)");
    for (const s of stations) job.run(venueId, orderId, s, now);
    for (const h of hooks.orderPlacedTx) h(venueId, orderId);
    return { orderId, number: n };
  });
  emit(venueId, 'order', { orderId: result.orderId, tableId: table.id, sessionId: session.id, source });
  emit(venueId, 'order', { orderId: result.orderId }, toGuests(session.id));
  setImmediate(() => processPrintJobs(venueId, result.orderId));
  return result;
}

export function orderLines(orderIds) {
  if (!orderIds.length) return [];
  return getDb().prepare(`SELECT * FROM order_lines WHERE order_id IN (${orderIds.map(() => '?').join(',')}) ORDER BY id`).all(...orderIds)
    .map((l) => ({ ...l, mods: J(l.mods, []) }));
}

export function sessionDetail(sessionId, { forGuest = false } = {}) {
  const db = getDb();
  const s = db.prepare(`SELECT ts.*, t.label AS table_label, u.name AS waiter_name FROM table_sessions ts
    JOIN tables t ON t.id = ts.table_id LEFT JOIN users u ON u.id = ts.waiter_id WHERE ts.id = ?`).get(sessionId);
  if (!s) return null;
  const orders = db.prepare(`SELECT o.*, u.name AS waiter_name FROM orders o LEFT JOIN users u ON u.id = o.waiter_id
    WHERE o.session_id = ? ORDER BY o.id`).all(sessionId);
  const lines = orderLines(orders.map((o) => o.id));
  const total = lines.filter((l) => l.status !== 'void').reduce((a, l) => a + l.qty * l.unit_price, 0);
  const out = {
    id: s.id, tableId: s.table_id, table: s.table_label, status: s.status, guests: s.guests, openedAt: s.opened_at, channel: s.channel, externalRef: s.external_ref,
    waiterId: s.waiter_id, waiter: s.waiter_name, waiterCalled: s.waiter_called, billRequested: s.bill_requested, total,
    orders: orders.map((o) => ({
      id: o.id, number: o.number, source: o.source, waiter: o.waiter_name, note: o.note, createdAt: o.created_at,
      lines: lines.filter((l) => l.order_id === o.id).map((l) => ({
        id: l.id, itemId: l.item_id, name: l.name, qty: l.qty, unitPrice: l.unit_price, listPrice: l.list_price ?? l.unit_price, rule: l.rule_name, mods: l.mods, note: l.note,
        status: l.status, stationId: l.station_id, voidReason: forGuest ? undefined : l.void_reason,
      })),
    })),
  };
  if (!forGuest) {
    out.printFailures = db.prepare("SELECT p.id, p.order_id, p.station_id, p.error FROM print_jobs p JOIN orders o ON o.id = p.order_id WHERE o.session_id = ? AND p.status = 'failed'").all(sessionId);
  }
  return out;
}

/** Floor state for every table: drives the colours on the plan (SAL-02). */
export function floorState(venueId) {
  const db = getDb();
  const tables = db.prepare("SELECT * FROM tables WHERE venue_id = ? AND active = 1 AND kind = 'dine' ORDER BY id").all(venueId);
  const sessions = db.prepare(`SELECT ts.*, u.name AS waiter_name FROM table_sessions ts LEFT JOIN users u ON u.id = ts.waiter_id
    WHERE ts.venue_id = ? AND ts.status = 'open'`).all(venueId);
  const agg = db.prepare(`SELECT o.session_id AS sid,
      SUM(CASE WHEN l.status != 'void' THEN l.qty * l.unit_price ELSE 0 END) AS total,
      SUM(CASE WHEN l.status IN ('new','accepted','preparing') THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN l.status = 'ready' THEN 1 ELSE 0 END) AS ready,
      MAX(o.created_at) AS last_order
    FROM orders o JOIN order_lines l ON l.order_id = o.id JOIN table_sessions ts ON ts.id = o.session_id
    WHERE ts.venue_id = ? AND ts.status = 'open' GROUP BY o.session_id`).all(venueId);
  const failed = db.prepare(`SELECT o.session_id AS sid, COUNT(*) AS n FROM print_jobs p JOIN orders o ON o.id = p.order_id
    WHERE p.venue_id = ? AND p.status = 'failed' GROUP BY o.session_id`).all(venueId);
  return tables.map((t) => {
    const s = sessions.find((x) => x.table_id === t.id);
    const a = s && agg.find((x) => x.sid === s.id);
    let status = 'free';
    if (s) {
      status = 'occupied';
      if (a?.pending || a?.ready) status = 'waiting';
      if (s.bill_requested) status = 'bill';
    }
    return {
      id: t.id, label: t.label, seats: t.seats, zone: t.zone, x: t.x, y: t.y, w: t.w, h: t.h, shape: t.shape, status,
      session: s ? {
        id: s.id, waiterId: s.waiter_id, waiter: s.waiter_name, openedAt: s.opened_at, guests: s.guests,
        total: a?.total || 0, pending: a?.pending || 0, ready: a?.ready || 0, lastOrder: a?.last_order || null,
        waiterCalled: s.waiter_called, billRequested: s.bill_requested,
        printFailed: failed.find((f) => f.sid === s.id)?.n || 0,
      } : null,
    };
  });
}

export function guestRequest(table, session, type) {
  const col = type === 'bill' ? 'bill_requested' : 'waiter_called';
  getDb().prepare(`UPDATE table_sessions SET ${col} = COALESCE(${col}, ?) WHERE id = ?`).run(Date.now(), session.id);
  emit(table.venue_id, 'call', { type, tableId: table.id, table: table.label, sessionId: session.id, waiterId: session.waiter_id });
}

// ---------- line status (KDS) ----------
const FLOW = { new: ['accepted', 'preparing', 'ready'], accepted: ['preparing', 'ready'], preparing: ['ready'], ready: ['served', 'preparing'], served: ['ready'] };
export function setLineStatus(user, lineIds, status) {
  const db = getDb();
  const now = Date.now();
  const touched = [];
  tx(() => {
    for (const id of lineIds) {
      const l = db.prepare(`SELECT l.*, o.session_id, o.venue_id FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.id = ?`).get(id);
      if (!l || l.venue_id !== user.venue_id) throw new HttpError(404, 'line_not_found');
      if (l.status === status) continue;
      if (!FLOW[l.status]?.includes(status)) throw new HttpError(409, 'bad_transition', { from: l.status, to: status });
      const stamp = status === 'accepted' || status === 'preparing' ? 'accepted_at = COALESCE(accepted_at, ?)'
        : status === 'ready' ? 'ready_at = ?' : status === 'served' ? 'served_at = ?' : null;
      db.prepare(`UPDATE order_lines SET status = ?${stamp ? ', ' + stamp : ''} WHERE id = ?`).run(...(stamp ? [status, now, id] : [status, id]));
      touched.push(l);
    }
  });
  const bySession = new Map();
  for (const l of touched) bySession.set(l.session_id, l);
  for (const [sid, l] of bySession) {
    const s = db.prepare('SELECT ts.*, t.label FROM table_sessions ts JOIN tables t ON t.id = ts.table_id WHERE ts.id = ?').get(sid);
    emit(user.venue_id, 'lines', { sessionId: sid, tableId: s.table_id, table: s.label, waiterId: s.waiter_id, status, lineIds: lineIds, by: user.name });
    emit(user.venue_id, 'lines', { status }, toGuests(sid));
  }
  return touched.length;
}

export function voidLine(user, lineId, reason, approver) {
  const db = getDb();
  const l = db.prepare('SELECT l.*, o.session_id, o.venue_id FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.id = ?').get(lineId);
  if (!l || l.venue_id !== user.venue_id) throw new HttpError(404, 'line_not_found');
  if (l.status === 'void') return;
  const paid = db.prepare("SELECT lines FROM payments WHERE session_id = ? AND status = 'paid'").all(l.session_id).flatMap((p) => J(p.lines, [])).filter((x) => x.lineId === l.id).reduce((s, x) => s + x.qty, 0);
  if (paid) throw new HttpError(409, 'line_already_paid');
  for (const h of hooks.beforeVoid) h(l.venue_id, l);
  db.prepare("UPDATE order_lines SET status = 'void', void_reason = ?, void_by = ?, void_approved_by = ? WHERE id = ?")
    .run(reason, user.id, approver?.id ?? user.id, lineId);
  audit(user.venue_id, user.id, 'line.void', 'order_line', lineId, {
    reason, item: l.name, qty: l.qty, amount: l.qty * l.unit_price, previousStatus: l.status, approvedBy: approver?.name ?? user.name,
  });
  emit(user.venue_id, 'void', { sessionId: l.session_id, lineId, name: l.name, by: user.name, reason });
  emit(user.venue_id, 'lines', { status: 'void' }, toGuests(l.session_id));
}

// ---------- printing (KEL-02, KEL-04) ----------
const printing = new Set();
export async function processPrintJobs(venueId, orderId, { onlyJobId, reprint = false } = {}) {
  const db = getDb();
  const jobs = onlyJobId
    ? db.prepare('SELECT * FROM print_jobs WHERE id = ? AND venue_id = ?').all(onlyJobId, venueId)
    : db.prepare("SELECT * FROM print_jobs WHERE order_id = ? AND status = 'pending'").all(orderId);
  for (const job of jobs) {
    if (printing.has(job.id)) continue;
    printing.add(job.id);
    try { await printJob(job, reprint); } finally { printing.delete(job.id); }
  }
}

export function slipForJob(job, reprint = false) {
  const db = getDb();
  const o = db.prepare(`SELECT o.*, ts.table_id, t.label AS table_label, u.name AS waiter_name, v.name AS venue_name
    FROM orders o JOIN table_sessions ts ON ts.id = o.session_id JOIN tables t ON t.id = ts.table_id
    LEFT JOIN users u ON u.id = COALESCE(o.waiter_id, ts.waiter_id) JOIN venues v ON v.id = o.venue_id WHERE o.id = ?`).get(job.order_id);
  const st = db.prepare('SELECT * FROM stations WHERE id = ?').get(job.station_id);
  const lines = db.prepare("SELECT * FROM order_lines WHERE order_id = ? AND station_id = ? AND status != 'void' ORDER BY id").all(job.order_id, job.station_id);
  return {
    station: st,
    text: slipText({
      venue: o.venue_name, station: st.name, table: o.table_label, waiter: o.waiter_name, number: o.number, createdAt: o.created_at,
      source: o.source, note: o.note, reprint,
      lines: lines.map((l) => ({ qty: l.qty, name: l.name, note: l.note, mods: J(l.mods, []).map((m) => m.name) })),
    }),
  };
}

async function printJob(job, reprint) {
  const db = getDb();
  const { station, text } = slipForJob(job, reprint);
  if (!station.printer_host) {
    // no printer configured for this station: the KDS screen is the ticket
    db.prepare("UPDATE print_jobs SET status = 'no_printer' WHERE id = ?").run(job.id);
    return;
  }
  try {
    await sendToPrinter(station.printer_host, station.printer_port, escpos(text));
    db.prepare("UPDATE print_jobs SET status = 'printed', attempts = attempts + 1, printed_at = ?, error = NULL WHERE id = ?").run(Date.now(), job.id);
    emit(job.venue_id, 'print', { jobId: job.id, orderId: job.order_id, ok: true });
  } catch (e) {
    db.prepare("UPDATE print_jobs SET status = 'failed', attempts = attempts + 1, error = ? WHERE id = ?").run(String(e.message || e), job.id);
    const o = db.prepare('SELECT o.session_id, o.waiter_id, ts.waiter_id AS table_waiter, t.label FROM orders o JOIN table_sessions ts ON ts.id = o.session_id JOIN tables t ON t.id = ts.table_id WHERE o.id = ?').get(job.order_id);
    emit(job.venue_id, 'print', {
      jobId: job.id, orderId: job.order_id, ok: false, error: String(e.message || e), station: station.name,
      table: o.label, sessionId: o.session_id, waiterId: o.waiter_id || o.table_waiter,
    });
  }
}

// ---------- closing / moving tables ----------
export function closeSession(user, sessionId, payment) {
  const db = getDb();
  const d = sessionDetail(sessionId);
  if (!d || d.status !== 'open') throw new HttpError(409, 'session_not_open');
  const unfinished = d.orders.flatMap((o) => o.lines).filter((l) => ['new', 'accepted', 'preparing'].includes(l.status));
  db.prepare("UPDATE table_sessions SET status = 'closed', closed_at = ?, closed_by = ?, payment = ?, total = ?, fiscal_status = ? WHERE id = ?")
    .run(Date.now(), user.id, payment, d.total, d.total > 0 ? 'ok' : 'none', sessionId); // payments.js only closes after every fiscal receipt succeeded
  // served everything that was ready; anything still in prep stays visible on KDS until bumped
  db.prepare(`UPDATE order_lines SET status = 'served', served_at = ? WHERE status = 'ready' AND order_id IN (SELECT id FROM orders WHERE session_id = ?)`).run(Date.now(), sessionId);
  audit(user.venue_id, user.id, 'table.close', 'table_session', sessionId, { table: d.table, total: d.total, payment, unfinishedLines: unfinished.length });
  emit(user.venue_id, 'session', { sessionId, tableId: d.tableId, closed: true });
  emit(user.venue_id, 'closed', {}, toGuests(sessionId));
  return { total: d.total };
}

export function moveSession(user, sessionId, toTableId) {
  const db = getDb();
  const s = db.prepare("SELECT * FROM table_sessions WHERE id = ? AND venue_id = ? AND status = 'open'").get(sessionId, user.venue_id);
  if (!s) throw new HttpError(404, 'session_not_open');
  const to = db.prepare('SELECT * FROM tables WHERE id = ? AND venue_id = ? AND active = 1').get(toTableId, user.venue_id);
  if (!to) throw new HttpError(404, 'table_not_found');
  if (openSession(to)) throw new HttpError(409, 'target_occupied');
  db.prepare('UPDATE table_sessions SET table_id = ? WHERE id = ?').run(to.id, s.id);
  audit(user.venue_id, user.id, 'table.move', 'table_session', s.id, { from: s.table_id, to: to.id });
  emit(user.venue_id, 'session', { sessionId: s.id, moved: true });
  emit(user.venue_id, 'closed', { moved: true }, toGuests(s.id));
}

export function mergeSessions(user, fromId, intoId) {
  const db = getDb();
  const a = db.prepare("SELECT * FROM table_sessions WHERE id = ? AND venue_id = ? AND status = 'open'").get(fromId, user.venue_id);
  const b = db.prepare("SELECT * FROM table_sessions WHERE id = ? AND venue_id = ? AND status = 'open'").get(intoId, user.venue_id);
  if (!a || !b || a.id === b.id) throw new HttpError(404, 'session_not_open');
  tx(() => {
    db.prepare('UPDATE orders SET session_id = ? WHERE session_id = ?').run(b.id, a.id);
    db.prepare("UPDATE table_sessions SET status = 'merged', closed_at = ?, closed_by = ?, total = 0 WHERE id = ?").run(Date.now(), user.id, a.id);
    db.prepare('UPDATE table_sessions SET guests = COALESCE(guests,0) + COALESCE(?,0) WHERE id = ?').run(a.guests, b.id);
  });
  audit(user.venue_id, user.id, 'table.merge', 'table_session', b.id, { mergedFrom: a.id, fromTable: a.table_id, intoTable: b.table_id });
  emit(user.venue_id, 'session', { sessionId: b.id, merged: a.id });
  emit(user.venue_id, 'closed', { moved: true }, toGuests(a.id));
}

export function transferSession(user, sessionId, waiterId) {
  const db = getDb();
  const s = db.prepare("SELECT * FROM table_sessions WHERE id = ? AND venue_id = ? AND status = 'open'").get(sessionId, user.venue_id);
  if (!s) throw new HttpError(404, 'session_not_open');
  const w = db.prepare("SELECT * FROM users WHERE id = ? AND venue_id = ? AND active = 1 AND role IN ('waiter','manager','owner')").get(waiterId, user.venue_id);
  if (!w) throw new HttpError(404, 'waiter_not_found');
  db.prepare('UPDATE table_sessions SET waiter_id = ? WHERE id = ?').run(w.id, s.id);
  audit(user.venue_id, user.id, 'table.transfer', 'table_session', s.id, { from: s.waiter_id, to: w.id });
  emit(user.venue_id, 'session', { sessionId: s.id, transferredTo: w.id, toName: w.name, by: user.name });
}

// ---------- KDS ----------
export function kdsTickets(venueId, stationId) {
  const db = getDb();
  const since = Date.now() - 12 * 3600_000;
  const rows = db.prepare(`SELECT l.*, o.number, o.created_at, o.source, o.note AS order_note, o.session_id, t.label AS table_label, u.name AS waiter_name
    FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN table_sessions ts ON ts.id = o.session_id JOIN tables t ON t.id = ts.table_id
    LEFT JOIN users u ON u.id = COALESCE(o.waiter_id, ts.waiter_id)
    WHERE o.venue_id = ? AND (? = 0 OR l.station_id = ?) AND o.created_at > ?
      AND (l.status IN ('new','accepted','preparing') OR (l.status = 'ready' AND l.ready_at > ?))
    ORDER BY o.created_at, l.id`).all(venueId, stationId || 0, stationId || 0, since, Date.now() - 10 * 60_000);
  const tickets = new Map();
  for (const r of rows) {
    const key = `${r.order_id}:${r.station_id}`;
    if (!tickets.has(key)) tickets.set(key, {
      key, orderId: r.order_id, stationId: r.station_id, number: r.number, table: r.table_label, waiter: r.waiter_name,
      source: r.source, note: r.order_note, createdAt: r.created_at, lines: [],
    });
    tickets.get(key).lines.push({ id: r.id, name: r.name, qty: r.qty, mods: J(r.mods, []).map((m) => m.name), note: r.note, status: r.status, prepMinutes: null, itemId: r.item_id });
  }
  return [...tickets.values()];
}
