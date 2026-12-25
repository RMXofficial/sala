// Cameras (modules 19, 20, 21) — server side.
// Video never leaves the venue (KAT-02): a small local computer ("edge agent") reads the RTSP streams, runs
// object detection and sends us only numbers (people per table zone, drinks dispensed by type, glasses/plates on a
// table) plus short clips attached to alarms. Nothing here recognises faces or records sound (KAM-04).
// The system never accuses: every alarm is a deviation to check, and accuracy is measured in a pilot (KRA-03/04).
import { writeFile, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { getDb, tx, audit, J, getSettings, saveSettings } from './db.js';
import { HttpError, emit } from './core.js';
import * as alerts from './alerts.js';
import { local, at, dayStart } from './time.js';

const db = () => getDb();
const MIN = 60_000;

export const DRINK_TYPES = { coffee: 'Кафе', beer: 'Пиво', wine: 'Вино', soda: 'Сок / газирано', water: 'Вода', juice: 'Цеден сок', cocktail: 'Коктел', spirits: 'Жесток пијалак' };
export const DEFAULTS = {
  enabled: false,
  legal: { signage: false, internalAct: false, dpia: false, purpose: 'Заштита на имот и безбедност' },
  clipRetentionDays: 7, occupiedNoOrderMin: 10, openEmptyMin: 15, dispenseWindowMin: 15, dispenseTolerance: 1, estimateTolerance: 3, offlineMin: 3,
};
export const settings = (venueId) => {
  const s = getSettings(venueId).cameras || {};
  return { ...DEFAULTS, ...s, legal: { ...DEFAULTS.legal, ...(s.legal || {}) } };
};
export function updateSettings(user, patch) {
  const cur = settings(user.venue_id);
  const next = { ...cur, ...patch, legal: { ...cur.legal, ...(patch.legal || {}) } };
  // KAT-05 / legal: cameras can only be switched on once the owner confirmed the legal checklist
  if (next.enabled && !(next.legal.signage && next.legal.internalAct && next.legal.dpia)) throw new HttpError(400, 'legal_checklist_incomplete');
  next.clipRetentionDays = Math.max(1, Math.min(30, Number(next.clipRetentionDays) || 7));
  saveSettings(user.venue_id, { cameras: next });
  audit(user.venue_id, user.id, 'cameras.settings', 'venue', user.venue_id, { enabled: next.enabled, legal: next.legal, retention: next.clipRetentionDays });
  return next;
}

export function migrate() {
  db().exec(`
    CREATE TABLE IF NOT EXISTS cameras (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'floor', -- floor | bar | entrance
      stream_url TEXT, snapshot TEXT, last_seen INTEGER, online INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS camera_zones (
      id INTEGER PRIMARY KEY AUTOINCREMENT, camera_id INTEGER NOT NULL REFERENCES cameras(id), table_id INTEGER, kind TEXT NOT NULL DEFAULT 'table',
      polygon TEXT NOT NULL);  -- [[x,y],...] normalised 0..1 on the camera image
    -- current state only, per table (no history of people, no images)
    CREATE TABLE IF NOT EXISTS table_presence (
      table_id INTEGER PRIMARY KEY, venue_id INTEGER NOT NULL, people INTEGER NOT NULL, since INTEGER, empty_since INTEGER, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS occupancy (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, table_id INTEGER NOT NULL, start_ts INTEGER NOT NULL, end_ts INTEGER, max_people INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS occ_table ON occupancy(table_id, start_ts);
    CREATE TABLE IF NOT EXISTS drink_types (venue_id INTEGER NOT NULL, type TEXT NOT NULL, item_ids TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (venue_id, type));
    CREATE TABLE IF NOT EXISTS dispense_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, camera_id INTEGER NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL, confidence REAL);
    CREATE INDEX IF NOT EXISTS disp_ts ON dispense_events(venue_id, ts);
    CREATE TABLE IF NOT EXISTS table_estimates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, table_id INTEGER NOT NULL, ts INTEGER NOT NULL, glasses INTEGER, plates INTEGER, session_id INTEGER);
    CREATE TABLE IF NOT EXISTS entrance_counts (venue_id INTEGER NOT NULL, hour INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (venue_id, hour));
    CREATE TABLE IF NOT EXISTS camera_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, kind TEXT NOT NULL, table_id INTEGER, camera_id INTEGER, ts INTEGER NOT NULL,
      detail TEXT, dedupe TEXT, status TEXT NOT NULL DEFAULT 'open', -- open | true | false | dismissed
      reviewed_by INTEGER, reviewed_at INTEGER, note TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS cam_alert_dedupe ON camera_alerts(venue_id, dedupe) WHERE dedupe IS NOT NULL;
    CREATE TABLE IF NOT EXISTS clips (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, camera_id INTEGER NOT NULL, alert_id INTEGER, file TEXT NOT NULL, mime TEXT NOT NULL,
      start_ts INTEGER NOT NULL, duration_s INTEGER NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS clip_views (clip_id INTEGER NOT NULL, user_id INTEGER NOT NULL, ts INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS clip_views_no_update BEFORE UPDATE ON clip_views BEGIN SELECT RAISE(ABORT, 'append-only'); END;
    CREATE TABLE IF NOT EXISTS pilot_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, camera_id INTEGER, from_ts INTEGER NOT NULL, to_ts INTEGER NOT NULL,
      type TEXT NOT NULL, actual INTEGER NOT NULL, detected INTEGER, user_id INTEGER, ts INTEGER NOT NULL);
  `);
}

// ---------- configuration ----------
export function cameras(venueId, { withSecrets = false } = {}) {
  const cams = db().prepare('SELECT * FROM cameras WHERE venue_id = ? AND active = 1 ORDER BY id').all(venueId);
  const zones = db().prepare('SELECT z.* FROM camera_zones z JOIN cameras c ON c.id = z.camera_id WHERE c.venue_id = ?').all(venueId);
  return cams.map((c) => ({ id: c.id, name: c.name, kind: c.kind, snapshot: c.snapshot, online: !!c.online, lastSeen: c.last_seen,
    ...(withSecrets ? { streamUrl: c.stream_url } : { hasStream: !!c.stream_url }),
    zones: zones.filter((z) => z.camera_id === c.id).map((z) => ({ id: z.id, tableId: z.table_id, kind: z.kind, polygon: J(z.polygon, []) })) }));
}
export function saveCamera(user, b, id = null) {
  const kind = ['floor', 'bar', 'entrance'].includes(b.kind) ? b.kind : 'floor';
  const url = b.streamUrl === undefined ? undefined : String(b.streamUrl || '').trim().slice(0, 300);
  if (url && !/^(rtsp|rtsps|http|https):\/\//i.test(url)) throw new HttpError(400, 'bad_stream_url');
  if (id) {
    const c = db().prepare('SELECT * FROM cameras WHERE id = ? AND venue_id = ?').get(Number(id), user.venue_id);
    if (!c) throw new HttpError(404, 'not_found');
    db().prepare('UPDATE cameras SET name = ?, kind = ?, stream_url = ?, snapshot = ?, active = ? WHERE id = ?')
      .run(String(b.name ?? c.name).slice(0, 40), kind, url === undefined ? c.stream_url : url || null, b.snapshot === undefined ? c.snapshot : b.snapshot, b.active === false ? 0 : 1, c.id);
    audit(user.venue_id, user.id, 'camera.update', 'camera', c.id, { name: b.name, kind });
    return c.id;
  }
  const nid = Number(db().prepare('INSERT INTO cameras (venue_id, name, kind, stream_url, snapshot, created_at) VALUES (?,?,?,?,?,?)')
    .run(user.venue_id, String(b.name || 'Камера').slice(0, 40), kind, url || null, b.snapshot || null, Date.now()).lastInsertRowid);
  audit(user.venue_id, user.id, 'camera.create', 'camera', nid, { name: b.name, kind });
  return nid;
}
/** KAM-01: a zone per table drawn on the camera image (normalised polygon). */
export function saveZones(user, cameraId, zones) {
  const c = db().prepare('SELECT * FROM cameras WHERE id = ? AND venue_id = ?').get(Number(cameraId), user.venue_id);
  if (!c) throw new HttpError(404, 'not_found');
  tx(() => {
    db().prepare('DELETE FROM camera_zones WHERE camera_id = ?').run(c.id);
    const ins = db().prepare('INSERT INTO camera_zones (camera_id, table_id, kind, polygon) VALUES (?,?,?,?)');
    for (const z of zones || []) {
      const poly = (z.polygon || []).map(([x, y]) => [Math.max(0, Math.min(1, Number(x))), Math.max(0, Math.min(1, Number(y)))]);
      if (poly.length < 3) continue;
      if (z.tableId && !db().prepare('SELECT 1 FROM tables WHERE id = ? AND venue_id = ?').get(Number(z.tableId), user.venue_id)) throw new HttpError(400, 'bad_table');
      ins.run(c.id, z.tableId ? Number(z.tableId) : null, ['table', 'bar', 'entrance', 'ignore'].includes(z.kind) ? z.kind : 'table', JSON.stringify(poly));
    }
  });
  audit(user.venue_id, user.id, 'camera.zones', 'camera', c.id, { zones: (zones || []).length });
}
export function drinkTypes(venueId) {
  const rows = db().prepare('SELECT * FROM drink_types WHERE venue_id = ?').all(venueId);
  return Object.fromEntries(Object.keys(DRINK_TYPES).map((t) => [t, J(rows.find((r) => r.type === t)?.item_ids, [])]));
}
export function setDrinkTypes(user, map) {
  const st = db().prepare('INSERT INTO drink_types (venue_id, type, item_ids) VALUES (?,?,?) ON CONFLICT(venue_id, type) DO UPDATE SET item_ids = excluded.item_ids');
  for (const [t, ids] of Object.entries(map || {})) if (DRINK_TYPES[t]) st.run(user.venue_id, t, JSON.stringify((ids || []).map(Number)));
}

// ---------- ingest from the edge agent ----------
function requireEnabled(venueId) { if (!settings(venueId).enabled) throw new HttpError(403, 'cameras_disabled'); }
function cam(venueId, id) {
  const c = db().prepare('SELECT * FROM cameras WHERE id = ? AND venue_id = ? AND active = 1').get(Number(id), venueId);
  if (!c) throw new HttpError(404, 'camera_not_found');
  return c;
}
export function heartbeat(venueId, list) {
  const now = Date.now();
  for (const x of list || []) {
    const c = db().prepare('SELECT * FROM cameras WHERE id = ? AND venue_id = ?').get(Number(x.id), venueId);
    if (!c) continue;
    db().prepare('UPDATE cameras SET last_seen = ?, online = ? WHERE id = ?').run(x.ok === false ? c.last_seen : now, x.ok === false ? 0 : 1, c.id);
  }
  db().prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(`edge_seen:${venueId}`, String(now));
}

/** KAM-02: people per table zone → current status + occupancy periods (numbers only). */
export function presence(venueId, cameraId, zones, ts = Date.now()) {
  requireEnabled(venueId);
  const c = cam(venueId, cameraId);
  const zmap = new Map(db().prepare('SELECT * FROM camera_zones WHERE camera_id = ?').all(c.id).map((z) => [z.id, z]));
  tx(() => {
    for (const z of zones || []) {
      const zone = zmap.get(Number(z.zoneId));
      if (!zone?.table_id) continue;
      const people = Math.max(0, Math.min(60, Math.round(Number(z.people) || 0)));
      const cur = db().prepare('SELECT * FROM table_presence WHERE table_id = ?').get(zone.table_id);
      const wasOcc = cur && cur.people > 0;
      if (people > 0 && !wasOcc) db().prepare('INSERT INTO occupancy (venue_id, table_id, start_ts, max_people) VALUES (?,?,?,?)').run(venueId, zone.table_id, ts, people);
      if (people > 0) db().prepare('UPDATE occupancy SET max_people = MAX(max_people, ?) WHERE table_id = ? AND end_ts IS NULL').run(people, zone.table_id);
      if (people === 0 && wasOcc) db().prepare('UPDATE occupancy SET end_ts = ? WHERE table_id = ? AND end_ts IS NULL').run(ts, zone.table_id);
      db().prepare(`INSERT INTO table_presence (table_id, venue_id, people, since, empty_since, updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(table_id) DO UPDATE SET people = excluded.people, since = excluded.since, empty_since = excluded.empty_since, updated_at = excluded.updated_at`)
        .run(zone.table_id, venueId, people, people > 0 ? (wasOcc ? cur.since : ts) : null, people === 0 ? (wasOcc || !cur ? ts : cur.empty_since) : null, ts);
    }
    db().prepare('UPDATE cameras SET last_seen = ?, online = 1 WHERE id = ?').run(Date.now(), c.id);
  });
  emit(venueId, 'presence', {}, (cl) => cl.kind === 'staff' && ['owner', 'manager'].includes(cl.role));
}

/** KRA-01: drinks the bar camera saw being handed out, by type. */
export function dispense(venueId, cameraId, events) {
  requireEnabled(venueId);
  const c = cam(venueId, cameraId);
  const ins = db().prepare('INSERT INTO dispense_events (venue_id, camera_id, ts, type, confidence) VALUES (?,?,?,?,?)');
  let n = 0;
  tx(() => { for (const e of events || []) if (DRINK_TYPES[e.type]) { ins.run(venueId, c.id, Number(e.ts) || Date.now(), e.type, e.confidence == null ? null : Number(e.confidence)); n++; } });
  return { stored: n };
}

/** CEM-01: glasses/plates seen on a table (indicator only, CEM-02: never billed from this). */
export function tableEstimate(venueId, zoneId, { glasses, plates, ts }) {
  requireEnabled(venueId);
  const z = db().prepare('SELECT z.*, c.venue_id FROM camera_zones z JOIN cameras c ON c.id = z.camera_id WHERE z.id = ?').get(Number(zoneId));
  if (!z || z.venue_id !== venueId || !z.table_id) throw new HttpError(404, 'zone_not_found');
  const s = db().prepare("SELECT id FROM table_sessions WHERE table_id = ? AND status = 'open'").get(z.table_id);
  db().prepare('INSERT INTO table_estimates (venue_id, table_id, ts, glasses, plates, session_id) VALUES (?,?,?,?,?,?)')
    .run(venueId, z.table_id, Number(ts) || Date.now(), Math.max(0, Number(glasses) || 0), Math.max(0, Number(plates) || 0), s?.id ?? null);
}
/** KRA-08: people entering per hour. */
export function entrance(venueId, count, ts = Date.now()) {
  requireEnabled(venueId);
  const hour = Math.floor(ts / 3600_000);
  db().prepare('INSERT INTO entrance_counts (venue_id, hour, count) VALUES (?,?,?) ON CONFLICT(venue_id, hour) DO UPDATE SET count = count + excluded.count').run(venueId, hour, Math.max(0, Math.round(Number(count) || 0)));
}

/** Short clip for an alarm (KRA-03: 10–20 s). Stored privately, auto-deleted after the retention period. */
export async function storeClip(venueId, cameraId, { dataUrl, startTs, durationS, alertId }, dir) {
  requireEnabled(venueId);
  const c = cam(venueId, cameraId);
  const m = /^data:(video\/(?:mp4|webm)|image\/jpeg);base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new HttpError(400, 'bad_clip');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 12 * 1024 * 1024) throw new HttpError(413, 'too_large');
  const dur = Math.max(1, Math.min(30, Math.round(Number(durationS) || 15)));
  await mkdir(dir, { recursive: true });
  const file = `${randomBytes(12).toString('base64url')}.${m[1].split('/')[1]}`;
  await writeFile(join(dir, file), buf);
  const retention = settings(venueId).clipRetentionDays;
  const id = Number(db().prepare('INSERT INTO clips (venue_id, camera_id, alert_id, file, mime, start_ts, duration_s, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(venueId, c.id, alertId ? Number(alertId) : null, file, m[1], Number(startTs) || Date.now(), dur, Date.now() + retention * 86400_000, Date.now()).lastInsertRowid);
  return { id };
}
/** KRA-07: every view of a clip is logged; only owner/manager reach this. */
export function clipFor(user, id) {
  const c = db().prepare('SELECT * FROM clips WHERE id = ? AND venue_id = ? AND expires_at > ?').get(Number(id), user.venue_id, Date.now());
  if (!c) throw new HttpError(404, 'not_found');
  db().prepare('INSERT INTO clip_views (clip_id, user_id, ts) VALUES (?,?,?)').run(c.id, user.id, Date.now());
  audit(user.venue_id, user.id, 'clip.viewed', 'clip', c.id, { camera: c.camera_id, alert: c.alert_id });
  return c;
}

// ---------- rules engine ----------
function raiseCam(venueId, kind, { tableId = null, cameraId = null, detail, dedupe, title }) {
  const r = db().prepare('INSERT OR IGNORE INTO camera_alerts (venue_id, kind, table_id, camera_id, ts, detail, dedupe) VALUES (?,?,?,?,?,?,?)')
    .run(venueId, kind, tableId, cameraId, Date.now(), JSON.stringify(detail || {}), dedupe);
  if (!r.changes) return null;
  const id = Number(r.lastInsertRowid);
  alerts.raise(venueId, `camera_${kind}`, title, { cameraAlertId: id }, { severity: kind.endsWith('offline') ? 'bad' : 'warn', dedupe: `cam:${id}` });
  return id;
}
const label = (tableId) => db().prepare('SELECT label FROM tables WHERE id = ?').get(tableId)?.label ?? tableId;

/** Runs every ~30 s. KAM-03 (both directions), KAT-04 (offline), CEM (estimate vs bill). */
export function tick(venueId, now = Date.now()) {
  const s = settings(venueId);
  if (!s.enabled) return;
  // camera / edge offline
  const edgeSeen = Number(db().prepare('SELECT v FROM kv WHERE k = ?').get(`edge_seen:${venueId}`)?.v || 0);
  for (const c of db().prepare('SELECT * FROM cameras WHERE venue_id = ? AND active = 1').all(venueId)) {
    const off = !c.last_seen || now - c.last_seen > s.offlineMin * MIN;
    if (off && c.online) db().prepare('UPDATE cameras SET online = 0 WHERE id = ?').run(c.id);
    if (off && c.last_seen) raiseCam(venueId, 'camera_offline', { cameraId: c.id, title: `Камерата „${c.name}“ не се јавува`, detail: { lastSeen: c.last_seen }, dedupe: `off:${c.id}:${c.last_seen}` });
  }
  if (edgeSeen && now - edgeSeen > s.offlineMin * MIN) raiseCam(venueId, 'edge_offline', { title: 'Локалниот компјутер за камери не се јавува', detail: { lastSeen: edgeSeen }, dedupe: `edge:${edgeSeen}` });

  const presence = db().prepare('SELECT * FROM table_presence WHERE venue_id = ? AND updated_at > ?').all(venueId, now - 5 * MIN);
  for (const p of presence) {
    const sess = db().prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(p.table_id);
    const orders = sess ? db().prepare('SELECT COUNT(*) AS n FROM orders WHERE session_id = ?').get(sess.id).n : 0;
    // people sitting > N minutes with no order in the system
    if (p.people > 0 && p.since && now - p.since > s.occupiedNoOrderMin * MIN && (!sess || (!orders && now - sess.opened_at > s.occupiedNoOrderMin * MIN))) {
      raiseCam(venueId, 'occupied_no_order', { tableId: p.table_id, title: `Маса ${label(p.table_id)}: гости над ${s.occupiedNoOrderMin} мин без нарачка`, detail: { people: p.people, since: p.since, sessionOpen: !!sess }, dedupe: `occ:${p.table_id}:${p.since}` });
    }
    // table open in the system but nobody there for N minutes (left without paying? forgot to close?)
    const emptyFrom = p.empty_since && sess ? Math.max(p.empty_since, sess.opened_at) : null;
    if (sess && p.people === 0 && emptyFrom && now - emptyFrom > s.openEmptyMin * MIN) {
      raiseCam(venueId, 'open_but_empty', { tableId: p.table_id, title: `Маса ${label(p.table_id)} е отворена, но празна ${Math.round((now - emptyFrom) / MIN)} мин`, detail: { sessionId: sess.id, emptySince: emptyFrom }, dedupe: `empty:${sess.id}:${p.empty_since}` });
    }
  }
  // CEM: what the camera sees on the table vs what is on the bill (indicator for the manager only)
  for (const e of db().prepare(`SELECT e.* FROM table_estimates e WHERE e.venue_id = ? AND e.ts > ? AND e.session_id IS NOT NULL
      AND e.id = (SELECT MAX(id) FROM table_estimates WHERE table_id = e.table_id)`).all(venueId, now - 10 * MIN)) {
    const billed = billedCounts(e.session_id);
    const gap = Math.max(0, e.glasses - billed.drinks) + Math.max(0, e.plates - billed.food);
    if (gap >= s.estimateTolerance) raiseCam(venueId, 'table_estimate', { tableId: e.table_id, title: `Маса ${label(e.table_id)}: на масата има повеќе отколку на сметката (+${gap})`, detail: { ...billed, glasses: e.glasses, plates: e.plates, estimateId: e.id, experimental: true }, dedupe: `est:${e.session_id}:${gap}` });
  }
  dispenseCheck(venueId, now);
}

function billedCounts(sessionId) {
  const rows = db().prepare(`SELECT l.qty, s.code FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN stations s ON s.id = l.station_id
    WHERE o.session_id = ? AND l.status != 'void'`).all(sessionId);
  return { drinks: rows.filter((r) => r.code === 'bar').reduce((a, r) => a + r.qty, 0), food: rows.filter((r) => r.code !== 'bar').reduce((a, r) => a + r.qty, 0) };
}

/** Ordered quantities per drink type in [from, to) — the "cash register" side of KRA-01/02. */
function orderedByType(venueId, from, to) {
  const types = drinkTypes(venueId);
  const lines = db().prepare(`SELECT l.item_id, l.qty FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.venue_id = ? AND o.created_at >= ? AND o.created_at < ? AND l.status != 'void'`).all(venueId, from, to);
  const out = Object.fromEntries(Object.keys(DRINK_TYPES).map((t) => [t, 0]));
  for (const l of lines) for (const [t, ids] of Object.entries(types)) if (ids.includes(l.item_id)) out[t] += l.qty;
  return out;
}
function seenByType(venueId, from, to) {
  const out = Object.fromEntries(Object.keys(DRINK_TYPES).map((t) => [t, 0]));
  for (const r of db().prepare('SELECT type, COUNT(*) AS n FROM dispense_events WHERE venue_id = ? AND ts >= ? AND ts < ? GROUP BY type').all(venueId, from, to)) out[r.type] = r.n;
  return out;
}
/** KRA-01: compare each finished window; orders may be keyed in a few minutes before/after the pour. */
function dispenseCheck(venueId, now) {
  const s = settings(venueId);
  const W = s.dispenseWindowMin * MIN;
  const end = Math.floor((now - 5 * MIN) / W) * W;    // last fully closed window (with 5 min grace)
  const start = end - W;
  const seen = seenByType(venueId, start, end);
  if (!Object.values(seen).some(Boolean)) return;
  const ordered = orderedByType(venueId, start - 5 * MIN, end + 5 * MIN);
  const mapped = drinkTypes(venueId);
  for (const t of Object.keys(DRINK_TYPES)) {
    if (!mapped[t].length) continue; // type not linked to menu items: nothing to compare against
    const diff = seen[t] - ordered[t];
    if (diff > s.dispenseTolerance) {
      raiseCam(venueId, 'dispense_mismatch', { title: `Шанк: ${DRINK_TYPES[t]} издадено ${seen[t]}, нарачано ${ordered[t]} (${local(start).time}–${local(end).time})`,
        detail: { type: t, seen: seen[t], ordered: ordered[t], from: start, to: end }, dedupe: `disp:${t}:${start}` });
    }
  }
}

// ---------- reports ----------
/** KRA-02, KRA-05, KRA-06, KRA-08: one shift/day overview for the manager. */
export function barReport(venueId, from, to) {
  const s = settings(venueId);
  const W = s.dispenseWindowMin * MIN;
  const linked = drinkTypes(venueId);
  const windows = [];
  for (let t = Math.floor(from / W) * W; t < to; t += W) {
    const seen = seenByType(venueId, t, t + W);
    if (!Object.values(seen).some(Boolean)) continue;
    const ordered = orderedByType(venueId, t - 5 * MIN, t + W + 5 * MIN);
    const diffs = Object.keys(DRINK_TYPES).filter((k) => linked[k].length && seen[k] - ordered[k] > s.dispenseTolerance).map((k) => ({ type: k, seen: seen[k], ordered: ordered[k] }));
    if (diffs.length) windows.push({ from: t, to: t + W, diffs });
  }
  const seen = seenByType(venueId, from, to), ordered = orderedByType(venueId, from, to);
  const mapped = drinkTypes(venueId);
  // second evidence from the warehouse: stock count differences on bar ingredients in the same period
  const variance = db().prepare(`SELECT i.name, SUM(m.qty) AS qty, SUM(m.qty * COALESCE(m.unit_cost, i.cost)) AS value FROM stock_moves m JOIN ingredients i ON i.id = m.ingredient_id
    JOIN stock_locations l ON l.id = m.location_id WHERE m.venue_id = ? AND m.kind = 'count' AND l.code = 'bar' AND m.ts >= ? AND m.ts < ? GROUP BY i.id HAVING SUM(m.qty) < 0`).all(venueId, from, to);
  const freeUnapproved = db().prepare(`SELECT w.*, u.name AS user_name FROM waste w LEFT JOIN users u ON u.id = w.user_id WHERE w.venue_id = ? AND w.reason = 'free' AND w.status IN ('pending','rejected') AND w.ts >= ? AND w.ts < ?`).all(venueId, from, to);
  const visitors = db().prepare('SELECT COALESCE(SUM(count),0) AS n FROM entrance_counts WHERE venue_id = ? AND hour >= ? AND hour < ?').get(venueId, Math.floor(from / 3600_000), Math.ceil(to / 3600_000)).n;
  const bills = db().prepare("SELECT COUNT(*) AS n, COALESCE(SUM(guests),0) AS guests FROM table_sessions WHERE venue_id = ? AND opened_at >= ? AND opened_at < ? AND channel = 'dine'").get(venueId, from, to);
  return {
    byType: Object.keys(DRINK_TYPES).map((t) => ({ type: t, name: DRINK_TYPES[t], seen: seen[t], ordered: ordered[t], diff: seen[t] - ordered[t], linked: mapped[t].length > 0 })),
    windows, stockVariance: variance, freeUnapproved, entrance: { visitors, bills: bills.n, guestsEntered: bills.guests },
    note: 'Отстапувањата се знак за проверка, не доказ. Точноста на камерата се мери во пилот.',
  };
}
/** KRA-04 / KAM-06: accuracy from manager feedback and from hand-counted pilot samples. */
export function accuracy(venueId) {
  const fb = db().prepare("SELECT kind, SUM(status = 'true') AS ok, SUM(status = 'false') AS bad, COUNT(*) AS n FROM camera_alerts WHERE venue_id = ? GROUP BY kind").all(venueId)
    .map((r) => ({ ...r, precision: r.ok + r.bad ? Math.round(r.ok / (r.ok + r.bad) * 100) : null }));
  const samples = db().prepare('SELECT * FROM pilot_samples WHERE venue_id = ? ORDER BY id DESC').all(venueId);
  const byType = {};
  for (const x of samples) {
    const b = (byType[x.type] ||= { type: x.type, actual: 0, detected: 0, samples: 0, absErr: 0 });
    b.actual += x.actual; b.detected += x.detected; b.samples += 1; b.absErr += Math.abs(x.detected - x.actual);
  }
  return { feedback: fb, samples: samples.slice(0, 50), byType: Object.values(byType).map((b) => ({ ...b, accuracy: b.actual ? Math.max(0, Math.round((1 - b.absErr / b.actual) * 100)) : null })) };
}
export function addPilotSample(user, { cameraId, from, to, type, actual }) {
  if (!DRINK_TYPES[type]) throw new HttpError(400, 'bad_type');
  const f = Number(from), t = Number(to);
  if (!(t > f) || t - f > 4 * 3600_000) throw new HttpError(400, 'bad_time');
  const detected = db().prepare('SELECT COUNT(*) AS n FROM dispense_events WHERE venue_id = ? AND type = ? AND ts >= ? AND ts < ? AND (? IS NULL OR camera_id = ?)').get(user.venue_id, type, f, t, cameraId ?? null, cameraId ?? null).n;
  db().prepare('INSERT INTO pilot_samples (venue_id, camera_id, from_ts, to_ts, type, actual, detected, user_id, ts) VALUES (?,?,?,?,?,?,?,?,?)').run(user.venue_id, cameraId ?? null, f, t, type, Math.max(0, Math.round(Number(actual))), detected, user.id, Date.now());
  return { detected };
}

export function alertList(venueId, { status }) {
  const rows = db().prepare(`SELECT a.*, t.label AS table_label, c.name AS camera_name, u.name AS reviewer FROM camera_alerts a LEFT JOIN tables t ON t.id = a.table_id
    LEFT JOIN cameras c ON c.id = a.camera_id LEFT JOIN users u ON u.id = a.reviewed_by WHERE a.venue_id = ? ${status ? 'AND a.status = ?' : ''} ORDER BY a.id DESC LIMIT 100`).all(...[venueId, ...(status ? [status] : [])]);
  const clips = db().prepare('SELECT id, alert_id, camera_id, start_ts, duration_s FROM clips WHERE venue_id = ? AND expires_at > ?').all(venueId, Date.now());
  return rows.map((a) => {
    const d = J(a.detail, {});
    // clips attached to the alarm, or recorded by the bar camera inside a mismatch window
    const att = clips.filter((c) => c.alert_id === a.id || (a.kind === 'dispense_mismatch' && c.start_ts >= d.from && c.start_ts < d.to));
    return { ...a, detail: d, clips: att.map((c) => ({ id: c.id, start: c.start_ts, duration: c.duration_s })) };
  });
}
/** Alarms that still have no clip: the edge agent asks, cuts it from its own recording and uploads only that. */
export function clipRequests(venueId) {
  return db().prepare(`SELECT a.id, a.detail FROM camera_alerts a WHERE a.venue_id = ? AND a.kind = 'dispense_mismatch' AND a.status = 'open' AND a.ts > ?
      AND NOT EXISTS (SELECT 1 FROM clips c WHERE c.alert_id = a.id)`).all(venueId, Date.now() - 45 * MIN)
    .flatMap((a) => {
      const d = J(a.detail, {});
      return db().prepare('SELECT DISTINCT camera_id FROM dispense_events WHERE venue_id = ? AND type = ? AND ts >= ? AND ts < ?').all(venueId, d.type, d.from, d.to)
        .map((c) => ({ alertId: a.id, cameraId: c.camera_id, from: d.from, to: d.to }));
    });
}

export function reviewAlert(user, id, status, note) {
  if (!['true', 'false', 'dismissed'].includes(status)) throw new HttpError(400, 'bad_status');
  const r = db().prepare('UPDATE camera_alerts SET status = ?, reviewed_by = ?, reviewed_at = ?, note = ? WHERE id = ? AND venue_id = ?').run(status, user.id, Date.now(), note ? String(note).slice(0, 200) : null, Number(id), user.venue_id);
  if (!r.changes) throw new HttpError(404, 'not_found');
  audit(user.venue_id, user.id, 'camera_alert.review', 'camera_alert', Number(id), { status });
}

/** Floor-plan overlay (KAM-05): camera status next to the system status. */
export function floorOverlay(venueId) {
  const s = settings(venueId);
  if (!s.enabled) return new Map();
  return new Map(db().prepare('SELECT * FROM table_presence WHERE venue_id = ? AND updated_at > ?').all(venueId, Date.now() - 5 * MIN)
    .map((p) => [p.table_id, { people: p.people, since: p.since }]));
}

/** Retention (KAT-05): delete expired clips and old numbers. */
export async function housekeeping(venueId, dir) {
  for (const c of db().prepare('SELECT * FROM clips WHERE venue_id = ? AND expires_at <= ?').all(venueId, Date.now())) {
    await unlink(join(dir, c.file)).catch(() => {});
    db().prepare('DELETE FROM clips WHERE id = ?').run(c.id);
  }
  const old = Date.now() - 180 * 86400_000;
  db().prepare('DELETE FROM dispense_events WHERE venue_id = ? AND ts < ?').run(venueId, old);
  db().prepare('DELETE FROM table_estimates WHERE venue_id = ? AND ts < ?').run(venueId, old);
  db().prepare('DELETE FROM occupancy WHERE venue_id = ? AND start_ts < ?').run(venueId, old);
}
export const dayRange = () => ({ from: dayStart(), to: Date.now() });
export { at };
