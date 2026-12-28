// Facebook and Instagram from one Meta sign-in to two posts, through the admin
// routes the panel calls, the publish stage and the distribution worker. Graph
// is stubbed at fetch and GitHub at the network boundary; the copy model, the
// image download and the bucket are stood in for at the renderer's own ports.
// Everything between them - the sign-in rows, the stored Page token, the
// enqueue, the claim, the per-channel composition, the JPEG conversion, the
// adapters and the insights reading - is the code that runs in production.
//
// A database of this file's own: an article published on the shared one is
// queued for every channel connected there, other suites' included.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { fakeGitHub } from '../tools/githubFake.js';
import { call, TEST_OPERATOR_AUTH } from '../api/testClient.js';
import { debugToken, graphError, mockGraph, type Reply, type RecordedCall } from './providers/facebookGraphFake.js';

const scratch = scratchDatabase('agent_meta_channels');
if (reachable) await scratch.create();
/** SleekDrops' publish target, for the publish stage and the worker; the token is never sent anywhere, GitHub is faked. */
const SLEEKDROPS_TARGET_ENV = {
  SITE_URL: 'https://sleekdrops.com',
  GITHUB_REPO: 'example/sleekdrops',
  GITHUB_TOKEN: 'test-github-token',
};
// config.ts reads the admin token as it is first imported, which this is.
const { pool, q } = await withEnv(
  { ...(reachable ? { DATABASE_URL: scratch.url } : {}), ...SLEEKDROPS_TARGET_ENV },
  () => import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertArticle, openPostingWindow } = await import('../db/testFixtures.js');
const { executeStage } = await import('../pipeline/runner.js');
const { UsageTracker } = await import('../llm/index.js');
const { createApp } = await import('../api/server.js');
const { registerProvider } = await import('./providers.js');
const { getItem } = await import('./queue.js');
const { distributionTick } = await import('./worker.js');
const { collectItemInsights } = await import('./insights.js');
const { createFacebookProvider, createMetaSignInGraph, FACEBOOK_PROVIDER } = await import('./providers/facebook.js');
const { createInstagramProvider, INSTAGRAM_PROVIDER } = await import('./providers/instagram.js');
const { createDatabaseRenderer } = await import('./providers/payloadRenderer.js');
const { INSTAGRAM_SIGN_IN_SCOPES, META_SIGN_IN_SCOPES } = await import('./metaSignIn.js');
const { LINK_IN_BIO_CUE } = await import('./render/index.js');

import type { ArticleRow } from '../pipeline/types.js';
import type { DistributionQueueRow } from './types.js';

const SITE = 'sleekdrops';
const ORIGIN = 'https://admin.example.com';
const APP = { appId: '1029384756', appSecret: 'app-secret-5d1e0c7b9a', graphVersion: 'v21.0' };
const CODE = `code-${randomUUID()}`;
const SHORT_USER_TOKEN = `EAAshort-user-${randomUUID()}`;
const LONG_USER_TOKEN = `EAAlong-user-${randomUUID()}`;

const PAGE = { id: '104857263910384', name: 'Sleek Drops News', token: `EAApage-${randomUUID()}` };
const INSTAGRAM = { id: '17841405822304914', username: 'sleekdrops.au' };
const FACEBOOK_POST = `${PAGE.id}_771234567890123`;
const CONTAINER = '17889455560051444';
const MEDIA = '17895695668004550';
const PERMALINK = 'https://www.instagram.com/p/C9xYz1AbCdE/';

const TITLE = 'The headphones for a quiet commute';
const HERO = 'https://example.supabase.co/storage/v1/object/public/images/heroes/quiet.png';
const HEADLINE = 'Four weeks on the 7:12 settled it: the $399 Bose QC Ultra is the quiet-commute pick.';
const BUCKET = 'https://example.supabase.co/storage/v1/object/public/images';

/** Meta as the sign-in and both adapters see it. */
function metaRoute(request: RecordedCall): Reply {
  const key = `${request.method} ${request.path}`;
  const asPage = request.authorization === `Bearer ${PAGE.token}`;
  if (key === 'POST oauth/access_token') {
    if (request.params.code === CODE) return { body: { access_token: SHORT_USER_TOKEN } };
    if (request.params.fb_exchange_token === SHORT_USER_TOKEN) return { body: { access_token: LONG_USER_TOKEN } };
    return graphError('This authorization code has been used.', 100);
  }
  if (key === 'GET me/permissions') {
    return {
      body: {
        data: META_SIGN_IN_SCOPES.map((permission) => ({
          permission,
          status: declined.has(permission) ? 'declined' : 'granted',
        })),
      },
    };
  }
  if (key === 'GET debug_token') return debugToken()[1](request);
  if (key === 'GET me/accounts' && request.authorization === `Bearer ${LONG_USER_TOKEN}`) {
    return {
      body: {
        data: [
          {
            id: PAGE.id,
            name: PAGE.name,
            access_token: PAGE.token,
            tasks: ['ANALYZE', 'ADVERTISE', 'MODERATE', 'CREATE_CONTENT', 'MANAGE'],
            instagram_business_account: INSTAGRAM,
          },
        ],
      },
    };
  }
  if (!asPage) return graphError('Invalid OAuth access token.', 190, 401);
  if (key === 'GET me') {
    return request.params.fields?.includes('instagram_business_account')
      ? { body: { id: PAGE.id, name: PAGE.name, instagram_business_account: INSTAGRAM } }
      : { body: { id: PAGE.id, name: PAGE.name, category: 'Shopping & retail' } };
  }
  if (key === `POST ${PAGE.id}/photos`) return { body: { id: '771234567890999', post_id: FACEBOOK_POST } };
  if (key === `POST ${PAGE.id}/feed`) return { body: { id: FACEBOOK_POST } };
  if (key === `POST ${FACEBOOK_POST}/comments`) return { body: { id: `${FACEBOOK_POST}_1` } };
  if (key === `GET ${INSTAGRAM.id}/content_publishing_limit`) {
    return { body: { data: [{ quota_usage: 0, config: { quota_total: 100, quota_duration: 86400 } }] } };
  }
  if (key === `POST ${INSTAGRAM.id}/media`) return { body: { id: CONTAINER } };
  if (key === `GET ${CONTAINER}`) return { body: { status_code: 'FINISHED', id: CONTAINER } };
  if (key === `POST ${INSTAGRAM.id}/media_publish`) return { body: { id: MEDIA } };
  if (key === `GET ${MEDIA}`) return { body: { permalink: PERMALINK, id: MEDIA } };
  if (key === `GET ${MEDIA}/insights`) {
    const counts: Record<string, number> = { reach: 812, likes: 64, comments: 7, saved: 19, shares: 5 };
    return {
      body: { data: request.params.metric.split(',').map((name) => ({ name, values: [{ value: counts[name] }] })) },
    };
  }
  return graphError(`no stub for ${key}`, 803, 404);
}

const graph = mockGraph([[/.*/, metaRoute]]);
/** The permissions the operator turned down in Meta's dialog. */
let declined: ReadonlySet<string> = new Set();

/** The hero the image model made, as the bucket would serve it. */
const heroPng = await sharp({
  create: { width: 1600, height: 1000, channels: 3, background: { r: 40, g: 90, b: 140 } },
})
  .png()
  .toBuffer();
const uploads: Array<{ objectName: string; contentType: string; magic: string }> = [];
const renderer = createDatabaseRenderer({
  writeCopy: async () => HEADLINE,
  downloadImage: async (url) => {
    assert.equal(url, HERO, 'the hero the article carries is the one converted');
    return heroPng;
  },
  uploadCard: async (objectName, data, contentType) => {
    uploads.push({ objectName, contentType, magic: data.subarray(0, 3).toString('hex') });
    return `${BUCKET}/${objectName}`;
  },
});
const sleepless = async () => {};
registerProvider(createFacebookProvider({ fetch: graph.fetch, renderer, sleep: sleepless }));
registerProvider(createInstagramProvider({ fetch: graph.fetch, renderer, sleep: sleepless }));
const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH, metaSignIn: { app: APP, graph: createMetaSignInGraph({ fetch: graph.fetch }) } });

/** The article's page once the rebuild has finished, as SEOHead renders it. */
const livePage = {
  status: 200,
  body: `<meta property="og:title" content="${TITLE} | SleekDrops" />
         <meta property="og:image" content="${HERO}" />`,
};

before(async () => {
  if (!reachable) return;
  await migrate();
  await openPostingWindow('sleekdrops');
  await seedPlatforms();
  await openPostingWindow('peakodds');
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

interface Candidate {
  id: string;
  provider: string;
  externalAccountId: string;
  displayName: string;
  canPost: boolean;
  linkedPageId: string | null;
}

test('one Meta sign-in connects a Page and its Instagram account, and a published article reaches both', { skip }, async (t) => {
  // Distribution on and publishing live, through the settings the panel saves.
  const settings = await call(app, SITE, '/api/settings', {
    method: 'PUT',
    body: { publish_mode: 'auto', distribution_enabled: true },
  });
  assert.equal(settings.status, 200);

  // Continue with Facebook: the Page and the Instagram account linked to it.
  const started = await call<{ sign_in: { id: string; authorizeUrl: string } }>(app, SITE, '/api/distribution/meta/sign-ins', {
    method: 'POST',
    body: { origin: ORIGIN },
  });
  assert.equal(started.status, 201);
  const scope = new URL(started.body.sign_in.authorizeUrl).searchParams.get('scope')?.split(',') ?? [];
  for (const permission of ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights']) {
    assert.ok(scope.includes(permission), `the sign-in asks for ${permission}`);
  }
  const state = new URL(started.body.sign_in.authorizeUrl).searchParams.get('state');
  const exchanged = await call<{ sign_in: { candidates: Candidate[]; instagramDeclined: string[] } }>(app, SITE, '/api/distribution/meta/sign-ins/exchange', {
    method: 'POST',
    body: { code: CODE, state },
  });
  assert.equal(exchanged.status, 200);
  assert.deepEqual(exchanged.body.sign_in.instagramDeclined, []);
  const candidates = exchanged.body.sign_in.candidates;
  assert.deepEqual(
    candidates.map(({ id, provider, externalAccountId, displayName, canPost, linkedPageId }) => ({
      id,
      provider,
      externalAccountId,
      displayName,
      canPost,
      linkedPageId,
    })),
    [
      { id: `${FACEBOOK_PROVIDER}:${PAGE.id}`, provider: FACEBOOK_PROVIDER, externalAccountId: PAGE.id, displayName: PAGE.name, canPost: true, linkedPageId: null },
      { id: `${INSTAGRAM_PROVIDER}:${INSTAGRAM.id}`, provider: INSTAGRAM_PROVIDER, externalAccountId: INSTAGRAM.id, displayName: INSTAGRAM.username, canPost: true, linkedPageId: PAGE.id },
    ],
  );
  assert.ok(!JSON.stringify(exchanged.body).includes(PAGE.token), 'no Page token in the reply');

  const connected = await call<{
    sign_in: { channels: Array<{ id: string; provider: string; externalAccountId: string; status: string; tokenRef: string }>; failures: unknown[] };
  }>(app, SITE, `/api/distribution/meta/sign-ins/${started.body.sign_in.id}/connect`, {
    method: 'POST',
    body: { candidateIds: candidates.map((candidate) => candidate.id) },
  });
  assert.equal(connected.status, 200);
  assert.deepEqual(connected.body.sign_in.failures, []);
  const channels = connected.body.sign_in.channels;
  assert.deepEqual(
    channels.map(({ provider, externalAccountId, status }) => ({ provider, externalAccountId, status })).sort((a, b) => a.provider.localeCompare(b.provider)),
    [
      { provider: FACEBOOK_PROVIDER, externalAccountId: PAGE.id, status: 'active' },
      { provider: INSTAGRAM_PROVIDER, externalAccountId: INSTAGRAM.id, status: 'active' },
    ],
  );
  const instagramChannel = channels.find((channel) => channel.provider === INSTAGRAM_PROVIDER)!;
  assert.match(instagramChannel.tokenRef, /^instagram-/, 'the Page token is kept under an Instagram reference');
  assert.ok(!JSON.stringify(connected.body).includes(PAGE.token), 'and never sent back');

  // Publish: the stage writes the post, asks for the rebuild and queues the piece.
  fakeGitHub(t);
  const slug = `quiet-commutes-${randomUUID().slice(0, 8)}`;
  const row = await insertArticle({
    title: TITLE,
    slug,
    stage: 'publish',
    status: 'queued',
    draft_md: 'The body.',
    frontmatter: JSON.stringify({ title: TITLE, author: 'desk', pubDate: '2026-12-21', heroImage: HERO }),
    affiliate_links: '[]',
    hero_image_source: 'generated',
  });
  const [current] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [row.id]);
  const published = await withEnv(SLEEKDROPS_TARGET_ENV, () => executeStage(current, 'publish', null, new UsageTracker()));
  assert.deepEqual(published.next, { stage: 'done', status: 'done' });

  const queued = await q<DistributionQueueRow>('SELECT * FROM distribution_queue WHERE article_id = $1 ORDER BY provider', [row.id]);
  assert.deepEqual(
    queued.map((item) => ({ provider: item.provider, status: item.status })),
    [
      { provider: FACEBOOK_PROVIDER, status: 'pending' },
      { provider: INSTAGRAM_PROVIDER, status: 'pending' },
    ],
    'one item per channel',
  );

  // The worker: readiness, composition and the two networks.
  const outcomes = await withEnv(SLEEKDROPS_TARGET_ENV, () => distributionTick({ fetchPage: async () => livePage }));
  assert.deepEqual(outcomes, ['posted', 'posted']);

  const posted = await q<DistributionQueueRow>('SELECT * FROM distribution_queue WHERE article_id = $1 ORDER BY provider', [row.id]);
  assert.deepEqual(
    posted.map((item) => ({ provider: item.provider, status: item.status, remotePostId: item.remote_post_id, remoteUrl: item.remote_url })),
    [
      { provider: FACEBOOK_PROVIDER, status: 'posted', remotePostId: FACEBOOK_POST, remoteUrl: null },
      { provider: INSTAGRAM_PROVIDER, status: 'posted', remotePostId: MEDIA, remoteUrl: PERMALINK },
    ],
  );

  // What Instagram was sent: a JPEG of the hero filed under the site's social
  // folder, and a caption carrying the address as text with the bio cue.
  const media = graph.calls.find((request) => request.method === 'POST' && request.path === `${INSTAGRAM.id}/media`)!;
  assert.equal(uploads.length, 1, 'one conversion, for Instagram; Facebook takes the hero as it is');
  assert.match(uploads[0].objectName, new RegExp(`^social/sleekdrops/${slug}-instagram-[0-9a-f]{8}\\.jpg$`));
  assert.equal(uploads[0].contentType, 'image/jpeg');
  assert.equal(uploads[0].magic, 'ffd8ff');
  assert.equal(media.params.image_url, `${BUCKET}/${uploads[0].objectName}`);
  assert.ok(media.params.caption.includes(HEADLINE));
  assert.ok(media.params.caption.includes(`${LINK_IN_BIO_CUE}\nhttps://sleekdrops.com/`), media.params.caption);
  assert.ok(!graph.calls.some((request) => request.path.startsWith(`${MEDIA}/comments`)), 'no first-comment link on Instagram');
  // debug_token is the one call that names the token it inspects, as Meta's API requires.
  const authorised = graph.calls.filter((request) => request.path !== 'debug_token');
  assert.ok(authorised.every((request) => !request.url.includes(PAGE.token)), 'the Page token never rides in a URL');

  // Insights through the existing collector, read back through the item route.
  const instagramItem = (await getItem(posted[1].id))!;
  const reading = await collectItemInsights(instagramItem, {
    now: () => new Date(new Date(instagramItem.postedAt!).getTime() + 3 * 3_600_000),
  });
  assert.equal(reading, 'recorded', 'an Instagram post has no comment link to judge, so it is never flagged');
  const detail = await call<{ item: { remoteUrl: string | null }; metrics: Array<Record<string, number | null>> }>(
    app,
    SITE,
    `/api/distribution/items/${instagramItem.id}`,
  );
  assert.equal(detail.status, 200);
  assert.equal(detail.body.item.remoteUrl, PERMALINK);
  const [latest] = detail.body.metrics;
  assert.deepEqual(
    { reach: latest.reach, likes: latest.likes, comments: latest.comments, saves: latest.saves, shares: latest.shares },
    { reach: 812, likes: 64, comments: 7, saves: 19, shares: 5 },
  );
});

test('declining the Instagram permissions still connects Pages, and lists no Instagram account', { skip }, async () => {
  declined = new Set(INSTAGRAM_SIGN_IN_SCOPES);
  try {
    const started = await call<{ sign_in: { id: string; authorizeUrl: string } }>(app, SITE, '/api/distribution/meta/sign-ins', {
      method: 'POST',
      body: { origin: ORIGIN },
    });
    const state = new URL(started.body.sign_in.authorizeUrl).searchParams.get('state');
    const exchanged = await call<{ sign_in: { candidates: Candidate[]; instagramDeclined: string[] } }>(
      app,
      SITE,
      '/api/distribution/meta/sign-ins/exchange',
      { method: 'POST', body: { code: CODE, state } },
    );
    assert.equal(exchanged.status, 200);
    assert.deepEqual(exchanged.body.sign_in.instagramDeclined, [...INSTAGRAM_SIGN_IN_SCOPES], 'and says why');
    assert.deepEqual(
      exchanged.body.sign_in.candidates.map(({ provider, externalAccountId }) => ({ provider, externalAccountId })),
      [{ provider: FACEBOOK_PROVIDER, externalAccountId: PAGE.id }],
    );
  } finally {
    declined = new Set();
  }
});
