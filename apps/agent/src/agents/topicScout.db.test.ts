// The scout's write path, against the real topics table: suggestions are filed
// against the platform and edition that were scouted, an event-bound one keeps
// its start time, and one whose start time cannot be trusted is not filed. And
// its sweep: which queries are kept to a period, and what the model reads.
//
// It needs the platform columns the multi-platform schema adds to `topics`
// (SLE-138's migration), and skips with that reason on a schema without them.
import '../lib/testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { poolSkip } from '../db/testProbe.js';

const { pool, q } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { UsageTracker } = await import('../llm/index.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { promptContextFromSeed } = await import('./context.js');
const { runTopicScout } = await import('./topicScout.js');
const { sleekdropsSeed } = await import('../platform/sleekdrops/index.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertPost } = await import('../db/testFixtures.js');
const { fakeSearchService } = await import('../tools/webSearchFake.js');

import type { StubbedCall } from '../llm/modelStub.js';

const databaseSkip = await poolSkip(pool);
const reachable = databaseSkip === false;
if (reachable) await migrate();
const scoped =
  reachable &&
  (
    await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.columns
       WHERE table_name = 'topics' AND column_name IN ('platform_id', 'edition_id', 'event_starts_at')`,
    )
  )[0].n === 3;
const skip = !reachable
  ? databaseSkip
  : scoped
    ? false
    : 'topics has no platform_id / edition_id / event_starts_at yet (SLE-138 migration)';

const ctx = promptContextFromSeed(sleekdropsSeed, 'au');
const RUN = `scout-test-${Date.now()}`;
const title = (name: string) => `${RUN} ${name}`;
const USED_SLUG = `scout-used-${Date.now()}`;
const inAWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().replace(/\.\d+Z$/, '+00:00');

after(async () => {
  if (scoped) await q('DELETE FROM topics WHERE title LIKE $1', [`${RUN}%`]);
  if (reachable) await q('DELETE FROM posts WHERE slug = $1', [USED_SLUG]);
  await pool.end();
});

test('suggestions are filed against the scouted platform and edition', { skip }, async () => {
  const calls: StubbedCall[] = [];
  const suggestion = (name: string, extra: Record<string, unknown> = {}) => ({
    title: title(name),
    category: 'Home',
    postType: 'guide',
    angle: 'a',
    keywords: ['k'],
    whyTrending: 'w',
    sources: ['https://example.com'],
    ...extra,
  });
  const inserted = await withModelStub(
    async (call) => {
      calls.push(call);
      return JSON.stringify({
        topics: [
          suggestion('plain'),
          suggestion('event', { eventStartsAt: inAWeek }),
          suggestion('started', { eventStartsAt: '2020-01-01T10:00:00+00:00' }),
          suggestion('no offset', { eventStartsAt: '2030-01-01T10:00:00' }),
          suggestion('not a category', { category: 'Racing' }),
          suggestion('unknown type', { postType: 'review' }),
        ],
      });
    },
    () => runTopicScout(ctx, 'm', new UsageTracker()),
  );

  assert.deepEqual(
    inserted.map((topic) => topic.title).sort(),
    [title('event'), title('plain'), title('unknown type')].sort(),
  );
  const rows = await q<{
    title: string;
    platform_id: string;
    edition_id: string;
    post_type: string;
    event_starts_at: Date | null;
  }>(
    `SELECT title, platform_id, edition_id, post_type, event_starts_at
     FROM topics WHERE title LIKE $1 ORDER BY title`,
    [`${RUN}%`],
  );
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.platform_id, 'sleekdrops');
    assert.equal(row.edition_id, 'au');
  }
  const byTitle = new Map(rows.map((row) => [row.title, row]));
  assert.equal(byTitle.get(title('event'))?.event_starts_at?.toISOString(), new Date(inAWeek).toISOString());
  assert.equal(byTitle.get(title('plain'))?.event_starts_at, null);
  assert.equal(byTitle.get(title('unknown type'))?.post_type, 'article', "the platform's first post type");

  // A second sweep is told what this platform already has, and files nothing twice.
  const again = await withModelStub(
    async (call) => {
      calls.push(call);
      return JSON.stringify({ topics: [suggestion('plain')] });
    },
    () => runTopicScout(ctx, 'm', new UsageTracker()),
  );
  assert.deepEqual(again, []);
  assert.match(calls[1].prompt, new RegExp(`  - ${title('plain')}`));
});

test('a suggestion keeps its keywords and sources as lists of text, however the model sent them', { skip }, async () => {
  const loose = { title: title('loose'), category: 'Home', postType: 'guide', angle: 'a', whyTrending: 'w' };
  const page = 'https://example.com/a';
  await withModelStub(
    async () => JSON.stringify({ topics: [{ ...loose, keywords: 'one, two', sources: [{ url: page }, null, page] }] }),
    () => runTopicScout(ctx, 'm', new UsageTracker()),
  );
  const rows = await q('SELECT keywords, sources FROM topics WHERE title = $1', [loose.title]);
  assert.deepEqual(rows, [{ keywords: ['one, two'], sources: [page] }]);
});

/** Scouts with these queries, each answered by one page: the period every search was kept to, and what the model read. */
async function sweepWith(scouted: ReturnType<typeof promptContextFromSeed>, pages: Record<string, string>) {
  const service = fakeSearchService(
    Object.fromEntries(Object.entries(pages).map(([query, url]) => [query, { results: [{ url, title: 'A page', content: 'Its text.' }] }])),
  );
  const scouting = {
    platform: { ...scouted.platform, scoutQueries: Object.keys(pages) },
    edition: { ...scouted.edition, scoutQueries: [] },
  };
  let prompt = '';
  await withModelStub(
    async (call) => {
      prompt = call.prompt;
      return JSON.stringify({ topics: [] });
    },
    () => runTopicScout(scouting, 'm', new UsageTracker(), null, { searxngUrl: 'http://searxng:8080', fetch: service.fetch }),
  );
  return {
    prompt,
    periods: service.requested.map(({ searchParams }) => [searchParams.get('q'), searchParams.get('time_range')]),
  };
}

// [repo.mirrored-code]: apps/admin/src/platform.test.ts (scoutQueriesHint) pins on
// which platforms an admin is told about the periods; change both together.
test('the sweep keeps each query to the period it names, and the model reads what it found', { skip }, async () => {
  const pages = {
    'trending products Australia this week': 'https://news.example/fan',
    'best selling gadgets this month': 'https://news.example/lamp',
    'how a warranty works': 'https://law.example/warranty',
  };

  for (const monetisation of ['amazon', 'none'] as const) {
    const { periods, prompt } = await sweepWith({ ...ctx, platform: { ...ctx.platform, monetisation } }, pages);

    assert.deepEqual(periods, [
      ['trending products Australia this week', 'week'],
      ['best selling gadgets this month', 'month'],
      ['how a warranty works', null],
    ]);
    for (const url of Object.values(pages)) assert.ok(prompt.includes(url), url);
  }
});

test("a betting platform's sweep has no period, so the leagues' own fixture pages stay in it", { skip }, async () => {
  const pages = {
    'AFL news and fixtures this week': 'https://league.example/fixture',
    'rugby union test fixtures this month': 'https://union.example/fixtures',
  };

  const { periods, prompt } = await sweepWith(promptContextFromSeed(peakoddsSeed, 'au'), pages);

  assert.deepEqual(periods, Object.keys(pages).map((query) => [query, null]));
  for (const url of Object.values(pages)) assert.ok(prompt.includes(url), url);
});

test('whether an event has started is read from the clock the scout is given', { skip }, async () => {
  const filedOn = (day: string) =>
    withModelStub(
      async () =>
        JSON.stringify({
          topics: [{ title: title('clock'), category: 'Home', postType: 'guide', eventStartsAt: '2026-06-02T10:00:00+00:00' }],
        }),
      () => runTopicScout(ctx, 'm', new UsageTracker(), null, { now: () => Date.parse(day) }),
    );

  assert.equal((await filedOn('2026-06-03')).length, 0);
  assert.equal((await filedOn('2026-06-01')).length, 1);
});

test("the list of topics already used holds only the scouting platform's posts", { skip }, async () => {
  await seedPlatforms();
  const sleekdropsTitle = title('SleekDrops published piece');
  const peakoddsTitle = title('PeakOdds published piece');
  await insertPost(q, {
    platform_id: 'sleekdrops',
    edition_id: 'au',
    slug: USED_SLUG,
    frontmatter_json: { title: sleekdropsTitle },
  });
  await insertPost(q, {
    platform_id: 'peakodds',
    edition_id: 'global',
    slug: USED_SLUG,
    frontmatter_json: { title: peakoddsTitle },
  });

  const avoidListOf = async (scouted: ReturnType<typeof promptContextFromSeed>) => {
    const calls: StubbedCall[] = [];
    await withModelStub(
      async (call) => {
        calls.push(call);
        return JSON.stringify({ topics: [] });
      },
      () => runTopicScout(scouted, 'm', new UsageTracker()),
    );
    return calls[0].prompt;
  };

  const sleekdrops = await avoidListOf(ctx);
  assert.ok(sleekdrops.includes(`  - ${sleekdropsTitle}`));
  assert.ok(!sleekdrops.includes(peakoddsTitle));

  const peakodds = await avoidListOf(promptContextFromSeed(peakoddsSeed, 'global'));
  assert.ok(peakodds.includes(`  - ${peakoddsTitle}`));
  assert.ok(!peakodds.includes(sleekdropsTitle));
});
