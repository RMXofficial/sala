#!/usr/bin/env node
// Edge-agent SIMULATOR: speaks the same API as the real on-site agent, but invents the detections.
// Use it to demo and test modules 19–21 without cameras:
//   node scripts/edge-sim.js --url http://localhost:3600 --token <edge device token> [--theft] [--once]
// --theft makes the "bar camera" see more beers than were ordered, to trigger the mismatch alarm.
const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true] : null)).filter(Boolean));
const BASE = String(args.url || 'http://localhost:3600').replace(/\/$/, '');
const TOKEN = args.token || process.env.EDGE_TOKEN;
if (!TOKEN) { console.error('Missing --token (create one in the app: Камери → Поставување → Локален компјутер)'); process.exit(1); }

const api = async (path, body) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Device': TOKEN }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error || ''}`);
  return j;
};
const rnd = (n) => Math.floor(Math.random() * n);
const state = new Map(); // zoneId -> people

async function step() {
  const cfg = await api('/api/edge/config');
  await api('/api/edge/heartbeat', { cameras: cfg.cameras.map((c) => ({ id: c.id, ok: true })) });
  if (!cfg.enabled) { console.log('cameras disabled in the app; heartbeat only'); return; }
  for (const c of cfg.cameras) {
    if (c.kind === 'floor') {
      const zones = c.zones.filter((z) => z.tableId).map((z) => {
        let p = state.get(z.id) ?? 0;
        if (p === 0 && Math.random() < 0.15) p = 1 + rnd(4);       // guests arrive
        else if (p > 0 && Math.random() < 0.08) p = 0;               // guests leave
        state.set(z.id, p);
        return { zoneId: z.id, people: p };
      });
      if (zones.length) await api('/api/edge/presence', { cameraId: c.id, zones });
      for (const z of zones.filter((x) => x.people > 0)) if (Math.random() < 0.3) await api('/api/edge/table-estimate', { zoneId: z.zoneId, glasses: z.people + rnd(2), plates: rnd(z.people + 1) });
    }
    if (c.kind === 'bar') {
      const events = [];
      const n = rnd(3) + (args.theft ? 2 : 0);
      for (let i = 0; i < n; i++) events.push({ ts: Date.now() - rnd(60_000), type: args.theft && i < 2 ? 'beer' : cfg.drinkTypes[rnd(cfg.drinkTypes.length)], confidence: 0.7 + Math.random() * 0.3 });
      if (events.length) await api('/api/edge/dispense', { cameraId: c.id, events });
    }
    if (c.kind === 'entrance' && Math.random() < 0.5) await api('/api/edge/entrance', { count: 1 + rnd(3) });
  }
  console.log(new Date().toLocaleTimeString(), 'sent', [...state.values()].filter(Boolean).length, 'occupied zones');
}

await step();
if (!args.once) setInterval(() => step().catch((e) => console.error(e.message)), Number(args.every || 10) * 1000);
