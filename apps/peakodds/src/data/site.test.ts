import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BYLINE_NAME, SITE_DESCRIPTION, SITE_SPORTS } from './site.ts';

test('the site description fits a meta description without truncation', () => {
  assert.ok(SITE_DESCRIPTION.length <= 160, `${SITE_DESCRIPTION.length} characters`);
});

test("the byline is the agent's PunterGang byline", () => {
  // The same literal as apps/agent/src/platform/peakodds/peakodds.test.ts.
  assert.equal(BYLINE_NAME, 'PunterGang Editorial Team');
});

test('the sports match the agent\'s PeakOdds categories', () => {
  // The same literals as apps/agent/src/platform/peakodds/peakodds.test.ts.
  assert.deepEqual(SITE_SPORTS, [
    'AFL',
    'NRL',
    'Cricket',
    'Football',
    'Rugby Union',
    'Basketball',
    'Tennis',
    'Golf',
    'NFL',
    'Combat Sports',
  ]);
});
