// A PeakOdds article can never reach SleekDrops: not its posts, not its
// rebuild, not its site, not its Facebook Page. Both platforms publish into
// the one pipeline database, so what keeps them apart there is the platform id
// every row carries. Run against a database of this file's own, so the
// PeakOdds fixture platform and the gate rows it flips cannot be seen by - or
// see - any other suite's.
//
// Every outside call is answered by a stub that records where it was sent;
// the assertions are about those destinations, and about which platform each
// post row landed under.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';

const database = scratchDatabase('agent_publish_target');
if (reachable) {
  await database.create();
  process.env.DATABASE_URL = database.url;
}

const SLEEKDROPS_ENV = {
  GITHUB_REPO: 'example/sleekdrops',
  SITE_URL: 'https://sleekdrops.example',
  GITHUB_TOKEN: 'test-github-token',
};
const PEAKODDS_ENV = {
  PEAKODDS_GITHUB_REPO: 'example/peakodds',
  PEAKODDS_SITE_URL: 'https://peakodds.example',
};
process.env.ADMIN_TOKEN = 'test-admin-token';
Object.assign(process.env, SLEEKDROPS_ENV, PEAKODDS_ENV);

const { pool, q, setSetting } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('./profiles.js');
const { runPublisher } = await import('../agents/publisher.js');
const { listPosts } = await import('../tools/contentStore.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { claimNextItem, enqueuePublishedArticle } = await import('../distribution/queue.js');
const { processItem } = await import('../distribution/worker.js');
const { connectChannel, ChannelAdminError } = await import('../distribution/admin.js');
const { registerProvider, unregisterProvider } = await import('../distribution/providers.js');
const { ChannelOwnedElsewhereError, upsertConnection } = await import('../distribution/channels.js');
const { toDistributionItem } = await import('../distribution/types.js');

import type { ArticleRow } from '../pipeline/types.js';
import type { DistributionQueueRow, SocialProvider } from '../distribution/types.js';

const PEAKODDS = 'peakodds';
const SLEEKDROPS = 'sleekdrops';

if (reachable) {
  await migrate();
  await seedPlatforms();
}

after(async () => {
  globalThis.fetch = realFetch;
  await pool.end();
  if (reachable) await database.drop();
});

// ── Outside calls, recorded ────────────────────────────────────────────────

interface Sent {
  url: string;
  method: string;
  body: string;
}

const realFetch = globalThis.fetch;

/** Answer every outside call as a success, and keep where each one went. */
function recordCalls(): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
    if (url.includes('api.github.com')) return new Response(null, { status: 204 });
    return Response.json({});
  }) as typeof fetch;
  return sent;
}

/** How many posts rows of `slug` each platform has in the pipeline database. */
async function postRows(slug: string): Promise<{ sleekdrops: number; peakodds: number }> {
  const count = async (platformId: string) =>
    Number(
      (await q<{ n: string }>('SELECT count(*) n FROM posts WHERE platform_id = $1 AND slug = $2', [platformId, slug]))[0]
        .n,
    );
  return { sleekdrops: await count(SLEEKDROPS), peakodds: await count(PEAKODDS) };
}

// ── Fixtures ───────────────────────────────────────────────────────────────

const BODY = 'The Swans are the pick at the line.';
/** A category and post type each platform publishes. */
const CATEGORY: Record<string, string> = { [SLEEKDROPS]: 'Tech', [PEAKODDS]: 'AFL' };
const POST_TYPE: Record<string, string> = { [SLEEKDROPS]: 'guide', [PEAKODDS]: 'preview' };

interface ArticleFields {
  slug?: string;
  eventStartsAt?: Date | null;
  oddsAsAt?: Date | null;
  editionId?: string;
  affiliateLinks?: Array<{ slug: string; default_url: string; note?: string }>;
}

/** A queued publish of a grand final preview for `platformId`, under a slug of its own unless given one. */
async function article(platformId: string, fields: ArticleFields = {}): Promise<ArticleRow> {
  return insertArticle({
    platform_id: platformId,
    edition_id: fields.editionId ?? 'au',
    category: CATEGORY[platformId],
    post_type: POST_TYPE[platformId],
    title: 'Grand final preview',
    slug: fields.slug ?? `grand-final-${randomUUID().slice(0, 8)}`,
    stage: 'publish',
    status: 'queued',
    draft_md: BODY,
    frontmatter: { title: 'Grand final preview', author: 'desk', pubDate: '2026-09-26' },
    affiliate_links: fields.affiliateLinks ? JSON.stringify(fields.affiliateLinks) : null,
    event_starts_at: fields.eventStartsAt ?? null,
    odds_as_at: fields.oddsAsAt ?? null,
  });
}

async function channel(platformId: string, provider: string): Promise<{ id: string; pageId: string }> {
  const pageId = `page-${randomUUID().slice(0, 8)}`;
  const [row] = await q<{ id: string }>(
    `INSERT INTO channel_connections (platform_id, provider, external_account_id, token_ref)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [platformId, provider, pageId, `channel-${pageId}`],
  );
  return { id: row.id, pageId };
}

async function queuedFor(articleId: string): Promise<Array<{ channel_connection_id: string }>> {
  return q('SELECT channel_connection_id FROM distribution_queue WHERE article_id = $1', [articleId]);
}

const uniqueProvider = () => `stub-isolation-${randomUUID().slice(0, 8)}`;

async function withEnv<T>(overrides: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// ── Publishing ─────────────────────────────────────────────────────────────

test("a PeakOdds article is written under PeakOdds' id and rebuilds PeakOdds' site only", { skip }, async () => {
  const sent = recordCalls();
  const piece = await article(PEAKODDS);
  const result = await runPublisher(piece);

  assert.equal(result.dispatched, true);
  assert.deepEqual(await postRows(piece.slug!), { sleekdrops: 0, peakodds: 1 }, 'never as a SleekDrops post');
  assert.deepEqual(
    sent.map((call) => [call.method, call.url, JSON.parse(call.body)]),
    [['POST', 'https://api.github.com/repos/example/peakodds/dispatches', { event_type: 'peakodds-content-updated' }]],
    "PeakOdds' own repository and event, never SleekDrops' content-updated",
  );
});

test('both platforms publish the same slugs into the one database, each keeping its own rows', { skip }, async () => {
  recordCalls();
  const slug = `grand-final-${randomUUID().slice(0, 8)}`;
  const linkSlug = `go-${slug}`;
  const link = (platformId: string) => ({ slug: linkSlug, default_url: `https://${platformId}.example/deal` });
  await runPublisher(await article(SLEEKDROPS, { slug, affiliateLinks: [link(SLEEKDROPS)] }));
  await runPublisher(await article(PEAKODDS, { slug, editionId: 'global', affiliateLinks: [link(PEAKODDS)] }));

  assert.deepEqual(
    await q('SELECT platform_id, edition_id FROM posts WHERE slug = $1 ORDER BY platform_id', [slug]),
    [
      { platform_id: PEAKODDS, edition_id: 'global' },
      { platform_id: SLEEKDROPS, edition_id: 'au' },
    ],
  );
  assert.deepEqual(
    await q('SELECT platform_id, default_url FROM affiliate_links WHERE slug = $1 ORDER BY platform_id', [linkSlug]),
    [
      { platform_id: PEAKODDS, default_url: 'https://peakodds.example/deal' },
      { platform_id: SLEEKDROPS, default_url: 'https://sleekdrops.example/deal' },
    ],
  );
  const listed = async (platformId: string) =>
    (await listPosts(platformId)).filter((post) => post.slug === slug).map((post) => post.slug);
  assert.deepEqual(await listed(SLEEKDROPS), [slug]);
  assert.deepEqual(await listed(PEAKODDS), [slug]);
});

test('a PeakOdds post carries the edition its article was written for', { skip }, async () => {
  recordCalls();
  const au = await article(PEAKODDS, { editionId: 'au' });
  const global = await article(PEAKODDS, { editionId: 'global' });
  await runPublisher(au);
  await runPublisher(global);

  const edition = async (slug: string) =>
    (await q<{ edition_id: string }>('SELECT edition_id FROM posts WHERE platform_id = $1 AND slug = $2', [PEAKODDS, slug]))[0]
      .edition_id;
  assert.equal(await edition(au.slug!), 'au');
  assert.equal(await edition(global.slug!), 'global');
});

test("a SleekDrops article still goes out under SleekDrops' id and repository dispatch", { skip }, async () => {
  const sent = recordCalls();
  const piece = await article(SLEEKDROPS);
  await runPublisher(piece);

  assert.deepEqual(await postRows(piece.slug!), { sleekdrops: 1, peakodds: 0 });
  assert.deepEqual(
    sent.map((call) => [call.url, JSON.parse(call.body)]),
    [['https://api.github.com/repos/example/sleekdrops/dispatches', { event_type: 'content-updated' }]],
  );
  const [post] = await q('SELECT event_starts_at, odds_as_at FROM posts WHERE platform_id = $1 AND slug = $2', [
    SLEEKDROPS,
    piece.slug,
  ]);
  assert.deepEqual(post, { event_starts_at: null, odds_as_at: null }, 'a piece tied to no event writes none');
});

test('a missing PeakOdds variable fails the publish, naming it, with nothing sent anywhere', { skip }, async () => {
  for (const name of Object.keys(PEAKODDS_ENV)) {
    const sent = recordCalls();
    const piece = await article(PEAKODDS);
    await withEnv({ [name]: undefined }, async () => {
      await assert.rejects(runPublisher(piece), {
        name: 'PublishTargetError',
        message: `publish target for peakodds: ${name} is not set`,
      });
    });
    assert.deepEqual(sent, [], `${name} missing: SleekDrops' values are never used instead`);
    assert.deepEqual(await postRows(piece.slug!), { sleekdrops: 0, peakodds: 0 });
  }
});

test("a PeakOdds target pointing at SleekDrops' site is refused", { skip }, async () => {
  const sent = recordCalls();
  const piece = await article(PEAKODDS);
  await withEnv({ PEAKODDS_SITE_URL: `${SLEEKDROPS_ENV.SITE_URL}/` }, async () => {
    await assert.rejects(runPublisher(piece), {
      name: 'PublishTargetError',
      message: "publish target for peakodds: PEAKODDS_SITE_URL names the same site as sleekdrops's SITE_URL",
    });
  });
  assert.deepEqual(sent, [], 'nothing was sent while the sites collide');
  assert.deepEqual(await postRows(piece.slug!), { sleekdrops: 0, peakodds: 0 }, 'and nothing was written');
});

test('an event-bound preview is refused after kick-off, naming the event time', { skip }, async () => {
  const kickOff = new Date('2026-09-26T04:30:00.000Z');
  const sent = recordCalls();
  const piece = await article(PEAKODDS, { eventStartsAt: kickOff, oddsAsAt: new Date('2026-09-25T22:00:00Z') });

  for (const now of [kickOff, new Date(kickOff.getTime() + 60_000)]) {
    await assert.rejects(
      runPublisher(piece, { now: () => now }),
      /refusing to publish: the event this piece previews started at 2026-09-26T04:30:00\.000Z/,
    );
  }
  assert.deepEqual(sent, [], 'no rebuild after kick-off');
  assert.deepEqual(await postRows(piece.slug!), { sleekdrops: 0, peakodds: 0 }, 'and not a single post write');
});

test('an event-bound preview before kick-off carries its event fields to its post row', { skip }, async () => {
  const kickOff = new Date('2026-09-26T04:30:00.000Z');
  const oddsAsAt = new Date('2026-09-25T22:00:00.000Z');
  recordCalls();
  const piece = await article(PEAKODDS, { eventStartsAt: kickOff, oddsAsAt, editionId: 'global' });
  const eventColumns = async () =>
    (
      await q<{ event_starts_at: Date; odds_as_at: Date }>(
        'SELECT event_starts_at, odds_as_at FROM posts WHERE platform_id = $1 AND slug = $2',
        [PEAKODDS, piece.slug],
      )
    )[0];

  await runPublisher(piece, { now: () => new Date(kickOff.getTime() - 3_600_000) });

  const first = await eventColumns();
  assert.equal(first.event_starts_at.toISOString(), '2026-09-26T04:30:00.000Z');
  assert.equal(first.odds_as_at.toISOString(), '2026-09-25T22:00:00.000Z');

  // A corrected kick-off reaches the row on the next pass, not only the first.
  await q("UPDATE articles SET event_starts_at = '2026-09-26T05:00:00Z' WHERE id = $1", [piece.id]);
  await runPublisher(piece, { now: () => new Date(kickOff.getTime() - 3_600_000) });
  assert.equal((await eventColumns()).event_starts_at.toISOString(), '2026-09-26T05:00:00.000Z');
});

test('a corrected kick-off time rebuilds the site even when the text did not change', { skip }, async () => {
  const piece = await article(PEAKODDS, { eventStartsAt: new Date('2026-12-01T09:00:00Z') });
  const now = () => new Date('2026-11-01T00:00:00Z');
  recordCalls();
  assert.equal((await runPublisher(piece, { now })).dispatched, true);
  assert.equal((await runPublisher(piece, { now })).dispatched, false, 'unchanged: no second rebuild');

  await q("UPDATE articles SET event_starts_at = '2026-12-02T09:00:00Z' WHERE id = $1", [piece.id]);
  assert.equal((await runPublisher(piece, { now })).dispatched, true);
});

// ── Distribution ───────────────────────────────────────────────────────────

test('PeakOdds distribution is off until its gate row says otherwise', { skip }, async () => {
  const provider = uniqueProvider();
  await channel(PEAKODDS, provider);
  await q("DELETE FROM settings WHERE platform_id = $1 AND key = 'distribution_enabled'", [PEAKODDS]);
  const piece = await article(PEAKODDS);

  const outcome = await enqueuePublishedArticle(piece, { postStatus: 'published' });
  assert.equal(outcome.skipped, 'disabled', 'no gate row means off');
  assert.deepEqual(await queuedFor(piece.id), []);

  await setSetting(PEAKODDS, 'distribution_enabled', false);
  assert.equal((await enqueuePublishedArticle(piece, { postStatus: 'published' })).skipped, 'disabled');
});

test("a platform's article is only ever queued for that platform's channels", { skip }, async () => {
  const provider = uniqueProvider();
  const sleekdropsPage = await channel(SLEEKDROPS, provider);
  const peakoddsPage = await channel(PEAKODDS, provider);
  await setSetting(PEAKODDS, 'distribution_enabled', true);
  try {
    const peakoddsPiece = await article(PEAKODDS);
    await enqueuePublishedArticle(peakoddsPiece, { postStatus: 'published' });
    const peakoddsQueue = (await queuedFor(peakoddsPiece.id)).map((row) => row.channel_connection_id);
    assert.ok(peakoddsQueue.includes(peakoddsPage.id));
    assert.ok(!peakoddsQueue.includes(sleekdropsPage.id), "never SleekDrops' Page");

    const sleekdropsPiece = await article(SLEEKDROPS);
    await enqueuePublishedArticle(sleekdropsPiece, { postStatus: 'published' });
    const sleekdropsQueue = (await queuedFor(sleekdropsPiece.id)).map((row) => row.channel_connection_id);
    assert.ok(sleekdropsQueue.includes(sleekdropsPage.id));
    assert.ok(!sleekdropsQueue.includes(peakoddsPage.id));

    // The queued link points at PeakOdds' own site.
    const [row] = await q<{ payload: { url: string } }>(
      'SELECT payload FROM distribution_queue WHERE article_id = $1',
      [peakoddsPiece.id],
    );
    assert.equal(new URL(row.payload.url).origin, PEAKODDS_ENV.PEAKODDS_SITE_URL);
  } finally {
    await setSetting(PEAKODDS, 'distribution_enabled', false);
  }
});

test('enqueue reads the platform off the article row, not off what it was handed', { skip }, async () => {
  const provider = uniqueProvider();
  const sleekdropsPage = await channel(SLEEKDROPS, provider);
  const piece = await article(PEAKODDS);
  await assert.rejects(
    enqueuePublishedArticle({ ...piece, platform_id: SLEEKDROPS }, { postStatus: 'published' }),
    /belongs to peakodds, not sleekdrops/,
  );
  assert.ok(!(await queuedFor(piece.id)).some((row) => row.channel_connection_id === sleekdropsPage.id));
});

test("an item pairing a PeakOdds article with SleekDrops' Page is never claimed", { skip }, async () => {
  const provider = uniqueProvider();
  const sleekdropsPage = await channel(SLEEKDROPS, provider);
  const piece = await article(PEAKODDS);
  // Nothing in the code writes this row; the claim must hold even if it existed.
  await q(
    `INSERT INTO distribution_queue (article_id, slug, channel_connection_id, provider, payload, placement)
     VALUES ($1, $2, $3, $4, '{}'::jsonb, 'first_comment')`,
    [piece.id, piece.slug, sleekdropsPage.id, provider],
  );
  assert.equal(await claimNextItem([provider]), null);
});

test("a PeakOdds item waits while PeakOdds' gate is off, whatever SleekDrops' says", { skip }, async () => {
  const provider = uniqueProvider();
  const peakoddsPage = await channel(PEAKODDS, provider);
  const piece = await article(PEAKODDS);
  await q(
    `INSERT INTO distribution_queue (article_id, slug, channel_connection_id, provider, payload, placement)
     VALUES ($1, $2, $3, $4, '{}'::jsonb, 'first_comment')`,
    [piece.id, piece.slug, peakoddsPage.id, provider],
  );
  await setSetting(SLEEKDROPS, 'distribution_enabled', true);
  await setSetting(PEAKODDS, 'distribution_enabled', false);
  assert.equal(await claimNextItem([provider]), null);

  await setSetting(PEAKODDS, 'distribution_enabled', true);
  try {
    const claimed = await claimNextItem([provider]);
    assert.equal(claimed?.channelConnectionId, peakoddsPage.id);
  } finally {
    await setSetting(PEAKODDS, 'distribution_enabled', false);
  }
});

test("the worker posts a PeakOdds item as PeakOdds' Page, checked against PeakOdds' site", { skip }, async () => {
  const provider = uniqueProvider();
  const peakoddsPage = await channel(PEAKODDS, provider);
  const piece = await article(PEAKODDS);
  await setSetting(PEAKODDS, 'channel_credentials', { [`channel-${peakoddsPage.pageId}`]: 'peakodds-page-token' });
  const [row] = await q<DistributionQueueRow>(
    `INSERT INTO distribution_queue (article_id, slug, channel_connection_id, provider, payload, placement)
     VALUES ($1, $2, $3, $4, $5::jsonb, 'in_body') RETURNING *`,
    [
      piece.id,
      piece.slug,
      peakoddsPage.id,
      provider,
      JSON.stringify({ caption: 'x', url: 'x', placement: 'in_body', expected: { ogTitle: 'Grand final preview', ogImage: null } }),
    ],
  );

  const fetched: string[] = [];
  const posted: Array<{ accessToken: string; externalAccountId: string }> = [];
  const stub: SocialProvider = {
    name: provider,
    defaultTokenRef: `${provider}-token`,
    authenticate: async () => ({ externalAccountId: 'x', displayName: null, accessToken: 'x', expiresIn: null }),
    refreshToken: async () => ({ externalAccountId: 'x', displayName: null, accessToken: 'x', expiresIn: null }),
    post: async (ctx) => {
      posted.push({ accessToken: ctx.accessToken, externalAccountId: ctx.externalAccountId });
      return { remotePostId: 'remote-1' };
    },
    fetchInsights: async () => ({ impressions: null, clicks: null, reactions: null }),
  };

  const outcome = await processItem(toDistributionItem(row), {
    resolveProvider: () => stub,
    fetchPage: async (url) => {
      fetched.push(url);
      return { status: 200, body: '<meta property="og:title" content="Grand final preview | PeakOdds">' };
    },
  });

  assert.equal(outcome, 'posted');
  assert.deepEqual(fetched, [`${PEAKODDS_ENV.PEAKODDS_SITE_URL}/blog/${piece.slug}`]);
  assert.deepEqual(posted, [{ accessToken: 'peakodds-page-token', externalAccountId: peakoddsPage.pageId }]);
});

test("PeakOdds cannot connect SleekDrops' Page, nor take its connection over", { skip }, async () => {
  const provider = uniqueProvider();
  const sleekdropsPage = await channel(SLEEKDROPS, provider);

  await assert.rejects(
    upsertConnection({
      platformId: PEAKODDS,
      provider,
      externalAccountId: sleekdropsPage.pageId,
      displayName: 'Hijack',
      tokenRef: `${provider}-hijack`,
      expiresInSeconds: null,
    }),
    ChannelOwnedElsewhereError,
  );

  registerProvider({
    name: provider,
    defaultTokenRef: `${provider}-token`,
    authenticate: async () => ({
      externalAccountId: sleekdropsPage.pageId,
      displayName: 'SleekDrops',
      accessToken: 'pasted-token',
      expiresIn: null,
    }),
    refreshToken: async () => {
      throw new Error('unused');
    },
    post: async () => {
      throw new Error('unused');
    },
    fetchInsights: async () => ({ impressions: null, clicks: null, reactions: null }),
  });
  try {
    await assert.rejects(
      connectChannel(PEAKODDS, { provider, token: 'pasted-token' }),
      (err: unknown) => err instanceof ChannelAdminError && err.status === 409,
    );
  } finally {
    unregisterProvider(provider);
  }

  const [row] = await q<{ platform_id: string; token_ref: string; display_name: string | null }>(
    'SELECT platform_id, token_ref, display_name FROM channel_connections WHERE id = $1',
    [sleekdropsPage.id],
  );
  assert.deepEqual(row, { platform_id: SLEEKDROPS, token_ref: `channel-${sleekdropsPage.pageId}`, display_name: null });
  const [stored] = await q<{ value: Record<string, string> }>(
    "SELECT value FROM settings WHERE platform_id = $1 AND key = 'channel_credentials'",
    [PEAKODDS],
  );
  assert.ok(!Object.values(stored?.value ?? {}).includes('pasted-token'), 'the refused token was not kept');
});
