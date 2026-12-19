import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advertisingFilter, affiliateLinksFilter, PEAKODDS_PLATFORM_ID, postsFilter } from './content-source.ts';

test('the platform id matches the one the agent publishes PeakOdds posts under', () => {
  // The same literal as apps/agent/src/platform/peakodds/peakodds.test.ts.
  assert.equal(PEAKODDS_PLATFORM_ID, 'peakodds');
});

test('posts are read only where they are PeakOdds rows and published', () => {
  assert.equal(postsFilter(), 'platform_id=eq.peakodds&status=eq.published');
});

test('affiliate links are read only where they are PeakOdds rows', () => {
  assert.equal(affiliateLinksFilter(), 'platform_id=eq.peakodds');
});

test('Advertising settings are read only where they are PeakOdds rows', () => {
  assert.equal(advertisingFilter(), 'platform_id=eq.peakodds');
});
