// The deals tables (migration 036) and their one store, db/deals.ts, against a
// database of this file's own, built with the Data API roles in place so the
// publishable key's grant, read policy and lockdown run as on Supabase.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { DAY_MS, HOUR_MS } from '../lib/timeUnits.js';
import type { NewDeal } from './deals.js';

const scratch = scratchDatabase('agent_deals');
if (reachable) await scratch.create();
// The pool binds its target when first imported, so it keeps the scratch
// database once withEnv restores DATABASE_URL.
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('./pool.js'));
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { asAnon, checkConstraintValues, ensureDataApiRoles, insertDeal, sqlState } = await import('./testFixtures.js');
const deals = await import('./deals.js');
const { sleekdropsSeed } = await import('../platform/sleekdrops/index.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');

const SLEEKDROPS = 'sleekdrops';
const PEAKODDS = 'peakodds';

before(async () => {
  if (!reachable) return;
  await ensureDataApiRoles();
  await migrate();
  await seedPlatforms();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

function newDeal(slug: string, fields: Partial<NewDeal> = {}): NewDeal {
  return {
    slug,
    title: `Fixture deal ${slug}`,
    description: 'A fixture deal.',
    brand: 'Dyson',
    brand_mark: 'D',
    retailer: 'JB Hi-Fi',
    category_slug: 'home',
    product_url: `https://www.jbhifi.com.au/products/${slug}`,
    go_slug: `${slug}-jb`,
    price_now_cents: 49_900,
    was_price_cents: null,
    was_price_from: null,
    was_price_to: null,
    checked_url: `https://www.jbhifi.com.au/products/${slug}`,
    expires_at: new Date('2099-01-01T00:00:00Z'),
    featured: false,
    ...fields,
  };
}

/** Move a deal's last check back by `hours` on the database clock. */
async function checkedHoursAgo(slug: string, hours: number): Promise<void> {
  await q(
    `UPDATE deals SET price_checked_at = now() - make_interval(hours => $2) WHERE platform_id = $1 AND slug = $3`,
    [SLEEKDROPS, hours, slug],
  );
}

test('the database allows exactly the deal statuses the agent knows', { skip }, async () => {
  assert.deepEqual(await checkConstraintValues('deals', 'deals_status_check'), [...deals.DEAL_STATUSES]);
});

test('the database allows exactly the take-down reasons the agent knows', { skip }, async () => {
  assert.deepEqual(await checkConstraintValues('deals', 'deals_taken_down_reason_check'), [
    ...deals.DEAL_TAKE_DOWN_REASONS,
  ]);
});

test('a deal is one row per platform and slug, and writing it again updates that row', { skip }, async () => {
  const first = await deals.upsertDeal(SLEEKDROPS, newDeal('upsert-once'));
  const again = await deals.upsertDeal(SLEEKDROPS, newDeal('upsert-once', { price_now_cents: 44_900 }));
  const elsewhere = await deals.upsertDeal(PEAKODDS, newDeal('upsert-once'));

  assert.equal(again.id, first.id);
  assert.equal(again.price_now_cents, 44_900);
  assert.notEqual(elsewhere.id, first.id);
  assert.equal((await deals.getDeal(SLEEKDROPS, first.id))?.price_now_cents, 44_900);
  assert.equal((await deals.getDeal(PEAKODDS, elsewhere.id))?.price_now_cents, 49_900);
});

test("a deal is found by its id on its own platform only, and a malformed id finds nothing", { skip }, async () => {
  const deal = await deals.upsertDeal(SLEEKDROPS, newDeal('found-by-id'));
  assert.equal((await deals.getDeal(SLEEKDROPS, deal.id))?.slug, 'found-by-id');
  assert.equal(await deals.getDeal(PEAKODDS, deal.id), null);
  assert.equal(await deals.getDeal(SLEEKDROPS, '00000000-0000-4000-8000-000000000000'), null);
  assert.equal(await deals.getDeal(SLEEKDROPS, 'found-by-id'), null);
});

test('a was-price needs both dates and must be above the price now', { skip }, async () => {
  const backed = await deals.upsertDeal(
    SLEEKDROPS,
    newDeal('backed-was', {
      was_price_cents: 59_900,
      was_price_from: new Date('2026-11-01T00:00:00Z'),
      was_price_to: new Date('2026-12-20T00:00:00Z'),
    }),
  );
  assert.equal(backed.was_price_cents, 59_900);

  await assert.rejects(deals.upsertDeal(SLEEKDROPS, newDeal('was-no-dates', { was_price_cents: 59_900 })), {
    code: '23514',
  });
  await assert.rejects(
    deals.upsertDeal(
      SLEEKDROPS,
      newDeal('was-below-now', {
        was_price_cents: 39_900,
        was_price_from: new Date('2026-11-01T00:00:00Z'),
        was_price_to: new Date('2026-12-20T00:00:00Z'),
      }),
    ),
    { code: '23514' },
  );
});

/** One deal for each way a deal is or is not live, slugs prefixed with `prefix`. */
async function seedLivenessCases(prefix: string): Promise<void> {
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-fresh`));
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-no-end`, { expires_at: null }));
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-no-end-stale`, { expires_at: null }));
  await checkedHoursAgo(`${prefix}-no-end-stale`, 25);
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-checked-23h`));
  await checkedHoursAgo(`${prefix}-checked-23h`, 23);
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-checked-25h`));
  await checkedHoursAgo(`${prefix}-checked-25h`, 25);
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-expired`, { expires_at: new Date('2020-01-01T00:00:00Z') }));
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-ended`));
  await deals.endDeal(SLEEKDROPS, `${prefix}-ended`);
  const down = await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-taken-down`));
  await deals.takeDownDeal(SLEEKDROPS, down.id, 'operator');
}

test('only live, unexpired deals checked within 24 hours are listed live', { skip }, async () => {
  await seedLivenessCases('listed');
  const live = (await deals.listLiveDeals(SLEEKDROPS)).map((deal) => deal.slug).filter((slug) => slug.startsWith('listed-'));
  assert.deepEqual(live.sort(), ['listed-checked-23h', 'listed-fresh', 'listed-no-end']);
});

test('the live-deal SQL fragment and its TypeScript twin agree on every deal', { skip }, async () => {
  await seedLivenessCases('twin');
  const [{ now }] = await q<{ now: Date }>('SELECT now() AS now');
  const listed = (await deals.listDeals(SLEEKDROPS, { limit: 500 })).deals.filter((deal) => deal.slug.startsWith('twin-'));
  assert.equal(listed.length, 8);
  assert.equal(listed.filter((deal) => deal.is_live).length, 3);
  for (const deal of listed) assert.equal(deal.is_live, deals.isDealLive(deal, now), deal.slug);
});

test('a deal list is capped at its limit and says when there are more', { skip }, async () => {
  await deals.upsertDeal(PEAKODDS, newDeal('capped-a'));
  await deals.upsertDeal(PEAKODDS, newDeal('capped-b'));
  const all = await deals.listDeals(PEAKODDS, { limit: 500 });
  const capped = await deals.listDeals(PEAKODDS, { limit: all.deals.length - 1 });
  assert.equal(all.has_more, false);
  assert.equal(capped.has_more, true);
  assert.deepEqual(
    capped.deals.map((deal) => deal.id),
    all.deals.slice(0, -1).map((deal) => deal.id),
  );
});

test('ending lapsed deals ends the expired and stale live deals of that platform only', { skip }, async () => {
  const [{ now }] = await q<{ now: Date }>('SELECT now() AS now');
  const fresh = await insertDeal(SLEEKDROPS);
  const stale = await insertDeal(SLEEKDROPS, { price_checked_at: new Date(now.getTime() - 25 * HOUR_MS) });
  const expired = await insertDeal(SLEEKDROPS, { expires_at: new Date(now.getTime() - HOUR_MS) });
  const otherSiteStale = await insertDeal(PEAKODDS, { price_checked_at: new Date(now.getTime() - 25 * HOUR_MS) });
  const down = await insertDeal(SLEEKDROPS, { status: 'taken_down', expires_at: new Date(now.getTime() - HOUR_MS) });

  const ended = (await deals.endLapsedDeals(SLEEKDROPS)).map((deal) => deal.id);
  assert.ok(ended.includes(stale.id) && ended.includes(expired.id));
  assert.ok(!ended.includes(fresh.id) && !ended.includes(down.id) && !ended.includes(otherSiteStale.id));

  assert.equal((await deals.getDeal(SLEEKDROPS, stale.id))?.status, 'ended');
  assert.equal((await deals.getDeal(SLEEKDROPS, expired.id))?.status, 'ended');
  assert.equal((await deals.getDeal(SLEEKDROPS, fresh.id))?.status, 'live');
  assert.equal((await deals.getDeal(SLEEKDROPS, down.id))?.status, 'taken_down');
  assert.equal((await deals.getDeal(PEAKODDS, otherSiteStale.id))?.status, 'live');
  assert.deepEqual(await deals.endLapsedDeals(SLEEKDROPS), []);
});

test('the deal fixture stores a stale or expired live deal as given, which is not listed live', { skip }, async () => {
  const [{ now }] = await q<{ now: Date }>('SELECT now() AS now');
  const checkedAt = new Date(now.getTime() - 30 * HOUR_MS);
  const expiresAt = new Date(now.getTime() - HOUR_MS);
  const stale = await insertDeal(PEAKODDS, { price_checked_at: checkedAt });
  const expired = await insertDeal(PEAKODDS, { expires_at: expiresAt, was_price_cents: 59_900 });

  assert.equal(stale.status, 'live');
  assert.equal(stale.price_checked_at.getTime(), checkedAt.getTime());
  assert.equal(stale.expires_at, null);
  assert.equal(expired.status, 'live');
  assert.equal(expired.expires_at?.getTime(), expiresAt.getTime());
  assert.equal(expired.was_price_cents, 59_900);
  const live = (await deals.listLiveDeals(PEAKODDS)).map((deal) => deal.id);
  assert.ok(!live.includes(stale.id) && !live.includes(expired.id));
});

test('a deal taken down keeps its reason and stays down when it is written again', { skip }, async () => {
  const deal = await deals.upsertDeal(SLEEKDROPS, newDeal('stays-down'));
  const down = await deals.takeDownDeal(SLEEKDROPS, deal.id, 'operator');
  assert.equal(down?.status, 'taken_down');
  assert.equal(down?.taken_down_reason, 'operator');

  const rewritten = await deals.upsertDeal(SLEEKDROPS, newDeal('stays-down'));
  assert.equal(rewritten.status, 'taken_down');
  assert.equal(
    await sqlState(`UPDATE deals SET taken_down_reason = 'bored' WHERE platform_id = $1 AND id = $2`, [
      SLEEKDROPS,
      deal.id,
    ]),
    '23514',
  );
  assert.equal(
    await sqlState(`UPDATE deals SET status = 'live' WHERE platform_id = $1 AND id = $2`, [SLEEKDROPS, deal.id]),
    '23514',
  );
});

test("taking down another platform's deal or a malformed id finds nothing", { skip }, async () => {
  const deal = await deals.upsertDeal(SLEEKDROPS, newDeal('not-yours'));
  assert.equal(await deals.takeDownDeal(PEAKODDS, deal.id, 'operator'), null);
  assert.equal(await deals.takeDownDeal(SLEEKDROPS, 'not-yours', 'operator'), null);
  assert.equal((await deals.getDeal(SLEEKDROPS, deal.id))?.status, 'live');
});

test('taking down a deal already taken down or ended returns it unchanged', { skip }, async () => {
  const deal = await deals.upsertDeal(SLEEKDROPS, newDeal('down-twice'));
  const first = await deals.takeDownDeal(SLEEKDROPS, deal.id, 'operator');
  const again = await deals.takeDownDeal(SLEEKDROPS, deal.id, 'operator');
  assert.deepEqual(again, first);

  const finished = await deals.upsertDeal(SLEEKDROPS, newDeal('ended-then-down'));
  const ended = await deals.endDeal(SLEEKDROPS, 'ended-then-down');
  const afterTakeDown = await deals.takeDownDeal(SLEEKDROPS, finished.id, 'operator');
  assert.equal(afterTakeDown?.status, 'ended');
  assert.equal(afterTakeDown?.taken_down_reason, null);
  assert.equal(afterTakeDown?.updated_at.getTime(), ended?.updated_at.getTime());
});

test('a fresh check moves the check time and the price, and an ended deal comes back live when written again', { skip }, async () => {
  await deals.upsertDeal(SLEEKDROPS, newDeal('rechecked'));
  await checkedHoursAgo('rechecked', 30);
  const check = {
    price_now_cents: 47_900,
    was_price_cents: null,
    was_price_from: null,
    was_price_to: null,
    checked_url: 'https://www.jbhifi.com.au/products/rechecked?colour=black',
    expires_at: null,
  };
  const checked = await deals.recordDealCheck(SLEEKDROPS, 'rechecked', check, 'Australia/Sydney');
  const [{ now }] = await q<{ now: Date }>('SELECT now() AS now');
  assert.ok(checked && deals.isDealLive(checked, now));
  assert.equal(checked.price_now_cents, 47_900);

  await deals.endDeal(SLEEKDROPS, 'rechecked');
  assert.equal((await deals.upsertDeal(SLEEKDROPS, newDeal('rechecked'))).status, 'live');
});

test('a price check is kept with its evidence and marks the watched page checked', { skip }, async () => {
  const page = 'https://www.thegoodguys.com.au/fixture-air-purifier';
  const watched = await deals.watchProductPage(SLEEKDROPS, { page_url: page, retailer: 'The Good Guys' });
  assert.equal(watched.last_checked_at, null);

  const check = await deals.recordPriceCheck(SLEEKDROPS, {
    page_url: page,
    price_cents: 29_900,
    currency: 'AUD',
    in_stock: true,
    stated_was_cents: 39_900,
  });
  assert.deepEqual(await deals.priceChecksFor(SLEEKDROPS, page, 5), [check]);
  assert.deepEqual(await deals.priceChecksFor(PEAKODDS, page, 5), []);

  const [item] = (await deals.listWatchItems(SLEEKDROPS)).filter((row) => row.page_url === page);
  assert.equal(item?.last_checked_at?.getTime(), check.checked_at.getTime());
  const [{ days }] = await q<{ days: number }>(
    `SELECT extract(day FROM watch_until - first_seen_at)::int AS days FROM deal_watch_items WHERE page_url = $1`,
    [page],
  );
  assert.equal(days, deals.WATCH_ITEM_DAYS);
});

test('past its cap the watch list drops the pages added longest ago, never a live deal\'s page', { skip }, async () => {
  // Page n was added n minutes ago, so cap-300 is the oldest and cap-1 the newest.
  const page = (n: number | string): string => `https://www.bigw.com.au/product/cap-${n}`;
  await q(
    `INSERT INTO deal_watch_items (platform_id, page_url, retailer, watch_until)
     SELECT $1, 'https://www.bigw.com.au/product/cap-' || n, 'BIG W', now() + make_interval(days => 90, mins => -n)
       FROM generate_series(1, $2) AS n`,
    [PEAKODDS, deals.WATCH_LIST_CAP],
  );
  const oldest = page(deals.WATCH_LIST_CAP);
  const live = await insertDeal(PEAKODDS);
  await q(`UPDATE deals SET product_url = $2 WHERE id = $1`, [live.id, oldest]);

  const added = await deals.watchProductPage(PEAKODDS, { page_url: page('new'), retailer: 'BIG W' });
  assert.equal(added.page_url, page('new'));
  const watched = new Set((await deals.listWatchItems(PEAKODDS)).map((item) => item.page_url));
  assert.equal(watched.size, deals.WATCH_LIST_CAP);
  assert.ok(watched.has(oldest), "the live deal's page is kept");
  assert.ok(!watched.has(page(deals.WATCH_LIST_CAP - 1)), 'the oldest page without a live deal is dropped');
  assert.ok(watched.has(page(deals.WATCH_LIST_CAP - 2)));

  const renewed = await deals.watchProductPage(PEAKODDS, { page_url: page(1), retailer: 'BIG W' });
  assert.ok(renewed.watch_until.getTime() - Date.now() > 89 * DAY_MS);
  assert.equal((await deals.listWatchItems(PEAKODDS)).length, deals.WATCH_LIST_CAP);
  await q(`DELETE FROM deal_watch_items WHERE platform_id = $1`, [PEAKODDS]);
  await q(`DELETE FROM deals WHERE id = $1`, [live.id]);
});

test('a watched page whose watch has run out is dropped when another page is watched', { skip }, async () => {
  const lapsed = 'https://www.bigw.com.au/product/lapsed';
  await q(
    `INSERT INTO deal_watch_items (platform_id, page_url, retailer, first_seen_at, watch_until)
     VALUES ($1, $2, 'BIG W', now() - interval '91 days', now() - interval '1 day')`,
    [PEAKODDS, lapsed],
  );
  await deals.watchProductPage(PEAKODDS, { page_url: 'https://www.bigw.com.au/product/fresh', retailer: 'BIG W' });
  assert.deepEqual(
    (await deals.listWatchItems(PEAKODDS)).map((item) => item.page_url),
    ['https://www.bigw.com.au/product/fresh'],
  );
  await q(`DELETE FROM deal_watch_items WHERE platform_id = $1`, [PEAKODDS]);
});

test('deals are on with a daily target of 5 for SleekDrops and off for PunterGang', { skip }, async () => {
  assert.deepEqual(await deals.dealsSettings(sleekdropsSeed.platform), { enabled: true, dailyTarget: 5 });
  assert.deepEqual(await deals.dealsSettings(peakoddsSeed.platform), { enabled: false, dailyTarget: 0 });

  await setSetting(PEAKODDS, deals.DEALS_SETTING, { enabled: true, daily_target: 8 });
  assert.deepEqual(await deals.dealsSettings(peakoddsSeed.platform), { enabled: false, dailyTarget: 0 });

  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, { enabled: false, daily_target: 3 });
  assert.deepEqual(await deals.dealsSettings(sleekdropsSeed.platform), { enabled: false, dailyTarget: 3 });
  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, {});
});

test('a missing or invalid deals setting field falls back to its default alone', { skip }, async () => {
  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, { enabled: false, daily_target: 'many', note: 'kept' });
  assert.deepEqual(await deals.dealsSettings(sleekdropsSeed.platform), { enabled: false, dailyTarget: 5 });
  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, { enabled: 'yes', daily_target: 99 });
  assert.deepEqual(await deals.dealsSettings(sleekdropsSeed.platform), { enabled: true, dailyTarget: 5 });
  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, { daily_target: 7 });
  assert.deepEqual(await deals.dealsSettings(sleekdropsSeed.platform), { enabled: true, dailyTarget: 7 });
  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, 'on');
  assert.deepEqual(await deals.dealsSettings(sleekdropsSeed.platform), { enabled: true, dailyTarget: 5 });
  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, {});
});

const INSUFFICIENT_PRIVILEGE = '42501';
const isInsufficientPrivilege = (err: unknown): boolean =>
  err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE;

test("the site's publishable key reads live deals only and cannot change them", { skip }, async () => {
  await deals.upsertDeal(SLEEKDROPS, newDeal('anon-live'));
  const anonDown = await deals.upsertDeal(SLEEKDROPS, newDeal('anon-down'));
  await deals.takeDownDeal(SLEEKDROPS, anonDown.id, 'operator');
  await deals.upsertDeal(SLEEKDROPS, newDeal('anon-ended'));
  await deals.endDeal(SLEEKDROPS, 'anon-ended');

  assert.deepEqual(await asAnon("SELECT slug, status FROM deals WHERE slug LIKE 'anon-%' ORDER BY slug"), [
    { slug: 'anon-live', status: 'live' },
  ]);
  await assert.rejects(asAnon("UPDATE deals SET featured = true WHERE slug = 'anon-live'"), isInsufficientPrivilege);
  await assert.rejects(asAnon("DELETE FROM deals WHERE slug = 'anon-live'"), isInsufficientPrivilege);
});

test("the site's publishable key cannot read or write the price checks or the watch list", { skip }, async () => {
  for (const table of ['deal_price_checks', 'deal_watch_items']) {
    await assert.rejects(asAnon(`SELECT 1 FROM ${table}`), isInsufficientPrivilege, table);
    await assert.rejects(asAnon(`DELETE FROM ${table}`), isInsufficientPrivilege, table);
  }
});

test('row-level security is on for every deals table', { skip }, async () => {
  assert.deepEqual(
    await q(
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relname IN ('deals', 'deal_price_checks', 'deal_watch_items') ORDER BY relname`,
    ),
    [
      { relname: 'deal_price_checks', relrowsecurity: true },
      { relname: 'deal_watch_items', relrowsecurity: true },
      { relname: 'deals', relrowsecurity: true },
    ],
  );
});

test('every column of the deals tables is described', { skip }, async () => {
  const columns = await q<{ table_name: string; column_name: string; comment: string | null }>(
    `SELECT table_name, column_name, col_description((table_name)::regclass, ordinal_position) comment
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('deals', 'deal_price_checks', 'deal_watch_items', 'deal_scouted_pages')`,
  );
  assert.equal(columns.length, 23 + 8 + 10 + 3);
  for (const column of columns) assert.ok(column.comment, `${column.table_name}.${column.column_name} has no comment`);
});
