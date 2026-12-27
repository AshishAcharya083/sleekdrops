import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SLEEKDROPS_PLATFORM_ID,
  affiliateLinksFilter,
  dealsFilter,
  filtersBeforeSharedTables,
  isTableNotCreatedYet,
  listableDeals,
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

test('the deals read asks for live SleekDrops deals only', () => {
  assert.equal(dealsFilter(), 'status=eq.live&platform_id=eq.sleekdrops');
});

test('a deal is listed only when its /go/ link has an affiliate_links row', () => {
  const linked = { slug: 'kettle-drop', go_slug: 'jb-kettle' };
  const unlinked = { slug: 'toaster-drop', go_slug: 'missing-link' };
  assert.deepEqual(listableDeals([linked, unlinked], new Set(['jb-kettle'])), {
    listed: [linked],
    unlinked: [unlinked],
  });
});

test('no deals list nothing and leave nothing out', () => {
  assert.deepEqual(listableDeals([], new Set(['jb-kettle'])), { listed: [], unlinked: [] });
});

test('a deals table the Data API does not know yet reads as not created', () => {
  const schemaCache =
    '{"code":"PGRST205","details":null,"hint":"Perhaps you meant the table \'public.posts\'","message":"Could not find the table \'public.deals\' in the schema cache"}';
  const postgres = '{"code":"42P01","details":null,"hint":null,"message":"relation \\"public.deals\\" does not exist"}';
  assert.equal(isTableNotCreatedYet('deals', 404, schemaCache), true);
  assert.equal(isTableNotCreatedYet('deals', 404, postgres), true);
});

test('any other failed deals read is not mistaken for a table not created yet', () => {
  const otherTable =
    '{"code":"PGRST205","details":null,"hint":null,"message":"Could not find the table \'public.deal_watch_items\' in the schema cache"}';
  const missing = '{"code":"PGRST205","details":null,"hint":null,"message":"Could not find the table \'public.deals\' in the schema cache"}';
  assert.equal(isTableNotCreatedYet('deals', 404, otherTable), false);
  assert.equal(isTableNotCreatedYet('deals', 401, missing), false);
  assert.equal(isTableNotCreatedYet('deals', 500, missing), false);
  assert.equal(isTableNotCreatedYet('deals', 404, '<html>Not Found</html>'), false);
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
