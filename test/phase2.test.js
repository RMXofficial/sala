import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3900 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
let proc, dir;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sala-p2-'));
  proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: ROOT, env: { ...process.env, DEMO: '1', PORT: String(PORT), DB_PATH: join(dir, 't.db'), UPLOAD_DIR: join(dir, 'up') }, stdio: 'pipe',
  });
  let err = '';
  proc.stderr.on('data', (d) => (err += d));
  for (let i = 0; i < 300; i++) {
    try { await fetch(BASE + '/robots.txt'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    if (i === 299) throw new Error('server did not start: ' + err);
  }
  owner = await login('070000001', '1111'); manager = await login('070000002', '2222'); waiter = await login('070000003', '3333');
  kitchen = await login('070000006', '6666'); store = await login('070000010', '1010');
});
after(() => { proc?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function login(phone, pin) {
  const r = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pin }) });
  assert.equal(r.status, 200, `login ${phone}`);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return async (path, body, method) => {
    const res = await fetch(BASE + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json };
  };
}
const post = async (path, body, headers = {}) => { const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const uuid = () => crypto.randomUUID();
let owner, manager, waiter, kitchen, store;
const itemId = async (en) => (await owner('/api/bootstrap')).body.menu.items.find((i) => i.name.en === en).id;
const stockOf = async (name) => (await owner('/api/stock')).body.levels.find((l) => l.name === name);


test('stock follows sales by recipe; void before preparation returns it', async () => {
  const cola = await itemId('Coca-Cola 0.25 l');
  const before = (await stockOf('Coca-Cola 0,25 л')).total;
  const o = await waiter('/api/orders', { uuid: uuid(), tableId: 6, lines: [{ itemId: cola, qty: 3 }] });
  assert.equal(o.status, 200);
  assert.equal((await stockOf('Coca-Cola 0,25 л')).total, before - 3);
  const floor = (await waiter('/api/floor')).body.find((t) => t.id === 6);
  const d = (await waiter(`/api/sessions/${floor.session.id}`)).body;
  assert.equal((await waiter(`/api/lines/${d.orders[0].lines[0].id}/void`, { reason: 'Грешка при внес' })).status, 200);
  assert.equal((await stockOf('Coca-Cola 0,25 л')).total, before);
  assert.equal((await waiter(`/api/sessions/${floor.session.id}/close`, { payment: 'none' })).status, 200);
});

test('costing is owner-only; receipt with a price jump raises alerts', async () => {
  assert.equal((await manager('/api/costing')).status, 403);
  const c = (await owner('/api/costing')).body.items.find((i) => i.name.en === 'Grilled trout');
  assert.ok(c.cost > 0 && c.margin > 0, 'trout is costed from its recipe');
  const trout = (await stockOf('Пастрмка'));
  const r = await store('/api/stock/receipts', { supplierId: trout.supplierId, locationId: (await owner('/api/stock')).body.locations[0].id, docNo: 'Ф-77', lines: [{ ingredientId: trout.id, qty: 5, unitCost: trout.cost * 2 }] });
  assert.equal(r.status, 200);
  const alerts = (await owner('/api/alerts')).body;
  assert.ok(alerts.some((a) => a.kind === 'price_jump'));
  assert.ok(alerts.some((a) => a.kind === 'low_margin'), 'doubling trout cost pushes the dish under the margin alert');
});

test('stock count: blind for bar, reason required, manager approves', async () => {
  const bar = await login('070000005', '5555');
  const locs = (await owner('/api/stock')).body.locations;
  const barLoc = locs.find((l) => l.code === 'bar');
  const { id } = (await bar('/api/stock/counts', { locationId: barLoc.id })).body;
  const c = (await bar(`/api/stock/counts/${id}`)).body;
  assert.equal(c.lines[0].expected, undefined, 'bar staff count blind');
  const water = (await stockOf('Минерална вода 0,25 л'));
  const cnt = water.byLocation[barLoc.id] - 2;
  assert.equal((await bar(`/api/stock/counts/${id}`, { lines: [{ ingredientId: water.id, counted: cnt }], submit: true }, 'PUT')).body.error, 'reason_required');
  assert.equal((await bar(`/api/stock/counts/${id}`, { lines: [{ ingredientId: water.id, counted: cnt, reason: 'скршени' }], submit: true }, 'PUT')).status, 200);
  assert.equal((await bar(`/api/stock/counts/${id}/approve`, {})).status, 403);
  assert.equal((await manager(`/api/stock/counts/${id}/approve`, {})).status, 200);
  assert.equal((await stockOf('Минерална вода 0,25 л')).byLocation[barLoc.id], cnt);
});

test('free item for a guest needs manager approval before stock moves', async () => {
  const crepe = await itemId('Nutella crêpe');
  const r = await waiter('/api/waste', { kind: 'item', refId: crepe, qty: 1, reason: 'free' });
  assert.equal(r.body.status, 'pending');
  const flour = (await stockOf('Брашно тип 500')).total;
  assert.equal((await manager(`/api/waste/${r.body.id}/decide`, { approve: true })).status, 200);
  assert.ok((await stockOf('Брашно тип 500')).total < flour);
  const w = (await manager('/api/waste')).body;
  assert.ok(w.byReason.free > 0);
});

test('reservations: conflicts, reserved status on the floor, web requests', async () => {
  const start = Date.now() + 30 * 60_000;
  const a = await manager('/api/reservations', { name: 'Ана Петрова', phone: '070123456', guests: 6, startsAt: start, tableIds: [7, 8], notify: false });
  assert.equal(a.status, 200);
  const clash = await manager('/api/reservations', { name: 'Друг', phone: '070999999', guests: 2, startsAt: start + 3600_000, tableIds: [8] });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.conflicts[0].label, '8');
  const floor = (await waiter('/api/floor')).body;
  assert.equal(floor.find((t) => t.id === 7).status, 'reserved');
  const list = (await waiter('/api/reservations')).body.list;
  assert.equal(list.find((r) => r.id === a.body.id).phone, null, 'waiters do not see guest contacts');
  assert.equal((await post('/api/public/reservations', { name: 'Веб гостин', phone: '071111111', guests: 4, startsAt: Date.now() + 86400_000 })).body.error, 'consent_required');
  assert.equal((await post('/api/public/reservations', { name: 'Веб гостин', phone: '071111111', guests: 4, startsAt: Date.now() + 86400_000, consent: true })).status, 200);
  assert.ok((await owner('/api/alerts')).body.some((x) => x.kind === 'reservation_request'));
  assert.equal((await manager(`/api/reservations/${a.body.id}/seat`, {})).status, 200);
  assert.equal((await waiter('/api/floor')).body.find((t) => t.id === 7).status, 'occupied');
});

test('split bill: by items + equal parts, each with its own fiscal receipt; refund needs a manager', async () => {
  const cap = await itemId('Cappuccino'), omel = await itemId('Cheese omelette');
  await waiter('/api/orders', { uuid: uuid(), tableId: 1, lines: [{ itemId: cap, qty: 2 }, { itemId: omel, qty: 2 }] });
  const sid = (await waiter('/api/floor')).body.find((t) => t.id === 1).session.id;
  let b = (await waiter(`/api/sessions/${sid}/bill`)).body;
  const capLine = b.lines.find((l) => l.itemId === cap);
  const p1 = await waiter(`/api/sessions/${sid}/pay`, { method: 'card', lines: [{ lineId: capLine.id, qty: 1 }], tip: 20 });
  assert.equal(p1.body.fiscal, 'ok');
  b = (await waiter(`/api/sessions/${sid}/bill`)).body;
  assert.equal(b.lines.find((l) => l.id === capLine.id).openQty, 1);
  const half = Math.floor(b.remaining / 2);
  await waiter(`/api/sessions/${sid}/pay`, { method: 'cash', amount: half });
  assert.equal((await waiter(`/api/sessions/${sid}/pay`, { method: 'cash', amount: b.remaining })).body.error, 'bad_amount');
  const last = await waiter(`/api/sessions/${sid}/pay`, { method: 'cash', amount: b.remaining - half });
  assert.equal(last.body.closed, true);
  b = (await owner(`/api/sessions/${sid}/bill`)).body;
  assert.equal(b.payments.length, 3);
  assert.ok(b.payments.every((p) => p.fiscalNo?.startsWith('DEMO-')));
  assert.equal((await waiter(`/api/payments/${p1.body.paymentId}/refund`, { reason: 'Погрешна картичка' })).body.error, 'approval_required');
  assert.equal((await waiter(`/api/payments/${p1.body.paymentId}/refund`, { reason: 'Погрешна картичка', approverPin: '2222' })).status, 200);
});

test('guest pays online from the QR page (demo provider)', async () => {
  const qr = (await owner('/api/qr')).body.find((t) => t.label === '3');
  const token = qr.url.split('/t/')[1];
  await waiter(`/api/tables/${qr.id}/open`, {});
  const esp = await itemId('Espresso');
  await post(`/api/t/${token}/order`, { uuid: uuid(), lines: [{ itemId: esp, qty: 2 }] });
  const bill = await (await fetch(`${BASE}/api/t/${token}/bill`)).json();
  const start = await post(`/api/t/${token}/pay`, { tip: 10 });
  assert.ok(start.body.redirect.includes('/pay/'));
  const u = new URL(start.body.redirect);
  assert.equal((await fetch(BASE + u.pathname + '?k=wrong')).status, 404);
  const done = await post(`/api/pay/${u.pathname.split('/')[2]}/demo`, { k: u.searchParams.get('k') });
  assert.equal(done.body.status, 'paid');
  assert.equal(done.body.closed, true);
  assert.equal(bill.remaining, 2 * bill.lines[0].unitPrice);
});

test('happy hour price is applied, shown and frozen on the line', async () => {
  const beer = await itemId('Skopsko 0.5 l');
  const r = await owner('/api/price-rules', { name: 'Пиво -20%', percent: 20, itemIds: [beer], start: '00:00', end: '24:00' });
  assert.equal(r.status, 200);
  await waiter('/api/orders', { uuid: uuid(), tableId: 2, lines: [{ itemId: beer, qty: 1 }] });
  const sid = (await waiter('/api/floor')).body.find((t) => t.id === 2).session.id;
  const line = (await waiter(`/api/sessions/${sid}`)).body.orders[0].lines[0];
  assert.equal(line.unitPrice, 120);
  assert.equal(line.listPrice, 150);
  assert.equal(line.rule, 'Пиво -20%');
  await owner(`/api/price-rules/${r.body.id}`, { name: 'Пиво -20%', percent: 20, itemIds: [beer], active: false }, 'PUT');
  assert.equal((await waiter(`/api/sessions/${sid}`)).body.orders[0].lines[0].unitPrice, 120, 'turning the rule off does not change sent orders');
  await waiter(`/api/sessions/${sid}/close`, { payment: 'cash' });
});

test('delivery: webhook needs the secret, is idempotent, hands over with a fiscal receipt', async () => {
  const s = (await owner('/api/settings')).body;
  await owner('/api/settings', { channels: s.channels.map((c) => (c.code === 'wolt' ? { ...c, secret: 'w-secret-123', commission: 25 } : c)) }, 'PUT');
  const payload = { externalId: 'W-1001', lines: [{ sku: 'Pizza Capricciosa', qty: 2 }], customer: { name: 'Марко' } };
  assert.equal((await post('/api/hooks/delivery/wolt', payload)).status, 401);
  const a = await post('/api/hooks/delivery/wolt', payload, { 'X-Sala-Secret': 'w-secret-123' });
  assert.equal(a.status, 200);
  assert.equal((await post('/api/hooks/delivery/wolt', payload, { 'X-Sala-Secret': 'w-secret-123' })).body.duplicate, true);
  assert.ok((await kitchen('/api/kds?station=0')).body.some((t) => t.table === 'Wolt'));
  assert.ok(!(await waiter('/api/floor')).body.some((t) => t.label === 'Wolt'), 'virtual table is not on the floor plan');
  const h = await waiter(`/api/delivery/${a.body.sessionId}/handover`, {});
  assert.equal(h.body.closed, true);
  const feed = await (await fetch(`${BASE}/api/hooks/delivery/wolt/menu`, { headers: { 'X-Sala-Secret': 'w-secret-123' } })).json();
  assert.ok(feed.find((i) => i.name.en === 'Pizza Capricciosa').available);
});

test('shifts: generate a legal week, publish, worker confirms', async () => {
  const monday = (await manager('/api/shifts')).body.monday;
  const nextMonday = new Date(Date.parse(monday) + 7 * 86400_000).toISOString().slice(0, 10);
  const g = await manager('/api/shifts/generate', { week: nextMonday });
  assert.equal(g.status, 200);
  assert.ok(g.body.assigned > 20);
  const w = (await manager(`/api/shifts?week=${nextMonday}`)).body;
  assert.equal(w.validation.issues.filter((i) => i.level === 'error').length, 0, JSON.stringify(w.validation.issues));
  for (const [uid, list] of Object.entries(Object.groupBy(w.shifts.filter((s) => s.user_id), (s) => s.user_id))) {
    assert.ok(new Set(list.map((s) => s.date)).size <= 6, `user ${uid} has a day off`);
  }
  assert.ok(w.people.every((p) => p.hourly_rate === undefined), 'manager does not see wages');
  assert.equal((await manager('/api/shifts/publish', { week: nextMonday })).status, 200);
  const outbox = (await owner('/api/outbox')).body;
  assert.ok(outbox.some((m) => m.kind === 'schedule' && m.links.viber));
  // waiter sees own published shifts
  const mine = await waiter(`/api/shifts?week=${nextMonday}`);
  assert.ok(mine.body.shifts.length > 0 && !mine.body.people);
});

test('attendance: kiosk PIN, rotating QR + on-site check, corrections keep history', async () => {
  const dev = (await manager('/api/devices', { name: 'Таблет влез' })).body.token;
  const code = await (await fetch(`${BASE}/api/kiosk/code`, { headers: { 'X-Device': dev } })).json();
  assert.ok(code.code.length === 10);
  assert.equal((await fetch(`${BASE}/api/kiosk/code`, { headers: { 'X-Device': 'nope' } })).status, 401);
  const k = await post('/api/kiosk/clock', { phone: '070000004', pin: '4444' }, { 'X-Device': dev });
  assert.equal(k.body.kind, 'in');
  // QR on own phone: venue has coordinates, so a far-away phone is rejected
  assert.equal((await waiter('/api/clock', { code: code.code, lat: 42.5, lng: 21.0 })).body.error, 'not_on_site');
  assert.equal((await waiter('/api/clock', { code: 'expired000', lat: 41.9961, lng: 21.4316 })).body.error, 'code_expired');
  const q = await waiter('/api/clock', { code: code.code, lat: 41.9962, lng: 21.4317 });
  assert.equal(q.body.kind, 'in');
  const a = (await manager('/api/attendance')).body;
  assert.ok(a.now.some((u) => u.name === 'Стефан') && a.now.some((u) => u.name === 'Ана'));
  const ana = a.sheet.find((u) => u.name === 'Ана');
  assert.equal((await manager('/api/attendance/correct', { userId: ana.userId, kind: 'in', ts: Date.now() - 3600_000, correctsId: ana.events[0].id })).body.error, 'reason_required');
  assert.equal((await manager('/api/attendance/correct', { userId: ana.userId, kind: 'in', ts: Date.now() - 3600_000, correctsId: ana.events[0].id, reason: 'заборавила да се штиклира' })).status, 200);
  const hist = (await manager(`/api/attendance/${ana.userId}/history`)).body;
  assert.equal(hist.length, 2, 'original kept, correction added');
  assert.ok((await manager('/api/attendance')).body.sheet.find((u) => u.name === 'Ана').workedMin >= 59);
});

test('reports: owner sees margins and labour, manager not, waiter only own; CSV export', async () => {
  const o = (await owner('/api/reports/dashboard?period=week')).body;
  assert.ok(o.current.revenue > 0 && o.top.length && o.labour && o.happyHour);
  assert.ok(o.top.some((t) => t.margin != null));
  const m = (await manager('/api/reports/dashboard?period=month')).body;
  assert.equal(m.labour, undefined);
  assert.ok(m.top.every((t) => t.margin === undefined));
  const w = (await waiter('/api/reports/dashboard')).body;
  assert.equal(w.top, undefined);
  const csv = await owner('/api/reports/export?type=vat');
  assert.equal(csv.status, 200);
  assert.match(csv.body, /vat;gross;vat_amount/);
  assert.equal((await waiter('/api/reports/export?type=vat')).status, 403);
});

test('supplier order suggestion builds a message the manager sends', async () => {
  const sug = (await manager('/api/supplier-orders')).body;
  assert.ok(sug.length > 0);
  assert.match(sug[0].message, /^Добар ден, ве молиме за нарачка/);
  const d = await manager('/api/supplier-orders/draft', { supplierId: sug[0].supplier.id, message: sug[0].message });
  assert.ok(d.body.links.whatsapp.startsWith('https://wa.me/389'));
});

test('reservations raise the supplier order, in all three forecast versions', async () => {
  const total = async (mode) => (await manager(`/api/supplier-orders?mode=${mode}`)).body.flatMap((s) => s.lines).reduce((a, l) => a + l.qty, 0);
  const before = { events: await total('events'), extra: await total('extra'), max: await total('max') };
  const start = Date.now() + 20 * 3600_000;
  const r = await manager('/api/reservations', { name: 'Свадба Тест', phone: '070222333', guests: 500, eventName: 'Свадба', startsAt: start, tableIds: [], notify: false });
  assert.equal(r.status, 200);
  for (const mode of ['events', 'extra', 'max']) assert.ok((await total(mode)) > before[mode], `${mode}: order grows`);
  const sug = (await manager('/api/supplier-orders?mode=events')).body;
  assert.ok(sug.some((s) => s.reservedGuests >= 500 && s.lines.some((l) => l.extra > 0)));
  await manager(`/api/reservations/${r.body.id}`, { status: 'cancelled' }, 'PUT');
  assert.equal(await total('events'), before.events, 'a cancelled reservation no longer counts');
});
