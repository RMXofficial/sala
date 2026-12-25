import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4100 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let proc, dir, owner, manager, waiter, store;

async function login(phone, pin) {
  const r = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pin }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return async (path, body, method) => {
    const res = await fetch(BASE + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json };
  };
}
const edge = (token) => async (path, body) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Device': token }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sala-p3-'));
  const env = { ...process.env, DEMO: '1', PORT: String(PORT), DB_PATH: join(dir, 't.db'), UPLOAD_DIR: join(dir, 'up'), PRIVATE_DIR: join(dir, 'priv'), OCR_DRIVER: 'demo' };
  proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], { cwd: ROOT, env, stdio: 'pipe' });
  for (let i = 0; i < 300; i++) { try { await fetch(BASE + '/robots.txt'); break; } catch { await wait(100); } }
  owner = await login('070000001', '1111'); manager = await login('070000002', '2222'); waiter = await login('070000003', '3333'); store = await login('070000010', '1010');
});
after(() => { proc?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function scanned(id) {
  for (let i = 0; i < 40; i++) { const d = await store(`/api/ocr/invoices/${id}`); if (d.body.status !== 'pending') return d.body; await wait(100); }
  throw new Error('ocr timeout');
}

test('OCR: read → review → confirm books a receipt and learns the matches; never automatic', async () => {
  assert.equal((await waiter('/api/ocr/invoices', { dataUrl: PNG })).status, 403);
  assert.equal((await store('/api/ocr/invoices', { dataUrl: 'data:text/plain;base64,aGk=' })).body.error, 'bad_file');
  const up = await store('/api/ocr/invoices', { dataUrl: PNG, fileName: 'faktura.png' });
  const d = await scanned(up.body.id);
  assert.equal(d.status, 'extracted');
  assert.equal(d.supplierMatch.name, 'Демо Зеленчук');
  const tomato = d.lines.find((l) => l.description.includes('ДОМАТИ'));
  assert.equal(tomato.suggested.name, 'Домати');
  const eggs = d.lines.find((l) => l.description.includes('ЈАЈЦА'));
  assert.equal(eggs.suggested.factor, 30, 'a "плато" of eggs is the 30-piece pack');
  assert.equal(eggs.suggested.qty, 60);
  assert.equal(eggs.suggested.unitCost, 9);
  // nothing was booked yet
  const before = (await store('/api/stock')).body.levels.find((l) => l.name === 'Домати').total;
  const stock = (await store('/api/stock')).body;
  const lines = d.lines.filter((l) => l.suggested).map((l) => ({ ingredientId: l.suggested.ingredientId, qty: l.suggested.qty, unitCost: l.suggested.unitCost, factor: l.suggested.factor, sourceText: l.description }));
  const c = await store(`/api/ocr/invoices/${up.body.id}/confirm`, { supplierId: d.supplierMatch.id, docNo: d.result.number, docDate: d.result.date, locationId: stock.locations.find((l) => l.code === 'kitchen').id, lines });
  assert.ok(c.body.receiptId);
  assert.equal((await store('/api/stock')).body.levels.find((l) => l.name === 'Домати').total, Math.round((before + 12) * 1000) / 1000);
  assert.equal((await store(`/api/ocr/invoices/${up.body.id}/confirm`, { lines })).status, 409, 'cannot book twice');
  // the second scan of the same supplier uses what was learned, and compares with the booked receipt
  const up2 = await store('/api/ocr/invoices', { dataUrl: PNG });
  const d2 = await scanned(up2.body.id);
  assert.equal(d2.lines.find((l) => l.description.includes('ЈАЈЦА')).match.source, 'learned');
  assert.ok(d2.comparison.lines.every((x) => x.qtyDiff === 0));
});

test('cameras: owner-only switch behind the legal checklist; waiters have no access', async () => {
  assert.equal((await waiter('/api/cameras')).status, 403);
  assert.equal((await manager('/api/cameras/settings', { enabled: true }, 'PUT')).status, 403);
  assert.equal((await owner('/api/cameras/settings', { enabled: true }, 'PUT')).body.error, 'legal_checklist_incomplete');
  const r = await owner('/api/cameras/settings', { enabled: true, legal: { signage: true, internalAct: true, dpia: true } }, 'PUT');
  assert.equal(r.body.enabled, true);
});

let token, floorCam, barCam;
test('edge agent: token auth, presence → "guests without order" and "open but empty" alarms', async () => {
  floorCam = (await owner('/api/cameras', { name: 'Сала', kind: 'floor', streamUrl: 'rtsp://10.0.0.5/1' })).body.id;
  barCam = (await owner('/api/cameras', { name: 'Шанк', kind: 'bar' })).body.id;
  assert.equal((await owner('/api/cameras', { name: 'x', streamUrl: 'file:///etc/passwd' })).body.error, 'bad_stream_url');
  await owner(`/api/cameras/${floorCam}/zones`, { zones: [
    { tableId: 1, polygon: [[0.1, 0.1], [0.3, 0.1], [0.3, 0.3]] }, { tableId: 2, polygon: [[0.5, 0.5], [0.7, 0.5], [0.7, 0.7]] }] }, 'PUT');
  token = (await owner('/api/cameras/edge-devices', { name: 'NUC' })).body.token;
  const E = edge(token);
  assert.equal((await edge('nope')('/api/edge/config')).status, 401);
  const cfg = (await E('/api/edge/config')).body;
  assert.equal(cfg.cameras.find((c) => c.id === floorCam).streamUrl, 'rtsp://10.0.0.5/1', 'only the edge agent and the owner see stream URLs');
  assert.equal((await manager('/api/cameras')).body.cameras[0].streamUrl, undefined);
  const zones = cfg.cameras.find((c) => c.id === floorCam).zones;
  const z1 = zones.find((z) => z.tableId === 1).id, z2 = zones.find((z) => z.tableId === 2).id;
  // table 1: 3 people for 12 minutes, no order. table 2: open in the system, empty for 20 minutes.
  await waiter('/api/tables/2/open', {});
  await owner('/api/cameras/settings', { openEmptyMin: 0.001 }, 'PUT'); // the table was opened a moment ago; don't wait 15 minutes in a test
  await E('/api/edge/presence', { cameraId: floorCam, zones: [{ zoneId: z1, people: 3 }, { zoneId: z2, people: 0 }], ts: Date.now() - 20 * 60_000 });
  // re-send current state (since/empty_since keep their original timestamps)
  await E('/api/edge/presence', { cameraId: floorCam, zones: [{ zoneId: z1, people: 3 }, { zoneId: z2, people: 0 }] });
  await wait(200); // > openEmptyMin (60 ms) since the table was opened
  await manager('/api/cameras/evaluate', {});
  const alerts = (await manager('/api/cameras/alerts')).body;
  assert.ok(alerts.some((a) => a.kind === 'occupied_no_order' && a.table_id === 1));
  assert.ok(alerts.some((a) => a.kind === 'open_but_empty' && a.table_id === 2));
  // KAM-05: managers see the camera next to the system status on the floor plan, waiters don't
  assert.equal((await manager('/api/floor')).body.find((t) => t.id === 1).camera.people, 3);
  assert.equal((await waiter('/api/floor')).body.find((t) => t.id === 1).camera, undefined);
});

test('bar camera: more beers seen than ordered raises a mismatch; clips are logged when viewed', async () => {
  const E = edge(token);
  const beer = (await owner('/api/bootstrap')).body.menu.items.find((i) => i.name.en === 'Skopsko 0.5 l').id;
  await manager('/api/cameras/drink-types', { map: { beer: [beer] } }, 'PUT');
  const W = 15 * 60_000;
  const end = Math.floor((Date.now() - 5 * 60_000) / W) * W;
  const inWindow = end - 7 * 60_000;
  await E('/api/edge/dispense', { cameraId: barCam, events: [0, 1, 2, 3].map((i) => ({ ts: inWindow + i * 1000, type: 'beer', confidence: 0.9 })) });
  await manager('/api/cameras/evaluate', {});
  const a = (await manager('/api/cameras/alerts')).body.find((x) => x.kind === 'dispense_mismatch');
  assert.ok(a, 'mismatch alarm');
  assert.equal(a.detail.seen, 4);
  const asked = (await E('/api/edge/clip-requests')).body.requests;
  assert.deepEqual(asked.map((r) => [r.alertId, r.cameraId]), [[a.id, barCam]], 'the alarm asks the edge for a clip');
  const clip = await E('/api/edge/clips', { alertId: a.id, cameraId: barCam, dataUrl: 'data:video/mp4;base64,AAAA', startTs: inWindow, durationS: 15 });
  assert.ok(clip.body.id);
  assert.equal((await E('/api/edge/clip-requests')).body.requests.length, 0, 'asked only once');
  assert.equal((await waiter(`/api/cameras/clips/${clip.body.id}`)).status, 403);
  assert.equal((await manager(`/api/cameras/clips/${clip.body.id}`)).status, 200);
  const views = (await owner(`/api/cameras/clips/${clip.body.id}/views`)).body;
  assert.equal(views[0].name, 'Марија (менаџер)');
  const rep = (await manager(`/api/cameras/bar-report?from=${end - W}&to=${end}`)).body;
  assert.equal(rep.byType.find((t) => t.type === 'beer').diff, 4);
  // feedback + pilot accuracy
  await manager(`/api/cameras/alerts/${a.id}/review`, { status: 'false', note: 'пиво за персонал, пријавено' });
  const p = await manager('/api/cameras/pilot-samples', { type: 'beer', from: end - W, to: end, actual: 3 });
  assert.equal(p.body.detected, 4);
  const acc = (await manager('/api/cameras/accuracy')).body;
  assert.equal(acc.byType.find((b) => b.type === 'beer').accuracy, 67);
  assert.equal(acc.feedback.find((f) => f.kind === 'dispense_mismatch').precision, 0);
});

test('table estimate is only an indicator; switching cameras off stops ingest', async () => {
  const E = edge(token);
  const zone = (await E('/api/edge/config')).body.cameras.find((c) => c.id === floorCam).zones.find((z) => z.tableId === 2).id;
  await waiter('/api/orders', { uuid: crypto.randomUUID(), tableId: 2, lines: [{ itemId: 1, qty: 1 }] }).catch(() => {});
  await E('/api/edge/table-estimate', { zoneId: zone, glasses: 6, plates: 2 });
  await manager('/api/cameras/evaluate', {});
  const est = (await manager('/api/cameras/alerts')).body.find((a) => a.kind === 'table_estimate');
  assert.ok(est && est.detail.experimental);
  const bill = (await waiter('/api/sessions/' + (await waiter('/api/floor')).body.find((t) => t.id === 2).session.id)).body;
  assert.ok(bill.total < 1000, 'the bill is untouched by the camera');
  await owner('/api/cameras/settings', { enabled: false }, 'PUT');
  assert.equal((await E('/api/edge/presence', { cameraId: floorCam, zones: [] })).body.error, 'cameras_disabled');
});

test('waitlist estimates both ways and seats; feedback is once per visit and alerts on a bad one', async () => {
  const id = (await waiter('/api/waitlist', { name: 'Никола', phone: '070111000', guests: 4 })).body.id;
  for (const m of ['average', 'state']) {
    const w = (await waiter(`/api/waitlist?method=${m}`)).body;
    assert.equal(w.list[0].waitMin, 0, 'a free table is available');
  }
  assert.ok((await waiter(`/api/waitlist/${id}/notify`, {})).body.links.viber);
  assert.equal((await waiter(`/api/waitlist/${id}/seat`, { tableId: 7 })).status, 200);
  assert.equal((await waiter('/api/waitlist')).body.list.length, 0);
  const token = (await owner('/api/qr')).body.find((t) => t.label === '7').url.split('/t/')[1];
  const rate = (rating) => fetch(`${BASE}/api/t/${token}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rating, comment: 'ладно јадење' }) });
  assert.equal((await rate(9)).status, 400);
  assert.equal((await rate(1)).status, 200);
  assert.equal((await rate(5)).status, 200);
  const b = (await manager('/api/briefing')).body;
  assert.equal(b.feedback.count, 1, 'second rating for the same visit is ignored');
  assert.equal(b.feedback.average, 1);
  assert.ok((await owner('/api/alerts')).body.some((a) => a.kind === 'feedback'));
  assert.equal((await waiter('/api/briefing')).status, 403);
});
