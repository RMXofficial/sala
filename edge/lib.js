// Pure detection logic: boxes are [x, y, w, h] as fractions of the frame. No I/O here, so it can be tested.
// Bottles are left out by default: on a bar camera almost every "bottle" is stock on the shelf, not a drink served.
// Bottled drinks are reconciled by the stock count instead.
export const DRINKS = ['cup', 'wine glass'];

export function iou(a, b) {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  const inter = Math.max(0, w) * Math.max(0, h);
  return inter / (a[2] * a[3] + b[2] * b[3] - inter || 1);
}
/** Keep the strongest of overlapping boxes, ignoring class (one glass is often both "cup" and "wine glass"). */
export function nms(dets, limit = 0.5) {
  const out = [];
  for (const d of [...dets].sort((a, b) => b.score - a.score)) if (!out.some((o) => iou(o.box, d.box) > limit)) out.push(d);
  return out;
}
/** Drop what is seen in areas the installer marked as not real: mirrors, windows onto the street, TV screens. */
export const outside = (dets, areas) => (areas.length ? dets.filter((d) => !areas.some((a) => inside(d.box, a))) : dets);
export const inside = ([x, y, w, h], zone) => {
  const cx = x + w / 2, cy = y + h / 2;
  return cx >= zone[0] && cx <= zone[0] + zone[2] && cy >= zone[1] && cy <= zone[1] + zone[3];
};

/**
 * Counts drinks handed out. A drink counts once, after it has been visible inside the serving zone for `minSeconds`.
 * A lost one is remembered for `memorySeconds`, so a hand passing in front does not count it twice.
 * The defaults lean towards missing a drink rather than inventing one: a false alarm accuses a person.
 */
export function barCounter({ zone = [0, 0, 1, 1], minScore = 0.6, minSeconds = 1.5, memorySeconds = 5, maxSize = 0.6, classes = DRINKS, ignore = [] } = {}) {
  let tracks = [], nextId = 1;
  return function update(dets, t) {
    const found = nms(outside(dets, ignore).filter((d) => classes.includes(d.cls) && d.score >= minScore && d.box[3] <= maxSize && inside(d.box, zone)));
    const free = new Set(tracks);
    const counted = [];
    for (const d of found) {
      let best = null, bestScore = 0.15;
      for (const tr of free) {
        const dist = Math.hypot(tr.box[0] + tr.box[2] / 2 - d.box[0] - d.box[2] / 2, tr.box[1] + tr.box[3] / 2 - d.box[1] - d.box[3] / 2);
        const s = Math.max(iou(tr.box, d.box), (1 - dist / 0.12) * 0.5);
        if (s > bestScore) { best = tr; bestScore = s; }
      }
      if (!best) tracks.push((best = { id: nextId++, first: t, seen: 0, votes: {}, counted: false }));
      free.delete(best);
      Object.assign(best, { box: d.box, last: t });
      best.seen++;
      best.votes[d.cls] = (best.votes[d.cls] || 0) + d.score;
      if (!best.counted && t - best.first >= minSeconds && best.seen >= 3) {
        best.counted = true;
        counted.push({ id: best.id, t, cls: Object.entries(best.votes).sort((a, b) => b[1] - a[1])[0][0] });
      }
    }
    // unconfirmed flickers are dropped quickly, confirmed drinks are remembered longer
    tracks = tracks.filter((tr) => t - tr.last <= (tr.counted ? memorySeconds : 1));
    return counted;
  };
}

/**
 * People per table zone. Each person belongs to at most one table: the one that covers most of the lower 60% of
 * their body, and at least a third of it, so someone standing next to a table does not take it. The median over the last `window` frames removes passers-by and flicker.
 */
export function tableOccupancy(zones, { minScore = 0.45, window = 9, minCover = 0.35, ignore = [] } = {}) {
  const hist = zones.map(() => []);
  return function update(dets) {
    const counts = zones.map(() => 0);
    for (const d of nms(outside(dets, ignore).filter((x) => x.cls === 'person' && x.score >= minScore), 0.7)) {
      const [x, y, w, h] = d.box;
      const low = [x, y + h * 0.4, w, h * 0.6];
      let best = -1, cover = minCover;
      zones.forEach((z, i) => {
        const ow = Math.min(low[0] + low[2], z[0] + z[2]) - Math.max(low[0], z[0]);
        const oh = Math.min(low[1] + low[3], z[1] + z[3]) - Math.max(low[1], z[1]);
        const c = (Math.max(0, ow) * Math.max(0, oh)) / (low[2] * low[3] || 1);
        if (c > cover) { cover = c; best = i; }
      });
      if (best >= 0) counts[best]++;
    }
    return counts.map((n, i) => {
      const h = hist[i];
      h.push(n);
      if (h.length > window) h.shift();
      return [...h].sort((a, b) => a - b)[Math.floor(h.length / 2)];
    });
  };
}
