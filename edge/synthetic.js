// Synthetic detector output: scripted scenes with seeded noise, so the counting rules can be checked
// without a model, a camera or any footage. Every number here is made up.
import { barCounter, tableOccupancy } from './lib.js';

const FPS = 4;
function random(seed) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}
const glass = (x, score, cls = 'cup') => ({ cls, score, box: [x, 0.5, 0.08, 0.15] });
const person = (x, score = 0.9) => ({ cls: 'person', score, box: [x, 0.4, 0.12, 0.3] });

/** Bar scene: glasses placed at different moments, seen with jitter and dropped frames. */
function barScene(rand, placements, seconds = 30) {
  return Array.from({ length: seconds * FPS }, (_, i) => {
    const t = i / FPS;
    const d = placements
      .filter((p) => t >= p.from && t < p.to && rand() > 0.1) // 10% of sightings are lost
      .map((p) => glass(p.x + (rand() - 0.5) * 0.01, 0.7 + rand() * 0.25, rand() < 0.2 ? 'wine glass' : 'cup'));
    if (rand() < 0.03) d.push(glass(rand(), 0.8)); // a one-frame false detection
    return { t, d };
  });
}

/** Table scene: two tables, people sitting for a while, a passer-by and dropped frames. */
function tableScene(rand, visits, seconds = 30) {
  return Array.from({ length: seconds * FPS }, (_, i) => {
    const t = i / FPS;
    const d = visits.filter((v) => t >= v.from && t < v.to && rand() > 0.1).map((v) => person(v.x + (rand() - 0.5) * 0.01));
    return { t, d };
  });
}

export function evaluateBar(seed = 1) {
  const placements = [{ x: 0.1, from: 2, to: 9 }, { x: 0.4, from: 8, to: 20 }, { x: 0.7, from: 18, to: 29 }];
  const count = barCounter();
  const counted = barScene(random(seed), placements).reduce((n, { t, d }) => n + count(d, t).length, 0);
  return { expected: placements.length, counted };
}

export function evaluateTables(seed = 1) {
  const zones = [[0, 0.4, 0.3, 0.4], [0.5, 0.4, 0.3, 0.4]];
  const visits = [{ x: 0.08, from: 0, to: 15 }, { x: 0.58, from: 10, to: 30 }, { x: 0.55, from: 3, to: 3.5 /* passer-by */ }];
  // [second, expected occupancy per table], sampled away from arrivals and departures
  const checks = [[4, [1, 0]], [8, [1, 0]], [13, [1, 1]], [20, [0, 1]], [28, [0, 1]]];
  const update = tableOccupancy(zones);
  let right = 0, next = 0;
  for (const { t, d } of tableScene(random(seed), visits)) {
    const people = update(d);
    if (next < checks.length && t >= checks[next][0]) checks[next++][1].forEach((want, i) => { if ((people[i] > 0 ? 1 : 0) === want) right++; });
  }
  return { right, total: checks.length * zones.length };
}
