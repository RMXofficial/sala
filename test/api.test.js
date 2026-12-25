import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyTotp, totpNow, newTotpSecret } from '../src/auth.js';
import { translit, slipText } from '../src/printer.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3690 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
let proc, dir;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sala-test-'));
  proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: ROOT, env: { ...process.env, DEMO: '1', PORT: String(PORT), DB_PATH: join(dir, 't.db'), UPLOAD_DIR: join(dir, 'up') }, stdio: 'pipe',
  });
  for (let i = 0; i < 300; i++) {
    try { await fetch(BASE + '/robots.txt'); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});
after(() => { proc?.kill(); rmSync(dir, { recursive: true, force: true }); });

async function login(phone, pin) {
  const r = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pin }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return async (path, body, method) => {
    const res = await fetch(BASE + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
}
const post = async (path, body) => { const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const uuid = () => crypto.randomUUID();

test('full table flow: QR guard, guest + waiter orders, KDS, void approval, close', async () => {
  const owner = await login('070000001', '1111');
  const waiter = await login('070000003', '3333');
  const kitchen = await login('070000006', '6666');

  const qr = (await owner('/api/qr')).body;
  const t1 = qr.find((t) => t.label === '2');
  const token = t1.url.split('/t/')[1];

  // tampered token is rejected
  assert.equal((await fetch(`${BASE}/api/t/${token.slice(0, -2)}xx`)).status, 404);
  // guest sees the menu but cannot order before a waiter opens the table (QRM-06)
  const g = await (await fetch(`${BASE}/api/t/${token}`)).json();
  assert.equal(g.open, false);
  assert.ok(g.menu.items.length > 10);
  const espresso = g.menu.items.find((i) => i.name.en === 'Espresso');
  const omelette = g.menu.items.find((i) => i.name.en === 'Cheese omelette');
  assert.equal((await post(`/api/t/${token}/order`, { uuid: uuid(), lines: [{ itemId: espresso.id, qty: 1 }] })).status, 423);

  // waiter opens, guest orders, retry with same uuid is not duplicated
  assert.equal((await waiter(`/api/tables/${t1.id}/open`, { guests: 2 })).status, 200);
  const u = uuid();
  const o1 = await post(`/api/t/${token}/order`, { uuid: u, lines: [{ itemId: espresso.id, qty: 2, mods: ['nosugar'] }, { itemId: omelette.id, qty: 1, note: 'без сол' }] });
  assert.equal(o1.status, 200);
  const again = await post(`/api/t/${token}/order`, { uuid: u, lines: [{ itemId: espresso.id, qty: 2 }] });
  assert.equal(again.body.duplicate, true);
  // unknown modifier and absurd qty rejected
  assert.equal((await post(`/api/t/${token}/order`, { uuid: uuid(), lines: [{ itemId: espresso.id, qty: 1, mods: ['free-beer'] }] })).status, 400);
  assert.equal((await post(`/api/t/${token}/order`, { uuid: uuid(), lines: [{ itemId: espresso.id, qty: 999 }] })).status, 400);

  // waiter adds to the same bill (KEL-05)
  const floor1 = (await waiter('/api/floor')).body.find((t) => t.id === t1.id);
  assert.equal(floor1.status, 'waiting');
  const o2 = await waiter('/api/orders', { uuid: uuid(), tableId: t1.id, lines: [{ itemId: espresso.id, qty: 1 }] });
  assert.equal(o2.status, 200);
  let s = (await waiter(`/api/sessions/${floor1.session.id}`)).body;
  assert.equal(s.orders.length, 2);
  assert.equal(s.total, 2 * espresso.price + omelette.price + espresso.price);

  // price change after ordering does not touch the bill (CEN-04)
  assert.equal((await owner(`/api/items/${espresso.id}`, { price: espresso.price + 50 }, 'PUT')).status, 200);
  s = (await waiter(`/api/sessions/${floor1.session.id}`)).body;
  assert.equal(s.total, 3 * espresso.price + omelette.price);

  // kitchen moves the omelette to ready; waiter marks served
  const kds = (await kitchen('/api/kds?station=0')).body;
  const omLine = kds.flatMap((t) => t.lines).find((l) => l.name === 'Омлет со сирење');
  assert.equal((await kitchen('/api/lines/status', { lineIds: [omLine.id], status: 'ready' })).status, 200);
  assert.equal((await waiter('/api/lines/status', { lineIds: [omLine.id], status: 'preparing' })).status, 403);
  assert.equal((await waiter('/api/lines/status', { lineIds: [omLine.id], status: 'served' })).status, 200);

  // void of a guest line by a waiter needs a manager PIN (ROL-03), and is audited
  const guestLine = s.orders[0].lines[0];
  assert.equal((await waiter(`/api/lines/${guestLine.id}/void`, { reason: 'Гостинот се откажа' })).body.error, 'approval_required');
  assert.equal((await waiter(`/api/lines/${guestLine.id}/void`, { reason: 'Гостинот се откажа', approverPin: '9999' })).status, 403);
  assert.equal((await waiter(`/api/lines/${guestLine.id}/void`, { reason: 'Гостинот се откажа', approverPin: '2222' })).status, 200);
  const audit = (await owner('/api/audit?action=line.void')).body;
  assert.equal(audit[0].detail.approvedBy, 'Марија (менаџер)');

  // guest asks for the bill; table shows "bill"; waiter closes with cash
  await post(`/api/t/${token}/call`, { type: 'bill' });
  assert.equal((await waiter('/api/floor')).body.find((t) => t.id === t1.id).status, 'bill');
  const closed = await waiter(`/api/sessions/${floor1.session.id}/close`, { payment: 'cash' });
  assert.equal(closed.body.total, espresso.price + omelette.price);
  assert.equal((await waiter('/api/floor')).body.find((t) => t.id === t1.id).status, 'free');
  // and the QR is dead again until the next opening
  assert.equal((await post(`/api/t/${token}/order`, { uuid: uuid(), lines: [{ itemId: espresso.id, qty: 1 }] })).status, 423);
});

test('roles: waiter cannot edit menu or see audit; kitchen cannot order', async () => {
  const waiter = await login('070000004', '4444');
  const kitchen = await login('070000006', '6666');
  assert.equal((await waiter('/api/items/1', { price: 1 }, 'PUT')).status, 403);
  assert.equal((await waiter('/api/audit')).status, 403);
  assert.equal((await kitchen('/api/orders', { uuid: uuid(), tableId: 1, lines: [{ itemId: 1, qty: 1 }] })).status, 403);
  assert.equal((await kitchen('/api/items/1/available', { available: false })).status, 200);
});

test('sold-out item cannot be ordered and disappears from availability', async () => {
  const waiter = await login('070000003', '3333');
  const r = await waiter('/api/orders', { uuid: uuid(), tableId: 3, lines: [{ itemId: 1, qty: 1 }] });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'item_unavailable');
});

test('login lockout after repeated wrong PINs', async () => {
  for (let i = 0; i < 5; i++) await post('/api/login', { phone: '070000005', pin: '0000' });
  const r = await post('/api/login', { phone: '070000005', pin: '5555' });
  assert.equal(r.status, 429);
});

test('guest rate limit (QRM-08)', async () => {
  const owner = await login('070000001', '1111');
  const t = (await owner('/api/qr')).body.find((x) => x.label === '5');
  await owner(`/api/tables/${t.id}/open`, {});
  const token = t.url.split('/t/')[1];
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await post(`/api/t/${token}/order`, { uuid: uuid(), lines: [{ itemId: 5, qty: 1 }] })).status);
  assert.deepEqual(statuses.slice(0, 4), [200, 200, 200, 200]);
  assert.equal(statuses[4], 429);
});

test('website renders menu from the system with schema.org data', async () => {
  const html = await (await fetch(`${BASE}/?lang=en`)).text();
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /Grilled trout/);
  const sq = await (await fetch(`${BASE}/?lang=sq`)).text();
  assert.match(sq, /Troftë në skarë/);
});

test('totp + transliteration helpers', () => {
  const s = newTotpSecret();
  assert.equal(verifyTotp(s, totpNow(s)), true);
  assert.equal(verifyTotp(s, '000000') && totpNow(s) !== '000000', false);
  assert.equal(translit('Шопска салата, ќе, Џ'), 'Shopska salata, kje, Dj');
  const slip = slipText({ venue: 'Кафе', station: 'Кујна', table: '4', waiter: 'Ана', number: 7, createdAt: Date.now(), source: 'waiter', lines: [{ qty: 2, name: 'Пица', mods: ['Без лук'] }] });
  assert.match(slip, /2 x Pica/);
  assert.match(slip, /\+ Bez luk/);
});
