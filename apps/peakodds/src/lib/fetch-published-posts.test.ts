import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEAKODDS_PLATFORM_ID, postsFilter } from './content-source.ts';
import { fetchPublishedPosts } from './fetch-published-posts.ts';
import { fakeDataApi } from './service-fakes.ts';

const SOURCE = { supabaseUrl: 'https://shared.supabase.co', publishableKey: 'sb_publishable_test' };

function peakoddsPost(slug: string) {
  return { slug, platform_id: PEAKODDS_PLATFORM_ID, status: 'published' };
}

test('every page of the posts query carries the PeakOdds and published filters and the post columns', async () => {
  const supabase = fakeDataApi({ posts: ['a', 'b'].map(peakoddsPost) });

  await fetchPublishedPosts(SOURCE, { fetch: supabase.fetch, pageSize: 2 });

  assert.equal(supabase.requests.length, 2);
  for (const { url } of supabase.requests) {
    assert.equal(url.pathname, '/rest/v1/posts');
    assert.match(url.searchParams.get('select') ?? '', /edition_id/);
    for (const [column, filter] of new URLSearchParams(postsFilter())) {
      assert.equal(url.searchParams.get(column), filter, `${url} keeps ${column}=${filter}`);
    }
  }
});

test('a SleekDrops post or a PeakOdds draft in the shared table never reaches the PeakOdds build', async () => {
  const supabase = fakeDataApi({
    posts: [
      peakoddsPost('afl-round-1-preview'),
      { slug: 'best-air-fryers', platform_id: 'sleekdrops', status: 'published' },
      { ...peakoddsPost('nrl-draft'), status: 'draft' },
    ],
  });

  const rows = await fetchPublishedPosts(SOURCE, { fetch: supabase.fetch });

  assert.deepEqual(rows, [peakoddsPost('afl-round-1-preview')]);
});
