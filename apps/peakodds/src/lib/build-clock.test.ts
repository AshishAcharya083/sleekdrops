import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildNow } from './build-clock.ts';

test('every page in one build reads the moment the build first read the clock', () => {
  const first = buildNow(() => Date.parse('2026-12-18T11:00:00Z'));
  const later = buildNow(() => Date.parse('2026-12-18T11:05:00Z'));

  assert.equal(first.toISOString(), '2026-12-18T11:00:00.000Z');
  assert.equal(later.toISOString(), '2026-12-18T11:00:00.000Z');
});

test('a page that changes the date it was given leaves the build clock alone', () => {
  const built = buildNow().getTime();
  buildNow().setUTCFullYear(1999);
  assert.equal(buildNow().getTime(), built);
});
