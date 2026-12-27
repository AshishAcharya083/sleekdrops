import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceCentsOf, productOffers } from './productOffer.js';

const ldJson = (data: unknown): string => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

test('a price written as a number or a string, with or without thousands commas, reads in cents', () => {
  assert.equal(priceCentsOf(1299), 129_900);
  assert.equal(priceCentsOf('1299.5'), 129_950);
  assert.equal(priceCentsOf(' 1,299.00 '), 129_900);
  for (const value of ['$1299', '12.999', '0', '', 'free', null, undefined, {}]) {
    assert.equal(priceCentsOf(value), null, JSON.stringify(value));
  }
});

test("a product's JSON-LD offer gives its price, currency, stock and sale end", () => {
  const html = ldJson({
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: 'Fixture vacuum',
    offers: {
      '@type': 'Offer',
      price: '549.00',
      priceCurrency: 'aud',
      availability: 'https://schema.org/InStock',
      priceValidUntil: '2027-01-04',
    },
  });
  assert.deepEqual(productOffers(html), [
    { priceCents: 54_900, currency: 'AUD', inStock: true, priceValidUntil: '2027-01-04', statedWasCents: null },
  ]);
});

test('offers are found in a @graph, inside an aggregate offer, and with the price in a specification', () => {
  const html = ldJson({
    '@graph': [
      { '@type': 'WebPage', name: 'Page' },
      {
        '@type': ['Product', 'IndividualProduct'],
        offers: {
          '@type': 'AggregateOffer',
          offers: [
            {
              '@type': 'Offer',
              availability: 'OutOfStock',
              priceSpecification: [
                { '@type': 'UnitPriceSpecification', price: 199, priceCurrency: 'AUD' },
                { '@type': 'UnitPriceSpecification', price: 249, priceCurrency: 'AUD', priceType: 'https://schema.org/StrikethroughPrice' },
              ],
            },
          ],
        },
      },
    ],
  });
  assert.deepEqual(productOffers(html), [
    { priceCents: 19_900, currency: 'AUD', inStock: false, priceValidUntil: null, statedWasCents: 24_900 },
  ]);
});

test('an aggregate offer that spans a range is no price, and one of a single price is', () => {
  const offer = (lowPrice: string, highPrice: string) =>
    ldJson({ '@type': 'Product', offers: { '@type': 'AggregateOffer', lowPrice, highPrice, priceCurrency: 'AUD' } });
  assert.deepEqual(productOffers(offer('99.00', '149.00')), []);
  assert.equal(productOffers(offer('99.00', '99')).at(0)?.priceCents, 9_900);
});

test('a stated was-price at or below the price is not kept, and stock that says nothing is unknown', () => {
  const html = ldJson({
    '@type': 'Product',
    offers: {
      price: 100,
      priceCurrency: 'AUD',
      availability: 'https://schema.org/SomethingElse',
      priceSpecification: { price: 90, priceCurrency: 'AUD', priceType: 'ListPrice' },
    },
  });
  assert.deepEqual(productOffers(html), [
    { priceCents: 10_000, currency: 'AUD', inStock: null, priceValidUntil: null, statedWasCents: null },
  ]);
});

test('JSON-LD that is not a product, cannot be parsed or has no currency states no offer', () => {
  assert.deepEqual(productOffers(ldJson({ '@type': 'Organization', offers: { price: 10, priceCurrency: 'AUD' } })), []);
  assert.deepEqual(productOffers('<script type="application/ld+json">{ not json</script>'), []);
  assert.deepEqual(productOffers(ldJson({ '@type': 'Product', offers: { price: 10 } })), []);
});

test('without JSON-LD, itemprop and product: meta tags give the offer', () => {
  const html = [
    '<meta property="product:price:amount" content="1,049.95">',
    '<meta property="product:price:currency" content="AUD">',
    '<meta itemprop="availability" content="http://schema.org/InStock">',
    '<meta itemprop="priceValidUntil" content="2027-02-01">',
  ].join('\n');
  assert.deepEqual(productOffers(html), [
    { priceCents: 104_995, currency: 'AUD', inStock: true, priceValidUntil: '2027-02-01', statedWasCents: null },
  ]);
  assert.deepEqual(productOffers('<meta itemprop="price" content="10">'), []);
});
