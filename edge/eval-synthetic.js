#!/usr/bin/env node
// Regression check of the counting rules on synthetic detections. It says nothing about model accuracy.
//   npm run eval
import { evaluateBar, evaluateTables } from './synthetic.js';

for (let seed = 1; seed <= 10; seed++) {
  const bar = evaluateBar(seed), tables = evaluateTables(seed);
  console.log(`seed ${String(seed).padStart(2)}  drinks counted ${bar.counted}/${bar.expected}  table states ${tables.right}/${tables.total}`);
}
