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
import { call, TEST_ADMIN_TOKEN } from './testClient.js';

const scratch = scratchDatabase('agent_deals_api');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}
process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN;
process.env.GITHUB_TOKEN = 'test-github-token';
process.env.GITHUB_REPO = 'example/sleekdrops';

const { pool, q } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { createApp } = await import('./server.js');
const { DEALS_SETTINGS_EMPTY_ERROR, DEALS_UNAVAILABLE_ERROR } = await import('../content/dealAdmin.js');
const { DEAL_STATUSES } = await import('../db/deals.js');

import type { DealListRow, DealRow } from '../db/deals.js';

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

const app = createApp();
const realFetch = globalThis.fetch;

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

after(async () => {
  globalThis.fetch = realFetch;
  await pool.end();
  if (reachable) await scratch.drop();
});

interface DealFixture {
  title?: string;
  status?: DealRow['status'];
  /** How long ago the price was last checked. */
  checkedHoursAgo?: number;
  createdMinutesAgo?: number;
}

/** A deal of `platformId`'s, written as the deal checker leaves one. */
async function insertDeal(platformId: string, fixture: DealFixture = {}): Promise<string> {
  const slug = `deal-${randomUUID().slice(0, 8)}`;
  const [row] = await q<{ id: string }>(
    `INSERT INTO deals (platform_id, slug, title, retailer, product_url, go_slug, price_now_cents,
                        was_price_cents, was_price_from, was_price_to, price_checked_at, checked_url,
                        status, created_at)
     VALUES ($1, $2, $3, 'JB Hi-Fi', 'https://www.jbhifi.com.au/products/x', $2, 19900,
             24900, now() - make_interval(days => 30), now() - make_interval(days => 2),
             now() - make_interval(hours => $4), 'https://www.jbhifi.com.au/products/x',
             $5, now() - make_interval(mins => $6))
     RETURNING id`,
    [
      platformId,
      slug,
      fixture.title ?? 'Sony WH-1000XM5',
      fixture.checkedHoursAgo ?? 1,
      fixture.status ?? 'live',
      fixture.createdMinutesAgo ?? 0,
    ],
  );
  return row.id;
}

async function dealStatus(id: string): Promise<{ status: string; taken_down_reason: string | null }> {
  const [row] = await q<{ status: string; taken_down_reason: string | null }>(
    'SELECT status, taken_down_reason FROM deals WHERE id = $1',
    [id],
  );
  return row;
}

interface Dispatch {
  url: string;
  eventType: unknown;
}

/** Answer every repository dispatch with `status`, and keep what each asked for. */
function answerDispatches(status: number): Dispatch[] {
  const dispatches: Dispatch[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { event_type?: unknown };
    dispatches.push({ url: String(input), eventType: body.event_type });
    return new Response(status === 204 ? null : 'GitHub is down', { status });
  }) as typeof fetch;
  return dispatches;
}

const takeDown = (platform: string, id: string) =>
  call<TakeDownReply | ErrorReply>(app, platform, `/api/deals/${id}/take-down`, { method: 'POST' });

const saveSettings = (body: unknown) =>
  call<DealsSettingsReply | ErrorReply>(app, 'sleekdrops', '/api/deals/settings', { method: 'PUT', body });

test("the deal list holds only the site's own deals, newest first, each saying whether it is live", { skip }, async () => {
  const older = await insertDeal('sleekdrops', { title: 'Older', createdMinutesAgo: 10 });
  const stale = await insertDeal('sleekdrops', { title: 'Stale', checkedHoursAgo: 30, createdMinutesAgo: 5 });
  const otherSite = await insertDeal('peakodds', { title: 'Not ours' });

  const { status, body } = await call<DealList>(app, 'sleekdrops', '/api/deals?limit=200');

  assert.equal(status, 200);
  const ids = body.deals.map((deal) => deal.id);
  assert.ok(!ids.includes(otherSite));
  assert.ok(ids.indexOf(stale) < ids.indexOf(older), 'newest first');
  const byId = new Map(body.deals.map((deal) => [deal.id, deal]));
  assert.equal(byId.get(older)?.is_live, true);
  assert.equal(byId.get(stale)?.status, 'live');
  assert.equal(byId.get(stale)?.is_live, false);
  assert.equal(byId.get(older)?.was_price_cents, 24900);
  assert.ok(!Number.isNaN(Date.parse(byId.get(older)?.price_checked_at ?? '')));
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

test('a site that does not offer deals is refused by every deal route', { skip }, async () => {
  const deal = await insertDeal('peakodds');
  const replies = await Promise.all([
    call<ErrorReply>(app, 'peakodds', '/api/deals'),
    call<ErrorReply>(app, 'peakodds', '/api/deals/settings'),
    call<ErrorReply>(app, 'peakodds', '/api/deals/settings', { method: 'PUT', body: { enabled: true } }),
    call<ErrorReply>(app, 'peakodds', `/api/deals/${deal}/take-down`, { method: 'POST' }),
  ]);

  for (const reply of replies) {
    assert.equal(reply.status, 409);
    assert.deepEqual(reply.body, { error: DEALS_UNAVAILABLE_ERROR });
  }
  assert.equal((await dealStatus(deal)).status, 'live');
});

test("another site's deal answers a take-down exactly like a missing one, and is left live", { skip }, async () => {
  const otherSite = await insertDeal('peakodds');
  const dispatches = answerDispatches(204);

  const theirs = await takeDown('sleekdrops', otherSite);
  const missing = await takeDown('sleekdrops', randomUUID());
  const notAnId = await takeDown('sleekdrops', 'not-a-uuid');

  for (const reply of [theirs, missing, notAnId]) {
    assert.equal(reply.status, 404);
    assert.deepEqual(reply.body, { error: 'no deal with that id' });
  }
  assert.equal((await dealStatus(otherSite)).status, 'live');
  assert.equal(dispatches.length, 0);
});

test("taking a deal down marks it taken down by the operator and rebuilds the site", { skip }, async () => {
  const id = await insertDeal('sleekdrops');
  const dispatches = answerDispatches(204);

  const { status, body } = await takeDown('sleekdrops', id);

  assert.equal(status, 200);
  const reply = body as TakeDownReply;
  assert.equal(reply.deal.id, id);
  assert.equal(reply.deal.status, 'taken_down');
  assert.equal(reply.deal.taken_down_reason, 'operator');
  assert.deepEqual(reply.rebuild, { dispatched: true, dispatch_error: null });
  assert.deepEqual(await dealStatus(id), { status: 'taken_down', taken_down_reason: 'operator' });
  assert.deepEqual(dispatches, [
    { url: 'https://api.github.com/repos/example/sleekdrops/dispatches', eventType: 'content-updated' },
  ]);
});

test('a take-down whose rebuild cannot be asked for still takes the deal down and says why', { skip }, async () => {
  const id = await insertDeal('sleekdrops');
  answerDispatches(500);

  const { status, body } = await takeDown('sleekdrops', id);

  assert.equal(status, 200);
  const reply = body as TakeDownReply;
  assert.equal(reply.deal.status, 'taken_down');
  assert.equal(reply.rebuild.dispatched, false);
  assert.match(reply.rebuild.dispatch_error ?? '', /HTTP 500/);
  assert.deepEqual(await dealStatus(id), { status: 'taken_down', taken_down_reason: 'operator' });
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

// [repo.mirrored-code]: apps/admin/src/deals.test.ts pins the same statuses and daily target limits.
test('the deal statuses are the ones the admin panel labels', () => {
  assert.deepEqual(DEAL_STATUSES, ['live', 'taken_down', 'ended']);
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
