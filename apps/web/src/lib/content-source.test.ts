import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SLEEKDROPS_PLATFORM_ID, affiliateLinksFilter, postsFilter } from './content-source.mjs';

test('the site id matches the agent platform id that tags SleekDrops rows', () => {
  assert.equal(SLEEKDROPS_PLATFORM_ID, 'sleekdrops');
});

test('the posts read asks for published SleekDrops posts only', () => {
  assert.equal(postsFilter(), 'status=eq.published&platform_id=eq.sleekdrops');
});

test('the affiliate links read asks for SleekDrops links only', () => {
  assert.equal(affiliateLinksFilter(), 'platform_id=eq.sleekdrops');
});
