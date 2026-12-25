import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4400 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
const node = [process.execPath, ['--disable-warning=ExperimentalWarning']];
let proc, dir;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sala-sec-'));
  proc = spawn(node[0], [...node[1], 'src/server.js'], { cwd: ROOT, env: { ...process.env, DEMO: '1', PORT: String(PORT), DB_PATH: join(dir, 't.db'), UPLOAD_DIR: join(dir, 'up'), PRIVATE_DIR: join(dir, 'p') }, stdio: 'pipe' });
  for (let i = 0; i < 300; i++) { try { await fetch(BASE + '/robots.txt'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});
after(() => { proc?.kill(); rmSync(dir, { recursive: true, force: true }); });

const send = (path, body, headers = {}) => fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const login = async (phone, pin) => (await send('/api/login', { phone, pin })).headers.get('set-cookie').split(';')[0];

test('security headers', async () => {
  const h = (await fetch(BASE + '/app')).headers;
  assert.equal(h.get('x-frame-options'), 'DENY');
  assert.match(h.get('content-security-policy'), /object-src 'none'/);
  assert.doesNotMatch(h.get('content-security-policy'), /unsafe-eval/);
});

test('a waiter cannot guess the manager PIN through approvals', async () => {
  const cookie = await login('070000003', '3333');
  const order = await (await send('/api/orders', { uuid: crypto.randomUUID(), tableId: 1, lines: [{ itemId: 1, qty: 1 }] }, { cookie })).json();
  assert.ok(order.orderId);
  let status;
  for (let i = 0; i < 6; i++) status = (await send('/api/waste', { kind: 'item', refId: 1, qty: 1, reason: 'free', approverPin: '0000' }, { cookie })).status;
  assert.equal(status, 429);
  assert.equal((await send('/api/waste', { kind: 'item', refId: 1, qty: 1, reason: 'free', approverPin: '2222' }, { cookie })).status, 429, 'locked even with the right PIN');
});

test('session tokens are stored hashed; changing the PIN logs out other devices', async () => {
  const a = await login('070000004', '4444'), b = await login('070000004', '4444');
  const db = new DatabaseSync(join(dir, 't.db'), { readOnly: true });
  const stored = db.prepare('SELECT token FROM sessions').all().map((r) => r.token);
  db.close();
  assert.ok(!stored.includes(decodeURIComponent(a.split('=')[1])));
  assert.equal((await send('/api/me/pin', { oldPin: '4444', newPin: '4545' }, { cookie: a })).status, 200);
  assert.equal((await fetch(BASE + '/api/me', { headers: { cookie: a } })).status, 200);
  assert.equal((await fetch(BASE + '/api/me', { headers: { cookie: b } })).status, 401);
});

test('a forged X-Forwarded-For does not reset the public reservation limit', async () => {
  let status;
  for (let i = 0; i < 6; i++) status = (await send('/api/public/reservations', { name: 'x', phone: '070123123', guests: 2, startsAt: Date.now() + 86400_000, consent: true }, { 'X-Forwarded-For': `10.0.0.${i}` })).status;
  assert.equal(status, 429);
  assert.equal((await send('/api/public/reservations', { name: 'y'.repeat(100_000) })).status, 413);
});

test('production refuses to create a venue with a default PIN', () => {
  const r = spawnSync(node[0], [...node[1], 'src/server.js'], { cwd: ROOT, env: { PATH: process.env.PATH, PORT: String(PORT + 1), DB_PATH: join(dir, 'prod.db'), UPLOAD_DIR: join(dir, 'up2'), PRIVATE_DIR: join(dir, 'p2') }, timeout: 8000 });
  assert.equal(r.status, 1);
  assert.match(String(r.stderr), /OWNER_PIN/);
});

test('backup makes a readable copy', () => {
  const r = spawnSync(node[0], [...node[1], 'scripts/backup.js', join(dir, 't.db'), join(dir, 'bk')], { cwd: ROOT });
  assert.equal(r.status, 0, String(r.stderr));
  assert.ok(existsSync(String(r.stdout).trim()));
});
