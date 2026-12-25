import { scryptSync, randomBytes, timingSafeEqual, createHmac, createHash } from 'node:crypto';
import { getDb, kvGet } from './db.js';

// ---------- roles ----------
// Permissions are additive; each role sees only what it needs. Margins/costs are owner-only (Phase 2).
export const ROLES = ['owner', 'manager', 'waiter', 'bar', 'kitchen', 'storekeeper', 'worker'];
// 'costs' (food cost, margins, wages) is deliberately owner-only.
const PERMS = {
  owner: ['*'],
  manager: ['floor', 'floor.edit', 'order', 'kds', 'menu', 'menu.price', 'approve', 'audit', 'users', 'qr', 'close', 'void', 'pay', 'refund',
    'stock', 'stock.count', 'suppliers', 'waste', 'waste.request', 'reservations', 'delivery', 'shifts', 'attendance', 'reports', 'outbox', 'pricing'],
  waiter: ['floor', 'order', 'close', 'void.request', 'pay', 'reservations.view', 'delivery', 'waste.request', 'reports.own'],
  bar: ['kds', 'floor.view', 'menu.availability', 'waste.request', 'stock.count', 'delivery'],
  kitchen: ['kds', 'menu.availability', 'waste.request', 'stock.count', 'delivery'],
  storekeeper: ['stock', 'stock.count', 'suppliers', 'waste', 'waste.request'],
  worker: [],
};
export const ALL_PERMS = [...new Set(Object.values(PERMS).flat().filter((p) => p !== '*')), 'venue', 'costs'];
export const permsOf = (user) => ALL_PERMS.filter((p) => can(user, p));
export function can(user, perm) {
  const p = PERMS[user?.role] || [];
  return p.includes('*') || p.includes(perm);
}
export const TWO_FACTOR_ROLES = ['owner', 'manager'];

// ---------- PIN hashing ----------
export function hashPin(pin) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(pin), salt, 32, { N: 16384 });
  return `s1$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function verifyPin(pin, stored) {
  const [, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex) return false;
  const hash = scryptSync(String(pin), Buffer.from(saltHex, 'hex'), 32, { N: 16384 });
  return timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}
export function validPin(pin) { return /^\d{4,8}$/.test(String(pin ?? '')); }

// ---------- brute-force protection (per phone, in memory) ----------
const fails = new Map();
/** Client address. X-Forwarded-For is only believed behind our own proxy (TRUST_PROXY=1), and only its last hop. */
export function clientIp(req) {
  const fwd = process.env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
  return String(fwd || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}
export function loginLocked(key) {
  const f = fails.get(key);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0;
}
export function loginFailed(key, limit = 5) {
  const f = fails.get(key) || { n: 0, until: 0 };
  f.n += 1;
  if (f.n >= limit) { f.until = Date.now() + 5 * 60_000 * Math.min(4, f.n - limit + 1); }
  fails.set(key, f);
}
export function loginOk(key) { fails.delete(key); }

// ---------- sessions ----------
// only a hash is stored: a copied database or backup does not contain usable logins
const sid = (token) => createHash('sha256').update(String(token)).digest('hex');
const SESSION_DAYS = 14;
export function createSession(userId) {
  const token = randomBytes(32).toString('base64url');
  getDb().prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?,?,?)').run(sid(token), userId, Date.now() + SESSION_DAYS * 86400_000);
  return { token, maxAge: SESSION_DAYS * 86400 };
}
export function sessionUser(token) {
  if (!token) return null;
  const row = getDb().prepare(`SELECT u.id, u.venue_id, u.name, u.phone, u.role, u.active, (u.totp_secret IS NOT NULL) AS has2fa
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?`).get(sid(token), Date.now());
  return row && row.active ? { ...row, has2fa: !!row.has2fa } : null;
}
export function destroySession(token) { getDb().prepare('DELETE FROM sessions WHERE token = ?').run(sid(token)); }
/** after a PIN change: keep this device, log out all others */
export function destroyOtherSessions(userId, keep) { getDb().prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, sid(keep)); }
export function destroyUserSessions(userId) { getDb().prepare('DELETE FROM sessions WHERE user_id = ?').run(userId); }

// ---------- TOTP (RFC 6238) for owner/manager two-factor login ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret() {
  const bytes = randomBytes(20);
  let bits = '', out = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function b32decode(s) {
  let bits = '';
  for (const c of s.replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(c); if (v >= 0) bits += v.toString(2).padStart(5, '0'); }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', b32decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}
export function verifyTotp(secret, code, now = Date.now()) {
  const c = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return false;
  const step = Math.floor(now / 30_000);
  for (const d of [-1, 0, 1]) if (hotp(secret, step + d) === c) return true;
  return false;
}
export const totpNow = (secret, now = Date.now()) => hotp(secret, Math.floor(now / 30_000));

// ---------- signed table tokens (QRM-01) ----------
// The QR carries only venue + table + a per-table nonce, signed with HMAC. No prices, no personal data.
// Regenerating the nonce invalidates printed QR codes for that table.
function sign(payload) { return createHmac('sha256', kvGet('secret')).update(payload).digest('base64url').slice(0, 16); }
export function tableToken(table) {
  const payload = `${table.venue_id.toString(36)}.${table.id.toString(36)}.${table.qr_nonce}`;
  return `${payload}.${sign(payload)}`;
}
export function readTableToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 4) return null;
  const payload = parts.slice(0, 3).join('.');
  const expected = sign(payload);
  if (parts[3].length !== expected.length || !timingSafeEqual(Buffer.from(parts[3]), Buffer.from(expected))) return null;
  const venueId = parseInt(parts[0], 36), tableId = parseInt(parts[1], 36);
  const t = getDb().prepare('SELECT * FROM tables WHERE id = ? AND venue_id = ? AND active = 1').get(tableId, venueId);
  return t && t.qr_nonce === parts[2] ? t : null;
}
