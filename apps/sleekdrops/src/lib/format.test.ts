import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatIsoDay, formatMedium, plural } from './format.ts';

test('a count of one takes the singular, and any other count the plural', () => {
  assert.equal(plural(1, 'review'), '1 review');
  assert.equal(plural(0, 'review'), '0 reviews');
  assert.equal(plural(3, 'review'), '3 reviews');
});

test('an irregular plural is given in full', () => {
  assert.equal(plural(2, 'published review', 'published reviews'), '2 published reviews');
  assert.equal(plural(2, 'search', 'searches'), '2 searches');
});

test('a date prints as the same calendar day in its text and in its machine-readable form', () => {
  const lateInTheDay = new Date('2025-03-03T23:30:00Z');
  assert.equal(formatMedium(lateInTheDay), 'Mar 3, 2025');
  assert.equal(formatIsoDay(lateInTheDay), '2025-03-03');
  assert.equal(formatIsoDay(new Date('2026-12-31')), '2026-12-31');
});
