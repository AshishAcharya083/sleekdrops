import { test } from 'node:test';
import assert from 'node:assert/strict';

import { dealsFromCache } from '../data/deals.ts';
import { buildOfferSchema } from './seo.ts';

const NOW = new Date('2026-12-27T06:00:00Z');

function dealRow(expiresAt: string | null) {
  return {
    slug: 'vacuum',
    status: 'live',
    title: 'Dyson V15 Detect',
    description: 'A cordless vacuum at its lowest checked price.',
    brand: 'Dyson',
    brand_mark: 'D',
    retailer: 'JB Hi-Fi',
    category_slug: 'home',
    go_slug: 'vacuum-jb',
    price_now_cents: 89_900,
    was_price_cents: null,
    was_price_from: null,
    was_price_to: null,
    price_checked_at: '2026-12-27T01:30:00+00:00',
    checked_url: 'https://www.jbhifi.com.au/products/dyson-v15-detect',
    expires_at: expiresAt,
    featured: false,
    created_at: '2026-12-20T00:00:00+00:00',
  };
}

test('a deal with no end date is offered in stock with no validThrough', () => {
  const [deal] = dealsFromCache({ deals: [dealRow(null)] }, NOW);
  assert.ok(deal);
  const schema = buildOfferSchema(deal, '/deals/vacuum', deal.title);
  assert.equal(schema.availability, 'https://schema.org/InStock');
  assert.equal('validThrough' in schema, false);
});

test("a deal's end date is its offer's validThrough", () => {
  const [deal] = dealsFromCache({ deals: [dealRow('2099-12-31T12:59:00+00:00')] }, NOW);
  assert.ok(deal);
  assert.equal(buildOfferSchema(deal, '/deals/vacuum', deal.title).validThrough, '2099-12-31T12:59:00.000Z');
});
