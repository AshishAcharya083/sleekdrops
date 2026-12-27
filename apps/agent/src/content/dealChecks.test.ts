import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, HOUR_MS } from '../lib/timeUnits.js';
import { SLEEKDROPS_DEAL_SOURCES } from '../platform/sleekdrops/deals.js';
import type { ProductOffer } from '../tools/productOffer.js';
import {
  acceptedPrice,
  backedWasPrice,
  type CheckedPrice,
  DEAL_CHECKS,
  dealExpiresAt,
  dealGoLiveProblems,
  type GoLiveCandidate,
  normaliseProductUrl,
  saleEndOf,
  shownPriceCents,
} from './dealChecks.js';

const SYDNEY = 'Australia/Sydney';
// 11:00 on 27 December in Sydney.
const NOW = new Date('2026-12-27T00:00:00Z');
const PAGE = 'https://www.jbhifi.com.au/products/fixture-vacuum';
const CTX = { sources: SLEEKDROPS_DEAL_SOURCES, timeZone: SYDNEY, now: NOW };

/** A new deal that passes every check, with `change` applied. */
function candidate(change: (deal: GoLiveCandidate) => void = () => {}): GoLiveCandidate {
  const deal: GoLiveCandidate = {
    productUrl: PAGE,
    categorySlug: 'home',
    read: {
      pageUrl: PAGE,
      priceCents: 24_900,
      currency: 'AUD',
      inStock: true,
      saleEndsAt: null,
      readAt: new Date(NOW.getTime() - HOUR_MS),
    },
    newDeal: {
      description: 'A cordless stick vacuum light enough for stairs, at its lowest price this month.',
      pageText: 'Fixture vacuum. Powerful suction with a 60 minute run time. Now $249.',
      earlierDeals: [],
    },
  };
  change(deal);
  return deal;
}

test('the checks are named in the order they are reported', () => {
  assert.deepEqual(DEAL_CHECKS, ['amazon', 'retailer', 'price', 'category', 'in_stock', 'sale_end', 'original_copy', 'repeat']);
});

test('a deal on an allowed retailer, read today in AUD, in stock and in a site category goes live', () => {
  assert.deepEqual(dealGoLiveProblems(candidate(), CTX), []);
});

test("an Amazon product is refused as Amazon's and as off the allow-list", () => {
  for (const url of ['https://www.amazon.com.au/dp/B0FIXTURE', 'https://amzn.to/3fixture']) {
    const deal = candidate((d) => {
      d.productUrl = url;
      d.read.pageUrl = url;
    });
    assert.deepEqual(dealGoLiveProblems(deal, CTX).slice(0, 2), ['amazon', 'retailer'], url);
  }
});

test('a product on a refused retailer or a site off the allow-list is refused', () => {
  for (const url of [
    'https://www.harveynorman.com.au/fixture-vacuum.html',
    'https://www.thegoodguys.com.au/fixture-vacuum',
    'https://www.example-shop.com.au/products/fixture-vacuum',
  ]) {
    const deal = candidate((d) => {
      d.productUrl = url;
      d.read.pageUrl = url;
    });
    assert.ok(dealGoLiveProblems(deal, CTX).includes('retailer'), url);
    assert.ok(!dealGoLiveProblems(deal, CTX).includes('amazon'), url);
  }
});

test("a price not read in AUD, on the retailer's own page, today, is refused", () => {
  const cases: Array<[string, (d: GoLiveCandidate) => void]> = [
    ['in US dollars', (d) => void (d.read.currency = 'USD')],
    ['read on another retailer', (d) => void (d.read.pageUrl = 'https://www.kogan.com/au/buy/fixture-vacuum')],
    ['read yesterday in Sydney', (d) => void (d.read.readAt = new Date('2026-12-26T12:59:00Z'))],
    ['of nothing', (d) => void (d.read.priceCents = 0)],
  ];
  for (const [name, change] of cases) assert.deepEqual(dealGoLiveProblems(candidate(change), CTX), ['price'], name);
  // Just after midnight in Sydney is today there, though it is still yesterday in UTC.
  const justAfterMidnight = candidate((d) => void (d.read.readAt = new Date('2026-12-26T13:00:00Z')));
  assert.deepEqual(dealGoLiveProblems(justAfterMidnight, CTX), []);
});

test('a category the site does not have is refused', () => {
  assert.deepEqual(dealGoLiveProblems(candidate((d) => void (d.categorySlug = 'garden')), CTX), ['category']);
});

test('a product out of stock, or whose stated sale end has passed, is refused', () => {
  assert.deepEqual(dealGoLiveProblems(candidate((d) => void (d.read.inStock = false)), CTX), ['in_stock']);
  assert.deepEqual(dealGoLiveProblems(candidate((d) => void (d.read.saleEndsAt = NOW)), CTX), ['sale_end']);
  assert.deepEqual(
    dealGoLiveProblems(candidate((d) => void (d.read.saleEndsAt = new Date(NOW.getTime() + 1))), CTX),
    [],
  );
});

test("a description that repeats a run of the page's words is refused", () => {
  const copied = candidate((d) => {
    d.newDeal!.description = 'Big news: powerful suction with a 60-minute run time, now cheaper.';
  });
  assert.deepEqual(dealGoLiveProblems(copied, CTX), ['original_copy']);
  const short = candidate((d) => void (d.newDeal!.description = 'Powerful suction, now cheaper than usual.'));
  assert.deepEqual(dealGoLiveProblems(short, CTX), []);
});

test('a repeat of a live deal, or of one from the last 14 days, at the same price or lower is refused', () => {
  const earlier = (price_now_cents: number, is_live: boolean, daysAgo: number) => ({
    price_now_cents,
    is_live,
    created_at: new Date(NOW.getTime() - daysAgo * DAY_MS),
  });
  const withEarlier = (deal: ReturnType<typeof earlier>) =>
    dealGoLiveProblems(candidate((d) => void (d.newDeal!.earlierDeals = [deal])), CTX);
  assert.deepEqual(withEarlier(earlier(24_900, true, 30)), ['repeat'], 'live at the same price');
  assert.deepEqual(withEarlier(earlier(19_900, false, 13)), ['repeat'], 'recent at a lower price');
  assert.deepEqual(withEarlier(earlier(29_900, true, 2)), [], 'live at a higher price');
  assert.deepEqual(withEarlier(earlier(19_900, false, 15)), [], 'ended more than 14 days ago');
});

test('a live deal read again faces every check but those only a new deal faces', () => {
  const recheck = candidate((d) => {
    d.newDeal = undefined;
    d.read.inStock = false;
  });
  assert.deepEqual(dealGoLiveProblems(recheck, CTX), ['in_stock']);
});

test('every failed check is reported, in order', () => {
  const deal = candidate((d) => {
    d.categorySlug = 'garden';
    d.read.currency = 'NZD';
    d.read.inStock = false;
  });
  assert.deepEqual(dealGoLiveProblems(deal, CTX), ['price', 'category', 'in_stock']);
});

const offer = (fields: Partial<ProductOffer> = {}): ProductOffer => ({
  priceCents: 24_900,
  currency: 'AUD',
  inStock: true,
  priceValidUntil: null,
  statedWasCents: null,
  ...fields,
});

test("a page's AUD offer is its price before any other offer or anything the model quoted", () => {
  const page = { text: 'Now $199', offers: [offer({ currency: 'USD', priceCents: 15_000 }), offer()] };
  assert.deepEqual(acceptedPrice(page, { quoted: '$199' }), {
    priceCents: 24_900,
    currency: 'AUD',
    source: 'offer',
    offer: offer(),
  });
  // An offer in another currency is taken as it is, for the price check to refuse.
  assert.equal(acceptedPrice({ text: '', offers: [offer({ currency: 'USD' })] }, null)?.currency, 'USD');
});

test('without offer data, a quoted price is accepted only where it stands word for word in the page', () => {
  const page = { text: 'Fixture vacuum. Was $1,499 now $1,299.00 while stocks last.', offers: [] };
  assert.deepEqual(acceptedPrice(page, { quoted: '$1,299.00' }), {
    priceCents: 129_900,
    currency: 'AUD',
    source: 'page_text',
    offer: null,
  });
  assert.equal(acceptedPrice(page, { quoted: '$1,299' }), null, 'the start of a longer price');
  assert.equal(acceptedPrice(page, { quoted: '$1,199.00' }), null, 'not on the page');
  assert.equal(acceptedPrice(page, { quoted: 'about 1299 dollars' }), null, 'not a price as a page shows one');
  assert.equal(acceptedPrice(page, null), null);
});

test("a deal's known price is accepted again in any of the ways a page shows it", () => {
  for (const text of ['Now $1,299', 'Now $1299 only', 'Now $1,299.00.', 'Now $1299.00']) {
    assert.equal(acceptedPrice({ text, offers: [] }, { cents: 129_900 })?.priceCents, 129_900, text);
  }
  assert.equal(acceptedPrice({ text: 'Now $79.95', offers: [] }, { cents: 7_995 })?.priceCents, 7_995);
  assert.equal(acceptedPrice({ text: 'Now $1,399', offers: [] }, { cents: 129_900 }), null);
});

test('a price as a page shows it reads in cents', () => {
  assert.equal(shownPriceCents('$1,299'), 129_900);
  assert.equal(shownPriceCents('A$79.95'), 7_995);
  assert.equal(shownPriceCents(' AU$ 5 '), 500);
  for (const text of ['1299', '$1,29', '$12.5', '$0', 'USD 12']) assert.equal(shownPriceCents(text), null, text);
});

test("a stated sale end of a day ends that day in the site's zone; a moment stands as written", () => {
  assert.deepEqual(saleEndOf('2027-01-04', SYDNEY), new Date('2027-01-04T13:00:00Z'));
  assert.deepEqual(saleEndOf('2027-07-04', SYDNEY), new Date('2027-07-04T14:00:00Z'));
  assert.deepEqual(saleEndOf('2027-01-04T18:00:00+11:00', SYDNEY), new Date('2027-01-04T07:00:00Z'));
  assert.equal(saleEndOf('next week', SYDNEY), null);
  assert.equal(saleEndOf(null, SYDNEY), null);
});

test('a deal expires when its sale says it ends, else seven days after it goes live', () => {
  const saleEnd = new Date('2027-01-02T13:00:00Z');
  assert.equal(dealExpiresAt(saleEnd, NOW), saleEnd);
  assert.deepEqual(dealExpiresAt(null, NOW), new Date('2027-01-03T00:00:00Z'));
});

test('a product page address is kept without its query, fragment, trailing slash or host case', () => {
  assert.equal(
    normaliseProductUrl('http://WWW.JBHIFI.com.au/products/fixture-vacuum/?colour=red#reviews'),
    'https://www.jbhifi.com.au/products/fixture-vacuum',
  );
  assert.equal(normaliseProductUrl('ftp://www.jbhifi.com.au/products/x'), null);
  assert.equal(normaliseProductUrl('not a url'), null);
});

/** One check a day at `cents`, on each of the `days` days ending `endDaysAgo` days before NOW, at 10:00 Sydney. */
function dailyChecks(cents: number, days: number, endDaysAgo: number, currency = 'AUD'): CheckedPrice[] {
  return Array.from({ length: days }, (_, i) => ({
    price_cents: cents,
    currency,
    checked_at: new Date(NOW.getTime() - (endDaysAgo + days - 1 - i) * DAY_MS - HOUR_MS),
  }));
}

const NOW_CHECK: CheckedPrice = { price_cents: 24_900, currency: 'AUD', checked_at: NOW };

test('a was-price needs 14 days of our own checks at it in the 30 days before the drop, and a drop of 5% or more', () => {
  const fourteen = dailyChecks(29_900, 14, 1);
  assert.deepEqual(backedWasPrice([...fourteen, NOW_CHECK], 24_900, SYDNEY), {
    was_price_cents: 29_900,
    was_price_from: fourteen[0].checked_at,
    was_price_to: fourteen[13].checked_at,
  });
  assert.equal(backedWasPrice([...dailyChecks(29_900, 13, 1), NOW_CHECK], 24_900, SYDNEY), null, '13 days');
  assert.equal(backedWasPrice([...fourteen, NOW_CHECK], 28_500, SYDNEY), null, 'a drop under 5%');
  assert.ok(backedWasPrice([...dailyChecks(26_211, 14, 1), NOW_CHECK], 24_900, SYDNEY), 'a drop of exactly 5%');
});

test('checks more than 30 days before the drop, several on one day, or in another currency do not count', () => {
  assert.equal(backedWasPrice([...dailyChecks(29_900, 14, 25), NOW_CHECK], 24_900, SYDNEY), null, 'partly too old');
  const sameDay = Array.from({ length: 20 }, (_, i) => ({
    price_cents: 29_900,
    currency: 'AUD',
    checked_at: new Date(NOW.getTime() - 2 * DAY_MS + i * 60_000),
  }));
  assert.equal(backedWasPrice([...sameDay, NOW_CHECK], 24_900, SYDNEY), null, 'one day');
  assert.equal(backedWasPrice([...dailyChecks(29_900, 14, 1, 'USD'), NOW_CHECK], 24_900, SYDNEY), null, 'USD');
  assert.equal(backedWasPrice([], 24_900, SYDNEY), null);
});

test('the 30 days run back from when the price first came down, and a price not yet checked counts from now', () => {
  // Down to the current price 10 days ago and checked daily since: the window ends where the run at it began.
  const atCurrent = dailyChecks(24_900, 10, 0);
  assert.ok(backedWasPrice([...dailyChecks(29_900, 14, 10), ...atCurrent], 24_900, SYDNEY));
  // Without a check at the new price, the history before it is the window.
  assert.ok(backedWasPrice(dailyChecks(29_900, 14, 1), 24_900, SYDNEY));
});

test('where several higher prices qualify, the one seen on the most days wins, then the lower', () => {
  const mostDays = backedWasPrice([...dailyChecks(32_900, 14, 16), ...dailyChecks(29_900, 15, 1), NOW_CHECK], 24_900, SYDNEY);
  assert.equal(mostDays?.was_price_cents, 29_900);
  const tie = backedWasPrice([...dailyChecks(29_900, 14, 15), ...dailyChecks(32_900, 14, 1), NOW_CHECK], 24_900, SYDNEY);
  assert.equal(tie?.was_price_cents, 29_900);
});
