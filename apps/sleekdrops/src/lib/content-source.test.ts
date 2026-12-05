import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SLEEKDROPS_PLATFORM_ID,
  affiliateLinksFilter,
  filtersBeforeSharedTables,
  postsFilter,
} from './content-source.mjs';

test('the site id matches the agent platform id that tags SleekDrops rows', () => {
  assert.equal(SLEEKDROPS_PLATFORM_ID, 'sleekdrops');
});

test('the posts read asks for published SleekDrops posts only', () => {
  assert.equal(postsFilter(), 'status=eq.published&platform_id=eq.sleekdrops');
});

test('the affiliate links read asks for SleekDrops links only', () => {
  assert.equal(affiliateLinksFilter(), 'platform_id=eq.sleekdrops');
});

const MISSING_COLUMN_BODY =
  '{"code":"42703","details":null,"hint":null,"message":"column posts.platform_id does not exist"}';

test('a table without the platform_id column yet is read without the site filter', () => {
  assert.equal(filtersBeforeSharedTables(400, MISSING_COLUMN_BODY, postsFilter()), 'status=eq.published');
  assert.equal(filtersBeforeSharedTables(400, MISSING_COLUMN_BODY, affiliateLinksFilter()), '');
});

test('any other failed read keeps failing instead of dropping the site filter', () => {
  const otherColumn = '{"code":"42703","details":null,"hint":null,"message":"column posts.status does not exist"}';
  assert.equal(filtersBeforeSharedTables(400, otherColumn, postsFilter()), null);
  assert.equal(filtersBeforeSharedTables(401, MISSING_COLUMN_BODY, postsFilter()), null);
  assert.equal(filtersBeforeSharedTables(500, MISSING_COLUMN_BODY, postsFilter()), null);
  assert.equal(filtersBeforeSharedTables(400, '<html>Bad Gateway</html>', postsFilter()), null);
});

test('a read already without the site filter is never retried', () => {
  assert.equal(filtersBeforeSharedTables(400, MISSING_COLUMN_BODY, 'status=eq.published'), null);
});
