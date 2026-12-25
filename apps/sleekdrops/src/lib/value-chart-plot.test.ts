import { test } from 'node:test';
import assert from 'node:assert/strict';

import { niceTicks } from './value-chart-plot.ts';

test('price ticks are round steps that cover every price', () => {
  const ticks = niceTicks(78, 240, 5);

  assert.deepEqual(ticks, [50, 100, 150, 200, 250]);
});

test('a short axis over a wide span still lands on round steps that cover it', () => {
  assert.deepEqual(niceTicks(78, 240.2, 3), [0, 200, 400]);
  assert.deepEqual(niceTicks(78, 240.2, 4), [0, 100, 200, 300]);
});

test('score ticks never run past the top of the 0 to 5 scale', () => {
  assert.deepEqual(niceTicks(0, 5, 5, 0, 5), [0, 2.5, 5]);
  assert.deepEqual(niceTicks(4.2, 4.9, 5, 0, 5), [4.2, 4.4, 4.6, 4.8, 5]);
});

test('an axis whose values are all equal still has at least three ticks around them', () => {
  const ticks = niceTicks(120, 120, 5);

  assert.ok(ticks.length >= 3, `got ${ticks.join(', ')}`);
  assert.ok(ticks[0] < 120 && ticks[ticks.length - 1] > 120);
});
