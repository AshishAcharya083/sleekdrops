import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEAKODDS_PLATFORM_ID, PEAKODDS_SPORTS } from '../platform/peakodds/index.js';
import { SLEEKDROPS_PLATFORM_ID } from '../platform/sleekdrops/index.js';
import { slugify } from './contract.js';
import { isSitePage } from './sitePages.js';

// [repo.mirrored-code]: apps/peakodds/src/lib/edition-pages.test.ts holds the
// site's own pages to these same addresses.
test('PunterGang keeps the addresses of its sports, its calculators and its standing pages', () => {
  const pages = [
    ...PEAKODDS_SPORTS.map(slugify),
    'bet-calculator',
    'each-way-calculator',
    'lucky-15-calculator',
    'advertise',
    'best-betting-apps',
    'cookies',
    'privacy',
    'responsible-gambling',
  ];
  for (const slug of pages) assert.equal(isSitePage(PEAKODDS_PLATFORM_ID, slug), true, slug);
  for (const slug of ['afl-round-1-preview', 'how-each-way-bets-work', 'each-way-calculator-2']) {
    assert.equal(isSitePage(PEAKODDS_PLATFORM_ID, slug), false, slug);
  }
});

test('SleekDrops has nothing beside its articles', () => {
  assert.equal(isSitePage(SLEEKDROPS_PLATFORM_ID, 'privacy'), false);
});
