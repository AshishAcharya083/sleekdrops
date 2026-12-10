import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDecimalOdds, impliedChance, isDecimalOdds } from './odds.ts';

test('a decimal price is shown to two places', () => {
  assert.equal(formatDecimalOdds(2.1), '2.10');
  assert.equal(formatDecimalOdds(1.85), '1.85');
  assert.equal(formatDecimalOdds(12), '12.00');
});

test('the implied chance is 1 / odds rounded to a whole percent', () => {
  assert.equal(impliedChance(2.1), 48);
  assert.equal(impliedChance(1.85), 54);
  assert.equal(impliedChance(1.05), 95);
  assert.equal(impliedChance(12), 8);
  assert.equal(impliedChance(1.01), 99);
  assert.equal(impliedChance(2), 50);
});

test('odds at or below 1 and non-numbers are refused, never shown', () => {
  for (const odds of [1, 0.8, 0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(isDecimalOdds(odds), false, String(odds));
    assert.throws(() => formatDecimalOdds(odds), RangeError, String(odds));
    assert.throws(() => impliedChance(odds), RangeError, String(odds));
  }
  assert.equal(isDecimalOdds(1.01), true);
});

test('odds that would show as 1.00 are refused rather than shown as a certainty', () => {
  for (const odds of [1.004, 1.005]) {
    assert.equal(isDecimalOdds(odds), false, String(odds));
    assert.throws(() => formatDecimalOdds(odds), RangeError, String(odds));
    assert.throws(() => impliedChance(odds), RangeError, String(odds));
  }
  assert.equal(formatDecimalOdds(1.006), '1.01');
  assert.equal(impliedChance(1.006), 99);
});
