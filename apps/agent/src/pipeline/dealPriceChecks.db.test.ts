// The deal price checker on a real database: each outcome of reading a watched
// page again - a deal kept, repriced or taken down, a page dropped from the
// watch list, a read that failed - and due pages claimed and checked in turn.
// Retailer pages and the model are fakes; a database of this file's own.
import '../lib/testOffline.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_deal_price_checks');
if (reachable) await scratch.create();
const { pool, q } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const deals = await import('../db/deals.js');
const { insertDeal } = await import('../db/testFixtures.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { loadPlatform } = await import('../platform/registry.js');
const { SLEEKDROPS_PLATFORM_ID } = await import('../platform/sleekdrops/index.js');
const { SLEEKDROPS_DEAL_SOURCES } = await import('../platform/sleekdrops/deals.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { recordingLogger } = await import('../lib/recordingLogger.js');
const { DAY_MS } = await import('../lib/timeUnits.js');
const { ClaudeUsageHoldError, USAGE_HOLD_MESSAGE } = await import('../llm/claudeUsage.js');
const { fakeOffer: offer, fakeRead, fakeRetailerPages } = await import('../tools/retailerPagesFake.js');
const { checkDealPrices, checkWatchedPage, takeDownReasonFor } = await import('./dealPriceChecks.js');

import type { DealDraft } from '../agents/dealScout.js';
import type { AgentEvent } from '../lib/productEvents.js';
import type { RetailerPageRead } from '../tools/retailerPages.js';
import type { DealPriceCheckDeps } from './dealPriceChecks.js';

const SITE = SLEEKDROPS_PLATFORM_ID;
const PLATFORM = { id: SITE, name: 'SleekDrops' };
const CTX = { sources: SLEEKDROPS_DEAL_SOURCES, timeZone: 'Australia/Sydney' };

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

beforeEach(async () => {
  if (!reachable) return;
  await q(`DELETE FROM deal_watch_items`);
  await q(`DELETE FROM deal_price_checks`);
  await q(`DELETE FROM deals`);
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** The model's reading of a page: the price it quotes and what it says of stock. */
const quoting = (price_text: string | null, in_stock: boolean | null = null): DealDraft => ({
  is_product: true,
  title: 'Fixture vacuum',
  description: 'A fixture vacuum.',
  brand: 'Dyson',
  category: 'home',
  price_text,
  in_stock,
});

/**
 * Deps answering every page read with `read` and every model reading with
 * `quote` (by default, no price), recording the pages read, the pages the
 * model was asked about and the events sent.
 */
function harness(read: (url: string) => RetailerPageRead, quote: (url: string) => Promise<DealDraft> = async () => quoting(null)) {
  const quoted: string[] = [];
  const events: AgentEvent[] = [];
  const { log, lines } = recordingLogger();
  const pages = fakeRetailerPages(read);
  const deps: DealPriceCheckDeps = {
    pages,
    log,
    trackEvent: (event) => events.push(event),
    claimedBy: () => 'copy-test',
    model: async () => 'fixture-model',
    draft: async (_platform, _retailer, page) => {
      quoted.push(page.url);
      return quote(page.url);
    },
  };
  return { deps, reads: pages.reads, quoted, events, lines };
}

/** A live deal of 499.00 on a JB Hi-Fi page, with that page watched. */
async function watchedDeal(fields: Parameters<typeof insertDeal>[1] = {}) {
  const deal = await insertDeal(SITE, fields);
  await deals.watchProductPage(SITE, { page_url: deal.product_url, retailer: 'JB Hi-Fi' });
  return deal;
}

const watched = async (): Promise<string[]> => (await deals.listWatchItems(SITE)).map((item) => item.page_url);

test('a live deal whose page shows the same price stays up, checked now, and the check is kept', { skip }, async () => {
  const deal = await watchedDeal({ price_checked_at: new Date(Date.now() - 10 * 3_600_000) });
  const { deps, events } = harness((url) => fakeRead(url));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'deal_kept');
  const after = await deals.getDeal(SITE, deal.id);
  assert.equal(after?.status, 'live');
  assert.ok(Date.now() - after!.price_checked_at.getTime() < 60_000);
  assert.equal((await deals.priceChecksFor(SITE, deal.product_url, 5)).length, 1);
  assert.deepEqual(events, []);
});

test('a live deal whose price dropped shows the new price, with the was-price our own checks back', { skip }, async () => {
  const deal = await watchedDeal();
  // Fifteen daily checks at 499.00 before today.
  await q(
    `INSERT INTO deal_price_checks (platform_id, page_url, price_cents, currency, in_stock, checked_at)
     SELECT $1, $2, 49900, 'AUD', true, now() - make_interval(days => n)
       FROM generate_series(1, 15) AS n`,
    [SITE, deal.product_url],
  );
  const { deps } = harness((url) => fakeRead(url, { offers: [offer({ priceCents: 44_900, statedWasCents: 59_900 })] }));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'deal_kept');
  const after = await deals.getDeal(SITE, deal.id);
  assert.equal(after?.price_now_cents, 44_900);
  // Our checks back 499.00; the retailer's stated 599.00 is evidence only.
  assert.equal(after?.was_price_cents, 49_900);
  assert.ok(after?.was_price_from && Date.now() - after.was_price_from.getTime() > 14 * DAY_MS);
  const [latest] = await deals.priceChecksFor(SITE, deal.product_url, 1);
  assert.equal(latest.stated_was_cents, 59_900);
});

test('a live deal is taken down, with the reason and one event, when its price rose, it sold out or its sale ended', { skip }, async () => {
  const yesterday = new Date(Date.now() - 2 * DAY_MS).toISOString().slice(0, 10);
  const cases: Array<[string, ProductOffer, string]> = [
    ['price rose', offer({ priceCents: 52_900 }), 'price_rose'],
    ['sold out', offer({ inStock: false }), 'out_of_stock'],
    ['sale ended', offer({ priceValidUntil: yesterday }), 'sale_ended'],
  ];
  for (const [name, shown, reason] of cases) {
    const deal = await watchedDeal();
    const { deps, events } = harness((url) => fakeRead(url, { offers: [shown] }));
    assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'deal_taken_down', name);
    const after = await deals.getDeal(SITE, deal.id);
    assert.deepEqual([after?.status, after?.taken_down_reason], ['taken_down', reason], name);
    assert.deepEqual(events, [
      {
        name: AGENT_EVENTS.dealTakenDown,
        distinctId: SITE,
        properties: { platform_id: SITE, deal_id: deal.id, reason },
      },
    ]);
    // The page stays watched, so a later drop is still seen.
    assert.ok((await watched()).includes(deal.product_url), name);
  }
});

test('a deal whose page is gone or refused is taken down and its page is no longer watched', { skip }, async () => {
  const cases: Array<[RetailerPageRead, string]> = [
    [{ kind: 'gone', status: 404 }, 'page_gone'],
    [{ kind: 'refused', why: 'robots' }, 'page_refused'],
    [{ kind: 'refused', why: 'status' }, 'page_refused'],
  ];
  for (const [read, reason] of cases) {
    const deal = await watchedDeal();
    const { deps } = harness(() => read);
    assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'deal_taken_down');
    assert.equal((await deals.getDeal(SITE, deal.id))?.taken_down_reason, reason);
    assert.ok(!(await watched()).includes(deal.product_url));
  }
});

test("a deal whose page now sells in another currency, or is read as another page, comes down as gone", { skip }, async () => {
  const deal = await watchedDeal();
  const { deps } = harness((url) => fakeRead(url, { offers: [offer({ currency: 'NZD' })] }));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'deal_taken_down');
  assert.equal((await deals.getDeal(SITE, deal.id))?.taken_down_reason, 'page_gone');

  for (const readAt of ['https://www.example-outlet.com.au/fixture', 'https://www.jbhifi.com.au/products/successor-model']) {
    const moved = await watchedDeal();
    const elsewhere = harness(() => fakeRead(readAt, { offers: [offer({ priceCents: 39_900 })] }));
    assert.equal(await checkWatchedPage(PLATFORM, { page_url: moved.product_url }, CTX, elsewhere.deps), 'deal_taken_down', readAt);
    const after = await deals.getDeal(SITE, moved.id);
    assert.deepEqual([after?.taken_down_reason, after?.price_now_cents], ['page_gone', 49_900], readAt);
  }
});

test('a deal off the retailer allow-list comes down unread, and one in a category the site lost comes down too', { skip }, async () => {
  const offList = await watchedDeal();
  const harveyNorman = 'https://www.harveynorman.com.au/fixture-vacuum.html';
  await q(`UPDATE deals SET product_url = $2 WHERE id = $1`, [offList.id, harveyNorman]);
  await deals.watchProductPage(SITE, { page_url: harveyNorman, retailer: 'Harvey Norman' });
  const { deps, reads } = harness((url) => fakeRead(url));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: harveyNorman }, CTX, deps), 'deal_taken_down');
  assert.equal((await deals.getDeal(SITE, offList.id))?.taken_down_reason, 'retailer_not_allowed');
  assert.deepEqual(reads, []);
  assert.ok(!(await watched()).includes(harveyNorman));

  const garden = await watchedDeal();
  await q(`UPDATE deals SET category_slug = 'garden' WHERE id = $1`, [garden.id]);
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: garden.product_url }, CTX, deps), 'deal_taken_down');
  assert.equal((await deals.getDeal(SITE, garden.id))?.taken_down_reason, 'category_not_allowed');
});

test('a read that failed, or a page that no longer proves a price, leaves the deal as it was', { skip }, async () => {
  const deal = await watchedDeal({ price_checked_at: new Date(Date.now() - 10 * 3_600_000) });
  const onRequest = fakeRead(deal.product_url, { offers: [], text: 'Fixture product page. Price on request.' });
  const cases: Array<[string, RetailerPageRead, (url: string) => Promise<DealDraft>]> = [
    ['read failed', { kind: 'failed', error: new Error('socket hang up') }, async () => quoting(null)],
    ['no price shown', onRequest, async () => quoting(null)],
    ['quote not on the page', onRequest, async () => quoting('$449.00')],
    ['model failed', onRequest, () => Promise.reject(new Error('model unavailable'))],
  ];
  for (const [name, read, quote] of cases) {
    const { deps, events } = harness(() => read, quote);
    assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'not_read', name);
    assert.deepEqual(events, [], name);
  }
  const after = await deals.getDeal(SITE, deal.id);
  assert.equal(after?.status, 'live');
  assert.equal(after?.price_checked_at.getTime(), deal.price_checked_at.getTime());
  assert.deepEqual(await deals.priceChecksFor(SITE, deal.product_url, 5), []);
  assert.ok((await watched()).includes(deal.product_url));
});

test("a text-priced deal whose old price is now the page's was-price shows the price the model quotes", { skip }, async () => {
  const deal = await watchedDeal();
  const { deps, quoted } = harness(
    (url) => fakeRead(url, { offers: [], text: 'Fixture vacuum. $449.00 Was $499.00. In stock.' }),
    async () => quoting('$449.00', true),
  );
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'deal_kept');
  assert.deepEqual(quoted, [deal.product_url]);
  assert.equal((await deals.getDeal(SITE, deal.id))?.price_now_cents, 44_900);
  const [check] = await deals.priceChecksFor(SITE, deal.product_url, 1);
  assert.deepEqual([check.price_cents, check.in_stock], [44_900, true]);

  const page = 'https://www.kogan.com/au/buy/fixture-tv-55';
  await deals.watchProductPage(SITE, { page_url: page, retailer: 'Kogan' });
  await deals.recordPriceCheck(SITE, { page_url: page, price_cents: 79_900, currency: 'AUD', in_stock: true, stated_was_cents: null });
  const watchedOnly = harness(
    (url) => fakeRead(url, { offers: [], text: 'Fixture TV. $699.00 Was $799.00.' }),
    async () => quoting('$699.00', true),
  );
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: page }, CTX, watchedOnly.deps), 'checked');
  assert.equal((await deals.priceChecksFor(SITE, page, 1))[0]?.price_cents, 69_900, 'not the price it was last recorded at');
});

test("a deal comes down as sold out when neither its offer nor the model says it is in stock", { skip }, async () => {
  const deal = await watchedDeal();
  const { deps } = harness((url) => fakeRead(url, { offers: [], text: 'Fixture vacuum. Now $499.00.' }), async () => quoting('$499.00', null));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'deal_taken_down');
  assert.equal((await deals.getDeal(SITE, deal.id))?.taken_down_reason, 'out_of_stock');

  const silentOffer = await watchedDeal();
  const asked = harness((url) => fakeRead(url, { offers: [offer({ inStock: null })] }), async () => quoting(null, true));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: silentOffer.product_url }, CTX, asked.deps), 'deal_kept');
  assert.deepEqual(asked.quoted, [silentOffer.product_url], 'the model reads stock an offer does not state');
});

test("a deal priced from the page's text comes down when the price the model quotes there rose, and shows a lower one", { skip }, async () => {
  const rose = await watchedDeal();
  const higher = harness((url) => fakeRead(url, { offers: [], text: 'Fixture vacuum. Now $529.00, free delivery.' }), async () => quoting('$529.00', true));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: rose.product_url }, CTX, higher.deps), 'deal_taken_down');
  assert.deepEqual(higher.quoted, [rose.product_url]);
  assert.equal((await deals.getDeal(SITE, rose.id))?.taken_down_reason, 'price_rose');
  assert.deepEqual(higher.events.map((event) => event.properties), [{ platform_id: SITE, deal_id: rose.id, reason: 'price_rose' }]);
  assert.equal((await deals.priceChecksFor(SITE, rose.product_url, 1))[0]?.price_cents, 52_900);

  const dropped = await watchedDeal();
  const lower = harness((url) => fakeRead(url, { offers: [], text: 'Fixture vacuum. Now $449.00, free delivery.' }), async () => quoting('$449.00', true));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: dropped.product_url }, CTX, lower.deps), 'deal_kept');
  const after = await deals.getDeal(SITE, dropped.id);
  assert.deepEqual([after?.status, after?.price_now_cents], ['live', 44_900]);

  const soldOut = await watchedDeal();
  const gone = harness((url) => fakeRead(url, { offers: [], text: 'Fixture vacuum. $449.00. Sold out.' }), async () => quoting('$449.00', false));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: soldOut.product_url }, CTX, gone.deps), 'deal_taken_down');
  assert.equal((await deals.getDeal(SITE, soldOut.id))?.taken_down_reason, 'out_of_stock');
});

test('a sale end the page now states becomes the deal\'s end and its /go/ link\'s', { skip }, async () => {
  const deal = await watchedDeal();
  await q(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, note, expires_at, created_at, updated_at)
     VALUES ($1, $2, $3, 'fixture', NULL, now(), now())`,
    [SITE, deal.go_slug, deal.product_url],
  );
  const { deps } = harness((url) => fakeRead(url, { offers: [offer({ priceValidUntil: '2099-01-31' })] }));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, deps), 'deal_kept');
  // The end of 31 January in Sydney.
  assert.equal((await deals.getDeal(SITE, deal.id))?.expires_at?.toISOString(), '2099-01-31T13:00:00.000Z');
  const [link] = await q<{ expires_at: string }>(
    `SELECT expires_at::text AS expires_at FROM affiliate_links WHERE platform_id = $1 AND slug = $2`,
    [SITE, deal.go_slug],
  );
  // The day the link stops resolving.
  assert.equal(link.expires_at, '2099-02-01');

  const { deps: undated } = harness((url) => fakeRead(url));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: deal.product_url }, CTX, undated), 'deal_kept');
  assert.equal((await deals.getDeal(SITE, deal.id))?.expires_at?.toISOString(), '2099-01-31T13:00:00.000Z');
});

test('a watched page without a deal gets its price recorded, and one that never showed a price is dropped', { skip }, async () => {
  const page = 'https://www.kogan.com/au/buy/fixture-tv-55';
  await deals.watchProductPage(SITE, { page_url: page, retailer: 'Kogan' });
  const priced = harness((url) => fakeRead(url, { offers: [offer({ priceCents: 79_900 })] }));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: page }, CTX, priced.deps), 'checked');
  assert.equal((await deals.priceChecksFor(SITE, page, 1))[0]?.price_cents, 79_900);

  const unpriced = 'https://www.kogan.com/au/buy/fixture-soundbar';
  await deals.watchProductPage(SITE, { page_url: unpriced, retailer: 'Kogan' });
  const bare = harness((url) => fakeRead(url, { offers: [], text: 'A soundbar.' }));
  assert.equal(await checkWatchedPage(PLATFORM, { page_url: unpriced }, CTX, bare.deps), 'unwatched');
  assert.deepEqual(await watched(), [page]);
});

test("a platform's due pages are each claimed and checked once, live deals' pages included unasked", { skip }, async () => {
  const platform = await loadPlatform(SITE);
  const deal = await insertDeal(SITE);
  const page = 'https://www.myer.com.au/p/fixture-kettle';
  await deals.watchProductPage(SITE, { page_url: page, retailer: 'Myer' });
  const { deps, reads } = harness((url) => fakeRead(url, { offers: [offer({ priceCents: url === page ? 12_900 : 49_900 })] }));

  assert.equal(await checkDealPrices(platform, deps), 2);
  assert.deepEqual(reads.toSorted(), [page, deal.product_url].toSorted());
  assert.equal(await checkDealPrices(platform, deps), 0, 'nothing is due again at once');
  const leases = await q(`SELECT claimed_by FROM deal_watch_items WHERE claimed_by IS NOT NULL`);
  assert.deepEqual(leases, []);
});

test('a page the model has to price during the Claude usage hold is handed back, and the other due pages are checked', { skip }, async () => {
  const platform = await loadPlatform(SITE);
  const textPriced = await watchedDeal({ price_checked_at: new Date(Date.now() - 10 * 3_600_000) });
  const offerPriced = await watchedDeal({ price_checked_at: new Date(Date.now() - 10 * 3_600_000) });
  const holdUntil = new Date(Date.now() + 3_600_000);
  const { deps, reads, lines } = harness(
    (url) => (url === textPriced.product_url ? fakeRead(url, { offers: [], text: 'Fixture vacuum. Now $529.00.' }) : fakeRead(url)),
    async () => {
      throw new ClaudeUsageHoldError(holdUntil, 'the five-hour window is at its limit');
    },
  );

  assert.equal(await checkDealPrices(platform, deps), 2);
  assert.deepEqual(reads.toSorted(), [textPriced.product_url, offerPriced.product_url].toSorted());
  const held = await deals.getDeal(SITE, textPriced.id);
  assert.deepEqual([held?.status, held?.price_now_cents], ['live', 49_900]);
  assert.equal(held?.price_checked_at.getTime(), textPriced.price_checked_at.getTime());
  assert.ok(Date.now() - (await deals.getDeal(SITE, offerPriced.id))!.price_checked_at.getTime() < 60_000);
  const holdLines = lines.filter((line) => line.message === USAGE_HOLD_MESSAGE);
  assert.deepEqual(
    holdLines.map((line) => [line.fields.page_url, line.fields.hold_until]),
    [[textPriced.product_url, holdUntil.toISOString()]],
  );
  assert.deepEqual(await q(`SELECT claimed_by FROM deal_watch_items WHERE claimed_by IS NOT NULL`), []);
  // Handed back unspent: due again at once, not after the wait a failed read earns.
  const [again] = await deals.claimDueWatchItems(SITE, 'next-copy', {
    limit: 1,
    leaseSeconds: 60,
    due: { liveDealHours: 8, watchedHours: 22, retryMinutes: 60 },
  });
  assert.equal(again?.page_url, textPriced.product_url);
});

test('a re-check takes a deal down for the first failed check, else for a higher price', () => {
  const deal = { price_now_cents: 10_000 };
  assert.equal(takeDownReasonFor([], deal, { priceCents: 10_000 }), null);
  assert.equal(takeDownReasonFor([], deal, { priceCents: 9_000 }), null);
  assert.equal(takeDownReasonFor([], deal, { priceCents: 10_001 }), 'price_rose');
  assert.equal(takeDownReasonFor(['in_stock', 'sale_end'], deal, { priceCents: 12_000 }), 'out_of_stock');
  assert.equal(takeDownReasonFor(['amazon', 'retailer'], deal, { priceCents: 9_000 }), 'retailer_not_allowed');
  assert.equal(takeDownReasonFor(['original_copy', 'repeat'], deal, { priceCents: 9_000 }), null);
});
