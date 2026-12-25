#!/usr/bin/env node
// Runs the detector over your own labelled clips and reports how often the counting rules are right.
// No footage or labels ship with this repository: bring a truth file and a folder of .mp4 clips.
//   node edge/eval.js --truth truth.json --videos ./clips [--models s,m]
//
// truth.json (boxes are [x, y, w, h] as fractions of the frame):
//   { "bar":    { "clip-a": { "drinks": 2, "zone": [0, 0.4, 1, 0.4] } },
//     "tables": { "clip-b": { "zones": [[0.1, 0.5, 0.2, 0.3]], "ignore": [], "at": [[1, [1]], [4, [0]]] } } }
//   "at" lists [second, [state per zone]] with 1 = occupied, 0 = free, null = do not score.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadDetector, frames } from './detector.js';
import { barCounter, tableOccupancy } from './lib.js';

const arg = (name, fallback) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback);
if (!arg('truth') || !arg('videos')) { console.error('Usage: node edge/eval.js --truth truth.json --videos <folder> [--models s,m]'); process.exit(1); }
const truth = JSON.parse(readFileSync(arg('truth'), 'utf8'));
const FPS = 4;

function scoreTables(cfg, dets) {
  const update = tableOccupancy(cfg.zones, { ignore: cfg.ignore });
  let right = 0, total = 0, falseBusy = 0, falseFree = 0, next = 0;
  for (const { t, d } of dets) {
    const people = update(d);
    if (next < cfg.at.length && t >= cfg.at[next][0]) {
      cfg.at[next++][1].forEach((want, i) => {
        if (want === null) return;
        total++;
        const got = people[i] > 0 ? 1 : 0;
        if (got === want) right++; else if (got) falseBusy++; else falseFree++;
      });
    }
  }
  return { right, total, falseBusy, falseFree };
}

for (const model of arg('models', 'm').split(',')) {
  const detect = await loadDetector(model);
  const run = async (name) => {
    const file = join(arg('videos'), `${name}.mp4`);
    if (!existsSync(file)) { console.error(`Missing clip: ${file}`); process.exit(1); }
    const out = [];
    for await (const { t, rgb } of frames(file, FPS)) out.push({ t, d: await detect(rgb) });
    return out;
  };
  console.log(`\nD-FINE ${model.toUpperCase()}`);
  for (const [name, cfg] of Object.entries(truth.bar || {})) {
    const count = barCounter({ zone: cfg.zone });
    const got = (await run(name)).reduce((n, { t, d }) => n + count(d, t).length, 0);
    console.log(`  bar    ${name.padEnd(16)} counted ${got}, real ${cfg.drinks}`);
  }
  for (const [name, cfg] of Object.entries(truth.tables || {})) {
    const r = scoreTables(cfg, await run(name));
    console.log(`  tables ${name.padEnd(16)} ${r.right}/${r.total} correct (false busy ${r.falseBusy}, false free ${r.falseFree})`);
  }
}
