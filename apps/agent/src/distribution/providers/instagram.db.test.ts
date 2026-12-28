// The Instagram adapter against a stubbed Graph API and a real connection row.
//
// Graph is stubbed at `fetch`, so each assertion is about the request the
// adapter builds: the account it posts to, the form body, and the header the
// Page token travels in. The connection row is real because a rejected token
// has to take it out of the rotation, as a Facebook Page's does.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { poolSkip } from '../../db/testProbe.js';
import { graphError, mockGraph, type RecordedCall, type Reply, type Route } from './facebookGraphFake.js';

const { pool, q } = await import('../../db/pool.js');
const { openPostingWindow } = await import('../../db/testFixtures.js');
const { migrate } = await import('../../db/migrate.js');
const { getConnection, upsertConnection } = await import('../channels.js');
const { PermanentProviderError, ProviderHoldError } = await import('../types.js');
const {
  CONTAINER_STATUS_POLLS,
  createInstagramProvider,
  INSTAGRAM_PROVIDER,
  InstagramContainerError,
  InstagramPublishingLimitError,
  NO_INSTAGRAM_IMAGE_MESSAGE,
} = await import('./instagram.js');

import type { PayloadRenderer } from './payloadRenderer.js';
import type { DistributionItem, RenderedPayload } from '../types.js';

const skip = await poolSkip(pool);
const reachable = skip === false;
if (reachable) {
  await migrate();
  await openPostingWindow('sleekdrops');
}

const PAGE_TOKEN = `EAApage-instagram-${randomUUID()}`;
const PHOTO = 'https://example.supabase.co/storage/v1/object/public/images/social/sleekdrops/quiet-instagram-0a1b2c3d.jpg';
const PERMALINK = 'https://www.instagram.com/p/C9xYz1AbCdE/';
const CAPTION = 'Affiliate disclosure.\n\nThe $399 Bose is the one to buy.\n\nFull guide: link in bio.\nhttps://sleekdrops.com/quiet';

const connections: string[] = [];

after(async () => {
  if (reachable) await q('DELETE FROM channel_connections WHERE id = ANY($1)', [connections]);
  await pool.end();
});

/** An Instagram account connected for SleekDrops, through the same write a sign-in makes. */
async function connected(): Promise<{ id: string; accountId: string }> {
  const accountId = `1784${randomUUID().replace(/\D/g, '').slice(0, 11)}`;
  const row = await upsertConnection({
    platformId: 'sleekdrops',
    provider: INSTAGRAM_PROVIDER,
    externalAccountId: accountId,
    displayName: 'sleekdrops.au',
    tokenRef: `instagram-account-token-${accountId}`,
    expiresInSeconds: null,
  });
  connections.push(row.id);
  return { id: row.id, accountId };
}

function payload(imageUrl: string | null, renderedAt: string | undefined = new Date().toISOString()): RenderedPayload {
  return {
    caption: CAPTION,
    url: 'https://sleekdrops.com/quiet',
    placement: 'in_body',
    commentText: null,
    imageUrl,
    imageSource: imageUrl ? 'generated' : 'found',
    renderedAt,
    expected: { ogTitle: 'Quiet', ogImage: null },
  };
}

function item(connectionId: string, stored: RenderedPayload = payload(null, undefined)): DistributionItem {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    articleId: randomUUID(),
    slug: 'quiet',
    channelConnectionId: connectionId,
    provider: INSTAGRAM_PROVIDER,
    payload: stored,
    placement: 'in_body',
    scheduledAt: now,
    status: 'posting',
    attempts: 1,
    lastError: null,
    remotePostId: null,
    readinessStartedAt: now,
    postedAt: null,
    insightsFlag: null,
    holdReason: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** A renderer that hands back `first`, and `recomposed` when asked to compose again. */
function renderer(first: RenderedPayload, recomposed: RenderedPayload | null = null) {
  const asked: string[] = [];
  const stub: PayloadRenderer = {
    forItem: async () => {
      asked.push('forItem');
      return first;
    },
    forPlacement: async () => {
      asked.push('forPlacement');
      return recomposed;
    },
  };
  return { stub, asked };
}

/** Instagram as a happy account sees it, with the container's statuses in order. */
function instagram(accountId: string, statuses: string[] = ['IN_PROGRESS', 'FINISHED'], quota = { used: 3, total: 100 }): Route[] {
  let poll = 0;
  return [
    [
      new RegExp(`^GET ${accountId}/content_publishing_limit$`),
      () => ({ body: { data: [{ quota_usage: quota.used, config: { quota_total: quota.total, quota_duration: 86400 } }] } }),
    ],
    [new RegExp(`^POST ${accountId}/media$`), () => ({ body: { id: '17889455560051444' } })],
    [/^GET 17889455560051444$/, () => ({ body: { status_code: statuses[Math.min(poll++, statuses.length - 1)] } })],
    [new RegExp(`^POST ${accountId}/media_publish$`), () => ({ body: { id: '17895695668004550' } })],
    [/^GET 17895695668004550$/, () => ({ body: { permalink: PERMALINK, id: '17895695668004550' } })],
  ];
}

const sleepless = { sleep: async () => {} };
const sent = (calls: RecordedCall[], key: string) => calls.find((call) => `${call.method} ${call.path}`.endsWith(key));

test('a post creates a container from the photo and caption, waits for it, publishes it and keeps the permalink', { skip }, async () => {
  const { id, accountId } = await connected();
  const { fetch, calls } = mockGraph(instagram(accountId));
  const { stub } = renderer(payload(PHOTO));

  const receipt = await createInstagramProvider({ fetch, renderer: stub, ...sleepless }).post({
    accessToken: PAGE_TOKEN,
    externalAccountId: accountId,
    item: item(id),
  });

  assert.deepEqual(receipt, { remotePostId: '17895695668004550', remoteUrl: PERMALINK });
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.path}`),
    [
      `GET ${accountId}/content_publishing_limit`,
      `POST ${accountId}/media`,
      'GET 17889455560051444',
      'GET 17889455560051444',
      `POST ${accountId}/media_publish`,
      'GET 17895695668004550',
    ],
    'the allowance is read before anything is created, and the container is published only once FINISHED',
  );
  assert.deepEqual(sent(calls, '/media')?.params, { image_url: PHOTO, caption: CAPTION });
  assert.deepEqual(sent(calls, '/media_publish')?.params, { creation_id: '17889455560051444' });
  assert.ok(calls.every((call) => call.authorization === `Bearer ${PAGE_TOKEN}`), 'the Page token is the bearer');
  assert.ok(calls.every((call) => !call.url.includes(PAGE_TOKEN)), 'and never part of a URL');
});

test('an account at its daily publishing limit waits and creates nothing', { skip }, async () => {
  const { id, accountId } = await connected();
  const { fetch, calls } = mockGraph(instagram(accountId, ['FINISHED'], { used: 100, total: 100 }));
  const { stub, asked } = renderer(payload(PHOTO));

  const attempt = createInstagramProvider({ fetch, renderer: stub, ...sleepless }).post({
    accessToken: PAGE_TOKEN,
    externalAccountId: accountId,
    item: item(id),
  });

  await assert.rejects(attempt, (err: unknown) => {
    assert.ok(err instanceof InstagramPublishingLimitError);
    assert.ok(!(err instanceof PermanentProviderError), 'transient: the allowance refills');
    return true;
  });
  assert.deepEqual(asked, [], 'no copy or image is composed for a post that cannot go out');
  assert.equal(calls.filter((call) => call.method === 'POST').length, 0);
});

test('a container that never finishes is given up after a bounded number of polls, unpublished', { skip }, async () => {
  const { id, accountId } = await connected();
  const { fetch, calls } = mockGraph(instagram(accountId, ['IN_PROGRESS']));
  const waits: number[] = [];

  await assert.rejects(
    createInstagramProvider({ fetch, renderer: renderer(payload(PHOTO)).stub, sleep: async (ms) => void waits.push(ms) }).post({
      accessToken: PAGE_TOKEN,
      externalAccountId: accountId,
      item: item(id),
    }),
    InstagramContainerError,
  );
  assert.equal(calls.filter((call) => call.path === '17889455560051444').length, CONTAINER_STATUS_POLLS);
  assert.equal(waits.length, CONTAINER_STATUS_POLLS - 1);
  assert.equal(sent(calls, '/media_publish'), undefined);
});

test('a container Instagram could not process is not published', { skip }, async () => {
  const { id, accountId } = await connected();
  const { fetch, calls } = mockGraph(instagram(accountId, ['ERROR']));

  await assert.rejects(
    createInstagramProvider({ fetch, renderer: renderer(payload(PHOTO)).stub, ...sleepless }).post({
      accessToken: PAGE_TOKEN,
      externalAccountId: accountId,
      item: item(id),
    }),
    /could not prepare the photo for posting \(container status ERROR\)/,
  );
  assert.equal(sent(calls, '/media_publish'), undefined);
});

test('an item with no image we may upload is held, never posted as text', { skip }, async () => {
  const { id, accountId } = await connected();
  const { fetch, calls } = mockGraph(instagram(accountId));

  await assert.rejects(
    createInstagramProvider({ fetch, renderer: renderer(payload(null)).stub, ...sleepless }).post({
      accessToken: PAGE_TOKEN,
      externalAccountId: accountId,
      item: item(id),
    }),
    (err: unknown) => {
      assert.ok(err instanceof ProviderHoldError);
      assert.equal(err.reason, 'no_safe_image');
      assert.equal(err.message, NO_INSTAGRAM_IMAGE_MESSAGE);
      return true;
    },
  );
  assert.equal(sent(calls, '/media'), undefined);
});

test('a released item that was held for no image is composed again, and posts once it has one', { skip }, async () => {
  const { id, accountId } = await connected();
  const { fetch } = mockGraph(instagram(accountId, ['FINISHED']));
  const heldEarlier = payload(null);
  const { stub, asked } = renderer(heldEarlier, payload(PHOTO));

  const receipt = await createInstagramProvider({ fetch, renderer: stub, ...sleepless }).post({
    accessToken: PAGE_TOKEN,
    externalAccountId: accountId,
    item: item(id, heldEarlier),
  });

  assert.deepEqual(asked, ['forItem', 'forPlacement']);
  assert.equal(receipt.remotePostId, '17895695668004550');
});

test('a token Instagram rejects takes the channel out of the rotation with a reconnect message', { skip }, async () => {
  const { id, accountId } = await connected();
  const { fetch } = mockGraph([
    [/content_publishing_limit$/, () => graphError(`Error validating access token: ${PAGE_TOKEN} has expired.`, 190)],
  ]);

  await assert.rejects(
    createInstagramProvider({ fetch, renderer: renderer(payload(PHOTO)).stub, ...sleepless }).post({
      accessToken: PAGE_TOKEN,
      externalAccountId: accountId,
      item: item(id),
    }),
    (err: unknown) => {
      assert.ok(err instanceof PermanentProviderError);
      assert.match(err.message, /^Instagram rejected the access token .*Continue with Facebook in Channels to reconnect this account/);
      assert.ok(!err.message.includes(PAGE_TOKEN), 'Meta quoting the token back is scrubbed');
      return true;
    },
  );
  assert.equal((await getConnection(id))?.status, 'needs_reauth');
});

test('a permalink that cannot be read does not fail a post that is already live', { skip }, async () => {
  const { id, accountId } = await connected();
  const routes = instagram(accountId, ['FINISHED']).filter(([match]) => !match.test('GET 17895695668004550'));
  const { fetch } = mockGraph(routes);

  const receipt = await createInstagramProvider({ fetch, renderer: renderer(payload(PHOTO)).stub, ...sleepless }).post({
    accessToken: PAGE_TOKEN,
    externalAccountId: accountId,
    item: item(id),
  });
  assert.deepEqual(receipt, { remotePostId: '17895695668004550', remoteUrl: undefined });
});

test('insights read reach, likes, comments, saves and shares, and none of Facebook’s counters', { skip }, async () => {
  const { accountId } = await connected();
  const metric = (name: string, value: number) => ({ name, period: 'lifetime', values: [{ value }] });
  const { fetch, calls } = mockGraph([
    [
      /^GET 17895695668004550\/insights$/,
      (): Reply => ({
        body: { data: [metric('reach', 840), metric('likes', 52), metric('comments', 4), metric('saved', 9), metric('shares', 3)] },
      }),
    ],
  ]);

  const snapshot = await createInstagramProvider({ fetch, now: () => new Date('2026-12-22T00:00:00Z') }).fetchInsights({
    accessToken: PAGE_TOKEN,
    externalAccountId: accountId,
    remotePostId: '17895695668004550',
  });

  assert.deepEqual(snapshot, {
    impressions: null,
    clicks: null,
    reactions: null,
    reach: 840,
    likes: 52,
    comments: 4,
    saves: 9,
    shares: 3,
    fetchedAt: '2026-12-22T00:00:00.000Z',
  });
  assert.equal(calls[0].params.metric, 'reach,likes,comments,saved,shares');
});

test('connecting reads the account linked to the Page a token belongs to', { skip }, async () => {
  const { fetch } = mockGraph([
    [/^GET me$/, () => ({ body: { id: '104821337765210', name: 'Sleek Drops Tech', instagram_business_account: { id: '17841405822304914', username: 'sleekdrops.au' } } })],
    [/^GET debug_token$/, () => ({ body: { data: { is_valid: true, expires_at: 0 } } })],
  ]);
  const details = await createInstagramProvider({ fetch }).authenticate({ token: PAGE_TOKEN });
  assert.deepEqual(details, {
    externalAccountId: '17841405822304914',
    displayName: 'sleekdrops.au',
    accessToken: PAGE_TOKEN,
    expiresIn: null,
  });

  const unlinked = mockGraph([[/^GET me$/, () => ({ body: { id: '104990418273355', name: 'Hulaki Test Page' } })]]);
  await assert.rejects(
    createInstagramProvider({ fetch: unlinked.fetch }).authenticate({ token: PAGE_TOKEN }),
    /the Facebook Page Hulaki Test Page has no Instagram professional account linked/,
  );
});
