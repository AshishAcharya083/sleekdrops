import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatIsoDay, formatMedium, formatSydneyDay, formatSydneyTime, plural, possessive } from './format.ts';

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

test('a moment prints in Sydney with AEDT in summer and AEST in winter', () => {
  assert.equal(formatSydneyTime(new Date('2026-12-27T06:05:00Z')), '27 Dec, 5:05 pm AEDT');
  assert.equal(formatSydneyTime(new Date('2026-06-15T01:30:00Z')), '15 June, 11:30 am AEST');
});

test("a moment's day is the Sydney calendar day, even when it is still the day before in UTC", () => {
  assert.equal(formatSydneyDay(new Date('2026-12-27T20:05:00Z')), '28 Dec 2026');
});

test('a possessive adds a bare apostrophe after a final s and apostrophe s otherwise', () => {
  assert.equal(possessive('JB Hi-Fi'), "JB Hi-Fi's");
  assert.equal(possessive('Sample Electronics'), "Sample Electronics'");
  assert.equal(possessive('BIG W'), "BIG W's");
});
