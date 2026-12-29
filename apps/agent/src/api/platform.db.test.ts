// Contract tests for the platform-scoped admin API against a real Postgres:
// the panel's switcher sends X-Platform on every call, and what one platform
// reads, writes and versions must never reach another. Point DATABASE_URL at a
// throwaway server to run these.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withEnv } from '../lib/testEnv.js';
import { call, TEST_OPERATOR_AUTH } from './testClient.js';
import { poolSkip } from '../db/testProbe.js';

const { pool, q, withTransaction } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { clearPlatformCache, loadPlatform } = await import('../platform/registry.js');
const { removeCredential, resolveCredential, storeCredential } = await import(
  '../distribution/channels.js'
);
const { registerProvider, unregisterProvider } = await import('../distribution/providers.js');
const { createApp } = await import('./server.js');
const { platformEnvName } = await import('../platform/envName.js');
const { insertPost } = await import('../db/testFixtures.js');

import type { SocialProvider } from '../distribution/types.js';

const skip = await poolSkip(pool);
const reachable = skip === false;

const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });

// The reply fields these tests read, as each route's contract states them.
interface ErrorReply {
  error: string;
}
interface SiteLinkReply {
  url: string | null;
  branch: string;
}
interface PlatformsReply {
  platforms: Array<{
    id: string;
    monetisation: string;
    distribution_enabled: boolean;
    deals_enabled: boolean;
    site_url: string | null;
    links: { production: SiteLinkReply; development: SiteLinkReply };
  }>;
}
interface TopicReply {
  topic: { id: string; platform_id: string; edition_id: string; category: string; event_starts_at: string | null };
}
interface ArticleReply {
  article: { id: string; edition_id: string; odds_as_at: string | null };
}
interface ArticleListReply {
  articles: Array<{ id: string; edition_id: string; event_starts_at: string; odds_as_at: string | null }>;
}
interface DistributionReply {
  channels: Array<{ id: string; externalAccountId: string }>;
}
interface PublishedReply {
  posts: Array<{ slug: string; title: string; pub_date: string; edition_id: string; event_starts_at: string | null }>;
}
interface ScoutRun {
  id: string;
  platform_id: string;
  edition_id: string;
}
interface ProfileVersionReply {
  platform_id: string;
  version: number;
  author: string;
  created_at: string;
  profile: { agent_goals: Record<string, string> };
}

/** A platform of this file's own, so nothing here touches another test's rows. */
const OTHER = `odds-${randomUUID().slice(0, 8)}`;

const SLEEKDROPS = 'sleekdrops';
const TAG = `platform-test-${randomUUID()}`;

const OTHER_PROFILE = {
  brand_text: 'Independent tips, no bookmaker referrals.',
  audience: 'Punters',
  editorial_rules: 'Never promise a result.',
  agent_goals: { write: 'Explain the reasoning behind every pick.' },
  scout_queries: ['AFL round preview'],
  editions: [
    { id: 'au', scout_queries: ['AFL'], compliance_footer: 'Gamble responsibly. 18+' },
    { id: 'global', scout_queries: [], compliance_footer: '18+ (21+ where local law requires)' },
  ],
};

/** A network that signs each pasted token in as the account of the same name. */
const NETWORK = `stub-platform-${randomUUID().slice(0, 8)}`;
const network: SocialProvider = {
  name: NETWORK,
  defaultTokenRef: `${NETWORK}-page-token`,
  authenticate: async ({ token }) => ({
    externalAccountId: token ?? '',
    displayName: `Page ${token}`,
    accessToken: `exchanged-${token}`,
    expiresIn: null,
  }),
  refreshToken: async () => {
    throw new Error('not used here');
  },
  post: async () => {
    throw new Error('not used here');
  },
  fetchInsights: async () => ({
    impressions: null,
    clicks: null,
    reactions: null,
    fetchedAt: new Date().toISOString(),
  }),
  postUrl: (remotePostId) => `https://social.example/${remotePostId}`,
};
const OTHER_PAGE_REF = `${NETWORK}-other-page`;

let otherTopicId = '';
let otherArticleId = '';
let otherChannelId = '';

before(async () => {
  if (!reachable) return;
  await migrate();
  // One transaction: other suites list every platform, and one without a
  // profile version fails to load.
  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO platforms
         (id, name, byline_name, brand_text, audience, categories, post_types, article_shapes,
          editorial_rules, monetisation, blocked_link_domains, blocked_topics, scout_queries,
          agent_goals, publish_target)
       VALUES ($1, 'PeakOdds Test', 'PeakOdds Tipping Team', $2, $3, '["AFL","NRL"]',
               '["preview","guide"]', '[]', $4, 'betting', '["sportsbet.com.au"]', '["racing"]',
               $5::jsonb, $6::jsonb, $7::jsonb)`,
      [
        OTHER,
        OTHER_PROFILE.brand_text,
        OTHER_PROFILE.audience,
        OTHER_PROFILE.editorial_rules,
        JSON.stringify(OTHER_PROFILE.scout_queries),
        JSON.stringify(OTHER_PROFILE.agent_goals),
        JSON.stringify({
          githubRepoEnv: 'PEAKODDS_GITHUB_REPO',
          siteUrlEnv: 'PEAKODDS_SITE_URL',
          rebuildHookEnv: null,
          dispatchEventType: 'peakodds-content-updated',
        }),
      ],
    );
    await client.query(
      `INSERT INTO editions (platform_id, id, name, time_zone, currency, locale, scout_queries, compliance_footer)
       VALUES ($1, 'au', 'Australia', 'Australia/Sydney', 'AUD', 'en-AU', '["AFL"]', $2),
              ($1, 'global', 'Global', 'UTC', NULL, 'en-GB', '[]', $3)`,
      [OTHER, OTHER_PROFILE.editions[0].compliance_footer, OTHER_PROFILE.editions[1].compliance_footer],
    );
    const { rows: [version] } = await client.query<{ id: number }>(
      `INSERT INTO platform_profile_versions (platform_id, version, profile, author)
       VALUES ($1, 1, $2::jsonb, 'seed') RETURNING id`,
      [OTHER, JSON.stringify(OTHER_PROFILE)],
    );
    await client.query('UPDATE platforms SET profile_version = $2 WHERE id = $1', [OTHER, version.id]);
  });

  const [channel] = await q<{ id: string }>(
    `INSERT INTO channel_connections (platform_id, provider, external_account_id, token_ref)
     VALUES ($1, 'facebook', $2, 'facebook-test-token') RETURNING id`,
    [OTHER, TAG],
  );
  otherChannelId = channel.id;
  registerProvider(network);
  await q(
    `INSERT INTO channel_connections (platform_id, provider, external_account_id, display_name, token_ref)
     VALUES ($1, $2, 'other-page', 'PeakOdds Page', $3)`,
    [OTHER, NETWORK, OTHER_PAGE_REF],
  );
  await storeCredential(OTHER, OTHER_PAGE_REF, 'other-page-credential');
  await q(
    `INSERT INTO agent_sessions (platform_id, agent, status, cost_usd) VALUES ($1, $2, 'done', '1.5')`,
    [OTHER, TAG],
  );
  clearPlatformCache();
});

after(async () => {
  if (reachable) {
    await q('DELETE FROM agent_sessions WHERE platform_id = $1', [OTHER]);
    await q('DELETE FROM scout_runs WHERE platform_id = $1', [OTHER]);
    await q('DELETE FROM posts WHERE slug LIKE $1', [`${TAG}%`]);
    await q('DELETE FROM articles WHERE platform_id = $1', [OTHER]);
    await q('DELETE FROM topics WHERE platform_id = $1 OR title LIKE $2', [OTHER, `${TAG}%`]);
    await q('DELETE FROM channel_connections WHERE platform_id = $1 OR provider = $2', [
      OTHER,
      NETWORK,
    ]);
    for (const ref of [OTHER_PAGE_REF, `${NETWORK}-page-token`]) await removeCredential(OTHER, ref);
    await q('DELETE FROM settings WHERE platform_id = $1', [OTHER]);
    await withTransaction(async (client) => {
      await client.query('DELETE FROM editions WHERE platform_id = $1', [OTHER]);
      await client.query('UPDATE platforms SET profile_version = NULL WHERE id = $1', [OTHER]);
      await client.query('DELETE FROM platform_profile_versions WHERE platform_id = $1', [OTHER]);
      await client.query('DELETE FROM platforms WHERE id = $1', [OTHER]);
    });
    clearPlatformCache();
  }
  unregisterProvider(NETWORK);
  await pool.end();
});

test('GET /api/platforms lists every platform and its editions without X-Platform', { skip }, async () => {
  const devSiteUrl = { [platformEnvName(OTHER, 'DEV_SITE_URL')]: 'https://develop.peakodds.example/' };
  await withEnv({ PEAKODDS_SITE_URL: 'https://peakodds.example/', ...devSiteUrl }, async () => {
    const { status, body } = await call<PlatformsReply>(app, null, '/api/platforms');

    assert.equal(status, 200);
    const other = body.platforms.find((p) => p.id === OTHER);
    // Exactly these fields: the site's origin is the one publish-target value
    // the panel gets - no repo, hook, database URL or variable name.
    assert.deepEqual(other, {
      id: OTHER,
      name: 'PeakOdds Test',
      monetisation: 'betting',
      site_url: 'https://peakodds.example',
      // Each copy of the site the panel links to, and the branch it deploys from.
      links: {
        production: { url: 'https://peakodds.example', branch: 'main' },
        development: { url: 'https://develop.peakodds.example', branch: 'develop' },
      },
      // No distribution_enabled row: off.
      distribution_enabled: false,
      // A betting site offers no deals.
      deals_enabled: false,
      categories: ['AFL', 'NRL'],
      post_types: ['preview', 'guide'],
      editions: [
        { id: 'au', name: 'Australia', time_zone: 'Australia/Sydney', locale: 'en-AU', currency: 'AUD' },
        { id: 'global', name: 'Global', time_zone: 'UTC', locale: 'en-GB', currency: null },
      ],
    });
    const sleekdrops = body.platforms.find((p) => p.id === SLEEKDROPS);
    assert.equal(sleekdrops?.monetisation, 'amazon');
    assert.equal(sleekdrops?.distribution_enabled, true);
    assert.equal(sleekdrops?.deals_enabled, true);
  });
});

test('a platform whose site URL is unset or not http(s) is still listed, with no site_url', { skip }, async () => {
  for (const value of [undefined, '', 'peakodds.example']) {
    await withEnv({ PEAKODDS_SITE_URL: value, [platformEnvName(OTHER, 'DEV_SITE_URL')]: value }, async () => {
      const { status, body } = await call<PlatformsReply>(app, null, '/api/platforms');

      assert.equal(status, 200, String(value));
      const other = body.platforms.find((p) => p.id === OTHER);
      assert.equal(other?.site_url, null, String(value));
      assert.deepEqual(other?.links, {
        production: { url: null, branch: 'main' },
        development: { url: null, branch: 'develop' },
      });
      assert.equal(other?.name, 'PeakOdds Test');
    });
  }
});

test('a manual topic is written to its platform and edition, with its event time', { skip }, async () => {
  const created = await call<TopicReply>(app, OTHER, '/api/topics/manual', {
    method: 'POST',
    body: {
      title: `${TAG} Grand final preview`,
      category: 'AFL',
      post_type: 'preview',
      edition_id: 'global',
      event_starts_at: '2026-10-03T14:30:00+10:00',
    },
  });

  assert.equal(created.status, 201);
  otherTopicId = created.body.topic.id;
  assert.equal(created.body.topic.platform_id, OTHER);
  assert.equal(created.body.topic.edition_id, 'global');
  const startsAt = created.body.topic.event_starts_at;
  assert.ok(startsAt);
  assert.equal(new Date(startsAt).toISOString(), '2026-10-03T04:30:00.000Z');
});

test('the same title is a separate topic on another platform', { skip }, async () => {
  const created = await call<TopicReply>(app, SLEEKDROPS, '/api/topics/manual', {
    method: 'POST',
    body: {
      title: `${TAG} Grand final preview`,
      edition_id: 'au',
    },
  });

  assert.equal(created.status, 201);
  assert.equal(created.body.topic.platform_id, SLEEKDROPS);
  assert.equal(created.body.topic.category, 'Tech', "the platform's first category is the default");
  assert.equal(created.body.topic.event_starts_at, null);
});

test('a racing topic is refused on the platform that blocks racing only', { skip }, async () => {
  const title = `${TAG} Melbourne Cup tips`;
  const refused = await call<ErrorReply>(app, OTHER, '/api/topics/manual', {
    method: 'POST',
    body: { title, category: 'AFL', edition_id: 'au' },
  });
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.body, { error: 'racing topics are not covered on PeakOdds Test' });
  assert.equal((await q('SELECT 1 FROM topics WHERE title = $1', [title])).length, 0);

  const allowed = await call(app, SLEEKDROPS, '/api/topics/manual', {
    method: 'POST',
    body: { title, edition_id: 'au' },
  });
  assert.equal(allowed.status, 201);
});

test('approval copies the edition, event time and current profile version onto the article', { skip }, async () => {
  const approved = await call<ArticleReply>(app, OTHER, `/api/topics/${otherTopicId}/approve`, {
    method: 'POST',
    body: {},
  });
  assert.equal(approved.status, 200);
  otherArticleId = approved.body.article.id;

  const [article] = await q<{
    platform_id: string;
    edition_id: string;
    event_starts_at: Date;
    profile_version: number;
  }>('SELECT platform_id, edition_id, event_starts_at, profile_version FROM articles WHERE id = $1', [
    otherArticleId,
  ]);
  const [platform] = await q<{ profile_version: number }>(
    'SELECT profile_version FROM platforms WHERE id = $1',
    [OTHER],
  );
  assert.equal(article.platform_id, OTHER);
  assert.equal(article.edition_id, 'global');
  assert.equal(article.event_starts_at.toISOString(), '2026-10-03T04:30:00.000Z');
  assert.equal(article.profile_version, platform.profile_version);

  const detail = await call<ArticleReply>(app, OTHER, `/api/articles/${otherArticleId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.article.edition_id, 'global');
  assert.equal(detail.body.article.odds_as_at, null);
  const list = await call<ArticleListReply>(app, OTHER, '/api/articles');
  const row = list.body.articles.find((a) => a.id === otherArticleId);
  assert.ok(row);
  assert.equal(row.edition_id, 'global');
  assert.equal(new Date(row.event_starts_at).toISOString(), '2026-10-03T04:30:00.000Z');
  assert.equal(row.odds_as_at, null);
});

test("another platform's rows are absent from lists and 404 by id", { skip }, async () => {
  const topics = await call<{ topics: Array<{ id: string }> }>(app, SLEEKDROPS, '/api/topics');
  assert.equal(topics.body.topics.some((t) => t.id === otherTopicId), false);
  const articles = await call<ArticleListReply>(app, SLEEKDROPS, '/api/articles');
  assert.equal(articles.body.articles.some((a) => a.id === otherArticleId), false);
  const sessions = await call<{ sessions: Array<{ agent: string }> }>(app, SLEEKDROPS, '/api/sessions');
  assert.equal(sessions.body.sessions.some((s) => s.agent === TAG), false);
  const usage = await call<{ byAgent: Array<{ agent: string }> }>(app, SLEEKDROPS, '/api/usage');
  assert.equal(usage.body.byAgent.some((u) => u.agent === TAG), false);
  const distribution = await call<DistributionReply>(app, SLEEKDROPS, '/api/distribution');
  assert.equal(distribution.body.channels.some((ch) => ch.id === otherChannelId), false);

  for (const [method, path, body] of [
    ['GET', `/api/articles/${otherArticleId}`],
    ['GET', `/api/articles/${otherArticleId}/offers`],
    ['POST', `/api/articles/${otherArticleId}/retry`],
    ['POST', `/api/articles/${otherArticleId}/retry-stage`, { stage: 'write' }],
    ['POST', `/api/articles/${otherArticleId}/rerun-all`],
    ['POST', `/api/articles/${otherArticleId}/cancel`],
    ['POST', `/api/articles/${otherArticleId}/approve-publish`],
    ['POST', `/api/articles/${otherArticleId}/feedback`, { feedback: 'tighter' }],
    ['POST', `/api/articles/${otherArticleId}/republish`],
    ['POST', `/api/articles/${otherArticleId}/reassemble`],
    ['DELETE', `/api/articles/${otherArticleId}/hero-image`],
    ['POST', `/api/topics/${otherTopicId}/approve`],
    ['GET', `/api/distribution/channels/${otherChannelId}/queue`],
    ['DELETE', `/api/distribution/channels/${otherChannelId}`],
  ] as Array<[string, string, unknown?]>) {
    const res = await call(app, SLEEKDROPS, path, { method, body });
    assert.equal(res.status, 404, `${method} ${path}`);
  }
  // The article is untouched by every one of those calls.
  const [article] = await q<{ status: string; stage: string }>(
    'SELECT status, stage FROM articles WHERE id = $1',
    [otherArticleId],
  );
  assert.deepEqual(article, { status: 'queued', stage: 'research' });
});

test("connecting an account another platform already has is refused and leaves its channel alone", { skip }, async () => {
  const taken = await call<ErrorReply>(app, SLEEKDROPS, '/api/distribution/channels', {
    method: 'POST',
    body: {
      provider: NETWORK,
      token: 'other-page',
    },
  });
  assert.equal(taken.status, 409);
  assert.deepEqual(taken.body, {
    error: `${NETWORK} account other-page is already connected for ${OTHER} - one account posts for one platform only`,
  });

  const [row] = await q(
    `SELECT platform_id, display_name, token_ref, status FROM channel_connections
      WHERE provider = $1 AND external_account_id = 'other-page'`,
    [NETWORK],
  );
  assert.deepEqual(row, {
    platform_id: OTHER,
    display_name: 'PeakOdds Page',
    token_ref: OTHER_PAGE_REF,
    status: 'active',
  });
  assert.equal(await resolveCredential(OTHER, OTHER_PAGE_REF, NETWORK), 'other-page-credential');
  const theirs = await call<DistributionReply>(app, OTHER, '/api/distribution');
  assert.ok(theirs.body.channels.some((ch) => ch.externalAccountId === 'other-page'));
});

test('a platform connects a new account as its own, and reconnects it', { skip }, async () => {
  for (const attempt of ['connect', 'reconnect']) {
    const res = await call<{ channel: { id: string } }>(app, OTHER, '/api/distribution/channels', {
      method: 'POST',
      body: { provider: NETWORK, token: 'new-page' },
    });
    assert.equal(res.status, 201, attempt);
    const [row] = await q<{ platform_id: string }>(
      'SELECT platform_id FROM channel_connections WHERE id = $1',
      [res.body.channel.id],
    );
    assert.equal(row.platform_id, OTHER, attempt);
  }
  const mine = await call<DistributionReply>(app, SLEEKDROPS, '/api/distribution');
  assert.equal(
    mine.body.channels.some((ch) => ch.externalAccountId === 'new-page'),
    false,
  );
});

test('a live post carries the edition and event time stored on its own row', { skip }, async () => {
  const slug = `${TAG}-grand-final-preview`;
  const olderSlug = `${TAG}-older-post`;
  const globalSlug = `${TAG}-global-post`;
  // An article of this platform with the same slug, whose own edition and event
  // time differ from the post's: the post row is what the list reports.
  await q('UPDATE articles SET slug = $2 WHERE id = $1', [otherArticleId, slug]);
  await insertPost(q, {
    platform_id: OTHER,
    edition_id: 'au',
    slug,
    title: slug,
    post_type: 'preview',
    pub_date: '2026-10-01',
    event_starts_at: '2026-10-05T01:00:00Z',
  });
  await insertPost(q, { platform_id: OTHER, edition_id: 'au', slug: olderSlug, title: olderSlug, pub_date: '2026-09-30' });
  await insertPost(q, { platform_id: OTHER, edition_id: 'global', slug: globalSlug, title: globalSlug, pub_date: '2026-09-29' });
  // The same slug on SleekDrops' own site: its list reports its own row.
  await insertPost(q, { platform_id: SLEEKDROPS, edition_id: 'au', slug, title: slug, pub_date: '2026-10-01' });

  const other = await call<PublishedReply>(app, OTHER, '/api/published');
  assert.equal(other.status, 200);
  assert.deepEqual(
    other.body.posts.map((p) => [
      p.slug,
      p.edition_id,
      p.event_starts_at && new Date(p.event_starts_at).toISOString(),
    ]),
    [
      [slug, 'au', '2026-10-05T01:00:00.000Z'],
      [olderSlug, 'au', null],
      [globalSlug, 'global', null],
    ],
  );
  assert.equal(other.body.posts[0].title, slug, 'the post fields are unchanged');
  assert.equal(other.body.posts[0].pub_date, '2026-10-01');

  const sleekdrops = await call<PublishedReply>(app, SLEEKDROPS, '/api/published');
  const mine = sleekdrops.body.posts.find((p) => p.slug === slug);
  assert.equal(mine?.edition_id, 'au', "the other platform's post is not mixed in");
  assert.equal(mine?.event_starts_at, null);
});

test('the overview counts only its own platform', { skip }, async () => {
  const other = await call<{
    failedSections: unknown[];
    topics: unknown[];
    articles: unknown[];
    usage30d: { runs: number };
    recentSessions: Array<{ agent: string }>;
  }>(app, OTHER, '/api/overview');
  assert.equal(other.status, 200);
  assert.deepEqual(other.body.failedSections, []);
  assert.deepEqual(other.body.topics, [{ status: 'approved', n: '1' }]);
  assert.deepEqual(other.body.articles, [{ stage: 'research', status: 'queued', n: '1' }]);
  assert.equal(other.body.usage30d.runs, 1);
  assert.deepEqual(
    other.body.recentSessions.map((s) => s.agent),
    [TAG],
  );
});

test('settings are read and written per platform', { skip }, async () => {
  const saved = await call<{ publish_mode?: unknown; distribution_enabled?: unknown }>(app, OTHER, '/api/settings', { method: 'PUT', body: { publish_mode: 'draft' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.publish_mode, 'draft');
  assert.equal(saved.body.distribution_enabled, undefined, 'no other platform row leaks in');

  const sleekdrops = await call<{ publish_mode?: unknown }>(app, SLEEKDROPS, '/api/settings');
  assert.notEqual(sleekdrops.body.publish_mode, 'draft');
  const [row] = await q<{ value: string }>(
    "SELECT value FROM settings WHERE platform_id = $1 AND key = 'publish_mode'",
    [OTHER],
  );
  assert.equal(row.value, 'draft');
});

test('a manual scout queues one search per edition of its own platform', { skip }, async () => {
  const { status, body } = await call<{ runs: ScoutRun[]; queued: string }>(app, OTHER, '/api/scout', { method: 'POST' });

  assert.equal(status, 202);
  assert.deepEqual(
    body.runs.map((run) => run.edition_id),
    ['au', 'global'],
  );
  assert.equal(body.queued, body.runs[0].id);
  const rows = await q<{ id: string; platform_id: string; edition_id: string; status: string }>(
    'SELECT id, platform_id, edition_id, status FROM scout_runs WHERE id = ANY($1) ORDER BY edition_id',
    [body.runs.map((run) => run.id)],
  );
  assert.deepEqual(
    rows.map(({ platform_id, edition_id, status }) => ({ platform_id, edition_id, status })),
    [
      { platform_id: OTHER, edition_id: 'au', status: 'queued' },
      { platform_id: OTHER, edition_id: 'global', status: 'queued' },
    ],
  );

  const runs = await call<{ runs: ScoutRun[] }>(app, OTHER, '/api/scout-runs');
  assert.equal(runs.body.runs.length, 2);
  const sleekdrops = await call<{ runs: ScoutRun[] }>(app, SLEEKDROPS, '/api/scout-runs');
  assert.ok(
    sleekdrops.body.runs.every((run) => run.platform_id === SLEEKDROPS),
  );
});

test('GET /api/platform/profile is the version in force', { skip }, async () => {
  const { status, body } = await call<ProfileVersionReply>(app, OTHER, '/api/platform/profile');

  assert.equal(status, 200);
  assert.equal(body.platform_id, OTHER);
  assert.equal(body.version, 1);
  assert.equal(body.author, 'seed');
  assert.equal(typeof body.created_at, 'string');
  assert.deepEqual(body.profile, OTHER_PROFILE);
});

test('a profile save writes the next version with its author and time, and applies it', { skip }, async () => {
  const before = Date.now();
  const edited = {
    ...OTHER_PROFILE,
    brand_text: 'Independent tips. No referrals, ever.',
    agent_goals: { write: 'Explain every pick.', research: 'Cite a price source.', edit: '  ' },
    // Only the Global edition is sent; Australia keeps its text.
    editions: [{ id: 'global', scout_queries: ['EPL preview'], compliance_footer: 'Play safe.' }],
  };
  const saved = await call<ProfileVersionReply>(app, OTHER, '/api/platform/profile', {
    method: 'PUT',
    body: {
      base_version: 1,
      author: '  Ana Editor  ',
      profile: edited,
    },
  });

  assert.equal(saved.status, 200);
  assert.equal(saved.body.platform_id, OTHER);
  assert.equal(saved.body.version, 2);
  assert.equal(saved.body.author, 'Ana Editor');
  assert.ok(Date.parse(saved.body.created_at) >= before - 1_000);
  const expected = {
    ...edited,
    agent_goals: { write: 'Explain every pick.', research: 'Cite a price source.' },
    editions: [
      OTHER_PROFILE.editions[0],
      { id: 'global', scout_queries: ['EPL preview'], compliance_footer: 'Play safe.' },
    ],
  };
  assert.deepEqual(saved.body.profile, expected);
  assert.deepEqual((await call(app, OTHER, '/api/platform/profile')).body, saved.body);

  // Applied to the rows the pipeline reads, and the registry sees it at once.
  const platform = await loadPlatform(OTHER);
  assert.equal(platform.brandText, 'Independent tips. No referrals, ever.');
  assert.deepEqual(platform.agentGoals, expected.agent_goals);
  assert.equal(platform.editions.find((e) => e.id === 'global')?.complianceFooter, 'Play safe.');
  assert.equal(platform.editions.find((e) => e.id === 'au')?.complianceFooter, 'Gamble responsibly. 18+');
  const [version] = await q<{ id: number }>(
    'SELECT id FROM platform_profile_versions WHERE platform_id = $1 AND version = 2',
    [OTHER],
  );
  assert.equal(platform.profileVersion, version.id);
  // Fields outside the editable profile are as they were.
  assert.deepEqual(platform.categories, ['AFL', 'NRL']);
  assert.equal(platform.monetisation, 'betting');
});

test('versions are listed newest first, each with its author and profile', { skip }, async () => {
  const { status, body } = await call<{ versions: ProfileVersionReply[] }>(app, OTHER, '/api/platform/profile/versions');

  assert.equal(status, 200);
  assert.deepEqual(
    body.versions.map((v) => [v.version, v.author]),
    [
      [2, 'Ana Editor'],
      [1, 'seed'],
    ],
  );
  assert.deepEqual(body.versions[1].profile, OTHER_PROFILE);
  for (const version of body.versions) assert.equal(typeof version.created_at, 'string');
});

test('a save against a version that is no longer current is a 409 that writes nothing', { skip }, async () => {
  const stale = await call<ErrorReply & { current_version: number }>(app, OTHER, '/api/platform/profile', {
    method: 'PUT',
    body: {
      base_version: 1,
      author: 'Ben',
      profile: OTHER_PROFILE,
    },
  });

  assert.equal(stale.status, 409);
  assert.deepEqual(stale.body, { error: 'profile changed since you loaded it', current_version: 2 });
  const versions = await q('SELECT 1 FROM platform_profile_versions WHERE platform_id = $1', [OTHER]);
  assert.equal(versions.length, 2);
  assert.equal((await loadPlatform(OTHER)).brandText, 'Independent tips. No referrals, ever.');
});

test("one platform's profile history is not another's", { skip }, async () => {
  const sleekdrops = await call<{ versions: ProfileVersionReply[] }>(app, SLEEKDROPS, '/api/platform/profile/versions');
  assert.equal(sleekdrops.status, 200);
  assert.equal(
    sleekdrops.body.versions.some((v) => v.author === 'Ana Editor'),
    false,
  );
  const refused = await call<ErrorReply>(app, OTHER, '/api/platform/profile', {
    method: 'PUT',
    body: {
      base_version: 2,
      author: 'Ana',
      profile: { ...OTHER_PROFILE, editions: [{ id: 'nz', scout_queries: [], compliance_footer: '' }] },
    },
  });
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.body, { error: `edition nz does not belong to ${OTHER}` });
});

test('a goal stored under a retired agent id is read as no goal, and the next save writes it away', { skip }, async () => {
  const retired = { assemble: 'Reject the article on any bookmaker link, my own words.' };
  await q(
    `UPDATE platform_profile_versions
        SET profile = jsonb_set(profile, '{agent_goals}', profile->'agent_goals' || $2::jsonb)
      WHERE platform_id = $1 AND version = 2`,
    [OTHER, JSON.stringify(retired)],
  );
  await q(`UPDATE platforms SET agent_goals = agent_goals || $2::jsonb WHERE id = $1`, [OTHER, JSON.stringify(retired)]);
  clearPlatformCache();
  const goals = { write: 'Explain every pick.', research: 'Cite a price source.' };

  const current = await call<ProfileVersionReply>(app, OTHER, '/api/platform/profile');
  assert.deepEqual(current.body.profile.agent_goals, goals);
  const history = await call<{ versions: ProfileVersionReply[] }>(app, OTHER, '/api/platform/profile/versions');
  assert.deepEqual(history.body.versions[0].profile.agent_goals, goals);
  assert.deepEqual((await loadPlatform(OTHER)).agentGoals, goals);

  const saved = await call<ProfileVersionReply>(app, OTHER, '/api/platform/profile', {
    method: 'PUT',
    body: { base_version: 2, author: 'Ana Editor', profile: current.body.profile },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(
    await q(
      `SELECT p.agent_goals AS in_force, v.profile->'agent_goals' AS versioned
         FROM platforms p JOIN platform_profile_versions v ON v.id = p.profile_version
        WHERE p.id = $1`,
      [OTHER],
    ),
    [{ in_force: goals, versioned: goals }],
  );
  const [earlier] = await q<{ assemble: string }>(
    `SELECT profile->'agent_goals'->>'assemble' AS assemble FROM platform_profile_versions
      WHERE platform_id = $1 AND version = 2`,
    [OTHER],
  );
  assert.equal(earlier.assemble, retired.assemble, 'the earlier version keeps what it was saved with');
});
