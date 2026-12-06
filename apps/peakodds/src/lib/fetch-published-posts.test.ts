import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEAKODDS_PLATFORM_ID, postsFilter } from './content-source.ts';
import { contentSourceFromEnv, fetchPublishedPosts, FETCH_TIMEOUT_MS } from './fetch-published-posts.ts';
import { fakeDataApi } from './service-fakes.ts';

const SOURCE = { supabaseUrl: 'https://shared.supabase.co', publishableKey: 'sb_publishable_test' };
const SHARED_SETTINGS = { SUPABASE_URL: 'https://shared.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' };

function peakoddsPost(slug: string) {
  return { slug, platform_id: PEAKODDS_PLATFORM_ID, status: 'published' };
}

test('published posts are read a page at a time until a short page', async () => {
  const supabase = fakeDataApi(['a', 'b', 'c', 'd', 'e'].map(peakoddsPost));

  const rows = await fetchPublishedPosts(SOURCE, { fetch: supabase.fetch, pageSize: 2 });

  assert.deepEqual(
    rows.map((row) => (row as { slug: string }).slug),
    ['a', 'b', 'c', 'd', 'e'],
  );
  assert.deepEqual(
    supabase.requests.map(({ url }) => url.searchParams.get('offset')),
    ['0', '2', '4'],
  );
  const [first] = supabase.requests;
  assert.equal(first.url.origin + first.url.pathname, 'https://shared.supabase.co/rest/v1/posts');
  assert.equal(first.url.searchParams.get('order'), 'slug.asc');
  assert.equal(first.url.searchParams.get('limit'), '2');
  assert.match(first.url.searchParams.get('select') ?? '', /edition_id/);
  assert.deepEqual(first.init?.headers, { apikey: 'sb_publishable_test', Accept: 'application/json' });
  assert.ok(first.init?.signal instanceof AbortSignal, 'every request is bounded by a timeout');
});

test('every page of the posts query carries the PeakOdds and published filters', async () => {
  const supabase = fakeDataApi(['a', 'b'].map(peakoddsPost));

  await fetchPublishedPosts(SOURCE, { fetch: supabase.fetch, pageSize: 2 });

  assert.equal(supabase.requests.length, 2);
  for (const { url } of supabase.requests) {
    for (const [column, filter] of new URLSearchParams(postsFilter())) {
      assert.equal(url.searchParams.get(column), filter, `${url} keeps ${column}=${filter}`);
    }
  }
});

test('a SleekDrops post or a PeakOdds draft in the shared table never reaches the PeakOdds build', async () => {
  const supabase = fakeDataApi([
    peakoddsPost('afl-round-1-preview'),
    { slug: 'best-air-fryers', platform_id: 'sleekdrops', status: 'published' },
    { ...peakoddsPost('nrl-draft'), status: 'draft' },
  ]);

  const rows = await fetchPublishedPosts(SOURCE, { fetch: supabase.fetch });

  assert.deepEqual(rows, [peakoddsPost('afl-round-1-preview')]);
});

test('a full last page is followed by one more request that comes back empty', async () => {
  const supabase = fakeDataApi(['a', 'b'].map(peakoddsPost));
  assert.equal((await fetchPublishedPosts(SOURCE, { fetch: supabase.fetch, pageSize: 2 })).length, 2);
  assert.equal(supabase.requests.length, 2);
});

test('a refused query fails naming the service, the query and the status, with Supabase’s answer', async () => {
  const fetch = async () => new Response('{"message":"permission denied for table posts"}', { status: 401 });
  await assert.rejects(fetchPublishedPosts(SOURCE, { fetch }), {
    message: 'Supabase posts query failed (HTTP 401): {"message":"permission denied for table posts"}',
  });
});

test('a refused query quotes no more than 300 characters of an HTML error page', async () => {
  const page = `<!DOCTYPE html><html><body>${'Bad gateway. '.repeat(400)}</body></html>`;
  const fetch = async () => new Response(page, { status: 502 });
  await assert.rejects(fetchPublishedPosts(SOURCE, { fetch }), {
    message: `Supabase posts query failed (HTTP 502): ${page.slice(0, 300).trim()}`,
  });
});

test('a query that times out fails naming the limit', async () => {
  const fetch = async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  await assert.rejects(fetchPublishedPosts(SOURCE, { fetch }), {
    message: `Supabase did not answer the posts query within ${FETCH_TIMEOUT_MS} ms`,
  });
});

test('the content source comes from the shared Supabase settings, without a trailing slash', () => {
  assert.deepEqual(
    contentSourceFromEnv({ SUPABASE_URL: ' https://shared.supabase.co/ ', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' }),
    SOURCE,
  );
});

test('missing or empty shared Supabase settings fail the build naming both variables', () => {
  const bothNamed = /needs both SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY/;
  for (const [env, missing] of [
    [{}, 'SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY'],
    [{ ...SHARED_SETTINGS, SUPABASE_PUBLISHABLE_KEY: '' }, 'SUPABASE_PUBLISHABLE_KEY'],
    [{ ...SHARED_SETTINGS, SUPABASE_URL: '  ' }, 'SUPABASE_URL'],
  ] as const) {
    assert.throws(
      () => contentSourceFromEnv(env),
      (error: Error) => error.message.startsWith(`Missing ${missing}.`) && bothNamed.test(error.message),
    );
  }
});
