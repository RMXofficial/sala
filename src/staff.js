// Shift planning (module 15) and attendance with rotating QR (module 16).
import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { getDb, tx, audit, J, kvGet, getSettings } from './db.js';
import { HttpError, emit } from './core.js';
import * as alerts from './alerts.js';
import { at, addDays, weekdayOf, mondayOf, local, toMin } from './time.js';

const db = () => getDb();
const H = 3600_000;
const SCHEDULABLE = ['manager', 'waiter', 'bar', 'kitchen', 'storekeeper', 'worker'];
export const SHIFT_ROLES = { waiter: 'Келнер', bar: 'Шанкер', kitchen: 'Готвач', manager: 'Менаџер', storekeeper: 'Магационер', worker: 'Помошен' };

// ---------- profiles, availability, absences (RAS-01, RAS-02) ----------
export function staffProfiles(venueId) {
  const users = db().prepare(`SELECT id, name, role, contract_hours, max_hours, hourly_rate, skills FROM users WHERE venue_id = ? AND active = 1 AND role IN (${SCHEDULABLE.map(() => '?').join(',')}) ORDER BY name`).all(venueId, ...SCHEDULABLE);
  const av = db().prepare('SELECT a.* FROM availability a JOIN users u ON u.id = a.user_id WHERE u.venue_id = ?').all(venueId);
  return users.map((u) => ({ ...u, skills: J(u.skills, []).length ? J(u.skills, []) : [u.role], availability: av.filter((a) => a.user_id === u.id) }));
}
export function setAvailability(userId, days) {
  const st = db().prepare('INSERT INTO availability (user_id, weekday, available, from_time, to_time) VALUES (?,?,?,?,?) ON CONFLICT(user_id, weekday) DO UPDATE SET available = excluded.available, from_time = excluded.from_time, to_time = excluded.to_time');
  tx(() => { for (const d of days || []) { const wd = Number(d.weekday); if (wd >= 0 && wd <= 6) st.run(userId, wd, d.available ? 1 : 0, /^\d\d:\d\d$/.test(d.from) ? d.from : null, /^\d\d:\d\d$/.test(d.to) ? d.to : null); } });
}
export function requestAbsence(user, { from, to, type, note }) {
  if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to) || to < from) throw new HttpError(400, 'bad_dates');
  if (!['vacation', 'sick', 'other'].includes(type)) throw new HttpError(400, 'bad_type');
  const id = Number(db().prepare('INSERT INTO absences (venue_id, user_id, from_date, to_date, type, note, status, ts) VALUES (?,?,?,?,?,?,?,?)')
    .run(user.venue_id, user.id, from, to, type, note ? String(note).slice(0, 200) : null, 'pending', Date.now()).lastInsertRowid);
  emit(user.venue_id, 'staff', { absence: id }, (c) => c.kind === 'staff' && ['owner', 'manager'].includes(c.role));
  return { id };
}
export function decideAbsence(user, id, approve) {
  const a = db().prepare("SELECT * FROM absences WHERE id = ? AND venue_id = ? AND status = 'pending'").get(Number(id), user.venue_id);
  if (!a) throw new HttpError(404, 'not_found');
  db().prepare('UPDATE absences SET status = ?, decided_by = ? WHERE id = ?').run(approve ? 'approved' : 'rejected', user.id, a.id);
  audit(user.venue_id, user.id, approve ? 'absence.approved' : 'absence.rejected', 'absence', a.id, { userId: a.user_id, from: a.from_date, to: a.to_date });
}
export const absences = (venueId, from, to) => db().prepare(`SELECT a.*, u.name FROM absences a JOIN users u ON u.id = a.user_id WHERE a.venue_id = ? AND a.to_date >= ? AND a.from_date <= ? ORDER BY a.from_date`).all(venueId, from, to);

// ---------- templates + needs (RAS-03) ----------
export const templates = (venueId) => db().prepare('SELECT * FROM shift_templates WHERE venue_id = ? AND active = 1 ORDER BY start_time').all(venueId);
export const needs = (venueId) => db().prepare('SELECT * FROM staffing_needs WHERE venue_id = ? ORDER BY weekday, date, template_id').all(venueId);
export function ensureTemplates(venueId) {
  if (db().prepare('SELECT COUNT(*) AS n FROM shift_templates WHERE venue_id = ?').get(venueId).n) return;
  const ins = db().prepare('INSERT INTO shift_templates (venue_id, name, start_time, end_time) VALUES (?,?,?,?)');
  ins.run(venueId, 'Прва', '07:00', '15:00'); ins.run(venueId, 'Втора', '15:00', '23:00');
}
function windowOf(date, tpl) {
  const start = at(date, tpl.start_time);
  let end = at(date, tpl.end_time);
  if (end <= start) end = at(addDays(date, 1), tpl.end_time); // overnight shift
  return { start, end };
}
function needsFor(venueId, date) {
  const specific = db().prepare('SELECT * FROM staffing_needs WHERE venue_id = ? AND date = ?').all(venueId, date);
  return specific.length ? specific : db().prepare('SELECT * FROM staffing_needs WHERE venue_id = ? AND weekday = ? AND date IS NULL').all(venueId, weekdayOf(date));
}

// ---------- schedule ----------
export function week(venueId, monday) {
  const end = addDays(monday, 7);
  return db().prepare(`SELECT s.*, u.name FROM shifts s LEFT JOIN users u ON u.id = s.user_id WHERE s.venue_id = ? AND s.date >= ? AND s.date < ? ORDER BY s.start_ts`).all(venueId, monday, end);
}

/**
 * RAS-04: greedy generator. Fills each need with the eligible person who has the fewest hours this week
 * (and fewest weekend shifts on weekends), respecting availability, absences, max hours, daily rest and one day off.
 */
export function generate(user, monday) {
  monday = mondayOf(monday);
  const venueId = user.venue_id;
  const law = getSettings(venueId).law;
  const people = staffProfiles(venueId);
  const tpls = new Map(templates(venueId).map((t) => [t.id, t]));
  const approvedAbs = absences(venueId, monday, addDays(monday, 6)).filter((a) => a.status === 'approved');
  const prevEnd = new Map(db().prepare("SELECT user_id, MAX(end_ts) AS e FROM shifts WHERE venue_id = ? AND date < ? AND date >= ? AND status = 'published' GROUP BY user_id").all(venueId, monday, addDays(monday, -2)).map((r) => [r.user_id, r.e]));
  const assigned = [];
  const unfilled = [];
  const hours = new Map(people.map((p) => [p.id, 0]));
  const weekends = new Map(people.map((p) => [p.id, 0]));
  const days = new Map(people.map((p) => [p.id, new Set()]));
  tx(() => {
    db().prepare("DELETE FROM shifts WHERE venue_id = ? AND date >= ? AND date < ? AND status = 'draft'").run(venueId, monday, addDays(monday, 7));
    // published shifts this week stay; count them
    for (const s of week(venueId, monday)) if (s.user_id) { hours.set(s.user_id, (hours.get(s.user_id) || 0) + (s.end_ts - s.start_ts) / H); days.get(s.user_id)?.add(s.date); }
    const ins = db().prepare("INSERT INTO shifts (venue_id, user_id, date, start_ts, end_ts, role, template_id, status) VALUES (?,?,?,?,?,?,?, 'draft')");
    for (let d = 0; d < 7; d++) {
      const date = addDays(monday, d);
      const wd = weekdayOf(date);
      const weekend = wd >= 5;
      for (const need of needsFor(venueId, date)) {
        const tpl = tpls.get(need.template_id);
        if (!tpl) continue;
        const { start, end } = windowOf(date, tpl);
        const len = (end - start) / H;
        const already = db().prepare("SELECT COUNT(*) AS n FROM shifts WHERE venue_id = ? AND date = ? AND template_id = ? AND role = ? AND status = 'published'").get(venueId, date, tpl.id, need.role).n;
        for (let k = already; k < need.count; k++) {
          const ok = people.filter((p) => {
            if (!p.skills.includes(need.role)) return false;
            const av = p.availability.find((a) => a.weekday === wd);
            if (av && !av.available) return false;
            if (av?.from_time && toMin(av.from_time) > toMin(tpl.start_time)) return false;
            if (av?.to_time && toMin(tpl.end_time) > toMin(av.to_time) && toMin(tpl.end_time) > toMin(tpl.start_time)) return false;
            if (approvedAbs.some((a) => a.user_id === p.id && a.from_date <= date && a.to_date >= date)) return false;
            if (days.get(p.id).has(date)) return false;                                     // one shift per day
            if (days.get(p.id).size >= 6) return false;                                     // at least one day off
            const max = Math.min(p.max_hours || Infinity, law.maxWeekHours + law.maxOvertimeWeek);
            if (hours.get(p.id) + len > max) return false;
            const lastEnd = Math.max(prevEnd.get(p.id) || 0, ...assigned.filter((a) => a.userId === p.id && a.end <= start).map((a) => a.end));
            if (lastEnd && (start - lastEnd) / H < law.minDailyRestH) return false;
            const nextStart = Math.min(...assigned.filter((a) => a.userId === p.id && a.start >= end).map((a) => a.start), Infinity);
            if (nextStart !== Infinity && (nextStart - end) / H < law.minDailyRestH) return false;
            return true;
          }).sort((a, b) => (weekend ? weekends.get(a.id) - weekends.get(b.id) : 0) || hours.get(a.id) - hours.get(b.id)
            || (hours.get(a.id) - (a.contract_hours || 40)) - (hours.get(b.id) - (b.contract_hours || 40)) || a.id - b.id);
          const p = ok[0];
          if (!p) { unfilled.push({ date, shift: tpl.name, role: need.role }); ins.run(venueId, null, date, start, end, need.role, tpl.id); continue; }
          ins.run(venueId, p.id, date, start, end, need.role, tpl.id);
          assigned.push({ userId: p.id, start, end });
          hours.set(p.id, hours.get(p.id) + len);
          days.get(p.id).add(date);
          if (weekend) weekends.set(p.id, weekends.get(p.id) + 1);
        }
      }
    }
  });
  audit(venueId, user.id, 'shifts.generate', 'week', null, { monday, assigned: assigned.length, unfilled: unfilled.length });
  return { assigned: assigned.length, unfilled };
}

export function saveShift(user, body, id = null) {
  const venueId = user.venue_id;
  const date = String(body.date);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d$/.test(body.start) || !/^\d\d:\d\d$/.test(body.end)) throw new HttpError(400, 'bad_time');
  const { start, end } = windowOf(date, { start_time: body.start, end_time: body.end });
  const userId = body.userId ? Number(body.userId) : null;
  if (userId && !db().prepare('SELECT 1 FROM users WHERE id = ? AND venue_id = ?').get(userId, venueId)) throw new HttpError(400, 'bad_user');
  const role = SHIFT_ROLES[body.role] ? body.role : 'waiter';
  if (id) {
    const cur = db().prepare('SELECT * FROM shifts WHERE id = ? AND venue_id = ?').get(Number(id), venueId);
    if (!cur) throw new HttpError(404, 'not_found');
    db().prepare('UPDATE shifts SET user_id = ?, date = ?, start_ts = ?, end_ts = ?, role = ?, note = ?, confirmed_at = CASE WHEN user_id IS ? THEN confirmed_at ELSE NULL END WHERE id = ?')
      .run(userId, date, start, end, role, body.note ?? null, userId, cur.id);
    audit(venueId, user.id, 'shift.update', 'shift', cur.id, { userId, date, start: body.start, end: body.end, wasPublished: cur.status === 'published' });
    if (cur.status === 'published' && userId) notifyShifts(venueId, [db().prepare('SELECT * FROM shifts WHERE id = ?').get(cur.id)], 'Промена во распоредот');
    return cur.id;
  }
  return Number(db().prepare("INSERT INTO shifts (venue_id, user_id, date, start_ts, end_ts, role, status, note) VALUES (?,?,?,?,?,?, 'draft', ?)").run(venueId, userId, date, start, end, role, body.note ?? null).lastInsertRowid);
}
export function deleteShift(user, id) {
  const r = db().prepare('DELETE FROM shifts WHERE id = ? AND venue_id = ?').run(Number(id), user.venue_id);
  if (r.changes) audit(user.venue_id, user.id, 'shift.delete', 'shift', Number(id));
}

/** RAS-05: check the week against the configured labour-law limits and availability. */
export function validate(venueId, monday) {
  monday = mondayOf(monday);
  const law = getSettings(venueId).law;
  const shifts = week(venueId, monday).filter((s) => s.user_id);
  const prev = db().prepare("SELECT * FROM shifts WHERE venue_id = ? AND date >= ? AND date < ? AND user_id IS NOT NULL").all(venueId, addDays(monday, -2), monday);
  const people = new Map(staffProfiles(venueId).map((p) => [p.id, p]));
  const abs = absences(venueId, monday, addDays(monday, 6)).filter((a) => a.status === 'approved');
  const out = [];
  const byUser = new Map();
  for (const s of shifts) byUser.set(s.user_id, [...(byUser.get(s.user_id) || []), s]);
  for (const [uid, list] of byUser) {
    const p = people.get(uid);
    const name = list[0].name;
    const hrs = list.reduce((a, s) => a + (s.end_ts - s.start_ts) / H, 0);
    if (hrs > law.maxWeekHours + law.maxOvertimeWeek) out.push({ level: 'error', userId: uid, name, msg: `${hrs} ч неделно (граница ${law.maxWeekHours}+${law.maxOvertimeWeek})` });
    else if (hrs > (p?.contract_hours || law.maxWeekHours)) out.push({ level: 'warn', userId: uid, name, msg: `${hrs} ч, над договорените ${p?.contract_hours || law.maxWeekHours} ч (прекувремена)` });
    const all = [...prev.filter((s) => s.user_id === uid), ...list].sort((a, b) => a.start_ts - b.start_ts);
    let maxGap = 0;
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      if ((s.end_ts - s.start_ts) / H > law.maxShiftH) out.push({ level: 'error', userId: uid, name, msg: `${s.date}: смена подолга од ${law.maxShiftH} ч` });
      if (i > 0) {
        const gap = (s.start_ts - all[i - 1].end_ts) / H;
        if (gap < 0) out.push({ level: 'error', userId: uid, name, msg: `${s.date}: преклопени смени` });
        else if (gap < law.minDailyRestH) out.push({ level: 'error', userId: uid, name, msg: `${s.date}: одмор ${Math.round(gap * 10) / 10} ч меѓу смени (минимум ${law.minDailyRestH})` });
        maxGap = Math.max(maxGap, gap);
      }
      if (abs.some((a) => a.user_id === uid && a.from_date <= s.date && a.to_date >= s.date)) out.push({ level: 'error', userId: uid, name, msg: `${s.date}: закажан додека е на одмор/боледување` });
      const av = p?.availability.find((a) => a.weekday === weekdayOf(s.date));
      if (av && !av.available) out.push({ level: 'warn', userId: uid, name, msg: `${s.date}: означил дека не е достапен` });
    }
    const weekStart = at(monday), weekEnd = at(addDays(monday, 7));
    const edges = [weekStart, ...list.flatMap((s) => [s.start_ts, s.end_ts]), weekEnd].sort((a, b) => a - b);
    for (let i = 0; i < edges.length - 1; i += 2) maxGap = Math.max(maxGap, (edges[i + 1] - edges[i]) / H);
    if (maxGap < law.minWeeklyRestH) out.push({ level: 'error', userId: uid, name, msg: `нема ${law.minWeeklyRestH} ч непрекинат неделен одмор` });
  }
  for (const s of week(venueId, monday).filter((x) => !x.user_id)) out.push({ level: 'warn', msg: `${s.date}: непополнета смена (${SHIFT_ROLES[s.role]})` });
  return { lawVerified: !!law.verified, issues: out };
}

/** RAS-06: publish + one message per person (sent by the manager via Viber/SMS; staff confirm in the app). */
export function publish(user, monday) {
  monday = mondayOf(monday);
  const errors = validate(user.venue_id, monday).issues.filter((i) => i.level === 'error');
  const drafts = week(user.venue_id, monday).filter((s) => s.status === 'draft' && s.user_id);
  db().prepare("UPDATE shifts SET status = 'published', published_at = ? WHERE venue_id = ? AND date >= ? AND date < ? AND status = 'draft' AND user_id IS NOT NULL").run(Date.now(), user.venue_id, monday, addDays(monday, 7));
  audit(user.venue_id, user.id, 'shifts.publish', 'week', null, { monday, shifts: drafts.length, lawErrors: errors.length });
  notifyShifts(user.venue_id, drafts, `Распоред од ${monday}`);
  return { published: drafts.length, lawErrors: errors.length };
}
function notifyShifts(venueId, shifts, title) {
  const byUser = new Map();
  for (const s of shifts) byUser.set(s.user_id, [...(byUser.get(s.user_id) || []), s]);
  const days = ['Пон', 'Вто', 'Сре', 'Чет', 'Пет', 'Саб', 'Нед'];
  for (const [uid, list] of byUser) {
    const u = db().prepare('SELECT name, phone FROM users WHERE id = ?').get(uid);
    const body = `${title}\n${list.map((s) => `${days[weekdayOf(s.date)]} ${s.date.slice(8)}.${s.date.slice(5, 7)}: ${local(s.start_ts).time}–${local(s.end_ts).time} (${SHIFT_ROLES[s.role]})`).join('\n')}\nПотврдете во апликацијата.`;
    alerts.draft(venueId, { kind: 'schedule', toName: u.name, toPhone: u.phone, body, refType: 'user', refId: uid });
    emit(venueId, 'schedule', { title }, (c) => c.kind === 'staff' && c.userId === uid);
  }
}
export function confirmShift(user, id) {
  const r = db().prepare("UPDATE shifts SET confirmed_at = ? WHERE id = ? AND user_id = ? AND status = 'published'").run(Date.now(), Number(id), user.id);
  if (!r.changes) throw new HttpError(404, 'not_found');
}
export function myShifts(user, from, to) {
  return db().prepare("SELECT * FROM shifts WHERE user_id = ? AND status = 'published' AND date >= ? AND date < ? ORDER BY start_ts").all(user.id, from, to);
}

// ---------- shift swap (RAS-07): A asks B, B accepts, manager approves ----------
export function requestSwap(user, shiftId, toUserId) {
  const s = db().prepare("SELECT * FROM shifts WHERE id = ? AND user_id = ? AND status = 'published' AND start_ts > ?").get(Number(shiftId), user.id, Date.now());
  if (!s) throw new HttpError(404, 'not_found');
  const to = db().prepare('SELECT * FROM users WHERE id = ? AND venue_id = ? AND active = 1').get(Number(toUserId), user.venue_id);
  if (!to || to.id === user.id) throw new HttpError(400, 'bad_user');
  const id = Number(db().prepare('INSERT INTO swap_requests (venue_id, shift_id, from_user, to_user, ts) VALUES (?,?,?,?,?)').run(user.venue_id, s.id, user.id, to.id, Date.now()).lastInsertRowid);
  emit(user.venue_id, 'swap', { id }, (c) => c.kind === 'staff' && (c.userId === to.id));
  return { id };
}
export function answerSwap(user, id, accept) {
  const r = db().prepare('SELECT * FROM swap_requests WHERE id = ? AND venue_id = ?').get(Number(id), user.venue_id);
  if (!r) throw new HttpError(404, 'not_found');
  const isManager = ['owner', 'manager'].includes(user.role);
  if (r.status === 'pending' && user.id === r.to_user) {
    db().prepare('UPDATE swap_requests SET status = ? WHERE id = ?').run(accept ? 'accepted' : 'rejected', r.id);
    if (accept) emit(user.venue_id, 'swap', { id: r.id }, (c) => c.kind === 'staff' && ['owner', 'manager'].includes(c.role));
    return;
  }
  if (r.status === 'accepted' && isManager) {
    tx(() => {
      db().prepare('UPDATE swap_requests SET status = ?, decided_by = ? WHERE id = ?').run(accept ? 'approved' : 'rejected', user.id, r.id);
      if (accept) db().prepare('UPDATE shifts SET user_id = ?, confirmed_at = ? WHERE id = ? AND user_id = ?').run(r.to_user, Date.now(), r.shift_id, r.from_user);
    });
    audit(user.venue_id, user.id, accept ? 'shift.swap_approved' : 'shift.swap_rejected', 'shift', r.shift_id, { from: r.from_user, to: r.to_user });
    return;
  }
  throw new HttpError(403, 'forbidden');
}
export const swaps = (venueId) => db().prepare(`SELECT r.*, s.date, s.start_ts, s.end_ts, s.role, a.name AS from_name, b.name AS to_name FROM swap_requests r JOIN shifts s ON s.id = r.shift_id
  JOIN users a ON a.id = r.from_user JOIN users b ON b.id = r.to_user WHERE r.venue_id = ? AND r.status IN ('pending','accepted') ORDER BY r.id DESC`).all(venueId);

// ---------- RAS-08: staffing suggestion from history + reservations ----------
export function suggestStaff(venueId, date) {
  const s = getSettings(venueId);
  const wd = weekdayOf(date);
  const past = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => addDays(date, -7 * k));
  return templates(venueId).map((tpl) => {
    let peak = 0;
    for (const d of past) {
      const { start, end } = windowOf(d, tpl);
      for (let t = start; t < end; t += H) {
        const n = db().prepare("SELECT COUNT(*) AS n FROM table_sessions WHERE venue_id = ? AND channel = 'dine' AND opened_at <= ? AND (closed_at IS NULL OR closed_at > ?)").get(venueId, t, t).n;
        peak = Math.max(peak, n);
      }
    }
    const { start, end } = windowOf(date, tpl);
    const resGuests = db().prepare("SELECT COALESCE(SUM(guests),0) AS g FROM reservations WHERE venue_id = ? AND status IN ('pending','confirmed') AND starts_at < ? AND ends_at > ?").get(venueId, end, start).g;
    const tables = peak + Math.ceil(resGuests / 4);
    return { templateId: tpl.id, shift: tpl.name, weekday: wd, historicalPeakTables: peak, reservationGuests: resGuests, waiters: Math.max(1, Math.ceil(tables / s.tablesPerWaiter)) };
  });
}

// ---------- attendance (module 16) ----------
const WINDOW = 30_000;
const code = (venueId, w) => createHmac('sha256', kvGet('secret')).update(`clock:${venueId}:${w}`).digest('base64url').slice(0, 10);
export function kioskCode(venueId) { const w = Math.floor(Date.now() / WINDOW); return { code: code(venueId, w), expiresAt: (w + 1) * WINDOW }; }
function codeValid(venueId, c) {
  const w = Math.floor(Date.now() / WINDOW);
  return [w, w - 1].some((x) => { const e = code(venueId, x); return c && e.length === String(c).length && timingSafeEqual(Buffer.from(e), Buffer.from(String(c))); });
}
function distanceM(a, b) {
  const R = 6371000, rad = (d) => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function lastEvent(venueId, userId) {
  return effective(venueId, userId, 0, Date.now() + H).at(-1) || null;
}
/** Events minus those superseded by a manager correction (history is never deleted, EVD-06). */
function effective(venueId, userId, from, to) {
  const rows = db().prepare(`SELECT * FROM clock_events WHERE venue_id = ? ${userId ? 'AND user_id = ?' : ''} AND ts >= ? AND ts < ? ORDER BY ts, id`)
    .all(...[venueId, ...(userId ? [userId] : []), from - 24 * H, to]);
  const superseded = new Set(db().prepare(`SELECT corrects_id FROM clock_events WHERE venue_id = ? AND corrects_id IS NOT NULL`).all(venueId).map((r) => r.corrects_id));
  return rows.filter((r) => !superseded.has(r.id) && r.kind !== 'void');
}
function insertEvent(venueId, userId, kind, method, onSite, extra = {}) {
  const id = Number(db().prepare('INSERT INTO clock_events (venue_id, user_id, kind, ts, method, on_site, corrects_id, reason, by_user, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(venueId, userId, kind, extra.ts ?? Date.now(), method, onSite == null ? null : onSite ? 1 : 0, extra.correctsId ?? null, extra.reason ?? null, extra.byUser ?? null, Date.now()).lastInsertRowid);
  emit(venueId, 'clock', { userId, kind }, (c) => c.kind === 'staff' && ['owner', 'manager'].includes(c.role));
  return id;
}

/**
 * EVD-01/02: the worker scans the kiosk's rotating QR with their own (logged-in) phone.
 * Anti-buddy-punching: code valid ~60 s + own login + on-site check (GPS radius or venue Wi-Fi IP).
 * EVD-07: we store only "on site: yes", never coordinates, photos or faces.
 */
export function clockByQr(user, { code: c, lat, lng }, ip) {
  const venueId = user.venue_id;
  if (!codeValid(venueId, c)) throw new HttpError(400, 'code_expired');
  const s = getSettings(venueId);
  const v = J(db().prepare('SELECT info FROM venues WHERE id = ?').get(venueId).info, {});
  const ipOk = s.attendance.allowedIps.length > 0 && s.attendance.allowedIps.includes(String(ip || '').replace(/^::ffff:/, ''));
  const geoConfigured = v.lat != null && v.lng != null;
  let onSite = ipOk;
  if (!onSite && geoConfigured && lat != null && lng != null) onSite = distanceM({ lat: Number(lat), lng: Number(lng) }, v) <= s.attendance.radiusM;
  if (!onSite && (geoConfigured || s.attendance.allowedIps.length)) throw new HttpError(403, 'not_on_site');
  const kind = lastEvent(venueId, user.id)?.kind === 'in' ? 'out' : 'in';
  insertEvent(venueId, user.id, kind, 'qr', onSite);
  return { kind, at: Date.now() };
}
/** EVD-03: kiosk tablet with phone + PIN (no phone needed). The kiosk itself is on site. */
export function clockByKiosk(venueId, u) {
  const kind = lastEvent(venueId, u.id)?.kind === 'in' ? 'out' : 'in';
  insertEvent(venueId, u.id, kind, 'kiosk', true);
  return { kind, name: u.name, at: Date.now() };
}
/** EVD-06: corrections are new rows with a reason; the original stays visible in history. */
export function correct(user, { userId, kind, ts, correctsId, reason }) {
  if (!reason || String(reason).trim().length < 3) throw new HttpError(400, 'reason_required');
  const target = db().prepare('SELECT 1 FROM users WHERE id = ? AND venue_id = ?').get(Number(userId), user.venue_id);
  if (!target) throw new HttpError(400, 'bad_user');
  if (correctsId && !db().prepare('SELECT 1 FROM clock_events WHERE id = ? AND venue_id = ? AND user_id = ?').get(Number(correctsId), user.venue_id, Number(userId))) throw new HttpError(400, 'bad_event');
  if (!['in', 'out', 'void'].includes(kind)) throw new HttpError(400, 'bad_kind');
  const t = Number(ts) || Date.now();
  const id = insertEvent(user.venue_id, Number(userId), kind, 'manager', null, { ts: t, correctsId: correctsId ? Number(correctsId) : null, reason: String(reason).slice(0, 200), byUser: user.id });
  audit(user.venue_id, user.id, 'attendance.correct', 'clock_event', id, { userId, kind, ts: t, correctsId, reason });
  return { id };
}
export function whoIsIn(venueId) {
  const users = db().prepare('SELECT id, name, role FROM users WHERE venue_id = ? AND active = 1').all(venueId);
  return users.map((u) => ({ ...u, last: lastEvent(venueId, u.id) })).filter((u) => u.last?.kind === 'in').map((u) => ({ id: u.id, name: u.name, role: u.role, since: u.last.ts }));
}

/** EVD-04/05: worked time vs schedule per person, with lateness, absences and overtime. */
export function timesheet(venueId, from, to, userId = null) {
  const s = getSettings(venueId);
  const users = db().prepare(`SELECT id, name, role, hourly_rate FROM users WHERE venue_id = ? ${userId ? 'AND id = ?' : ''} ORDER BY name`).all(...[venueId, ...(userId ? [userId] : [])]);
  const shifts = db().prepare("SELECT * FROM shifts WHERE venue_id = ? AND status = 'published' AND start_ts < ? AND end_ts > ? AND user_id IS NOT NULL").all(venueId, to, from);
  const now = Date.now();
  return users.map((u) => {
    const ev = effective(venueId, u.id, from, to);
    const periods = [];
    let open = null;
    for (const e of ev) {
      if (e.kind === 'in') { if (!open) open = e; }
      else if (e.kind === 'out' && open) { periods.push({ in: open.ts, out: e.ts, inId: open.id, outId: e.id }); open = null; }
    }
    if (open) periods.push({ in: open.ts, out: null, inId: open.id, openNow: true });
    const inRange = periods.filter((p) => (p.out ?? now) > from && p.in < to);
    const workedMin = Math.round(inRange.reduce((a, p) => a + (Math.min(p.out ?? now, to) - Math.max(p.in, from)), 0) / 60000);
    const mine = shifts.filter((x) => x.user_id === u.id);
    const scheduledMin = Math.round(mine.reduce((a, x) => a + (x.end_ts - x.start_ts), 0) / 60000);
    const late = [], absent = [];
    for (const sh of mine) {
      const first = inRange.filter((p) => p.in < sh.end_ts && (p.out ?? now) > sh.start_ts - 2 * H).sort((a, b) => a.in - b.in)[0];
      if (!first) { if (sh.start_ts < now) absent.push({ date: sh.date, start: sh.start_ts }); continue; }
      const lateMin = Math.round((first.in - sh.start_ts) / 60000);
      if (lateMin > s.attendance.graceMin) late.push({ date: sh.date, minutes: lateMin });
    }
    return { userId: u.id, name: u.name, role: u.role, workedMin, scheduledMin, overtimeMin: Math.max(0, workedMin - scheduledMin), late, absent, periods: inRange,
      events: ev.filter((e) => e.ts >= from && e.ts < to) };
  });
}
export const eventHistory = (venueId, userId, from, to) => db().prepare(`SELECT c.*, b.name AS by_name FROM clock_events c LEFT JOIN users b ON b.id = c.by_user
  WHERE c.venue_id = ? AND c.user_id = ? AND c.ts >= ? AND c.ts < ? ORDER BY c.ts, c.id`).all(venueId, Number(userId), from, to);

/** EVD-08: drop attendance older than the configured retention period. */
export function housekeeping(venueId) {
  const months = getSettings(venueId).attendance.retentionMonths;
  db().prepare('DELETE FROM clock_events WHERE venue_id = ? AND ts < ?').run(venueId, Date.now() - months * 31 * 86400_000);
}

// ---------- kiosk devices ----------
export function createDevice(user, name) {
  const token = randomBytes(24).toString('base64url');
  db().prepare("INSERT INTO devices (venue_id, name, kind, token_hash, created_by, created_at) VALUES (?,?, 'kiosk', ?,?,?)").run(user.venue_id, String(name || 'Таблет').slice(0, 40), createHash('sha256').update(token).digest('hex'), user.id, Date.now());
  audit(user.venue_id, user.id, 'device.create', 'device', null, { name });
  return { token };
}
export function deviceByToken(token) {
  if (!token) return null;
  const d = db().prepare('SELECT * FROM devices WHERE token_hash = ? AND active = 1').get(createHash('sha256').update(String(token)).digest('hex'));
  if (d) db().prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), d.id);
  return d || null;
}
export const devices = (venueId) => db().prepare('SELECT id, name, kind, created_at, last_seen, active FROM devices WHERE venue_id = ? ORDER BY id').all(venueId);
export function revokeDevice(user, id) { db().prepare('UPDATE devices SET active = 0 WHERE id = ? AND venue_id = ?').run(Number(id), user.venue_id); audit(user.venue_id, user.id, 'device.revoke', 'device', Number(id)); }
