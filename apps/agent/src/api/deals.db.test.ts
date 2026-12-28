// The admin Deals tab's routes as the panel calls them: SleekDrops' deals and
// nobody else's, a refusal on a site that does not offer deals, a take-down
// that rebuilds the site without failing when the rebuild cannot be asked
// for, and the switch and daily target saved one field at a time. A database
// of this file's own, because the take-downs and settings change rows other
// suites read.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { HOUR_MS } from '../lib/timeUnits.js';
import { fakeGitHub } from '../tools/githubFake.js';
import { call, TEST_OPERATOR_AUTH } from './testClient.js';

/** SleekDrops' publish target for the rebuild a take-down asks for; GitHub is faked, so the token goes nowhere. */
const SITE_ENV = {
  GITHUB_TOKEN: 'test-github-token',
  GITHUB_REPO: 'example/sleekdrops',
  SITE_URL: 'https://sleekdrops.example',
};

const scratch = scratchDatabase('agent_deals_api');
if (reachable) await scratch.create();
// config.ts reads the GitHub token as it is first imported, which this is.
const { pool } = await withEnv(
  { ...(reachable ? { DATABASE_URL: scratch.url } : {}), ...SITE_ENV },
  () => import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { createApp } = await import('./server.js');
const { DEALS_SETTINGS_EMPTY_ERROR, DEALS_UNAVAILABLE_ERROR } = await import('../content/dealAdmin.js');
const { DEAL_STATUSES, DEAL_TAKE_DOWN_REASONS, getDeal } = await import('../db/deals.js');
const { insertDeal } = await import('../db/testFixtures.js');

import type { DealListRow } from '../db/deals.js';

/** A deal as the reply carries it: every timestamp as its ISO string. */
type DealJson = Omit<DealListRow, 'was_price_from' | 'was_price_to' | 'price_checked_at' | 'expires_at' | 'created_at' | 'updated_at'> & {
  price_checked_at: string;
};

interface DealList {
  deals: DealJson[];
  has_more: boolean;
}

interface TakeDownReply {
  deal: Omit<DealJson, 'is_live'>;
  rebuild: { dispatched: boolean; dispatch_error: string | null };
}

interface DealsSettingsReply {
  deals_settings: { enabled: boolean; daily_target: number };
}

interface ErrorReply {
  error: string;
}

const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** The deal's status and take-down reason as stored. */
async function stored(platformId: string, id: string) {
  const deal = await getDeal(platformId, id);
  return { status: deal?.status, taken_down_reason: deal?.taken_down_reason };
}

const takeDown = (platform: string, id: string) =>
  withEnv(SITE_ENV, () =>
    call<TakeDownReply | ErrorReply>(app, platform, `/api/deals/${id}/take-down`, { method: 'POST' }),
  );

const saveSettings = (body: unknown) =>
  call<DealsSettingsReply | ErrorReply>(app, 'sleekdrops', '/api/deals/settings', { method: 'PUT', body });

test("the deal list holds only the site's own deals, newest first, each saying whether it is live", { skip }, async () => {
  const older = await insertDeal('sleekdrops', { price_now_cents: 19_900, was_price_cents: 24_900 });
  const stale = await insertDeal('sleekdrops', { price_checked_at: new Date(Date.now() - 30 * HOUR_MS) });
  const otherSite = await insertDeal('peakodds');

  const { status, body } = await call<DealList>(app, 'sleekdrops', '/api/deals?limit=200');

  assert.equal(status, 200);
  const ids = body.deals.map((deal) => deal.id);
  assert.ok(!ids.includes(otherSite.id));
  assert.ok(ids.indexOf(stale.id) < ids.indexOf(older.id), 'newest first');
  const byId = new Map(body.deals.map((deal) => [deal.id, deal]));
  assert.equal(byId.get(older.id)?.is_live, true);
  assert.equal(byId.get(stale.id)?.status, 'live');
  assert.equal(byId.get(stale.id)?.is_live, false);
  assert.equal(byId.get(older.id)?.was_price_cents, 24_900);
  assert.ok(!Number.isNaN(Date.parse(byId.get(older.id)?.price_checked_at ?? '')));
  assert.equal(body.has_more, false);
});

test('a capped deal list says there are more', { skip }, async () => {
  await insertDeal('sleekdrops');
  await insertDeal('sleekdrops');

  const { status, body } = await call<DealList>(app, 'sleekdrops', '/api/deals?limit=1');

  assert.equal(status, 200);
  assert.equal(body.deals.length, 1);
  assert.equal(body.has_more, true);
});

// [repo.mirrored-code]: apps/admin/src/deals.test.ts pins 200 as the limit the tab asks for.
test('a deal list limit outside 1 to 200 is refused naming the limit', { skip }, async () => {
  for (const limit of ['0', '201', 'many']) {
    const { status, body } = await call<ErrorReply>(app, 'sleekdrops', `/api/deals?limit=${limit}`);
    assert.equal(status, 400);
    assert.match(body.error, /^limit: /);
  }
});

test('a site that does not offer deals is refused by every deal route', { skip }, async (t) => {
  const deal = await insertDeal('peakodds');
  const github = fakeGitHub(t);
  const replies = await Promise.all([
    call<ErrorReply>(app, 'peakodds', '/api/deals'),
    call<ErrorReply>(app, 'peakodds', '/api/deals/settings'),
    call<ErrorReply>(app, 'peakodds', '/api/deals/settings', { method: 'PUT', body: { enabled: true } }),
    takeDown('peakodds', deal.id),
  ]);

  for (const reply of replies) {
    assert.equal(reply.status, 409);
    assert.deepEqual(reply.body, { error: DEALS_UNAVAILABLE_ERROR });
  }
  assert.equal((await stored('peakodds', deal.id)).status, 'live');
  assert.equal(github.calls.length, 0);
});

test('every deal route refuses a request with no operator sign-in and changes nothing', { skip }, async (t) => {
  const deal = await insertDeal('sleekdrops');
  const github = fakeGitHub(t);
  const routes: Array<[method: string, path: string]> = [
    ['GET', '/api/deals'],
    ['GET', '/api/deals/settings'],
    ['PUT', '/api/deals/settings'],
    ['POST', `/api/deals/${deal.id}/take-down`],
  ];

  for (const [method, path] of routes) {
    const res = await app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { 'X-Platform': 'sleekdrops', 'Content-Type': 'application/json' },
        ...(method === 'PUT' ? { body: JSON.stringify({ enabled: false }) } : {}),
      }),
    );
    assert.equal(res.status, 401, `${method} ${path} must require a sign-in`);
  }
  assert.equal((await stored('sleekdrops', deal.id)).status, 'live');
  assert.equal(github.calls.length, 0);
});

test("another site's deal answers a take-down exactly like a missing one, and is left live", { skip }, async (t) => {
  const otherSite = await insertDeal('peakodds');
  const github = fakeGitHub(t);

  const theirs = await takeDown('sleekdrops', otherSite.id);
  const missing = await takeDown('sleekdrops', randomUUID());
  const notAnId = await takeDown('sleekdrops', 'not-a-uuid');

  for (const reply of [theirs, missing, notAnId]) {
    assert.equal(reply.status, 404);
    assert.deepEqual(reply.body, { error: 'no deal with that id' });
  }
  assert.equal((await stored('peakodds', otherSite.id)).status, 'live');
  assert.equal(github.calls.length, 0);
});

test('taking a deal down marks it taken down by the operator and rebuilds the site', { skip }, async (t) => {
  const { id } = await insertDeal('sleekdrops');
  const github = fakeGitHub(t);

  const { status, body } = await takeDown('sleekdrops', id);

  assert.equal(status, 200);
  const reply = body as TakeDownReply;
  assert.equal(reply.deal.id, id);
  assert.equal(reply.deal.status, 'taken_down');
  assert.equal(reply.deal.taken_down_reason, 'operator');
  assert.deepEqual(reply.rebuild, { dispatched: true, dispatch_error: null });
  assert.deepEqual(await stored('sleekdrops', id), { status: 'taken_down', taken_down_reason: 'operator' });
  assert.equal(github.calls.length, 1);
});

test('a take-down whose rebuild cannot be asked for still takes the deal down and says why', { skip }, async (t) => {
  const { id } = await insertDeal('sleekdrops');
  fakeGitHub(t, () => new Response('GitHub is down', { status: 500 }));

  const { status, body } = await takeDown('sleekdrops', id);

  assert.equal(status, 200);
  const reply = body as TakeDownReply;
  assert.equal(reply.deal.status, 'taken_down');
  assert.equal(reply.rebuild.dispatched, false);
  assert.match(reply.rebuild.dispatch_error ?? '', /HTTP 500/);
  assert.deepEqual(await stored('sleekdrops', id), { status: 'taken_down', taken_down_reason: 'operator' });
});

test('the switch and the daily target are saved one at a time, each keeping the other', { skip }, async () => {
  const initial = await call<DealsSettingsReply>(app, 'sleekdrops', '/api/deals/settings');
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body, { deals_settings: { enabled: true, daily_target: 5 } });

  const target = await saveSettings({ daily_target: 20 });
  assert.equal(target.status, 200);
  assert.deepEqual(target.body, { deals_settings: { enabled: true, daily_target: 20 } });

  const paused = await saveSettings({ enabled: false });
  assert.deepEqual(paused.body, { deals_settings: { enabled: false, daily_target: 20 } });

  const none = await saveSettings({ daily_target: 0 });
  assert.deepEqual(none.body, { deals_settings: { enabled: false, daily_target: 0 } });

  const reread = await call<DealsSettingsReply>(app, 'sleekdrops', '/api/deals/settings');
  assert.deepEqual(reread.body, { deals_settings: { enabled: false, daily_target: 0 } });
});

// [repo.mirrored-code]: apps/admin/src/deals.test.ts pins the same statuses, take-down reasons and daily target limits.
test('the deal statuses and take-down reasons are the ones the admin panel labels', () => {
  assert.deepEqual(DEAL_STATUSES, ['live', 'taken_down', 'ended']);
  assert.deepEqual(DEAL_TAKE_DOWN_REASONS, [
    'operator',
    'price_rose',
    'out_of_stock',
    'sale_ended',
    'page_gone',
    'page_refused',
    'retailer_not_allowed',
    'category_not_allowed',
  ]);
});

test('a daily target that is not a whole number from 0 to 20 is refused and nothing is saved', { skip }, async () => {
  await saveSettings({ enabled: true, daily_target: 7 });

  for (const daily_target of [21, -1, 2.5, '5', null]) {
    const { status, body } = await saveSettings({ daily_target });
    assert.equal(status, 400, `daily_target ${String(daily_target)}`);
    assert.match((body as ErrorReply).error, /^daily_target: /);
  }

  const reread = await call<DealsSettingsReply>(app, 'sleekdrops', '/api/deals/settings');
  assert.deepEqual(reread.body, { deals_settings: { enabled: true, daily_target: 7 } });
});

test('a settings save with nothing to change, an unknown field or a non-boolean switch is refused', { skip }, async () => {
  const empty = await saveSettings({});
  assert.equal(empty.status, 400);
  assert.deepEqual(empty.body, { error: DEALS_SETTINGS_EMPTY_ERROR });

  const unknown = await saveSettings({ daily_target: 3, featured: true });
  assert.equal(unknown.status, 400);
  assert.deepEqual(unknown.body, { error: 'featured not editable' });

  const switchText = await saveSettings({ enabled: 'yes' });
  assert.equal(switchText.status, 400);
  assert.match((switchText.body as ErrorReply).error, /^enabled: /);

  const notJson = await saveSettings(undefined);
  assert.equal(notJson.status, 400);
});
