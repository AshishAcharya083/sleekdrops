import { test } from 'node:test';
import assert from 'node:assert/strict';

import { niceTicks, valueChartPlots } from './value-chart-plot.ts';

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

test('equal scores at the top or bottom of the scale still get ticks inside 0 to 5', () => {
  for (const score of [5, 4.6, 0]) {
    const ticks = niceTicks(score, score, 5, 0, 5);

    assert.ok(ticks.length >= 3, `${score}: got ${ticks.join(', ')}`);
    assert.ok(ticks[0] >= 0 && ticks[ticks.length - 1] <= 5, `${score}: got ${ticks.join(', ')}`);
    assert.ok(ticks[0] <= score && score <= ticks[ticks.length - 1], `${score}: got ${ticks.join(', ')}`);
  }
});

test('a value chart whose products all share a top score is still drawn', () => {
  const points = [129, 179, 249].map((price, i) => ({ label: `Speaker ${i + 1}`, price, score: 4.6, isPick: i === 0 }));

  assert.equal(valueChartPlots(points, 'AUD').length, 2);
});
