#!/usr/bin/env node
// Sala edge agent: runs on a small computer in the venue. Video stays here; Sala receives numbers, and a 15 s clip
// without sound only when it asks for one after an alarm.
//   node agent.js --url http://sala.local:3600 --token <device token> [--bar rtsp://… | --bar file.mp4] [--floor …]
//   Camera addresses saved in Sala are used when --bar / --floor are not given. Options: --model s|m --fps 4
import { spawn, execFile } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, unlinkSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadDetector, frames } from './detector.js';
import { barCounter, tableOccupancy } from './lib.js';

const run = promisify(execFile);
const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((p) => { const [k, ...v] = p.trim().split(' '); return [k, v.join(' ') || true]; }));
const BASE = String(args.url || 'http://localhost:3600').replace(/\/$/, '');
const TOKEN = args.token || process.env.EDGE_TOKEN;
if (!TOKEN) { console.error('Missing --token (Sala → Камери: поставување → + Токен)'); process.exit(1); }
const TYPE = { cup: args.cup || 'beer', 'wine glass': args.wine || 'wine', bottle: args.bottle || 'soda' };
const fps = Number(args.fps || 4);

async function api(path, body) {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Device': TOKEN }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error || ''}`);
  return j;
}
const ignored = (camera) => camera.zones.filter((z) => z.kind === 'ignore').map((z) => z.box);
const send = (path, body) => api(path, body).catch((e) => console.error(e.message));

// Live cameras: keep the last hour as 10 s files on this computer, so a clip can be cut if an alarm asks for one.
function recorder(source) {
  const dir = join(tmpdir(), 'sala-ring');
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true, mode: 0o700 });
  spawn('ffmpeg', ['-loglevel', 'error', '-rtsp_transport', 'tcp', '-i', source, '-an', '-c:v', 'copy', '-f', 'segment', '-segment_time', '10', '-reset_timestamps', '1', '-strftime', '1', join(dir, '%s.mp4')], { stdio: 'inherit' });
  setInterval(() => { for (const f of readdirSync(dir)) if (Date.now() - statSync(join(dir, f)).mtimeMs > 3600_000) unlinkSync(join(dir, f)); }, 60_000);
  return (ts) => { const s = readdirSync(dir).map((f) => Number(f.split('.')[0])).filter((n) => n <= ts / 1000).sort((a, b) => b - a)[0]; return s ? join(dir, `${s}.mp4`) : null; };
}

async function barLoop(detect, camera, source, clipOf) {
  const count = barCounter({ zone: camera.zones.find((z) => z.kind === 'bar')?.box, classes: args.bottles ? ['cup', 'wine glass', 'bottle'] : undefined, ignore: ignored(camera) });
  const started = Date.now(), pours = [];
  const live = /^rtsp/i.test(source);
  const serveClips = async () => {
    const { requests = [] } = await api('/api/edge/clip-requests').catch(() => ({}));
    for (const q of requests.filter((x) => x.cameraId === camera.id)) {
      const pour = pours.find((p) => p.ts >= q.from && p.ts < q.to);
      if (!pour) continue;
      const src = live ? clipOf?.(pour.ts - 5000) : source;
      if (!src) continue;
      const out = join(tmpdir(), `sala-clip-${q.alertId}.mp4`);
      await run('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(live ? 0 : Math.max(0, pour.video - 5)), '-i', src, '-t', '15', '-an', '-vf', 'scale=640:-2', '-c:v', 'libx264', '-preset', 'veryfast', out]);
      await send('/api/edge/clips', { cameraId: camera.id, alertId: q.alertId, startTs: pour.ts, durationS: 15, dataUrl: `data:video/mp4;base64,${readFileSync(out).toString('base64')}` });
      unlinkSync(out);
      console.log(new Date().toLocaleTimeString(), 'clip sent for alarm', q.alertId);
    }
  };
  setInterval(() => serveClips().catch((e) => console.error(e.message)), 30_000).unref();
  for await (const { t, rgb } of frames(source, fps)) {
    const events = count(await detect(rgb), t).map((e) => ({ ts: live ? Date.now() : started + e.t * 1000, type: TYPE[e.cls], confidence: 0.6, video: e.t }));
    if (!events.length) continue;
    pours.push(...events);
    console.log(new Date().toLocaleTimeString(), 'bar:', events.map((e) => e.type).join(', '));
    await send('/api/edge/dispense', { cameraId: camera.id, events });
  }
  if (!live) await serveClips(); // a test file ends before the first timed check
}

async function floorLoop(detect, camera, source) {
  const zones = camera.zones.filter((z) => z.tableId);
  if (!zones.length) return console.error(`Camera "${camera.name}" has no table zones yet: draw them in Sala.`);
  const update = tableOccupancy(zones.map((z) => z.box), { ignore: ignored(camera) });
  let sent = 0;
  for await (const { rgb } of frames(source, fps)) {
    const people = update(await detect(rgb));
    if (Date.now() - sent < 5000) continue;
    sent = Date.now();
    console.log(new Date().toLocaleTimeString(), 'floor:', people.map((n, i) => `T${zones[i].tableId}:${n}`).join(' '));
    await send('/api/edge/presence', { cameraId: camera.id, zones: zones.map((z, i) => ({ zoneId: z.id, people: people[i] })) });
  }
}

const config = await api('/api/edge/config');
if (!config.enabled) { console.error('Cameras are switched off in Sala.'); process.exit(1); }
// polygons drawn in Sala → bounding boxes
for (const c of config.cameras) for (const z of c.zones) {
  const xs = z.polygon.map((p) => p[0]), ys = z.polygon.map((p) => p[1]);
  z.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
}
const detect = await loadDetector(args.model || 'm');
let queue = Promise.resolve(); // one model, one inference at a time
const safe = (rgb) => (queue = queue.then(() => detect(Buffer.from(rgb))));
const jobs = [], seen = new Set();
for (const camera of config.cameras) {
  const source = args[camera.kind] || camera.streamUrl;
  if (!source || !['bar', 'floor'].includes(camera.kind)) continue;
  seen.add(camera.id);
  jobs.push(camera.kind === 'bar' ? barLoop(safe, camera, source, /^rtsp/i.test(source) ? recorder(source) : null) : floorLoop(safe, camera, source));
}
if (!jobs.length) { console.error('No camera with a video source. Add cameras in Sala or pass --bar / --floor.'); process.exit(1); }
const beat = () => send('/api/edge/heartbeat', { cameras: [...seen].map((id) => ({ id, ok: true })) });
await beat();
const heart = setInterval(beat, 60_000);
await Promise.all(jobs.map((j) => j.catch((e) => console.error(e.message))));
clearInterval(heart);
process.exit(0);
