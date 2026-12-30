// The deal scout on a real database: what it publishes, with each deal's /go/
// link, what it refuses and why, when it does not run at all, and how it hands
// its run back for the Claude usage hold. Search, retailer pages and the
// model's drafts are fakes; a database of this file's own.
import '../lib/testOffline.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_deal_scout');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () =>
  import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const deals = await import('../db/deals.js');
const { insertDeal } = await import('../db/testFixtures.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { loadPlatform } = await import('../platform/registry.js');
const { SLEEKDROPS_PLATFORM_ID } = await import('../platform/sleekdrops/index.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { recordingLogger } = await import('../lib/recordingLogger.js');
const { HOUR_MS } = await import('../lib/timeUnits.js');
const { dayStartsAt, todayIn } = await import('../content/contract.js');
const { ClaudeUsageHoldError, USAGE_HOLD_MESSAGE } = await import('../llm/claudeUsage.js');
const { fakeOffer: offer, fakeRead, fakeRetailerPages } = await import('../tools/retailerPagesFake.js');
const { brandMark, DEAL_SCOUT_EVERY_MINUTES, dealScoutTick, dealSlug, scoutDeals } = await import('./dealScout.js');
const { checkDealPrices } = await import('./dealPriceChecks.js');
const { platformRunLease } = await import('./lease.js');

import type { DealDraft } from '../agents/dealScout.js';
import type { AgentEvent } from '../lib/productEvents.js';
import type { Platform } from '../platform/types.js';
import type { ProductOffer } from '../tools/productOffer.js';
import type { RetailerPageRead } from '../tools/retailerPages.js';
import type { SearchHit } from '../tools/webSearch.js';
import type { DealScoutDeps } from './dealScout.js';

const SITE = SLEEKDROPS_PLATFORM_ID;
const scoutLease = platformRunLease('deal_scout_leases');
const SYDNEY = 'Australia/Sydney';
/** 11:00 today in Sydney: inside the scout's day, whatever the time the tests run. */
const ELEVEN_AM = new Date(dayStartsAt(todayIn(SYDNEY, new Date()), SYDNEY).getTime() + 11 * HOUR_MS);

let platform: Platform;

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  platform = await loadPlatform(SITE);
});

beforeEach(async () => {
  if (!reachable) return;
  await q(`DELETE FROM deals`);
  await q(`DELETE FROM deal_watch_items`);
  await q(`DELETE FROM deal_price_checks`);
  await q(`DELETE FROM deal_scout_leases`);
  await q(`DELETE FROM deal_scouted_pages`);
  await q(`DELETE FROM affiliate_links WHERE slug LIKE 'deal-%'`);
  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 2 });
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const page = (name: string): string => `https://www.jbhifi.com.au/products/${name}`;

const draftOf = (fields: Partial<DealDraft> = {}): DealDraft => ({
  is_product: true,
  title: 'Fixture Brand Cordless Vacuum',
  description: 'A light cordless vacuum that suits flats and stairs.',
  brand: 'Fixture Brand',
  category: 'home',
  price_text: null,
  in_stock: null,
  ...fields,
});

interface FakePage {
  read?: RetailerPageRead['kind'];
  offers?: ProductOffer[];
  text?: string;
  draft?: Partial<DealDraft> | Error;
}

/** Deps over fakes: search finds `pages` in order, each read and drafted as given, at 11:00 in Sydney. */
function harness(pages: Record<string, FakePage>, extra: Partial<DealScoutDeps> = {}) {
  const events: AgentEvent[] = [];
  const { log, lines } = recordingLogger();
  const hits: SearchHit[] = Object.keys(pages).map((name) => ({ url: page(name), title: name, content: '' }));
  const fakeFor = (url: string): FakePage => pages[url.slice(url.lastIndexOf('/') + 1)] ?? {};
  const retailerPages = fakeRetailerPages((url): RetailerPageRead => {
    const fake = fakeFor(url);
    if (fake.read === 'gone') return { kind: 'gone', status: 404 };
    if (fake.read === 'refused') return { kind: 'refused', why: 'robots' };
    if (fake.read === 'failed') return { kind: 'failed', error: new Error('socket hang up') };
    return fakeRead(url, { text: fake.text ?? 'Fixture product page.', offers: fake.offers ?? [offer()], readAt: ELEVEN_AM.toISOString() });
  });
  const deps: DealScoutDeps = {
    now: () => ELEVEN_AM,
    log,
    trackEvent: (event) => events.push(event),
    platforms: async () => [platform],
    // Every product is found by the first search; the others find it again.
    search: async (query) => (query.startsWith('site:jbhifi.com.au') ? hits : []),
    pages: retailerPages,
    draft: async (_platform, _retailer, read) => {
      const fake = fakeFor(read.url).draft;
      if (fake instanceof Error) throw fake;
      return draftOf(fake);
    },
    model: async () => 'snapshot-model',
    heldForUsage: async () => false,
    claimedBy: () => 'copy-test',
    ...extra,
  };
  return { deps, reads: retailerPages.reads, events, lines };
}

const liveDeals = () => deals.listLiveDeals(SITE);

test('the scout publishes the candidates that pass every check, with their /go/ links, up to the daily target', { skip }, async () => {
  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 2 });
  const { deps, reads, events } = harness({
    'first-vacuum': { offers: [offer({ priceValidUntil: '2099-01-04' })] },
    'garden-hose': { draft: { category: 'garden' as DealDraft['category'] } },
    'second-kettle': { offers: [offer({ priceCents: 4_900 })], draft: { title: 'Fixture Kettle', brand: 'Kettle co' } },
    'never-read': {},
  });

  assert.equal(await scoutDeals(platform, deps), 'ran');
  assert.ok(!reads.includes(page('never-read')), 'the target was met before the last candidate');

  const published = await liveDeals();
  assert.deepEqual(published.map((deal) => deal.product_url).sort(), [page('first-vacuum'), page('second-kettle')]);
  const kettle = published.find((deal) => deal.product_url === page('second-kettle'))!;
  assert.equal(kettle.slug, dealSlug('Fixture Kettle', page('second-kettle'), 4_900, todayIn(SYDNEY, ELEVEN_AM)));
  assert.equal(kettle.go_slug, `deal-${kettle.slug}`);
  assert.equal(kettle.retailer, 'JB Hi-Fi');
  assert.equal(kettle.brand_mark, 'KC');
  assert.equal(kettle.was_price_cents, null);
  // No sale end stated: live for seven days from now on the database clock.
  assert.ok(Math.abs(kettle.expires_at!.getTime() - (Date.now() + 7 * 24 * HOUR_MS)) < 60_000);
  const vacuum = published.find((deal) => deal.product_url === page('first-vacuum'))!;
  assert.equal(vacuum.expires_at?.toISOString(), '2099-01-04T13:00:00.000Z');

  const [link] = await q<{ default_url: string }>(`SELECT default_url FROM affiliate_links WHERE platform_id = $1 AND slug = $2`, [
    SITE,
    kettle.go_slug,
  ]);
  assert.equal(link.default_url, page('second-kettle'));

  assert.deepEqual(
    events.map((event) => [event.name, event.properties]),
    [
      [
        AGENT_EVENTS.dealPublished,
        { platform_id: SITE, deal_id: vacuum.id, retailer_id: 'jb-hi-fi', category_slug: 'home', has_was_price: false },
      ],
      [AGENT_EVENTS.dealRefused, { platform_id: SITE, retailer_id: 'jb-hi-fi', check: 'category', failed_checks: ['category'] }],
      [
        AGENT_EVENTS.dealPublished,
        { platform_id: SITE, deal_id: kettle.id, retailer_id: 'jb-hi-fi', category_slug: 'home', has_was_price: false },
      ],
    ],
  );
  // Every page considered is watched, and every price read is kept.
  assert.deepEqual((await deals.listWatchItems(SITE)).map((item) => item.page_url).sort(), [
    page('first-vacuum'),
    page('garden-hose'),
    page('second-kettle'),
  ]);
  assert.equal((await deals.priceChecksFor(SITE, page('garden-hose'), 5)).length, 1);
});

test('a candidate is refused for each check it fails, and a refused one writes no deal', { skip }, async () => {
  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 10 });
  const recentlyEnded = await insertDeal(SITE, { status: 'ended', price_now_cents: 19_900 });
  const repeatPage = recentlyEnded.product_url.slice(recentlyEnded.product_url.lastIndexOf('/') + 1);
  const { deps, events } = harness({
    'sold-out': { offers: [offer({ inStock: false })] },
    'sale-over': { offers: [offer({ priceValidUntil: '2020-01-01' })] },
    'in-dollars-us': { offers: [offer({ currency: 'USD' })] },
    'copied-words': {
      text: 'Fixture vacuum: light enough for stairs and strong enough for rugs, with a long run time.',
      draft: { description: 'Light enough for stairs and strong enough for rugs, with a long run time.' },
    },
    'no-price-shown': { offers: [], draft: { price_text: '$199.00' } },
    [repeatPage]: {},
  });

  assert.equal(await scoutDeals(platform, deps), 'ran');
  assert.deepEqual(await liveDeals(), []);
  assert.deepEqual(
    events.map((event) => event.name === AGENT_EVENTS.dealRefused && event.properties.failed_checks),
    [['in_stock'], ['sale_end'], ['price'], ['original_copy'], ['price'], ['repeat']],
  );
});

test('a price without offer data is accepted where the drafted price stands word for word in the page', { skip }, async () => {
  const { deps } = harness({
    'text-priced': { offers: [], text: 'Fixture kettle. Now $49.95 while stocks last.', draft: { price_text: '$49.95', in_stock: true } },
  });
  await scoutDeals(platform, deps);
  const [deal] = await liveDeals();
  assert.equal(deal?.price_now_cents, 4_995);
});

test('a page with a live deal, or whose last checked price repeats a recent deal, is not read again', { skip }, async () => {
  const live = await insertDeal(SITE);
  const nameOf = (url: string): string => url.slice(url.lastIndexOf('/') + 1);
  const rose = await insertDeal(SITE, { status: 'taken_down', price_now_cents: 19_900 });
  const dropped = await insertDeal(SITE, { status: 'taken_down', price_now_cents: 19_900 });
  const checked = (url: string, price_cents: number) =>
    deals.recordPriceCheck(SITE, { page_url: url, price_cents, currency: 'AUD', in_stock: true, stated_was_cents: null });
  await checked(rose.product_url, 21_900);
  await checked(dropped.product_url, 17_900);
  const { deps, reads } = harness({
    [nameOf(live.product_url)]: {},
    [nameOf(rose.product_url)]: {},
    [nameOf(dropped.product_url)]: { offers: [offer({ priceCents: 17_900 })] },
  });
  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 10 });
  assert.equal(await scoutDeals(platform, deps), 'ran');
  assert.deepEqual(reads, [dropped.product_url]);
  const watchedPages = (await deals.listWatchItems(SITE)).map((item) => item.page_url);
  assert.ok(watchedPages.includes(rose.product_url), 'a skipped page stays watched, so a later drop is seen');
  assert.ok((await liveDeals()).some((deal) => deal.product_url === dropped.product_url && deal.price_now_cents === 17_900));
});

test('a page not read, not a product or not drafted is passed by', { skip }, async () => {
  const live = await insertDeal(SITE);
  const { deps, events, lines } = harness({
    'gone-page': { read: 'gone' },
    'refused-page': { read: 'refused' },
    'category-page': { draft: { is_product: false } },
    'model-failed': { draft: new Error('no usable answer') },
  });
  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 10 });
  assert.equal(await scoutDeals(platform, deps), 'ran');
  assert.deepEqual(events, []);
  assert.equal((await liveDeals()).length, 1);
  assert.ok(lines.some((line) => line.message === 'deal draft failed'));
});

test('a page the scout passed by is not read again for a day, so the run reads the candidates after it', { skip }, async () => {
  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 5 });
  const refused = Object.fromEntries(
    Array.from({ length: 12 }, (_, n): [string, FakePage] => [`sold-out-${n + 1}`, { offers: [offer({ inStock: false })] }]),
  );
  const first = harness({ ...refused, 'thirteenth-kettle': {} });
  assert.equal(await scoutDeals(platform, first.deps), 'ran');
  assert.equal(first.reads.length, 12);
  assert.ok(!first.reads.includes(page('thirteenth-kettle')), 'a run reads at most twelve pages');
  assert.deepEqual(await liveDeals(), []);

  await q(`UPDATE deal_scout_leases SET last_started_at = now() - interval '2 hours' WHERE platform_id = $1`, [SITE]);
  const next = harness({ ...refused, 'thirteenth-kettle': {} });
  assert.equal(await scoutDeals(platform, next.deps), 'ran');
  assert.deepEqual(next.reads, [page('thirteenth-kettle')]);
  assert.deepEqual((await liveDeals()).map((deal) => deal.product_url), [page('thirteenth-kettle')]);

  await q(`UPDATE deal_scouted_pages SET scouted_at = now() - interval '25 hours' WHERE page_url = $1`, [page('sold-out-1')]);
  await q(`UPDATE deal_scout_leases SET last_started_at = now() - interval '2 hours' WHERE platform_id = $1`, [SITE]);
  const nextDay = harness({ ...refused, 'thirteenth-kettle': {} });
  assert.equal(await scoutDeals(platform, nextDay.deps), 'ran');
  assert.deepEqual(nextDay.reads, [page('sold-out-1')], 'a day later the page is looked at again');
});

test('a page the price checker stops watching is still passed by on the next run', { skip }, async () => {
  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 5 });
  const passedBy: Record<string, FakePage> = {
    'category-page': { offers: [], draft: { is_product: false } },
    'gone-page': { read: 'gone' },
  };
  const first = harness(passedBy);
  assert.equal(await scoutDeals(platform, first.deps), 'ran');
  assert.deepEqual(first.reads.toSorted(), [page('category-page'), page('gone-page')]);

  assert.equal(await checkDealPrices(platform, first.deps), 2);
  assert.deepEqual(await deals.listWatchItems(SITE), [], 'neither page shows a price, so neither stays watched');

  await q(`UPDATE deal_scout_leases SET last_started_at = now() - interval '2 hours' WHERE platform_id = $1`, [SITE]);
  const next = harness({ ...passedBy, 'fresh-kettle': {} });
  assert.equal(await scoutDeals(platform, next.deps), 'ran');
  assert.deepEqual(next.reads, [page('fresh-kettle')]);
});

test('the scout does not run while deals are off, at night, once the target is met, or while another copy scouts', { skip }, async () => {
  const { deps, reads } = harness({ 'any-product': {} });

  await setSetting(SITE, deals.DEALS_SETTING, { enabled: false, daily_target: 5 });
  assert.equal(await scoutDeals(platform, deps), 'off');
  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 0 });
  assert.equal(await scoutDeals(platform, deps), 'off');

  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 1 });
  const threeAm = new Date(ELEVEN_AM.getTime() - 8 * HOUR_MS);
  assert.equal(await scoutDeals(platform, { ...deps, now: () => threeAm }), 'night');

  await insertDeal(SITE);
  assert.equal(await scoutDeals(platform, deps), 'target_met');

  await setSetting(SITE, deals.DEALS_SETTING, { enabled: true, daily_target: 5 });
  assert.equal(await scoutLease.claim(SITE, 'other-copy', { leaseSeconds: 300, everyMinutes: 30 }), true);
  assert.equal(await scoutDeals(platform, deps), 'busy');
  assert.deepEqual(reads, []);
});

test('the scout waits out the Claude usage hold, and hands back a run the hold stops', { skip }, async () => {
  const held = harness({ 'any-product': {} }, { heldForUsage: async () => true });
  assert.equal(await scoutDeals(platform, held.deps), 'held');
  assert.deepEqual(held.reads, []);

  const hold = new ClaudeUsageHoldError(new Date(Date.now() + HOUR_MS), 'five-hour limit');
  const stopped = harness({ 'any-product': { draft: hold } });
  assert.equal(await scoutDeals(platform, stopped.deps), 'held');
  assert.ok(stopped.lines.some((line) => line.message === USAGE_HOLD_MESSAGE));
  assert.deepEqual(await q(`SELECT claimed_by FROM deal_scout_leases WHERE platform_id = $1`, [SITE]), [{ claimed_by: null }]);
  assert.deepEqual(await liveDeals(), []);
  const next = { leaseSeconds: 300, everyMinutes: DEAL_SCOUT_EVERY_MINUTES };
  assert.equal(await scoutLease.claim(SITE, 'next-copy', next), true, 'the stopped run is not counted');
});

test('the tick scouts every deals platform and never rejects', { skip }, async () => {
  const { deps, lines } = harness({ 'tick-product': {} }, { search: async () => Promise.reject(new Error('search down')) });
  await dealScoutTick(deps);
  assert.ok(lines.some((line) => line.message === 'deal scout failed' && line.fields?.platform_id === SITE));
});

test("a brand's mark is the first letters of its first two words", () => {
  assert.equal(brandMark('Dyson'), 'D');
  assert.equal(brandMark('de’Longhi bella vita'), 'DL');
  assert.equal(brandMark('3M'), '3');
  assert.equal(brandMark('—'), '?');
});

test("a deal's slug names its product and tells one page, price and day from another", () => {
  const url = 'https://www.jbhifi.com.au/products/v12';
  const slug = dealSlug('Dyson V12 Detect Slim!', url, 89_900, '2026-12-27');
  assert.match(slug, /^dyson-v12-detect-slim-[0-9a-f]{8}$/);
  assert.equal(dealSlug('Dyson V12 Detect Slim!', url, 89_900, '2026-12-27'), slug);
  assert.notEqual(dealSlug('Dyson V12 Detect Slim!', url, 84_900, '2026-12-27'), slug);
  assert.notEqual(dealSlug('Dyson V12 Detect Slim!', url, 89_900, '2027-01-20'), slug);
  assert.ok(dealSlug('x'.repeat(200), 'https://a.example/p', 1, '2026-12-27').length <= 69);
});
