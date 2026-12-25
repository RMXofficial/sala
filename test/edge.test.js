import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barCounter, tableOccupancy, nms } from '../edge/lib.js';

const glass = (x, score = 0.9, cls = 'cup') => ({ cls, score, box: [x, 0.5, 0.08, 0.15] });
const person = (x, y) => ({ cls: 'person', score: 0.9, box: [x, y, 0.12, 0.3] });
const feed = (count, frames) => frames.reduce((n, dets, i) => n + count(dets, i / 4).length, 0);

test('one glass counts once, even when the model changes its mind about what it is', () => {
  const frames = Array.from({ length: 40 }, (_, i) => [glass(0.4, 0.9, i % 3 ? 'cup' : 'wine glass'), glass(0.405, 0.7, 'wine glass')]);
  assert.equal(feed(barCounter(), frames), 1);
});
test('a hand passing in front does not count the glass twice; a second glass elsewhere does count', () => {
  const frames = [...Array(10).fill([glass(0.3)]), ...Array(8).fill([]), ...Array(10).fill([glass(0.31)]), ...Array(10).fill([glass(0.31), glass(0.7)])];
  assert.equal(feed(barCounter(), frames), 2);
});
test('flickers, weak detections, shelf bottles and things outside the counter are ignored', () => {
  const zone = [0, 0.4, 0.5, 0.4];
  assert.equal(feed(barCounter({ zone }), [[glass(0.2)], [], [], [], [], []]), 0);
  assert.equal(feed(barCounter({ zone }), Array(20).fill([glass(0.2, 0.4), glass(0.8), { cls: 'bottle', score: 0.95, box: [0.1, 0.5, 0.05, 0.2] }])), 0);
});
test('a person belongs to one table only, and a passer-by does not make it busy', () => {
  const zones = [[0, 0.4, 0.3, 0.4], [0.3, 0.4, 0.3, 0.4]];
  const update = tableOccupancy(zones);
  let out;
  for (let i = 0; i < 9; i++) out = update([person(0.22, 0.4)]); // overlaps both zones
  assert.equal(out.reduce((a, b) => a + b, 0), 1);
  const u2 = tableOccupancy(zones);
  for (let i = 0; i < 9; i++) out = u2(i === 4 ? [person(0.05, 0.4)] : []);
  assert.deepEqual(out, [0, 0]);
});
test('people seen in an ignored area (a mirror) do not make a table busy', () => {
  const update = tableOccupancy([[0, 0.4, 0.3, 0.5]], { ignore: [[0, 0.3, 0.15, 0.4]] });
  let out;
  for (let i = 0; i < 9; i++) out = update([person(0, 0.4)]);
  assert.deepEqual(out, [0]);
});
test('overlapping boxes collapse to the strongest', () => assert.equal(nms([glass(0.4, 0.5), glass(0.41, 0.9)]).length, 1));
test('synthetic noisy scenes: every drink counted once, table states match', async () => {
  const { evaluateBar, evaluateTables } = await import('../edge/synthetic.js');
  assert.deepEqual(evaluateBar(1), { expected: 3, counted: 3 });
  assert.deepEqual(evaluateTables(1), { right: 10, total: 10 });
});
