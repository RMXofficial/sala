// HTTP routes for Phase 3/4: invoice OCR (13) and cameras (19, 20, 21).
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getDb, audit } from './db.js';
import * as auth from './auth.js';
import * as core from './core.js';
import { HttpError } from './core.js';
import * as ocr from './ocr.js';
import * as cam from './cameras.js';
import { local, at } from './time.js';

const db = () => getDb();
const int = (v) => { const n = Number(v); if (!Number.isInteger(n)) throw new HttpError(400, 'bad_id'); return n; };
const need = (user, ...perms) => { if (!perms.some((p) => auth.can(user, p))) throw new HttpError(403, 'forbidden'); };
// cameras: owner and manager only (KRA-07)
const camAccess = (user) => { if (!['owner', 'manager'].includes(user.role)) throw new HttpError(403, 'forbidden'); };

export function register(route, { privateDir }) {
  const invoiceDir = join(privateDir, 'invoices');
  const clipDir = join(privateDir, 'clips');
  ocr.migrate();
  cam.migrate();

  // ================= invoice OCR (13) =================
  route('GET', '/api/ocr/invoices', ({ user }) => { need(user, 'stock'); return { list: ocr.list(user.venue_id), mode: ocr.ocrMode(), model: ocr.OCR_MODEL }; });
  route('POST', '/api/ocr/invoices', ({ user, body }) => { need(user, 'stock'); return ocr.upload(user, body, invoiceDir); }, { bodyLimit: 22 * 1024 * 1024 });
  route('GET', '/api/ocr/invoices/:id', ({ user, params }) => { need(user, 'stock'); return ocr.detail(user.venue_id, params.id); });
  route('POST', '/api/ocr/invoices/:id/retry', async ({ user, params }) => { need(user, 'stock'); await ocr.extract(user.venue_id, int(params.id), invoiceDir); return ocr.detail(user.venue_id, params.id); });
  route('POST', '/api/ocr/invoices/:id/confirm', ({ user, params, body }) => { need(user, 'stock'); return ocr.confirm(user, int(params.id), body); });
  route('DELETE', '/api/ocr/invoices/:id', ({ user, params }) => { need(user, 'stock'); ocr.discard(user, params.id); return { ok: true }; });
  route('GET', '/api/ocr/invoices/:id/file', async ({ user, params, res }) => {
    need(user, 'stock');
    const f = ocr.fileOf(user.venue_id, params.id);
    res.writeHead(200, { 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=300' });
    res.end(await readFile(join(invoiceDir, f.file)));
    return core.STREAM;
  });

  // ================= cameras: configuration (owner/manager) =================
  route('GET', '/api/cameras', ({ user }) => {
    camAccess(user);
    return { settings: cam.settings(user.venue_id), cameras: cam.cameras(user.venue_id, { withSecrets: user.role === 'owner' }), drinkTypes: cam.drinkTypes(user.venue_id),
      typeNames: cam.DRINK_TYPES, edgeDevices: db().prepare("SELECT id, name, last_seen, active FROM devices WHERE venue_id = ? AND kind = 'edge'").all(user.venue_id) };
  });
  route('PUT', '/api/cameras/settings', ({ user, body }) => { if (user.role !== 'owner') throw new HttpError(403, 'forbidden'); return cam.updateSettings(user, body); });
  route('POST', '/api/cameras', ({ user, body }) => { if (user.role !== 'owner') throw new HttpError(403, 'forbidden'); return { id: cam.saveCamera(user, body) }; });
  route('PUT', '/api/cameras/drink-types', ({ user, body }) => { camAccess(user); cam.setDrinkTypes(user, body.map); return { ok: true }; });
  route('PUT', '/api/cameras/:id', ({ user, params, body }) => { if (user.role !== 'owner') throw new HttpError(403, 'forbidden'); cam.saveCamera(user, body, int(params.id)); return { ok: true }; });
  route('PUT', '/api/cameras/:id/zones', ({ user, params, body }) => { camAccess(user); cam.saveZones(user, int(params.id), body.zones); return { ok: true }; });
  route('POST', '/api/cameras/edge-devices', ({ user, body }) => {
    if (user.role !== 'owner') throw new HttpError(403, 'forbidden');
    const token = randomBytes(24).toString('base64url');
    db().prepare("INSERT INTO devices (venue_id, name, kind, token_hash, created_by, created_at) VALUES (?,?, 'edge', ?,?,?)").run(user.venue_id, String(body.name || 'Локален компјутер').slice(0, 40), createHash('sha256').update(token).digest('hex'), user.id, Date.now());
    audit(user.venue_id, user.id, 'device.create', 'device', null, { kind: 'edge', name: body.name });
    return { token };
  });
  route('GET', '/api/cameras/presence', ({ user }) => { camAccess(user); return Object.fromEntries(cam.floorOverlay(user.venue_id)); });
  route('GET', '/api/cameras/alerts', ({ user, url }) => { camAccess(user); return cam.alertList(user.venue_id, { status: url.searchParams.get('status') }); });
  route('POST', '/api/cameras/alerts/:id/review', ({ user, params, body }) => { camAccess(user); cam.reviewAlert(user, int(params.id), body.status, body.note); return { ok: true }; });
  route('GET', '/api/cameras/clips/:id', async ({ user, params, res }) => {
    camAccess(user);
    const c = cam.clipFor(user, params.id);
    res.writeHead(200, { 'Content-Type': c.mime, 'Cache-Control': 'no-store' });
    res.end(await readFile(join(clipDir, c.file)));
    return core.STREAM;
  });
  route('GET', '/api/cameras/clips/:id/views', ({ user, params }) => {
    if (user.role !== 'owner') throw new HttpError(403, 'forbidden');
    return db().prepare('SELECT v.ts, u.name FROM clip_views v JOIN users u ON u.id = v.user_id JOIN clips c ON c.id = v.clip_id WHERE v.clip_id = ? AND c.venue_id = ? ORDER BY v.ts DESC').all(int(params.id), user.venue_id);
  });
  route('GET', '/api/cameras/bar-report', ({ user, url }) => {
    camAccess(user);
    const from = Number(url.searchParams.get('from')) || at(local().date);
    const to = Number(url.searchParams.get('to')) || Date.now();
    return cam.barReport(user.venue_id, from, to);
  });
  route('POST', '/api/cameras/evaluate', ({ user }) => { camAccess(user); cam.tick(user.venue_id); return { ok: true }; });
  route('GET', '/api/cameras/accuracy', ({ user }) => { camAccess(user); return cam.accuracy(user.venue_id); });
  route('POST', '/api/cameras/pilot-samples', ({ user, body }) => { camAccess(user); return cam.addPilotSample(user, body); });

  // ================= edge agent API (device token, X-Device header) =================
  const edge = (req) => {
    const t = req.headers['x-device'];
    const d = t && db().prepare("SELECT * FROM devices WHERE token_hash = ? AND active = 1 AND kind = 'edge'").get(createHash('sha256').update(String(t)).digest('hex'));
    if (!d) throw new HttpError(401, 'bad_device');
    db().prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), d.id);
    return d;
  };
  route('GET', '/api/edge/config', ({ req }) => {
    const d = edge(req);
    return { enabled: cam.settings(d.venue_id).enabled, cameras: cam.cameras(d.venue_id, { withSecrets: true }), drinkTypes: Object.keys(cam.DRINK_TYPES), clipSeconds: 15 };
  }, { public: true });
  route('GET', '/api/edge/clip-requests', ({ req }) => ({ requests: cam.clipRequests(edge(req).venue_id) }), { public: true });
  route('POST', '/api/edge/heartbeat', ({ req, body }) => { const d = edge(req); cam.heartbeat(d.venue_id, body.cameras); return { ok: true }; }, { public: true });
  route('POST', '/api/edge/presence', ({ req, body }) => { const d = edge(req); cam.presence(d.venue_id, body.cameraId, body.zones, Number(body.ts) || Date.now()); return { ok: true }; }, { public: true });
  route('POST', '/api/edge/dispense', ({ req, body }) => { const d = edge(req); return cam.dispense(d.venue_id, body.cameraId, body.events); }, { public: true });
  route('POST', '/api/edge/table-estimate', ({ req, body }) => { const d = edge(req); cam.tableEstimate(d.venue_id, body.zoneId, body); return { ok: true }; }, { public: true });
  route('POST', '/api/edge/entrance', ({ req, body }) => { const d = edge(req); cam.entrance(d.venue_id, body.count, Number(body.ts) || Date.now()); return { ok: true }; }, { public: true });
  route('POST', '/api/edge/clips', async ({ req, body }) => { const d = edge(req); return cam.storeClip(d.venue_id, body.cameraId, body, clipDir); }, { public: true, bodyLimit: 18 * 1024 * 1024 });

  return {
    tick: (venueId) => cam.tick(venueId),
    housekeeping: (venueId) => cam.housekeeping(venueId, clipDir),
  };
}
