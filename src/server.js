import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { openDb, getDb, audit, J, tx, getSettings } from './db.js';
import * as auth from './auth.js';
import * as core from './core.js';
import { HttpError } from './core.js';
import { ensureVenue, ALLERGENS, DIETS } from './seed.js';
import { homePage, privacyPage, pickLang, venueRow } from './site.js';
import { sendToPrinter, escpos } from './printer.js';
import * as inv from './inventory.js';
import * as payments from './payments.js';
import * as reservations from './reservations.js';
import * as staffMod from './staff.js';
import * as reports from './reports.js';
import { makePricer } from './pricing.js';
import { register as registerPhase2 } from './routes2.js';
import { register as registerPhase3 } from './routes3.js';
import * as cameras from './cameras.js';
import { register as registerExtras } from './routes4.js';
import * as extras from './extras.js';
import { ensureDemoPhase2 } from './seed.js';
import { fiscalMode } from './fiscal.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const config = {
  port: Number(env.PORT || 3600),
  dbPath: env.DB_PATH || join(ROOT, 'data', env.DEMO ? 'demo.db' : 'sala.db'),
  uploads: env.UPLOAD_DIR || join(ROOT, 'data', 'uploads'),
  privateDir: env.PRIVATE_DIR || join(ROOT, 'data', 'private'), // invoices + camera clips: never served publicly
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
  demo: !!env.DEMO,
  require2fa: env.REQUIRE_2FA === '1',
};
const secure = config.publicUrl.startsWith('https://');

openDb(config.dbPath);
if (!config.demo && !getDb().prepare('SELECT 1 FROM venues').get() && !/^\d{6,8}$/.test(env.OWNER_PIN || '')) {
  console.error('First start: set OWNER_PIN (6-8 digits) and OWNER_PHONE.');
  process.exit(1);
}
if (ensureVenue({ demo: config.demo, ownerPhone: env.OWNER_PHONE || '070000001', ownerPin: env.OWNER_PIN || '1111', venueName: env.VENUE_NAME })) {
  console.log(config.demo ? 'Demo venue created (see README for logins).' : 'Venue created. Log in with OWNER_PHONE / OWNER_PIN and change the PIN.');
}
await mkdir(config.uploads, { recursive: true });
for (const v of getDb().prepare('SELECT id FROM venues').all()) { inv.ensureLocations(v.id); staffMod.ensureTemplates(v.id); }
if (config.demo && ensureDemoPhase2()) console.log('Demo warehouse, recipes and staff data generated.');
// stock follows sales (MAG-03); a void before preparation puts goods back
core.hooks.orderPlacedTx.push((venueId, orderId) => inv.deductOrder(venueId, orderId));
core.hooks.beforeVoid.push((venueId, line) => inv.returnLine(venueId, line));
const floorOf = (venueId, user) => {
  const floor = reservations.decorateFloor(venueId, core.floorState(venueId));
  if (!['owner', 'manager'].includes(user?.role)) return floor;
  const cam = cameras.floorOverlay(venueId); // KAM-05: camera status next to system status (managers only)
  for (const t of floor) if (cam.has(t.id)) t.camera = cam.get(t.id);
  return floor;
};
// background jobs: reminders, data retention, owner alarms
setInterval(() => {
  for (const v of getDb().prepare('SELECT id FROM venues').all()) {
    try { reservations.housekeeping(v.id); reports.watchdog(v.id); extras.housekeeping(v.id); } catch (e) { console.error('job', e); }
  }
}, 60_000).unref();
setInterval(() => { for (const v of getDb().prepare('SELECT id FROM venues').all()) staffMod.housekeeping(v.id); }, 6 * 3600_000).unref();

// ---------- helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8',
};
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
function setCookie(res, name, value, maxAge) {
  res.setHeader('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function html(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' });
  res.end(body);
}
async function readBody(req, limit = 4 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'too_large'); chunks.push(c); }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'bad_json'); }
}
async function serveFile(res, path, cache = 'no-cache', req = null) {
  try {
    const st = await stat(path);
    if (!st.isFile()) return false;
    const type = MIME[extname(path)] || 'application/octet-stream';
    // byte ranges so <video> can seek
    const m = req && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (start >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return true; }
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': cache });
      createReadStream(path, { start, end }).pipe(res);
      return true;
    }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, 'Accept-Ranges': 'bytes', 'Content-Length': st.size });
    if (st.size > 2 * 1024 * 1024) createReadStream(path).pipe(res); else res.end(await readFile(path));
    return true;
  } catch { return false; }
}
const int = (v) => { const n = Number(v); if (!Number.isInteger(n)) throw new HttpError(400, 'bad_id'); return n; };
const need = (user, perm) => { if (!auth.can(user, perm)) throw new HttpError(403, 'forbidden'); };
const L3 = (o) => {
  const out = {};
  for (const l of ['mk', 'sq', 'en']) { const v = String(o?.[l] ?? '').trim().slice(0, 400); if (v) out[l] = v; }
  return out;
};
const baseUrl = (req) => config.publicUrl || `http://${req.headers.host}`;

function tableFor(user, id) {
  const t = getDb().prepare('SELECT * FROM tables WHERE id = ? AND venue_id = ? AND active = 1').get(int(id), user.venue_id);
  if (!t) throw new HttpError(404, 'table_not_found');
  return t;
}
function sessionFor(user, id) {
  const s = getDb().prepare('SELECT * FROM table_sessions WHERE id = ? AND venue_id = ?').get(int(id), user.venue_id);
  if (!s) throw new HttpError(404, 'session_not_found');
  return s;
}
/** Waiters only act on their own tables (or unassigned ones); managers/owners on any. */
function ownsSession(user, s) {
  if (user.role === 'waiter' && s.waiter_id && s.waiter_id !== user.id) throw new HttpError(403, 'not_your_table');
}
async function findApprover(venueId, pin, userId) {
  if (!auth.validPin(pin)) return null;
  // a 4-digit manager PIN must not be guessable by whoever can ask for approval
  const key = `approve:${userId}`;
  const wait = auth.loginLocked(key);
  if (wait) throw new HttpError(429, 'locked', { seconds: wait });
  const rows = getDb().prepare("SELECT * FROM users WHERE venue_id = ? AND active = 1 AND role IN ('owner','manager')").all(venueId);
  const found = rows.find((u) => auth.verifyPin(pin, u.pin_hash)) || null;
  if (found) auth.loginOk(key); else auth.loginFailed(key);
  return found;
}
function userOut(u) { return { id: u.id, name: u.name, phone: u.phone, role: u.role, active: !!u.active, has2fa: !!u.totp_secret }; }

// ---------- routes ----------
const routes = [];
const route = (method, path, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, ...opts });
};

// --- guest (no login): QR menu ---
function guestCtx(token) {
  const table = auth.readTableToken(token);
  if (!table) throw new HttpError(404, 'bad_qr');
  return { table, session: core.openSession(table) };
}
route('GET', '/api/t/:token', ({ params }) => {
  const { table, session } = guestCtx(params.token);
  const v = venueRow(table.venue_id);
  return {
    venue: { name: v.name, phone: v.info.phone }, table: { label: table.label },
    open: !!session, session: session ? core.sessionDetail(session.id, { forGuest: true }) : null,
    menu: core.menu(table.venue_id), allergens: ALLERGENS, diets: DIETS, onlinePay: payments.onlineEnabled(), feedbackStyle: getSettings(table.venue_id).feedbackStyle,
    prices: (() => { const p = makePricer(table.venue_id, { zone: table.zone }); return Object.fromEntries(getDb().prepare('SELECT id, price, category_id FROM items WHERE venue_id = ? AND active = 1').all(table.venue_id).map((i) => [i.id, p(i)])); })(),
  };
}, { public: true });
route('POST', '/api/t/:token/order', async ({ params, body }) => {
  const { table, session } = guestCtx(params.token);
  // QRM-06: a photo of the QR is useless from home; a waiter must open the table first.
  if (!session) throw new HttpError(423, 'table_closed');
  return core.placeOrder({ venueId: table.venue_id, table, session, source: 'guest', user: null, uuid: body.uuid, lines: body.lines, note: body.note });
}, { public: true });
route('POST', '/api/t/:token/call', ({ params, body }) => {
  const { table, session } = guestCtx(params.token);
  const type = body.type === 'bill' ? 'bill' : 'waiter';
  if (!session) {
    // a closed table may still call a waiter (that's how it gets opened), but not ask for a bill
    if (type === 'bill') throw new HttpError(423, 'table_closed');
    core.emit(table.venue_id, 'call', { type, tableId: table.id, table: table.label, sessionId: null, waiterId: null });
    return { ok: true };
  }
  core.guestRequest(table, session, type);
  return { ok: true };
}, { public: true });
route('GET', '/api/t/:token/events', ({ req, res, params }) => {
  const { table, session } = guestCtx(params.token);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  core.addClient({ res, venueId: table.venue_id, kind: 'guest', tableId: table.id, sessionId: session?.id ?? null });
  return core.STREAM;
}, { public: true });

// --- auth ---
route('POST', '/api/login', async ({ req, res, body }) => {
  const phone = String(body.phone || '').replace(/[^\d+]/g, '');
  const key = `${phone}`;
  const ipKey = `ip:${auth.clientIp(req)}`; // one address trying many phones
  const wait = auth.loginLocked(key) || auth.loginLocked(ipKey);
  if (wait) throw new HttpError(429, 'locked', { seconds: wait });
  const u = getDb().prepare('SELECT * FROM users WHERE phone = ? AND active = 1').get(phone);
  if (!u || !auth.validPin(body.pin) || !auth.verifyPin(body.pin, u.pin_hash)) { auth.loginFailed(key); auth.loginFailed(ipKey, 30); throw new HttpError(401, 'bad_login'); }
  if (u.totp_secret) {
    if (!body.code) return { need2fa: true };
    if (!auth.verifyTotp(u.totp_secret, body.code)) { auth.loginFailed(key); throw new HttpError(401, 'bad_code'); }
  }
  auth.loginOk(key);
  const s = auth.createSession(u.id);
  setCookie(res, 'sala', s.token, s.maxAge);
  audit(u.venue_id, u.id, 'login', 'user', u.id, { ua: String(req.headers['user-agent'] || '').slice(0, 120) });
  return { ok: true };
}, { public: true });
route('POST', '/api/logout', ({ req, res }) => {
  auth.destroySession(cookies(req).sala);
  setCookie(res, 'sala', '', 0);
  return { ok: true };
}, { public: true });
route('GET', '/api/me', ({ user }) => ({
  ...user, perms: auth.permsOf(user),
  must2fa: auth.TWO_FACTOR_ROLES.includes(user.role) && !user.has2fa, require2fa: config.require2fa,
}), { allowWithout2fa: true });
route('POST', '/api/me/totp/setup', ({ user }) => {
  const secret = auth.newTotpSecret();
  pendingTotp.set(user.id, secret);
  const v = venueRow(user.venue_id);
  return { secret, uri: `otpauth://totp/${encodeURIComponent(v.name)}:${encodeURIComponent(user.phone)}?secret=${secret}&issuer=${encodeURIComponent('Sala')}` };
}, { allowWithout2fa: true });
const pendingTotp = new Map();
route('POST', '/api/me/totp/enable', ({ user, body }) => {
  const secret = pendingTotp.get(user.id);
  if (!secret || !auth.verifyTotp(secret, body.code)) throw new HttpError(400, 'bad_code');
  getDb().prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(secret, user.id);
  pendingTotp.delete(user.id);
  audit(user.venue_id, user.id, 'user.2fa_enabled', 'user', user.id);
  return { ok: true };
}, { allowWithout2fa: true });
route('POST', '/api/me/pin', ({ req, user, body }) => {
  const u = getDb().prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  if (!auth.verifyPin(body.oldPin, u.pin_hash)) throw new HttpError(401, 'bad_login');
  if (!auth.validPin(body.newPin)) throw new HttpError(400, 'bad_pin');
  getDb().prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(auth.hashPin(body.newPin), user.id);
  auth.destroyOtherSessions(user.id, cookies(req).sala);
  audit(user.venue_id, user.id, 'user.pin_changed', 'user', user.id);
  return { ok: true };
}, { allowWithout2fa: true });

// --- staff bootstrap + realtime ---
route('GET', '/api/bootstrap', ({ user }) => {
  const db = getDb();
  const v = venueRow(user.venue_id);
  return {
    venue: { id: v.id, name: v.name, info: v.info },
    stations: db.prepare('SELECT id, code, name, printer_host, printer_port, late_minutes FROM stations WHERE venue_id = ? ORDER BY id').all(user.venue_id),
    floor: floorOf(user.venue_id, user), fiscalMode: fiscalMode(),
    menu: core.menu(user.venue_id, { all: auth.can(user, 'menu') }),
    staff: db.prepare("SELECT id, name, role FROM users WHERE venue_id = ? AND active = 1 ORDER BY name").all(user.venue_id),
    allergens: ALLERGENS, diets: DIETS,
  };
});
route('GET', '/api/floor', ({ user }) => floorOf(user.venue_id, user));
route('GET', '/api/events', ({ res, user }) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  core.addClient({ res, venueId: user.venue_id, kind: 'staff', userId: user.id, role: user.role });
  return core.STREAM;
});

// --- tables / floor plan ---
route('POST', '/api/tables', ({ user, body }) => {
  need(user, 'floor.edit');
  const r = getDb().prepare('INSERT INTO tables (venue_id, label, seats, zone, x, y, w, h, shape, qr_nonce) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(user.venue_id, String(body.label || '?').slice(0, 12), Math.max(1, Math.min(40, Number(body.seats) || 4)), String(body.zone || 'Сала').slice(0, 30),
      Number(body.x) || 30, Number(body.y) || 30, 90, 90, body.shape === 'round' ? 'round' : 'rect', randomBytes(6).toString('base64url'));
  audit(user.venue_id, user.id, 'table.create', 'table', Number(r.lastInsertRowid), { label: body.label });
  core.emit(user.venue_id, 'floor', {});
  return { id: Number(r.lastInsertRowid) };
});
route('PUT', '/api/tables/:id', ({ user, params, body }) => {
  need(user, 'floor.edit');
  const t = tableFor(user, params.id);
  getDb().prepare('UPDATE tables SET label = ?, seats = ?, zone = ?, shape = ? WHERE id = ?')
    .run(String(body.label ?? t.label).slice(0, 12), Math.max(1, Math.min(40, Number(body.seats ?? t.seats))), String(body.zone ?? t.zone).slice(0, 30), body.shape === 'round' ? 'round' : body.shape === 'rect' ? 'rect' : t.shape, t.id);
  audit(user.venue_id, user.id, 'table.update', 'table', t.id, body);
  core.emit(user.venue_id, 'floor', {});
  return { ok: true };
});
route('DELETE', '/api/tables/:id', ({ user, params }) => {
  need(user, 'floor.edit');
  const t = tableFor(user, params.id);
  if (core.openSession(t)) throw new HttpError(409, 'table_in_use');
  getDb().prepare('UPDATE tables SET active = 0 WHERE id = ?').run(t.id);
  audit(user.venue_id, user.id, 'table.delete', 'table', t.id, { label: t.label });
  core.emit(user.venue_id, 'floor', {});
  return { ok: true };
});
route('POST', '/api/tables/layout', ({ user, body }) => {
  need(user, 'floor.edit');
  const up = getDb().prepare('UPDATE tables SET x = ?, y = ?, w = ?, h = ? WHERE id = ? AND venue_id = ?');
  const clamp = (v, a, b) => Math.max(a, Math.min(b, Number(v) || 0));
  tx(() => { for (const t of body.tables || []) up.run(clamp(t.x, 0, 3000), clamp(t.y, 0, 3000), clamp(t.w, 40, 400), clamp(t.h, 40, 400), int(t.id), user.venue_id); });
  core.emit(user.venue_id, 'floor', {});
  return { ok: true };
});
route('POST', '/api/tables/:id/open', ({ user, params, body }) => {
  need(user, 'order');
  const t = tableFor(user, params.id);
  const s = core.openTable(user, t, Math.max(0, Math.min(60, Number(body.guests) || 0)) || null);
  core.emit(user.venue_id, 'session', { sessionId: s.id, tableId: t.id, opened: true });
  core.emit(user.venue_id, 'opened', { sessionId: s.id }, (c) => c.kind === 'guest' && c.tableId === t.id);
  return { sessionId: s.id };
});
route('POST', '/api/tables/:id/qr-reset', ({ user, params }) => {
  need(user, 'qr');
  const t = tableFor(user, params.id);
  getDb().prepare('UPDATE tables SET qr_nonce = ? WHERE id = ?').run(randomBytes(6).toString('base64url'), t.id);
  audit(user.venue_id, user.id, 'table.qr_reset', 'table', t.id, { label: t.label });
  return { ok: true };
});
route('GET', '/api/qr', ({ user, req }) => {
  need(user, 'qr');
  return getDb().prepare("SELECT * FROM tables WHERE venue_id = ? AND active = 1 AND kind = 'dine' ORDER BY zone, id").all(user.venue_id)
    .map((t) => ({ id: t.id, label: t.label, zone: t.zone, url: `${baseUrl(req)}/t/${auth.tableToken(t)}` }));
});

// --- table sessions ---
route('GET', '/api/sessions/:id', ({ user, params }) => { sessionFor(user, params.id); return core.sessionDetail(int(params.id)); });
route('POST', '/api/sessions/:id/ack', ({ user, params, body }) => {
  const s = sessionFor(user, params.id);
  const col = body.what === 'bill' ? 'bill_requested' : 'waiter_called';
  getDb().prepare(`UPDATE table_sessions SET ${col} = NULL WHERE id = ?`).run(s.id);
  core.emit(user.venue_id, 'session', { sessionId: s.id, ack: body.what, by: user.name });
  return { ok: true };
});
route('POST', '/api/sessions/:id/close', async ({ user, params, body }) => {
  need(user, 'close');
  const s = sessionFor(user, params.id);
  ownsSession(user, s);
  // pay whatever is left in one go (split bills use /pay); a zero bill just closes
  if (body.payment === 'none') return payments.closeEmpty(user, s.id);
  if (!['cash', 'card'].includes(body.payment)) throw new HttpError(400, 'payment_required');
  const b = payments.bill(s.id);
  if (b.remaining === 0 && !b.fiscalPending.length) return payments.closeEmpty(user, s.id);
  const r = await payments.pay(user, s.id, { method: body.payment, tip: body.tip, fiscalConfirmed: !!body.fiscalConfirmed });
  return { ...r, total: b.total };
});
route('POST', '/api/sessions/:id/move', ({ user, params, body }) => {
  need(user, 'order');
  const s = sessionFor(user, params.id); ownsSession(user, s);
  core.moveSession(user, s.id, int(body.tableId));
  return { ok: true };
});
route('POST', '/api/sessions/:id/merge', ({ user, params, body }) => {
  need(user, 'order');
  const s = sessionFor(user, params.id); ownsSession(user, s);
  core.mergeSessions(user, s.id, int(body.intoSessionId));
  return { ok: true };
});
route('POST', '/api/sessions/:id/transfer', ({ user, params, body }) => {
  need(user, 'order');
  const s = sessionFor(user, params.id); ownsSession(user, s);
  core.transferSession(user, s.id, int(body.waiterId));
  return { ok: true };
});

// --- orders ---
route('POST', '/api/orders', ({ user, body }) => {
  need(user, 'order');
  const t = tableFor(user, body.tableId);
  let s = core.openSession(t);
  if (s) ownsSession(user, s);
  else s = core.openTable(user, t, null); // waiter ordering on a free table opens it
  return core.placeOrder({ venueId: user.venue_id, table: t, session: s, source: 'waiter', user, uuid: body.uuid, lines: body.lines, note: body.note });
});
route('POST', '/api/lines/status', ({ user, body }) => {
  if (!auth.can(user, 'kds') && !auth.can(user, 'order')) throw new HttpError(403, 'forbidden');
  const status = String(body.status);
  if (!['accepted', 'preparing', 'ready', 'served'].includes(status)) throw new HttpError(400, 'bad_status');
  // waiters only mark served; stations move items through preparation
  if (!auth.can(user, 'kds') && status !== 'served') throw new HttpError(403, 'forbidden');
  return { changed: core.setLineStatus(user, (body.lineIds || []).map(int), status) };
});
route('POST', '/api/lines/:id/void', async ({ user, params, body }) => {
  if (!auth.can(user, 'void') && !auth.can(user, 'void.request')) throw new HttpError(403, 'forbidden');
  const reason = String(body.reason || '').trim().slice(0, 200);
  if (reason.length < 3) throw new HttpError(400, 'reason_required');
  const line = getDb().prepare('SELECT l.*, o.created_at, o.waiter_id, o.session_id FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.id = ? AND o.venue_id = ?').get(int(params.id), user.venue_id);
  if (!line) throw new HttpError(404, 'line_not_found');
  let approver = null;
  if (!auth.can(user, 'void')) {
    // ROL-03: a waiter can fix their own typo within 2 minutes, before preparation starts. Anything else needs a manager PIN.
    const quickFix = line.status === 'new' && line.waiter_id === user.id && Date.now() - line.created_at < 120_000;
    if (!quickFix) {
      approver = await findApprover(user.venue_id, body.approverPin, user.id);
      if (!approver) throw new HttpError(403, 'approval_required');
    }
  }
  core.voidLine(user, line.id, reason, approver);
  return { ok: true };
});

// --- printing ---
route('GET', '/api/print/failed', ({ user }) => getDb().prepare(`SELECT p.id, p.order_id, p.error, p.attempts, s.name AS station, t.label AS table_label, o.number
  FROM print_jobs p JOIN stations s ON s.id = p.station_id JOIN orders o ON o.id = p.order_id JOIN table_sessions ts ON ts.id = o.session_id JOIN tables t ON t.id = ts.table_id
  WHERE p.venue_id = ? AND p.status = 'failed' ORDER BY p.id DESC LIMIT 50`).all(user.venue_id));
route('POST', '/api/print/:id/retry', async ({ user, params }) => {
  const job = getDb().prepare('SELECT * FROM print_jobs WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
  if (!job) throw new HttpError(404, 'job_not_found');
  await core.processPrintJobs(user.venue_id, job.order_id, { onlyJobId: job.id, reprint: job.status === 'printed' });
  const after = getDb().prepare('SELECT status, error FROM print_jobs WHERE id = ?').get(job.id);
  audit(user.venue_id, user.id, 'print.retry', 'print_job', job.id, after);
  return after;
});
route('POST', '/api/print/:id/browser', ({ user, params }) => {
  // KDS-05 / KEL-04 fallback: slip text printed from the browser; marks the job handled.
  const job = getDb().prepare('SELECT * FROM print_jobs WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
  if (!job) throw new HttpError(404, 'job_not_found');
  const { text } = core.slipForJob(job, job.status === 'printed');
  getDb().prepare("UPDATE print_jobs SET status = 'printed', printed_at = ?, error = 'browser' WHERE id = ?").run(Date.now(), job.id);
  audit(user.venue_id, user.id, 'print.browser', 'print_job', job.id);
  core.emit(user.venue_id, 'print', { jobId: job.id, orderId: job.order_id, ok: true });
  return { text };
});
route('GET', '/api/orders/:id/slips', ({ user, params }) => {
  const jobs = getDb().prepare('SELECT * FROM print_jobs WHERE order_id = ? AND venue_id = ?').all(int(params.id), user.venue_id);
  return jobs.map((j) => ({ jobId: j.id, stationId: j.station_id, status: j.status, text: core.slipForJob(j, true).text }));
});

// --- KDS ---
route('GET', '/api/kds', ({ user, url }) => {
  need(user, 'kds');
  const stationId = Number(url.searchParams.get('station')) || 0;
  const items = getDb().prepare('SELECT id, prep_minutes FROM items WHERE venue_id = ?').all(user.venue_id);
  const prep = new Map(items.map((i) => [i.id, i.prep_minutes]));
  const tickets = core.kdsTickets(user.venue_id, stationId);
  for (const t of tickets) for (const l of t.lines) l.prepMinutes = prep.get(l.itemId) ?? null;
  return tickets;
});

// --- menu editor (SAL-04, JAZ-01..04) ---
route('POST', '/api/categories', ({ user, body }) => {
  need(user, 'menu');
  const name = L3(body.name);
  if (!name.mk) throw new HttpError(400, 'name_required');
  const r = getDb().prepare('INSERT INTO categories (venue_id, name, sort) VALUES (?,?,?)').run(user.venue_id, JSON.stringify(name), Number(body.sort) || 99);
  audit(user.venue_id, user.id, 'category.create', 'category', Number(r.lastInsertRowid), name);
  core.emit(user.venue_id, 'menu', {});
  return { id: Number(r.lastInsertRowid) };
});
route('PUT', '/api/categories/:id', ({ user, params, body }) => {
  need(user, 'menu');
  const c = getDb().prepare('SELECT * FROM categories WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
  if (!c) throw new HttpError(404, 'not_found');
  const name = body.name ? L3(body.name) : J(c.name);
  getDb().prepare('UPDATE categories SET name = ?, sort = ?, active = ? WHERE id = ?').run(JSON.stringify(name), Number(body.sort ?? c.sort), body.active === false ? 0 : 1, c.id);
  audit(user.venue_id, user.id, 'category.update', 'category', c.id, body);
  core.emit(user.venue_id, 'menu', {});
  return { ok: true };
});

function cleanItem(user, body, prev) {
  const db = getDb();
  const name = body.name ? L3(body.name) : J(prev?.name, {});
  if (!name.mk) throw new HttpError(400, 'name_required');
  const categoryId = int(body.categoryId ?? prev?.category_id);
  if (!db.prepare('SELECT 1 FROM categories WHERE id = ? AND venue_id = ?').get(categoryId, user.venue_id)) throw new HttpError(400, 'bad_category');
  const stationId = int(body.stationId ?? prev?.station_id);
  if (!db.prepare('SELECT 1 FROM stations WHERE id = ? AND venue_id = ?').get(stationId, user.venue_id)) throw new HttpError(400, 'bad_station');
  const price = Math.round(Number(body.price ?? prev?.price));
  if (!(price >= 0 && price < 1_000_000)) throw new HttpError(400, 'bad_price');
  const vat = Number(body.vat ?? prev?.vat ?? 10);
  if (![0, 5, 10, 18].includes(vat)) throw new HttpError(400, 'bad_vat');
  const allergens = (body.allergens ?? J(prev?.allergens, [])).filter((a) => ALLERGENS[a]);
  const diets = (body.diets ?? J(prev?.diets, [])).filter((d) => DIETS[d]);
  const modifiers = (body.modifiers ?? J(prev?.modifiers, [])).slice(0, 20).map((m, i) => ({
    id: String(m.id || `m${Date.now().toString(36)}${i}`).replace(/[^\w-]/g, '').slice(0, 24), name: L3(m.name), price: Math.max(0, Math.round(Number(m.price) || 0)),
  })).filter((m) => m.name.mk);
  return {
    category_id: categoryId, station_id: stationId, name: JSON.stringify(name), descr: JSON.stringify(body.descr ? L3(body.descr) : J(prev?.descr, {})),
    price, vat, allergens: JSON.stringify(allergens), diets: JSON.stringify(diets), modifiers: JSON.stringify(modifiers),
    image: body.image !== undefined ? (body.image ? String(body.image).slice(0, 200) : null) : prev?.image ?? null,
    available: body.available === undefined ? (prev ? prev.available : 1) : body.available ? 1 : 0,
    active: body.active === undefined ? (prev ? prev.active : 1) : body.active ? 1 : 0,
    prep_minutes: body.prepMinutes === undefined ? prev?.prep_minutes ?? null : Number(body.prepMinutes) || null,
    sort: Number(body.sort ?? prev?.sort ?? 0) || 0,
  };
}
route('POST', '/api/items', ({ user, body }) => {
  need(user, 'menu');
  const v = cleanItem(user, body, null);
  const r = getDb().prepare(`INSERT INTO items (venue_id, category_id, station_id, name, descr, price, vat, allergens, diets, modifiers, image, available, active, prep_minutes, sort, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(user.venue_id, v.category_id, v.station_id, v.name, v.descr, v.price, v.vat, v.allergens, v.diets, v.modifiers, v.image, v.available, v.active, v.prep_minutes, v.sort, Date.now());
  const id = Number(r.lastInsertRowid);
  getDb().prepare('INSERT INTO price_history (item_id, old_price, new_price, user_id, ts) VALUES (?,?,?,?,?)').run(id, null, v.price, user.id, Date.now());
  audit(user.venue_id, user.id, 'item.create', 'item', id, { name: J(v.name), price: v.price });
  core.emit(user.venue_id, 'menu', {});
  return { id };
});
route('PUT', '/api/items/:id', ({ user, params, body }) => {
  need(user, 'menu');
  const db = getDb();
  const prev = db.prepare('SELECT * FROM items WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
  if (!prev) throw new HttpError(404, 'not_found');
  const v = cleanItem(user, body, prev);
  if (v.price !== prev.price) need(user, 'menu.price');
  db.prepare(`UPDATE items SET category_id=?, station_id=?, name=?, descr=?, price=?, vat=?, allergens=?, diets=?, modifiers=?, image=?, available=?, active=?, prep_minutes=?, sort=?, updated_at=? WHERE id=?`)
    .run(v.category_id, v.station_id, v.name, v.descr, v.price, v.vat, v.allergens, v.diets, v.modifiers, v.image, v.available, v.active, v.prep_minutes, v.sort, Date.now(), prev.id);
  const changed = Object.keys(v).filter((k) => String(v[k]) !== String(prev[k]));
  if (v.price !== prev.price) db.prepare('INSERT INTO price_history (item_id, old_price, new_price, user_id, ts) VALUES (?,?,?,?,?)').run(prev.id, prev.price, v.price, user.id, Date.now());
  if (changed.length) audit(user.venue_id, user.id, v.price !== prev.price ? 'item.price' : 'item.update', 'item', prev.id,
    { name: J(prev.name).mk, changed, ...(v.price !== prev.price ? { oldPrice: prev.price, newPrice: v.price } : {}) });
  core.emit(user.venue_id, 'menu', {});
  return { ok: true };
});
route('POST', '/api/items/:id/available', ({ user, params, body }) => {
  need(user, 'menu.availability');
  const it = getDb().prepare('SELECT * FROM items WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
  if (!it) throw new HttpError(404, 'not_found');
  getDb().prepare('UPDATE items SET available = ?, updated_at = ? WHERE id = ?').run(body.available ? 1 : 0, Date.now(), it.id);
  audit(user.venue_id, user.id, body.available ? 'item.available' : 'item.sold_out', 'item', it.id, { name: J(it.name).mk });
  core.emit(user.venue_id, 'menu', { itemId: it.id, available: !!body.available });
  core.emit(user.venue_id, 'menu', {}, (c) => c.kind === 'guest');
  return { ok: true };
});
route('POST', '/api/items/bulk-price', ({ user, body }) => {
  need(user, 'menu.price');
  const ids = (body.ids || []).map(int);
  const pct = Number(body.percent) || 0, add = Math.round(Number(body.amount) || 0);
  if (!ids.length || (!pct && !add) || Math.abs(pct) > 90) throw new HttpError(400, 'bad_bulk');
  const round = Math.max(1, Number(body.roundTo) || 10);
  const db = getDb();
  const changes = tx(() => ids.map((id) => {
    const it = db.prepare('SELECT * FROM items WHERE id = ? AND venue_id = ?').get(id, user.venue_id);
    if (!it) return null;
    const np = Math.max(0, Math.round((it.price * (1 + pct / 100) + add) / round) * round);
    if (np === it.price) return null;
    db.prepare('UPDATE items SET price = ?, updated_at = ? WHERE id = ?').run(np, Date.now(), id);
    db.prepare('INSERT INTO price_history (item_id, old_price, new_price, user_id, ts) VALUES (?,?,?,?,?)').run(id, it.price, np, user.id, Date.now());
    return { id, name: J(it.name).mk, oldPrice: it.price, newPrice: np };
  }).filter(Boolean));
  audit(user.venue_id, user.id, 'item.bulk_price', 'item', null, { percent: pct, amount: add, roundTo: round, changes });
  core.emit(user.venue_id, 'menu', {});
  return { changes };
});
route('GET', '/api/items/:id/history', ({ user, params }) => {
  need(user, 'menu');
  return getDb().prepare(`SELECT h.*, u.name AS user_name FROM price_history h JOIN items i ON i.id = h.item_id LEFT JOIN users u ON u.id = h.user_id
    WHERE h.item_id = ? AND i.venue_id = ? ORDER BY h.ts DESC`).all(int(params.id), user.venue_id);
});
route('POST', '/api/upload', async ({ user, body }) => {
  if (!auth.can(user, 'menu') && !auth.can(user, 'waste.request')) throw new HttpError(403, 'forbidden');
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(String(body.dataUrl || ''));
  if (!m) throw new HttpError(400, 'bad_image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3 * 1024 * 1024) throw new HttpError(413, 'too_large');
  const name = `${randomBytes(9).toString('base64url')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  await writeFile(join(config.uploads, name), buf);
  return { url: `/uploads/${name}` };
});

// --- stations / printers ---
route('PUT', '/api/stations/:id', ({ user, params, body }) => {
  need(user, 'venue');
  const st = getDb().prepare('SELECT * FROM stations WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
  if (!st) throw new HttpError(404, 'not_found');
  const host = String(body.printerHost ?? st.printer_host ?? '').trim();
  if (host && !/^[\w.-]{1,100}$/.test(host)) throw new HttpError(400, 'bad_host');
  getDb().prepare('UPDATE stations SET name = ?, printer_host = ?, printer_port = ?, late_minutes = ? WHERE id = ?')
    .run(String(body.name ?? st.name).slice(0, 30), host || null, Number(body.printerPort) || 9100, Math.max(1, Number(body.lateMinutes) || st.late_minutes), st.id);
  audit(user.venue_id, user.id, 'station.update', 'station', st.id, body);
  return { ok: true };
});
route('POST', '/api/stations', ({ user, body }) => {
  need(user, 'venue');
  const code = String(body.code || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
  if (!code || !body.name) throw new HttpError(400, 'bad_station');
  const r = getDb().prepare('INSERT INTO stations (venue_id, code, name) VALUES (?,?,?)').run(user.venue_id, code, String(body.name).slice(0, 30));
  audit(user.venue_id, user.id, 'station.create', 'station', Number(r.lastInsertRowid), body);
  return { id: Number(r.lastInsertRowid) };
});
route('POST', '/api/stations/:id/test', async ({ user, params }) => {
  need(user, 'venue');
  const st = getDb().prepare('SELECT * FROM stations WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
  if (!st?.printer_host) throw new HttpError(400, 'no_printer');
  try { await sendToPrinter(st.printer_host, st.printer_port, escpos(`TEST - ${st.name}\nPrinter OK\n${new Date().toISOString()}`)); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e.message) }; }
});

// --- venue settings ---
route('PUT', '/api/venue', ({ user, body }) => {
  need(user, 'venue');
  const v = venueRow(user.venue_id);
  const info = { ...v.info };
  for (const k of ['address', 'phone', 'email', 'instagram']) if (body[k] !== undefined) info[k] = String(body[k]).slice(0, 200);
  for (const k of ['lat', 'lng']) if (body[k] !== undefined) info[k] = Number(body[k]) || null;
  if (body.about) info.about = L3(body.about);
  if (Array.isArray(body.hours)) info.hours = body.hours.slice(0, 10).map(([d, h]) => [String(d).slice(0, 30), String(h).slice(0, 30)]);
  getDb().prepare('UPDATE venues SET name = ?, info = ? WHERE id = ?').run(String(body.name || v.name).slice(0, 80), JSON.stringify(info), v.id);
  audit(user.venue_id, user.id, 'venue.update', 'venue', v.id, Object.keys(body));
  return { ok: true };
});

// --- users ---
route('GET', '/api/users', ({ user }) => {
  need(user, 'users');
  return getDb().prepare('SELECT * FROM users WHERE venue_id = ? ORDER BY active DESC, role, name').all(user.venue_id).map(userOut);
});
const MANAGEABLE = { owner: auth.ROLES, manager: ['waiter', 'bar', 'kitchen', 'storekeeper', 'worker'] };
route('POST', '/api/users', ({ user, body }) => {
  need(user, 'users');
  const role = String(body.role);
  if (!(MANAGEABLE[user.role] || []).includes(role)) throw new HttpError(403, 'role_not_allowed');
  const phone = String(body.phone || '').replace(/[^\d+]/g, '');
  if (phone.length < 6) throw new HttpError(400, 'bad_phone');
  if (!auth.validPin(body.pin)) throw new HttpError(400, 'bad_pin');
  if (getDb().prepare('SELECT 1 FROM users WHERE phone = ?').get(phone)) throw new HttpError(409, 'phone_taken');
  const r = getDb().prepare('INSERT INTO users (venue_id, name, phone, role, pin_hash, created_at) VALUES (?,?,?,?,?,?)')
    .run(user.venue_id, String(body.name || '').slice(0, 60) || phone, phone, role, auth.hashPin(body.pin), Date.now());
  audit(user.venue_id, user.id, 'user.create', 'user', Number(r.lastInsertRowid), { name: body.name, role });
  return { id: Number(r.lastInsertRowid) };
});
route('PUT', '/api/users/:id', ({ user, params, body }) => {
  need(user, 'users');
  const u = getDb().prepare('SELECT * FROM users WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
  if (!u) throw new HttpError(404, 'not_found');
  if (!(MANAGEABLE[user.role] || []).includes(u.role)) throw new HttpError(403, 'role_not_allowed');
  const role = body.role ?? u.role;
  if (!(MANAGEABLE[user.role] || []).includes(role)) throw new HttpError(403, 'role_not_allowed');
  if (u.id === user.id && (body.active === false || role !== u.role)) throw new HttpError(400, 'cannot_change_self');
  const changes = {};
  if (body.name !== undefined) changes.name = String(body.name).slice(0, 60);
  if (role !== u.role) changes.role = role;
  if (body.active !== undefined) changes.active = body.active ? 1 : 0;
  if (body.pin) { if (!auth.validPin(body.pin)) throw new HttpError(400, 'bad_pin'); changes.pin_hash = auth.hashPin(body.pin); }
  if (body.reset2fa) changes.totp_secret = null;
  const keys = Object.keys(changes);
  if (keys.length) getDb().prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => changes[k]), u.id);
  if (changes.active === 0 || changes.pin_hash || changes.role) auth.destroyUserSessions(u.id);
  audit(user.venue_id, user.id, 'user.update', 'user', u.id, { fields: keys.map((k) => (k === 'pin_hash' ? 'pin' : k)), role: changes.role });
  return { ok: true };
});

// --- audit (ROL-02) ---
route('GET', '/api/audit', ({ user, url }) => {
  need(user, 'audit');
  const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
  const action = url.searchParams.get('action');
  return getDb().prepare(`SELECT a.*, u.name AS user_name FROM audit a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.venue_id = ? AND a.id < ? ${action ? 'AND a.action LIKE ?' : ''} ORDER BY a.id DESC LIMIT 100`)
    .all(...[user.venue_id, before, ...(action ? [`${action}%`] : [])]).map((a) => ({ ...a, detail: J(a.detail) }));
});

// --- today summary (small preview of module 17; full reports in Phase 2) ---
route('GET', '/api/today', ({ user }) => {
  need(user, 'audit');
  const start = new Date(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Skopje' }) + 'T00:00:00').getTime();
  const db = getDb();
  const closed = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total, SUM(CASE WHEN payment='cash' THEN total ELSE 0 END) AS cash, SUM(CASE WHEN payment='card' THEN total ELSE 0 END) AS card FROM table_sessions WHERE venue_id = ? AND status = 'closed' AND closed_at >= ?").get(user.venue_id, start);
  const open = db.prepare(`SELECT COALESCE(SUM(l.qty*l.unit_price),0) AS total FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN table_sessions ts ON ts.id = o.session_id
    WHERE ts.venue_id = ? AND ts.status = 'open' AND l.status != 'void'`).get(user.venue_id);
  const voids = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(l.qty*l.unit_price),0) AS total FROM order_lines l JOIN orders o ON o.id = l.order_id
    WHERE o.venue_id = ? AND l.status = 'void' AND o.created_at >= ?`).get(user.venue_id, start);
  const top = db.prepare(`SELECT l.name, SUM(l.qty) AS qty, SUM(l.qty*l.unit_price) AS total FROM order_lines l JOIN orders o ON o.id = l.order_id
    WHERE o.venue_id = ? AND l.status != 'void' AND o.created_at >= ? GROUP BY l.item_id ORDER BY qty DESC LIMIT 5`).all(user.venue_id, start);
  return { closed, openTotal: open.total, voids, top, avg: closed.n ? Math.round(closed.total / closed.n) : 0 };
});

// ---------- server ----------
const PUBLIC = join(ROOT, 'public');
registerPhase2(route, { findApprover, guestCtx, baseUrl });
registerExtras(route, { guestCtx });
const phase3 = registerPhase3(route, { privateDir: config.privateDir });
setInterval(() => { for (const v of getDb().prepare('SELECT id FROM venues').all()) { try { phase3.tick(v.id); } catch (e) { console.error('camera tick', e); } } }, 30_000).unref();
setInterval(() => { for (const v of getDb().prepare('SELECT id FROM venues').all()) phase3.housekeeping(v.id).catch((e) => console.error(e)); }, 3600_000).unref();

function payPage(p, k) {
  const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!doctype html><html lang="mk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Плаќање</title>
<style>body{font:16px system-ui;margin:0;background:#f1f3f6;display:grid;place-items:center;min-height:100vh}.c{background:#fff;padding:24px;border-radius:16px;width:min(380px,92vw);box-shadow:0 10px 30px #0001}
.t{font-size:34px;font-weight:800;margin:10px 0}.b{width:100%;padding:14px;border:0;border-radius:10px;font-size:16px;font-weight:700;margin-top:10px;cursor:pointer}.ok{background:#1a7f4b;color:#fff}.no{background:#eee}
.tag{background:#fff4d6;color:#7a5200;padding:6px 10px;border-radius:8px;font-size:13px}</style></head><body><div class="c">
<div class="tag">ТЕСТ провајдер — не се внесуваат податоци од картичка</div><div style="margin-top:14px">${esc(p.venue_name)} · маса ${esc(p.table_label)}</div>
<div class="t">${p.amount + p.tip} ден.</div>${p.tip ? `<div>вкл. бакшиш ${p.tip} ден.</div>` : ''}
${p.status === 'pending' ? `<button class="b ok" id="ok">Плати (тест)</button><button class="b no" id="no">Откажи</button>` : `<p>Статус: <b>${esc(p.status)}</b></p>`}
<p id="m"></p></div><script>
for (const [id, ok] of [['ok', true], ['no', false]]) document.getElementById(id)?.addEventListener('click', async () => {
  const r = await fetch('/api/pay/${p.id}/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: ${JSON.stringify(k)}, ok }) }).then((r) => r.json());
  document.getElementById('m').textContent = r.status === 'paid' ? 'Платено ✓ Можете да се вратите на менито.' : 'Плаќањето е откажано.';
  document.querySelectorAll('.b').forEach((b) => b.remove());
  setTimeout(() => history.length > 1 ? history.back() : null, 1800);
});</script></body></html>`;
}

// Scripts only from us and the two CDNs we use; no framing, no plugins, no foreign form targets.
// 'unsafe-inline' stays because a few server pages carry small inline scripts.
function csp(path) {
  const lab = path === '/lab' || path === '/lab/';
  return ["default-src 'self'",
    `script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com${lab ? " https://cdn.jsdelivr.net 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", 'font-src https://fonts.gstatic.com',
    "img-src 'self' data: blob:", "media-src 'self' blob:", `connect-src 'self'${lab ? ' https://storage.googleapis.com https://tfhub.dev https://*.kaggle.com https://*.googleapis.com' : ''}`,
    'frame-src \'self\' https://www.openstreetmap.org', "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
  res.setHeader('Content-Security-Policy', csp(path));
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    if (path.startsWith('/api/')) {
      const r = routes.find((x) => x.method === req.method && x.re.test(path));
      if (!r) throw new HttpError(404, 'not_found');
      const m = r.re.exec(path);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let user = null;
      if (!r.public) {
        user = auth.sessionUser(cookies(req).sala);
        if (!user) throw new HttpError(401, 'login_required');
        if (config.require2fa && !r.allowWithout2fa && auth.TWO_FACTOR_ROLES.includes(user.role) && !user.has2fa) throw new HttpError(403, 'setup_2fa');
        // CSRF: state-changing staff calls must come from our own pages (JSON + same origin)
        if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new HttpError(403, 'bad_origin');
      }
      const body = req.method === 'GET' ? {} : await readBody(req, r.bodyLimit || (r.public ? 64 * 1024 : undefined));
      const out = await r.handler({ req, res, url, params, body, user });
      if (out !== core.STREAM) json(res, 200, out ?? { ok: true });
      return;
    }
    if (path === '/' && req.method === 'GET') return html(res, homePage({ lang: pickLang(url, req), baseUrl: config.publicUrl }));
    if (path === '/privacy') return html(res, privacyPage({ lang: pickLang(url, req) }));
    if (/^\/pay\/\d+$/.test(path)) {
      try { return html(res, payPage(payments.onlinePayment(Number(path.split('/')[2]), url.searchParams.get('k')), url.searchParams.get('k'))); }
      catch { res.writeHead(404); return res.end('Not found'); }
    }
    if (path === '/kiosk') return void (await serveFile(res, join(PUBLIC, 'kiosk.html')));
    // Angular client (web/): built into public/ng
    if (path === '/ng') { res.writeHead(302, { Location: '/ng/' }); return res.end(); }
    if (path.startsWith('/ng/')) {
      const dir = join(PUBLIC, 'ng');
      const f = normalize(join(dir, path.slice(4)));
      if (path !== '/ng/' && f.startsWith(dir) && (await serveFile(res, f, 'public, max-age=31536000, immutable'))) return;
      if (await serveFile(res, join(dir, 'index.html'))) return;
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Angular app is not built: npm run web:build');
    }
    // the AI lab replays the edge agent with the very same counting code
    if (path === '/lab/edge-lib.js') return void (await serveFile(res, join(ROOT, 'edge', 'lib.js')));
    if (path === '/lab' || path === '/lab/') return void (await serveFile(res, join(PUBLIC, 'lab', 'index.html')));
    if (path === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('User-agent: *\nDisallow: /app\nDisallow: /t/\nDisallow: /api/\n'); }
    if (/^\/t\/[\w.-]+$/.test(path)) return void (await serveFile(res, join(PUBLIC, 'guest.html')));
    if (path === '/app' || path === '/app/' || path === '/kds') return void (await serveFile(res, join(PUBLIC, 'app.html')));
    if (path.startsWith('/uploads/')) {
      const f = normalize(join(config.uploads, path.slice(9)));
      if (f.startsWith(config.uploads) && (await serveFile(res, f, 'public, max-age=31536000, immutable'))) return;
    }
    if (path.startsWith('/static/')) {
      const f = normalize(join(PUBLIC, path.slice(8)));
      if (f.startsWith(PUBLIC) && (await serveFile(res, f, f.endsWith('.mp4') ? 'public, max-age=86400' : 'no-cache', req))) return;
    }
    if (path === '/sw.js' && (await serveFile(res, join(PUBLIC, 'sw.js')))) return;
    if (path === '/manifest.webmanifest' && (await serveFile(res, join(PUBLIC, 'manifest.webmanifest')))) return;
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { error: e.message, ...(e.extra || {}) });
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'server_error' });
  }
});
server.listen(config.port, () => console.log(`Sala listening on http://localhost:${config.port}  (staff app: /app)`));
