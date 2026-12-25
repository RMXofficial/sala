// Table reservations & events (module 9).
import { getDb, tx, audit, getSettings } from './db.js';
import { HttpError, emit, openTable } from './core.js';
import * as alerts from './alerts.js';
import { local } from './time.js';

const db = () => getDb();
const ACTIVE = "('pending','confirmed','seated')";

export function list(venueId, from, to) {
  const rows = db().prepare(`SELECT r.*, u.name AS created_by_name FROM reservations r LEFT JOIN users u ON u.id = r.created_by
    WHERE r.venue_id = ? AND r.starts_at < ? AND r.ends_at > ? ORDER BY r.starts_at`).all(venueId, to, from);
  const tables = db().prepare(`SELECT rt.reservation_id, t.id, t.label FROM reservation_tables rt JOIN tables t ON t.id = rt.table_id
    WHERE rt.reservation_id IN (SELECT id FROM reservations WHERE venue_id = ? AND starts_at < ? AND ends_at > ?)`).all(venueId, to, from);
  return rows.map((r) => ({ ...r, tables: tables.filter((t) => t.reservation_id === r.id).map((t) => ({ id: t.id, label: t.label })) }));
}

/** Tables already held by another active reservation overlapping [start, end) (REZ-02). */
export function conflicts(venueId, tableIds, start, end, exceptId = 0) {
  if (!tableIds.length) return [];
  return db().prepare(`SELECT r.id, r.name, r.event_name, r.starts_at, r.ends_at, t.label FROM reservation_tables rt JOIN reservations r ON r.id = rt.reservation_id
    JOIN tables t ON t.id = rt.table_id WHERE r.venue_id = ? AND r.status IN ${ACTIVE} AND r.id != ? AND r.starts_at < ? AND r.ends_at > ?
    AND rt.table_id IN (${tableIds.map(() => '?').join(',')})`).all(venueId, exceptId, end, start, ...tableIds);
}

function clean(venueId, body) {
  const s = getSettings(venueId);
  const start = Number(body.startsAt);
  if (!(start > Date.now() - 86400_000)) throw new HttpError(400, 'bad_time');
  const end = Number(body.endsAt) || start + s.reservationMinutes * 60_000;
  if (end <= start || end - start > 24 * 3600_000) throw new HttpError(400, 'bad_time');
  const guests = Math.trunc(Number(body.guests));
  if (!(guests >= 1 && guests <= 500)) throw new HttpError(400, 'bad_guests');
  const phone = String(body.phone || '').replace(/[^\d+ ]/g, '').slice(0, 20);
  const name = String(body.name || '').trim().slice(0, 80);
  if (!name || phone.replace(/\D/g, '').length < 6) throw new HttpError(400, 'contact_required');
  const tableIds = [...new Set((body.tableIds || []).map(Number))];
  for (const id of tableIds) if (!db().prepare("SELECT 1 FROM tables WHERE id = ? AND venue_id = ? AND active = 1 AND kind = 'dine'").get(id, venueId)) throw new HttpError(400, 'bad_table');
  return { start, end, guests, phone, name, email: String(body.email || '').slice(0, 80) || null, eventName: String(body.eventName || '').slice(0, 80) || null,
    deposit: Math.max(0, Math.round(Number(body.deposit) || 0)), note: String(body.note || '').slice(0, 300) || null, tableIds };
}

export function create(venueId, user, body, source = 'staff') {
  const c = clean(venueId, body);
  if (source === 'web') c.tableIds = []; // guests ask; staff assign tables
  const clash = conflicts(venueId, c.tableIds, c.start, c.end);
  if (clash.length && !body.force) throw new HttpError(409, 'table_conflict', { conflicts: clash });
  const id = tx(() => {
    const r = db().prepare(`INSERT INTO reservations (venue_id, name, phone, email, event_name, guests, starts_at, ends_at, status, deposit, note, source, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(venueId, c.name, c.phone, c.email, c.eventName, c.guests, c.start, c.end,
      source === 'web' ? 'pending' : (body.status === 'pending' ? 'pending' : 'confirmed'), c.deposit, c.note, source, user?.id ?? null, Date.now());
    const id = Number(r.lastInsertRowid);
    const ins = db().prepare('INSERT INTO reservation_tables (reservation_id, table_id) VALUES (?,?)');
    for (const t of c.tableIds) ins.run(id, t);
    return id;
  });
  audit(venueId, user?.id ?? null, 'reservation.create', 'reservation', id, { guests: c.guests, at: c.start, source, tables: c.tableIds.length });
  emit(venueId, 'reservation', { id, source });
  if (source === 'web') alerts.raise(venueId, 'reservation_request', `Нова веб резервација: ${c.name}, ${c.guests} гости, ${fmt(c.start)}`, { id }, { severity: 'info', dedupe: `res:${id}` });
  else if (body.notify !== false) confirmationMessage(venueId, id);
  return { id };
}

export function update(venueId, user, id, body) {
  const cur = db().prepare('SELECT * FROM reservations WHERE id = ? AND venue_id = ?').get(Number(id), venueId);
  if (!cur) throw new HttpError(404, 'not_found');
  const c = clean(venueId, { name: cur.name, phone: cur.phone, email: cur.email, eventName: cur.event_name, guests: cur.guests, startsAt: cur.starts_at, endsAt: cur.ends_at, deposit: cur.deposit, note: cur.note,
    tableIds: db().prepare('SELECT table_id FROM reservation_tables WHERE reservation_id = ?').all(cur.id).map((x) => x.table_id), ...body });
  const clash = conflicts(venueId, c.tableIds, c.start, c.end, cur.id);
  if (clash.length && !body.force) throw new HttpError(409, 'table_conflict', { conflicts: clash });
  const status = ['pending', 'confirmed', 'seated', 'done', 'cancelled', 'no_show'].includes(body.status) ? body.status : cur.status;
  tx(() => {
    db().prepare(`UPDATE reservations SET name=?, phone=?, email=?, event_name=?, guests=?, starts_at=?, ends_at=?, deposit=?, deposit_paid=?, note=?, status=?,
      reminded_at = CASE WHEN starts_at != ? THEN NULL ELSE reminded_at END WHERE id = ?`)
      .run(c.name, c.phone, c.email, c.eventName, c.guests, c.start, c.end, c.deposit, body.depositPaid == null ? cur.deposit_paid : (body.depositPaid ? 1 : 0), c.note, status, c.start, cur.id);
    db().prepare('DELETE FROM reservation_tables WHERE reservation_id = ?').run(cur.id);
    const ins = db().prepare('INSERT INTO reservation_tables (reservation_id, table_id) VALUES (?,?)');
    for (const t of c.tableIds) ins.run(cur.id, t);
  });
  audit(venueId, user.id, 'reservation.update', 'reservation', cur.id, { status, from: cur.status });
  if (cur.status === 'pending' && status === 'confirmed') confirmationMessage(venueId, cur.id);
  emit(venueId, 'reservation', { id: cur.id });
  emit(venueId, 'floor', {});
}

/** Guests arrived: open every reserved table and link the visit to the reservation. */
export function seat(venueId, user, id) {
  const r = db().prepare('SELECT * FROM reservations WHERE id = ? AND venue_id = ?').get(Number(id), venueId);
  if (!r) throw new HttpError(404, 'not_found');
  const tables = db().prepare('SELECT t.* FROM reservation_tables rt JOIN tables t ON t.id = rt.table_id WHERE rt.reservation_id = ?').all(r.id);
  if (!tables.length) throw new HttpError(400, 'no_tables_assigned');
  for (const t of tables) {
    const s = openTable(user, t, Math.ceil(r.guests / tables.length));
    db().prepare('UPDATE table_sessions SET reservation_id = ? WHERE id = ?').run(r.id, s.id);
  }
  db().prepare("UPDATE reservations SET status = 'seated' WHERE id = ?").run(r.id);
  audit(venueId, user.id, 'reservation.seated', 'reservation', r.id, { tables: tables.map((t) => t.label) });
  emit(venueId, 'floor', {});
}

/** For the floor plan (REZ-03): reservations holding a table now or within the hold window. */
export function upcomingByTable(venueId) {
  const s = getSettings(venueId);
  const now = Date.now();
  const rows = db().prepare(`SELECT rt.table_id, r.id, r.name, r.event_name, r.guests, r.starts_at, r.ends_at, r.status FROM reservation_tables rt JOIN reservations r ON r.id = rt.reservation_id
    WHERE r.venue_id = ? AND r.status IN ('pending','confirmed') AND r.ends_at > ? AND r.starts_at < ? ORDER BY r.starts_at`).all(venueId, now, now + s.reservationHoldMinutes * 60_000);
  const m = new Map();
  for (const r of rows) if (!m.has(r.table_id)) m.set(r.table_id, { id: r.id, name: r.name, event: r.event_name, guests: r.guests, startsAt: r.starts_at, status: r.status });
  return m;
}

const fmt = (ts) => { const l = local(ts); const [y, mo, d] = l.date.split('-'); return `${d}.${mo}.${y} во ${l.time}`; };
function venueName(venueId) { return db().prepare('SELECT name FROM venues WHERE id = ?').get(venueId).name; }
function confirmationMessage(venueId, id) {
  const r = db().prepare('SELECT * FROM reservations WHERE id = ?').get(id);
  alerts.draft(venueId, { kind: 'reservation_confirm', toName: r.name, toPhone: r.phone, toEmail: r.email, subject: `Резервација — ${venueName(venueId)}`,
    body: `Почитувани ${r.name}, ја потврдуваме вашата резервација во ${venueName(venueId)} за ${r.guests} ${r.guests === 1 ? 'гостин' : 'гости'} на ${fmt(r.starts_at)}.${r.deposit ? ` Депозит: ${r.deposit} ден.` : ''} Ве очекуваме!`,
    refType: 'reservation', refId: r.id });
}

/** Periodic job: 24 h reminders (REZ-04) and anonymising old guest data (privacy: retention period). */
export function housekeeping(venueId) {
  const s = getSettings(venueId);
  const now = Date.now();
  for (const r of db().prepare("SELECT * FROM reservations WHERE venue_id = ? AND status = 'confirmed' AND reminded_at IS NULL AND starts_at > ? AND starts_at < ?").all(venueId, now + 2 * 3600_000, now + 24 * 3600_000)) {
    alerts.draft(venueId, { kind: 'reservation_reminder', toName: r.name, toPhone: r.phone, toEmail: r.email, subject: `Потсетник — ${venueName(venueId)}`,
      body: `Почитувани ${r.name}, ве потсетуваме на резервацијата во ${venueName(venueId)} на ${fmt(r.starts_at)} за ${r.guests} гости. Ако имате промена, јавете ни се.`, refType: 'reservation', refId: r.id });
    db().prepare('UPDATE reservations SET reminded_at = ? WHERE id = ?').run(now, r.id);
  }
  // no-shows: confirmed but nobody seated 2 h after the start
  db().prepare("UPDATE reservations SET status = 'no_show' WHERE venue_id = ? AND status = 'confirmed' AND starts_at < ?").run(venueId, now - 2 * 3600_000);
  db().prepare("UPDATE reservations SET status = 'done' WHERE venue_id = ? AND status = 'seated' AND ends_at < ?").run(venueId, now - 6 * 3600_000);
  db().prepare(`UPDATE reservations SET name = 'Гостин', phone = NULL, email = NULL, note = NULL, anonymized = 1 WHERE venue_id = ? AND anonymized = 0 AND ends_at < ?`)
    .run(venueId, now - s.reservationRetentionDays * 86400_000);
  db().prepare(`UPDATE outbox SET to_name = NULL, to_phone = NULL, to_email = NULL, body = '[избришано]' WHERE venue_id = ? AND ref_type = 'reservation' AND ts < ?`)
    .run(venueId, now - s.reservationRetentionDays * 86400_000);
}

// ---------- layout templates for frequent events (REZ-06) ----------
export const templates = (venueId) => db().prepare('SELECT * FROM layout_templates WHERE venue_id = ? ORDER BY name').all(venueId).map((t) => ({ ...t, tableIds: JSON.parse(t.table_ids) }));
export function saveTemplate(venueId, name, tableIds) {
  return Number(db().prepare('INSERT INTO layout_templates (venue_id, name, table_ids) VALUES (?,?,?)').run(venueId, String(name).slice(0, 60), JSON.stringify(tableIds.map(Number))).lastInsertRowid);
}

/** Add reservation info to the floor state; a free table with an upcoming booking shows as reserved. */
export function decorateFloor(venueId, floor) {
  const m = upcomingByTable(venueId);
  for (const t of floor) {
    const r = m.get(t.id);
    if (!r) continue;
    t.reservation = r;
    if (t.status === 'free') t.status = 'reserved';
  }
  return floor;
}
