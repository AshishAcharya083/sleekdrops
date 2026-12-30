// What the deal scout and the price checker keep in the deal store (migrations
// 039 and 040, and db/deals.ts): publishing a deal with its /go/ link, the day's count,
// earlier deals on a page, and the leases that share the work between agent
// copies - against a database of this file's own.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import type { DealToPublish } from './deals.js';

const scratch = scratchDatabase('agent_deal_automation');
if (reachable) await scratch.create();
const { pool, q, withTransaction } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('./pool.js'));
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { asAnon, ensureDataApiRoles, insertDeal } = await import('./testFixtures.js');
const deals = await import('./deals.js');
const { platformRunLease } = await import('../pipeline/lease.js');

const scoutLease = platformRunLease('deal_scout_leases');

const SLEEKDROPS = 'sleekdrops';
const SYDNEY = 'Australia/Sydney';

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

function newDeal(slug: string, fields: Partial<DealToPublish> = {}): DealToPublish {
  return {
    slug,
    title: `Fixture deal ${slug}`,
    description: 'A fixture deal.',
    brand: 'Dyson',
    brand_mark: 'D',
    retailer: 'JB Hi-Fi',
    category_slug: 'home',
    product_url: `https://www.jbhifi.com.au/products/${slug}`,
    go_slug: `deal-${slug}`,
    price_now_cents: 49_900,
    was_price_cents: null,
    was_price_from: null,
    was_price_to: null,
    checked_url: `https://www.jbhifi.com.au/products/${slug}?colour=black`,
    ends: { at: new Date('2099-01-05T13:30:00Z') },
    featured: false,
    ...fields,
  };
}

const publish = (deal: DealToPublish) => withTransaction((client) => deals.publishDeal(SLEEKDROPS, deal, SYDNEY, client));

async function goLink(slug: string): Promise<{ default_url: string; expires_at: string; note: string } | undefined> {
  const [row] = await q<{ default_url: string; expires_at: string; note: string }>(
    `SELECT default_url, to_char(expires_at, 'YYYY-MM-DD') AS expires_at, note
       FROM affiliate_links WHERE platform_id = $1 AND slug = $2`,
    [SLEEKDROPS, slug],
  );
  return row;
}

test('publishing a deal writes it live and checked now, with a /go/ link to its page until its last day', { skip }, async () => {
  const deal = await publish(newDeal('publish-once'));
  assert.ok(deal);
  assert.equal(deal.status, 'live');
  assert.ok(Math.abs(deal.price_checked_at.getTime() - Date.now()) < 60_000);
  // 13:30 UTC on 5 January is half past midnight on the 6th in Sydney.
  assert.deepEqual(await goLink('deal-publish-once'), {
    default_url: 'https://www.jbhifi.com.au/products/publish-once',
    expires_at: '2099-01-06',
    note: 'deal publish-once at JB Hi-Fi',
  });
});

test('a deal its page gives no end ends days after it goes live, on the database clock, and so does its /go/ link', { skip }, async () => {
  const deal = await publish(newDeal('publish-undated', { ends: { afterDays: 7 } }));
  const [expected] = await q<{ ends: Date; last_day: string }>(
    `SELECT now() + make_interval(days => 7) AS ends,
            to_char((now() + make_interval(days => 7)) AT TIME ZONE $1, 'YYYY-MM-DD') AS last_day`,
    [SYDNEY],
  );
  assert.ok(Math.abs(deal!.expires_at!.getTime() - expected.ends.getTime()) < 60_000);
  assert.equal((await goLink('deal-publish-undated'))?.expires_at, expected.last_day);
});

test('publishing a deal whose slug the platform has already writes nothing', { skip }, async () => {
  await publish(newDeal('publish-twice'));
  const again = await publish(newDeal('publish-twice', { go_slug: 'deal-publish-twice-2', price_now_cents: 100 }));
  assert.equal(again, null);
  assert.equal(await goLink('deal-publish-twice-2'), undefined);
  const [stored] = await q<{ price_now_cents: number }>(
    `SELECT price_now_cents FROM deals WHERE platform_id = $1 AND slug = 'publish-twice'`,
    [SLEEKDROPS],
  );
  assert.equal(stored.price_now_cents, 49_900);
});

test('a deal whose /go/ slug already leads elsewhere is refused, and its deal is not written', { skip }, async () => {
  await q(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, created_at, updated_at)
     VALUES ($1, 'deal-taken-go', 'https://example.com/elsewhere', now(), now())`,
    [SLEEKDROPS],
  );
  await assert.rejects(publish(newDeal('taken-go', { go_slug: 'deal-taken-go' })), deals.DealGoSlugTakenError);
  assert.deepEqual(await q(`SELECT id FROM deals WHERE platform_id = $1 AND slug = 'taken-go'`, [SLEEKDROPS]), []);
  assert.equal((await goLink('deal-taken-go'))?.default_url, 'https://example.com/elsewhere');
});

test("the day's new live deals count only deals written since the site's midnight that are live now", { skip }, async () => {
  await q(`DELETE FROM deals WHERE platform_id = $1`, [SLEEKDROPS]);
  await insertDeal(SLEEKDROPS);
  const down = await insertDeal(SLEEKDROPS);
  await deals.takeDownDeal(SLEEKDROPS, down.id, 'price_rose');
  const yesterday = await insertDeal(SLEEKDROPS);
  await q(`UPDATE deals SET created_at = date_trunc('day', now(), $2) - interval '1 minute' WHERE id = $1`, [
    yesterday.id,
    SYDNEY,
  ]);
  assert.equal(await deals.newLiveDealsToday(SLEEKDROPS, SYDNEY), 1);
});

test("a page's earlier deals are its live ones and those written within the window, newest first", { skip }, async () => {
  const page = 'https://www.jbhifi.com.au/products/earlier';
  const onPage = async (fields: Parameters<typeof insertDeal>[1], daysAgo: number) => {
    const deal = await insertDeal(SLEEKDROPS, fields);
    await q(`UPDATE deals SET product_url = $2, created_at = now() - make_interval(days => $3) WHERE id = $1`, [
      deal.id,
      page,
      daysAgo,
    ]);
    return deal;
  };
  const live = await onPage({ price_now_cents: 30_000 }, 20);
  const recentEnded = await onPage({ price_now_cents: 25_000, status: 'ended' }, 3);
  await onPage({ price_now_cents: 20_000, status: 'ended' }, 15);

  const earlier = await deals.earlierDealsOn(SLEEKDROPS, page, 14);
  assert.deepEqual(
    earlier.map(({ id, price_now_cents, is_live }) => ({ id, price_now_cents, is_live })),
    [
      { id: recentEnded.id, price_now_cents: 25_000, is_live: false },
      { id: live.id, price_now_cents: 30_000, is_live: true },
    ],
  );
  assert.equal((await deals.liveDealOn(SLEEKDROPS, page))?.id, live.id);
  assert.equal(await deals.liveDealOn(SLEEKDROPS, `${page}-other`), null);
});

/** Watch a page whose last good check was `hoursAgo` hours ago, or never. */
async function watchedPage(pageUrl: string, hoursAgo: number | null): Promise<void> {
  await deals.watchProductPage(SLEEKDROPS, { page_url: pageUrl, retailer: 'Kogan' });
  await q(
    `UPDATE deal_watch_items
        SET last_checked_at = CASE WHEN $3::int IS NULL THEN NULL ELSE now() - make_interval(hours => $3::int) END
      WHERE platform_id = $1 AND page_url = $2`,
    [SLEEKDROPS, pageUrl, hoursAgo],
  );
}

const DUE = { liveDealHours: 8, watchedHours: 22, retryMinutes: 60 };

test('due watched pages are claimed one copy at a time, live deal pages first, then the longest unchecked', { skip }, async () => {
  await q(`DELETE FROM deal_watch_items WHERE platform_id = $1`, [SLEEKDROPS]);
  await q(`DELETE FROM deals WHERE platform_id = $1`, [SLEEKDROPS]);
  const page = (name: string): string => `https://www.kogan.com/au/buy/${name}`;
  await watchedPage(page('fresh'), 2);
  await watchedPage(page('daily-due'), 23);
  await watchedPage(page('never'), null);
  await watchedPage(page('deal-not-due'), 5);
  await watchedPage(page('deal-due'), 9);
  for (const name of ['deal-not-due', 'deal-due']) {
    const deal = await insertDeal(SLEEKDROPS);
    await q(`UPDATE deals SET product_url = $2 WHERE id = $1`, [deal.id, page(name)]);
  }

  const first = await deals.claimDueWatchItems(SLEEKDROPS, 'copy-a', { limit: 2, leaseSeconds: 300, due: DUE });
  // The limit takes the live deal's due page before any other; which page comes back first is not promised.
  assert.deepEqual(first.map((item) => item.page_url).sort(), [page('deal-due'), page('never')]);
  const second = await deals.claimDueWatchItems(SLEEKDROPS, 'copy-b', { limit: 5, leaseSeconds: 300, due: DUE });
  assert.deepEqual(second.map((item) => item.page_url), [page('daily-due')]);

  // A released page whose read failed waits for the retry time; a lapsed lease is claimed again.
  const [dealDue, never] = [page('deal-due'), page('never')].map((url) => first.find((item) => item.page_url === url)!);
  assert.equal(await deals.releaseWatchItem(SLEEKDROPS, dealDue.id, 'copy-b'), false);
  assert.equal(await deals.releaseWatchItem(SLEEKDROPS, dealDue.id, 'copy-a'), true);
  await q(
    `UPDATE deal_watch_items
        SET lease_expires_at = now() - interval '1 second', last_attempt_at = now() - interval '2 hours'
      WHERE id = $1`,
    [never.id],
  );
  const third = await deals.claimDueWatchItems(SLEEKDROPS, 'copy-c', { limit: 5, leaseSeconds: 300, due: DUE });
  assert.deepEqual(third.map((item) => item.page_url), [page('never')]);
});

test('a page checked since its claim is not due again until its next check time', { skip }, async () => {
  const pageUrl = 'https://www.kogan.com/au/buy/checked-again';
  await watchedPage(pageUrl, 30);
  const [claimed] = (await deals.claimDueWatchItems(SLEEKDROPS, 'copy-a', { limit: 10, leaseSeconds: 300, due: DUE })).filter(
    (item) => item.page_url === pageUrl,
  );
  assert.ok(claimed);
  await deals.recordPriceCheck(SLEEKDROPS, {
    page_url: pageUrl,
    price_cents: 9_900,
    currency: 'AUD',
    in_stock: true,
    stated_was_cents: null,
  });
  await deals.releaseWatchItem(SLEEKDROPS, claimed.id, 'copy-a');
  await q(`UPDATE deal_watch_items SET last_attempt_at = now() - interval '2 hours' WHERE id = $1`, [claimed.id]);
  const again = await deals.claimDueWatchItems(SLEEKDROPS, 'copy-b', { limit: 10, leaseSeconds: 300, due: DUE });
  assert.ok(!again.some((item) => item.page_url === pageUrl));
});

test("every live deal's page is watched, and a page is no longer watched once unwatched", { skip }, async () => {
  const deal = await insertDeal(SLEEKDROPS);
  await deals.watchLiveDealPages(SLEEKDROPS);
  assert.ok((await deals.listWatchItems(SLEEKDROPS)).some((item) => item.page_url === deal.product_url));
  await deals.unwatchProductPage(SLEEKDROPS, deal.product_url);
  assert.ok(!(await deals.listWatchItems(SLEEKDROPS)).some((item) => item.page_url === deal.product_url));
});

test("a page the scout looked at stays noted after it is unwatched, until it is older than the scout's window", { skip }, async () => {
  const page = (name: string): string => `https://www.kogan.com/au/buy/scouted-${name}`;
  await deals.watchProductPage(SLEEKDROPS, { page_url: page('gone'), retailer: 'Kogan' });
  await deals.recordPageScouted(SLEEKDROPS, page('gone'), 24);
  await deals.unwatchProductPage(SLEEKDROPS, page('gone'));
  await deals.recordPageScouted(SLEEKDROPS, page('old'), 24);
  await q(`UPDATE deal_scouted_pages SET scouted_at = now() - interval '25 hours' WHERE page_url = $1`, [page('old')]);

  const pages = [page('gone'), page('old'), page('never')];
  assert.deepEqual(await deals.pagesScoutedWithin(SLEEKDROPS, pages, 24), new Set([page('gone')]));
  assert.deepEqual(await deals.pagesScoutedWithin('peakodds', pages, 24), new Set());

  await deals.recordPageScouted(SLEEKDROPS, page('new'), 24);
  assert.deepEqual(await q(`SELECT 1 FROM deal_scouted_pages WHERE page_url = $1`, [page('old')]), [], 'forgotten once past the window');
});

test("the site's publishable key cannot read or write the pages the scout looked at", { skip }, async () => {
  const isInsufficientPrivilege = (err: unknown): boolean => err instanceof pg.DatabaseError && err.code === '42501';
  await assert.rejects(asAnon(`SELECT 1 FROM deal_scouted_pages`), isInsufficientPrivilege);
  await assert.rejects(asAnon(`DELETE FROM deal_scouted_pages`), isInsufficientPrivilege);
  assert.deepEqual(await q(`SELECT relrowsecurity FROM pg_class WHERE relname = 'deal_scouted_pages'`), [{ relrowsecurity: true }]);
});

test('one copy scouts a platform at a time, and a new run waits its interval after the last started', { skip }, async () => {
  const opts = { leaseSeconds: 300, everyMinutes: 30 };
  assert.equal(await scoutLease.claim(SLEEKDROPS, 'copy-a', opts), true);
  assert.equal(await scoutLease.claim(SLEEKDROPS, 'copy-b', opts), false);
  assert.equal(await scoutLease.renew(SLEEKDROPS, 'copy-b', 300), false);
  assert.equal(await scoutLease.renew(SLEEKDROPS, 'copy-a', 300), true);

  await scoutLease.release(SLEEKDROPS, 'copy-a');
  assert.equal(await scoutLease.claim(SLEEKDROPS, 'copy-b', opts), false, 'the last run started under 30 minutes ago');
  await q(`UPDATE deal_scout_leases SET last_started_at = now() - interval '31 minutes' WHERE platform_id = $1`, [SLEEKDROPS]);
  assert.equal(await scoutLease.claim(SLEEKDROPS, 'copy-b', opts), true);

  // A copy that died holding the lease loses it once the lease lapses.
  await q(
    `UPDATE deal_scout_leases SET lease_expires_at = now() - interval '1 second', last_started_at = now() - interval '1 hour'
      WHERE platform_id = $1`,
    [SLEEKDROPS],
  );
  assert.equal(await scoutLease.claim(SLEEKDROPS, 'copy-c', opts), true);
  assert.equal(await scoutLease.renew(SLEEKDROPS, 'copy-b', 300), false);
});

test('a retailer is read at most once per interval across copies, and says how long to wait', { skip }, async () => {
  assert.equal(await deals.claimRetailerRead('kogan', 10), 0);
  const wait = await deals.claimRetailerRead('kogan', 10);
  assert.ok(wait > 0 && wait <= 10_000, `waits ${wait} ms`);
  assert.equal(await deals.claimRetailerRead('myer', 10), 0, 'another retailer is paced on its own');
  await q(`UPDATE deal_retailer_reads SET last_read_at = now() - interval '11 seconds' WHERE retailer_id = 'kogan'`);
  assert.equal(await deals.claimRetailerRead('kogan', 10), 0);
});
