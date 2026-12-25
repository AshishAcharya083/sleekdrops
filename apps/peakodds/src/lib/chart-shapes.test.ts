import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineSwatch, pointsOf, round1, INK } from './chart-shapes.ts';

test('coordinates are cut to one decimal place', () => {
  assert.equal(round1(12.345), 12.3);
  assert.equal(pointsOf([
    [1.26, 2],
    [3, 4.04],
  ]), '1.3,2 3,4');
});

test('a key line swatch draws one line per stroke across the same width', () => {
  const swatch = lineSwatch([{ stroke: INK, strokeWidth: 5 }, { stroke: INK, strokeWidth: 2, dash: '6 4' }]);
  assert.equal(swatch.shapes.length, 2);
  assert.ok(swatch.shapes.every((shape) => shape.kind === 'line'));
});
