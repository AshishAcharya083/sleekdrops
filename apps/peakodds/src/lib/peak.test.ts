import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peakShape } from './peak.ts';

test('the summit height is the implied chance on a fixed 0 to 100% scale', () => {
  assert.equal(peakShape(100).summitY, 4);
  assert.equal(peakShape(50).summitY, 27);
  assert.equal(peakShape(48).summitY, 27.92);
  assert.equal(peakShape(0).summitY, 50);
});

test('a 48% peak is drawn with its ridge and crosses four contour bands', () => {
  const peak = peakShape(48);
  assert.equal(peak.points, '0,50 13,38.96 20,42.05 36,27.92 49,39.4 55,41.17 64,50');
  assert.equal(peak.bands, 'M5.4 45.4H59.3M10.8 40.8H17.2M21.4 40.8H53.7M26.6 36.2H45.4M31.8 31.6H40.2');
  assert.equal(new Set(peak.bands.match(/ \d+\.\dH/g)).size, 4);
});

test('a long shot below 10% has no contour band', () => {
  assert.equal(peakShape(8).bands, '');
});

test('a chance outside 0 to 100% is refused', () => {
  for (const chance of [-1, 101, Number.NaN]) assert.throws(() => peakShape(chance), RangeError);
});
