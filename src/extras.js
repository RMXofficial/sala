// Waitlist, guest feedback and the manager's daily briefing.
import { getDb, audit, getSettings } from './db.js';
import { HttpError, emit, openTable, openSession } from './core.js';
import * as alerts from './alerts.js';
import * as inv from './inventory.js';
import { whoIsIn } from './staff.js';
import { local, at, addDays } from './time.js';

const db = () => getDb();
const MIN = 60_000;

export function migrate() {
  db().exec(`
    CREATE TABLE IF NOT EXISTS waitlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT NOT NULL, phone TEXT, guests INTEGER NOT NULL,
      ts INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', -- waiting | seated | left
      done_at INTEGER);
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, session_id INTEGER NOT NULL UNIQUE, table_label TEXT,
      rating INTEGER NOT NULL, comment TEXT, ts INTEGER NOT NULL);
  `);
}

// ---------- waitlist ----------
function averageVisitMin(venueId) {
  const r = db().prepare("SELECT AVG(closed_at - opened_at) AS a FROM table_sessions WHERE venue_id = ? AND status = 'closed' AND channel = 'dine' AND closed_at > ? AND closed_at - opened_at BETWEEN ? AND ?")
    .get(venueId, Date.now() - 28 * 86400_000, 10 * MIN, 5 * 3600_000);
  return r.a ? Math.round(r.a / MIN) : 60;
}
/**
 * Minutes until each big-enough table is expected to be free, soonest first. Two methods to compare:
 *   average: visit start + average visit length
 *   state:   what is happening at the table now (bill asked → 5 min, everything served → 40% of a visit left)
 */
function freeTimes(venueId, guests, method) {
  const avg = averageVisitMin(venueId);
  const tables = db().prepare("SELECT * FROM tables WHERE venue_id = ? AND active = 1 AND kind = 'dine' AND seats >= ?").all(venueId, guests);
  return tables.map((t) => {
    const s = openSession(t);
    if (!s) return 0;
    const left = Math.max(5, avg - (Date.now() - s.opened_at) / MIN);
    if (method !== 'state') return Math.round(left);
    if (s.bill_requested) return 5;
    const l = db().prepare("SELECT COUNT(*) AS n, SUM(l.status IN ('new','accepted','preparing')) AS busy FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.session_id = ? AND l.status != 'void'").get(s.id);
    if (!l.n) return avg;
    return Math.round(l.busy ? Math.max(left, avg * 0.7) : Math.min(left, avg * 0.4));
  }).sort((a, b) => a - b);
}
export function waitlist(venueId, method = 'average') {
  const rows = db().prepare("SELECT * FROM waitlist WHERE venue_id = ? AND status = 'waiting' ORDER BY ts").all(venueId);
  const used = [];
  return {
    avgVisitMin: averageVisitMin(venueId),
    list: rows.map((w) => {
      // earlier parties of a similar size take the first tables
      const times = freeTimes(venueId, w.guests, method);
      const ahead = used.filter((g) => g >= w.guests - 1).length;
      used.push(w.guests);
      return { id: w.id, name: w.name, phone: w.phone, guests: w.guests, since: w.ts, waitMin: times.length ? times[Math.min(ahead, times.length - 1)] : null };
    }),
  };
}
export function addWaiting(user, { name, phone, guests }) {
  const g = Math.trunc(Number(guests));
  const n = String(name || '').trim().slice(0, 60);
  if (!n || !(g >= 1 && g <= 60)) throw new HttpError(400, 'bad_guests');
  const id = Number(db().prepare('INSERT INTO waitlist (venue_id, name, phone, guests, ts) VALUES (?,?,?,?,?)').run(user.venue_id, n, String(phone || '').replace(/[^\d+ ]/g, '').slice(0, 20) || null, g, Date.now()).lastInsertRowid);
  emit(user.venue_id, 'floor', {});
  return { id };
}
const waiting = (user, id) => {
  const w = db().prepare("SELECT * FROM waitlist WHERE id = ? AND venue_id = ? AND status = 'waiting'").get(Number(id), user.venue_id);
  if (!w) throw new HttpError(404, 'not_found');
  return w;
};
export function seatWaiting(user, id, tableId) {
  const w = waiting(user, id);
  const t = db().prepare("SELECT * FROM tables WHERE id = ? AND venue_id = ? AND active = 1 AND kind = 'dine'").get(Number(tableId), user.venue_id);
  if (!t) throw new HttpError(404, 'table_not_found');
  if (openSession(t)) throw new HttpError(409, 'target_occupied');
  openTable(user, t, w.guests);
  db().prepare("UPDATE waitlist SET status = 'seated', done_at = ? WHERE id = ?").run(Date.now(), w.id);
  emit(user.venue_id, 'floor', {});
}
export function removeWaiting(user, id) { db().prepare("UPDATE waitlist SET status = 'left', done_at = ? WHERE id = ?").run(Date.now(), waiting(user, id).id); emit(user.venue_id, 'floor', {}); }
export function notifyWaiting(user, id) {
  const w = waiting(user, id);
  const v = db().prepare('SELECT name FROM venues WHERE id = ?').get(user.venue_id).name;
  const mid = alerts.draft(user.venue_id, { kind: 'waitlist', toName: w.name, toPhone: w.phone, body: `${w.name}, масата во ${v} е подготвена. Ве очекуваме во следните 10 минути.`, refType: 'waitlist', refId: w.id });
  return { links: alerts.sendLinks(db().prepare('SELECT * FROM outbox WHERE id = ?').get(mid)) };
}
/** Names and phones of walk-ins are not kept beyond a day. */
export function housekeeping(venueId) {
  const old = Date.now() - 86400_000;
  db().prepare('DELETE FROM waitlist WHERE venue_id = ? AND ts < ?').run(venueId, old);
  db().prepare("UPDATE outbox SET to_name = NULL, to_phone = NULL, body = '[избришано]' WHERE venue_id = ? AND ref_type = 'waitlist' AND ts < ?").run(venueId, old);
}

// ---------- guest feedback ----------
/** One rating per visit, only from the table's QR, while open or within 2 h after paying. */
export function leaveFeedback(table, { rating, comment }) {
  const s = db().prepare("SELECT * FROM table_sessions WHERE table_id = ? AND (status = 'open' OR (status = 'closed' AND closed_at > ?)) ORDER BY id DESC LIMIT 1").get(table.id, Date.now() - 2 * 3600_000);
  if (!s) throw new HttpError(423, 'table_closed');
  const r = Math.trunc(Number(rating));
  if (!(r >= 1 && r <= 5)) throw new HttpError(400, 'bad_rating');
  const res = db().prepare('INSERT OR IGNORE INTO feedback (venue_id, session_id, table_label, rating, comment, ts) VALUES (?,?,?,?,?,?)')
    .run(table.venue_id, s.id, table.label, r, String(comment || '').trim().slice(0, 300) || null, Date.now());
  if (res.changes && r <= 2) alerts.raise(table.venue_id, 'feedback', `Лоша оцена (${r}/5) од маса ${table.label}`, { sessionId: s.id }, { dedupe: `fb:${s.id}` });
  return { ok: true };
}
export function feedbackSummary(venueId) {
  const rows = db().prepare('SELECT * FROM feedback WHERE venue_id = ? AND ts > ? ORDER BY ts DESC LIMIT 200').all(venueId, Date.now() - 30 * 86400_000);
  return { count: rows.length, average: rows.length ? Math.round(rows.reduce((a, r) => a + r.rating, 0) / rows.length * 10) / 10 : null, list: rows.slice(0, 30) };
}

// ---------- daily briefing ----------
export function briefing(venueId) {
  const today = local().date;
  const from = at(today), to = at(addDays(today, 1));
  const n = (sql, ...a) => db().prepare(sql).get(...a).n;
  const res = db().prepare("SELECT COUNT(*) AS n, COALESCE(SUM(guests),0) AS g, SUM(status = 'pending') AS pending FROM reservations WHERE venue_id = ? AND starts_at >= ? AND starts_at < ? AND status IN ('pending','confirmed','seated')").get(venueId, from, to);
  const orders = inv.orderSuggestions(venueId);
  return {
    date: today,
    reservations: { count: res.n, guests: res.g, pending: res.pending || 0 },
    lowStock: inv.stockLevels(venueId).filter((i) => i.low && i.minStock > 0).map((i) => i.name),
    suppliersToOrder: orders.map((o) => o.supplier.name),
    onShift: whoIsIn(venueId).map((u) => u.name),
    scheduled: n("SELECT COUNT(*) AS n FROM shifts WHERE venue_id = ? AND date = ? AND status = 'published' AND user_id IS NOT NULL", venueId, today),
    unfilled: n('SELECT COUNT(*) AS n FROM shifts WHERE venue_id = ? AND date = ? AND user_id IS NULL', venueId, today),
    wasteToApprove: n("SELECT COUNT(*) AS n FROM waste WHERE venue_id = ? AND status = 'pending'", venueId),
    absencesToApprove: n("SELECT COUNT(*) AS n FROM absences WHERE venue_id = ? AND status = 'pending'", venueId),
    messages: n("SELECT COUNT(*) AS n FROM outbox WHERE venue_id = ? AND status = 'draft'", venueId),
    alarms: n('SELECT COUNT(*) AS n FROM alerts WHERE venue_id = ? AND seen_at IS NULL', venueId),
    feedback: feedbackSummary(venueId),
    feedbackStyle: getSettings(venueId).feedbackStyle,
  };
}
