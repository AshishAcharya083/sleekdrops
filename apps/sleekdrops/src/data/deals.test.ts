import { test } from 'node:test';
import assert from 'node:assert/strict';

import { dealsFromCache, pickTodaysDrop } from './deals.ts';

const NOW = new Date('2026-12-27T06:00:00Z');

/** A live deals row as fetch-content.mjs caches it from the Data API. */
function row(slug: string, fields: Record<string, unknown> = {}) {
  return {
    slug,
    status: 'live',
    title: `Dyson V15 Detect, ${slug}`,
    description: 'A cordless vacuum at its lowest checked price.',
    brand: 'Dyson',
    brand_mark: 'D',
    retailer: 'JB Hi-Fi',
    category_slug: 'home',
    go_slug: `${slug}-jb`,
    price_now_cents: 89_900,
    was_price_cents: null,
    was_price_from: null,
    was_price_to: null,
    price_checked_at: '2026-12-27T01:30:00+00:00',
    checked_url: 'https://www.jbhifi.com.au/products/dyson-v15-detect',
    expires_at: '2026-12-31T12:59:00+00:00',
    featured: false,
    created_at: '2026-12-20T00:00:00+00:00',
    ...fields,
  };
}

const BACKED = {
  was_price_cents: 119_900,
  was_price_from: '2026-11-01T02:00:00+00:00',
  was_price_to: '2026-12-20T21:00:00+00:00',
};

const slugs = (cache: unknown) => dealsFromCache(cache, NOW).map((deal) => deal.slug);

test('a live deal lists with its price, its /go/ link and when and where its price was checked', () => {
  const [deal] = dealsFromCache({ deals: [row('vacuum')] }, NOW);
  assert.equal(deal?.priceNow, 'A$899');
  assert.equal(deal?.href, '/go/vacuum-jb');
  assert.equal(deal?.priceCheckedLabel, 'Price checked 27 Dec, 12:30 pm AEDT at JB Hi-Fi');
  assert.equal(deal?.ends, 'Ends 31 Dec, 11:59 pm AEDT');
  assert.equal(deal?.expiresAt, '2026-12-31T12:59:00.000Z');
  assert.equal(deal?.staleAfter, '2026-12-28T01:30:00.000Z');
});

test('an expired deal is left out', () => {
  assert.deepEqual(slugs({ deals: [row('expired', { expires_at: '2026-12-27T06:00:00+00:00' }), row('open')] }), ['open']);
});

test('a deal with no end date lists with no end, until it goes stale', () => {
  const [deal] = dealsFromCache({ deals: [row('no-end', { expires_at: null })] }, NOW);
  assert.equal(deal?.ends, undefined);
  assert.equal(deal?.expiresAt, undefined);
  assert.equal(deal?.staleAfter, '2026-12-28T01:30:00.000Z');
  assert.deepEqual(slugs({ deals: [row('no-end-stale', { expires_at: null, price_checked_at: '2026-12-26T06:00:00+00:00' })] }), []);
});

test("a retailer ending in s gets a bare apostrophe in the was-price dates", () => {
  const [deal] = dealsFromCache({ deals: [row('backed-s', { ...BACKED, retailer: 'Sample Electronics' })] }, NOW);
  assert.equal(deal?.priceWasHeldLabel, "Sample Electronics' price from 1 Nov 2026 to 21 Dec 2026");
});

test('a deal last checked 24 hours or more before the build is left out as stale', () => {
  const cache = {
    deals: [
      row('stale', { price_checked_at: '2026-12-26T06:00:00+00:00' }),
      row('fresh', { price_checked_at: '2026-12-26T06:00:01+00:00' }),
    ],
  };
  assert.deepEqual(slugs(cache), ['fresh']);
});

test('a deal that is not live is left out even if the read let it through', () => {
  assert.deepEqual(slugs({ deals: [row('down', { status: 'taken_down' }), row('ended', { status: 'ended' })] }), []);
});

test('a backed was-price shows with the discount worked out from it and the dates it held', () => {
  const [deal] = dealsFromCache({ deals: [row('backed', BACKED)] }, NOW);
  assert.equal(deal?.priceWas, 'A$1,199');
  assert.equal(deal?.discountLabel, '25% off');
  assert.equal(deal?.priceWasHeldLabel, "JB Hi-Fi's price from 1 Nov 2026 to 21 Dec 2026");
});

test('a discount under one per cent is given in dollars, never rounded up', () => {
  const [small] = dealsFromCache({ deals: [row('small', { ...BACKED, price_now_cents: 99_550, was_price_cents: 100_000 })] }, NOW);
  assert.equal(small?.discountLabel, 'A$4.50 off');
  const [floored] = dealsFromCache({ deals: [row('floored', { ...BACKED, price_now_cents: 80_100, was_price_cents: 100_000 })] }, NOW);
  assert.equal(floored?.discountLabel, '19% off');
});

test('a deal with no backed was-price shows neither a was-price nor a discount', () => {
  const [deal] = dealsFromCache({ deals: [row('unbacked')] }, NOW);
  assert.equal(deal?.priceWas, undefined);
  assert.equal(deal?.discountLabel, undefined);
  assert.equal(deal?.priceWasHeldLabel, undefined);
});

test('deals list newest first', () => {
  const cache = {
    deals: [
      row('older', { created_at: '2026-12-20T00:00:00+00:00' }),
      row('newest', { created_at: '2026-12-26T00:00:00+00:00' }),
      row('middle', { created_at: '2026-12-24T00:00:00+00:00' }),
    ],
  };
  assert.deepEqual(slugs(cache), ['newest', 'middle', 'older']);
});

test("today's drop is the newest deal with a backed was-price", () => {
  const deals = dealsFromCache(
    {
      deals: [
        row('newest-unbacked', { created_at: '2026-12-26T00:00:00+00:00' }),
        row('older-backed', { ...BACKED, created_at: '2026-12-22T00:00:00+00:00' }),
        row('oldest-backed', { ...BACKED, created_at: '2026-12-21T00:00:00+00:00' }),
      ],
    },
    NOW,
  );
  assert.equal(pickTodaysDrop(deals)?.slug, 'older-backed');
});

test("today's drop is the newest deal when none has a backed was-price, and there is none without deals", () => {
  const deals = dealsFromCache(
    { deals: [row('older', { created_at: '2026-12-20T00:00:00+00:00' }), row('newer', { created_at: '2026-12-25T00:00:00+00:00' })] },
    NOW,
  );
  assert.equal(pickTodaysDrop(deals)?.slug, 'newer');
  assert.equal(pickTodaysDrop([]), undefined);
});

test('an empty deals table lists no deals', () => {
  assert.deepEqual(dealsFromCache({ deals: [] }, NOW), []);
});

test('a cached deal filed under a category the site does not have fails the build naming it', () => {
  assert.throws(() => dealsFromCache({ deals: [row('crypto', { category_slug: 'crypto' })] }, NOW), /category_slug is not a SleekDrops category/);
});
