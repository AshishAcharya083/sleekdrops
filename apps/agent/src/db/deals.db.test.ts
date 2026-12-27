// The deals tables (migration 036) and their one store, db/deals.ts, against a
// database of this file's own, built with the Data API roles in place so the
// publishable key's grant, read policy and lockdown run as on Supabase.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import type { NewDeal } from './deals.js';

const scratch = scratchDatabase('agent_deals');
if (reachable) await scratch.create();
// The pool binds its target when first imported, so it keeps the scratch
// database once withEnv restores DATABASE_URL.
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('./pool.js'));
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { asAnon, checkConstraintValues, ensureDataApiRoles, sqlState } = await import('./testFixtures.js');
const deals = await import('./deals.js');
const { sleekdropsSeed } = await import('../platform/sleekdrops/index.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');

const SLEEKDROPS = 'sleekdrops';
const PEAKODDS = 'peakodds';
const HOUR_SECONDS = 3600;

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
    price_was_cents: null,
    price_was_from: null,
    price_was_to: null,
    checked_url: `https://www.jbhifi.com.au/products/${slug}`,
    expires_at: new Date('2099-01-01T00:00:00Z'),
    featured: false,
    ...fields,
  };
}

/** Move a deal's last check back by `hours` on the database clock. */
async function checkedHoursAgo(slug: string, hours: number): Promise<void> {
  await q(
    `UPDATE deals SET price_checked_at = now() - make_interval(secs => $2) WHERE platform_id = $1 AND slug = $3`,
    [SLEEKDROPS, hours * HOUR_SECONDS, slug],
  );
}

test('the database allows exactly the deal statuses the agent knows', { skip }, async () => {
  assert.deepEqual(await checkConstraintValues('deals', 'deals_status_check'), [...deals.DEAL_STATUSES]);
});

test('a deal is one row per platform and slug, and writing it again updates that row', { skip }, async () => {
  const first = await deals.upsertDeal(SLEEKDROPS, newDeal('upsert-once'));
  const again = await deals.upsertDeal(SLEEKDROPS, newDeal('upsert-once', { price_now_cents: 44_900 }));
  const elsewhere = await deals.upsertDeal(PEAKODDS, newDeal('upsert-once'));

  assert.equal(again.id, first.id);
  assert.equal(again.price_now_cents, 44_900);
  assert.notEqual(elsewhere.id, first.id);
  assert.equal((await deals.getDeal(SLEEKDROPS, 'upsert-once'))?.price_now_cents, 44_900);
  assert.equal((await deals.getDeal(PEAKODDS, 'upsert-once'))?.price_now_cents, 49_900);
});

test('a was-price needs both dates and must be above the price now', { skip }, async () => {
  const backed = await deals.upsertDeal(
    SLEEKDROPS,
    newDeal('backed-was', {
      price_was_cents: 59_900,
      price_was_from: new Date('2026-11-01T00:00:00Z'),
      price_was_to: new Date('2026-12-20T00:00:00Z'),
    }),
  );
  assert.equal(backed.price_was_cents, 59_900);

  await assert.rejects(deals.upsertDeal(SLEEKDROPS, newDeal('was-no-dates', { price_was_cents: 59_900 })), {
    code: '23514',
  });
  await assert.rejects(
    deals.upsertDeal(
      SLEEKDROPS,
      newDeal('was-below-now', {
        price_was_cents: 39_900,
        price_was_from: new Date('2026-11-01T00:00:00Z'),
        price_was_to: new Date('2026-12-20T00:00:00Z'),
      }),
    ),
    { code: '23514' },
  );
});

/** One deal for each way a deal is or is not live, slugs prefixed with `prefix`. */
async function seedLivenessCases(prefix: string): Promise<void> {
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-fresh`));
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-checked-23h`));
  await checkedHoursAgo(`${prefix}-checked-23h`, 23);
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-checked-25h`));
  await checkedHoursAgo(`${prefix}-checked-25h`, 25);
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-expired`, { expires_at: new Date('2020-01-01T00:00:00Z') }));
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-ended`));
  await deals.endDeal(SLEEKDROPS, `${prefix}-ended`);
  await deals.upsertDeal(SLEEKDROPS, newDeal(`${prefix}-taken-down`));
  await deals.takeDownDeal(SLEEKDROPS, `${prefix}-taken-down`, 'Retailer page lists a different model');
}

test('only live, unexpired deals checked within 24 hours are listed live', { skip }, async () => {
  await seedLivenessCases('listed');
  const live = (await deals.listLiveDeals(SLEEKDROPS)).map((deal) => deal.slug).filter((slug) => slug.startsWith('listed-'));
  assert.deepEqual(live.sort(), ['listed-checked-23h', 'listed-fresh']);
});

test('the live-deal SQL fragment and its TypeScript twin agree on every deal', { skip }, async () => {
  await seedLivenessCases('twin');
  const [{ now }] = await q<{ now: Date }>('SELECT now() AS now');
  const listed = (await deals.listDeals(SLEEKDROPS)).deals.filter((deal) => deal.slug.startsWith('twin-'));
  assert.equal(listed.length, 6);
  assert.equal(listed.filter((deal) => deal.live).length, 2);
  for (const deal of listed) assert.equal(deal.live, deals.isDealLive(deal, now), deal.slug);
});

test('a deal taken down keeps its reason and stays down when it is written again', { skip }, async () => {
  await deals.upsertDeal(SLEEKDROPS, newDeal('stays-down'));
  const down = await deals.takeDownDeal(SLEEKDROPS, 'stays-down', 'Wrong price on the retailer page');
  assert.equal(down?.status, 'taken-down');
  assert.equal(down?.taken_down_reason, 'Wrong price on the retailer page');

  const rewritten = await deals.upsertDeal(SLEEKDROPS, newDeal('stays-down'));
  assert.equal(rewritten.status, 'taken-down');
  assert.equal(await deals.takeDownDeal(PEAKODDS, 'stays-down', 'Not this site'), null);
  assert.equal(
    await sqlState(`UPDATE deals SET taken_down_reason = '  ' WHERE platform_id = $1 AND slug = $2`, [
      SLEEKDROPS,
      'stays-down',
    ]),
    '23514',
  );
});

test('a fresh check moves the check time and the price, and an ended deal comes back live when written again', { skip }, async () => {
  await deals.upsertDeal(SLEEKDROPS, newDeal('rechecked'));
  await checkedHoursAgo('rechecked', 30);
  const checked = await deals.recordDealCheck(SLEEKDROPS, 'rechecked', {
    price_now_cents: 47_900,
    price_was_cents: null,
    price_was_from: null,
    price_was_to: null,
    checked_url: 'https://www.jbhifi.com.au/products/rechecked?colour=black',
  });
  const [{ now }] = await q<{ now: Date }>('SELECT now() AS now');
  assert.ok(checked && deals.isDealLive(checked, now));
  assert.equal(checked.price_now_cents, 47_900);

  await deals.endDeal(SLEEKDROPS, 'rechecked');
  assert.equal((await deals.upsertDeal(SLEEKDROPS, newDeal('rechecked'))).status, 'live');
});

test('a price check is kept with its evidence and marks the watched page checked', { skip }, async () => {
  const page = 'https://www.thegoodguys.com.au/fixture-air-purifier';
  const watched = await deals.watchProductPage(SLEEKDROPS, { page_url: page, retailer: 'The Good Guys' });
  assert.equal(watched?.last_checked_at, null);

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

test('the watch list refuses a new page once it holds its cap, and still renews a page on it', { skip }, async () => {
  const first = 'https://www.bigw.com.au/product/cap-0';
  await q(
    `INSERT INTO deal_watch_items (platform_id, page_url, retailer, watch_until)
     SELECT $1, 'https://www.bigw.com.au/product/cap-' || n, 'BIG W', now() + make_interval(days => 1)
       FROM generate_series(0, $2 - 1) AS n`,
    [PEAKODDS, deals.WATCH_LIST_CAP],
  );
  assert.equal(await deals.watchProductPage(PEAKODDS, { page_url: 'https://www.bigw.com.au/product/over', retailer: 'BIG W' }), null);
  const renewed = await deals.watchProductPage(PEAKODDS, { page_url: first, retailer: 'BIG W' });
  assert.ok(renewed && renewed.watch_until.getTime() - renewed.first_seen_at.getTime() > 80 * 24 * HOUR_SECONDS * 1000);
});

test('deals are on with a daily target of 5 for SleekDrops and off for PunterGang', { skip }, async () => {
  assert.deepEqual(await deals.dealsSettings(sleekdropsSeed.platform), { enabled: true, dailyTarget: 5 });
  assert.deepEqual(await deals.dealsSettings(peakoddsSeed.platform), { enabled: false, dailyTarget: 5 });

  await setSetting(PEAKODDS, deals.DEALS_SETTING, { enabled: true });
  assert.equal((await deals.dealsSettings(peakoddsSeed.platform)).enabled, false);

  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, { enabled: false, daily_target: 3 });
  assert.deepEqual(await deals.dealsSettings(sleekdropsSeed.platform), { enabled: false, dailyTarget: 3 });
  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, { daily_target: 'many' });
  await assert.rejects(deals.dealsSettings(sleekdropsSeed.platform), /deals setting/);
  await setSetting(SLEEKDROPS, deals.DEALS_SETTING, {});
});

const INSUFFICIENT_PRIVILEGE = '42501';
const isInsufficientPrivilege = (err: unknown): boolean =>
  err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE;

test("the site's publishable key reads live deals only and cannot change them", { skip }, async () => {
  await deals.upsertDeal(SLEEKDROPS, newDeal('anon-live'));
  await deals.upsertDeal(SLEEKDROPS, newDeal('anon-down'));
  await deals.takeDownDeal(SLEEKDROPS, 'anon-down', 'Out of stock');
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
      WHERE table_schema = 'public' AND table_name IN ('deals', 'deal_price_checks', 'deal_watch_items')`,
  );
  assert.equal(columns.length, 23 + 8 + 7);
  for (const column of columns) assert.ok(column.comment, `${column.table_name}.${column.column_name} has no comment`);
});
