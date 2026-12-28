// Test support: a stand-in for the retailer page reader (tools/retailerPages.ts),
// answering each product page as the test says and recording every page it
// was asked for, with factories for the offers and pages a read returns.
import type { ProductOffer } from './productOffer.js';
import type { RetailerPageRead, RetailerPageReader } from './retailerPages.js';
import type { OfferPage } from './webpage.js';

/** An offer of 499.00 in AUD, in stock, with no sale end or stated was-price, with `fields` over it. */
export function fakeOffer(fields: Partial<ProductOffer> = {}): ProductOffer {
  return {
    priceCents: 49_900,
    currency: 'AUD',
    inStock: true,
    priceValidUntil: null,
    statedWasCents: null,
    ...fields,
  };
}

/** A read of `url`, now, showing one fakeOffer(), with `fields` over it. */
export function fakeRead(url: string, fields: Partial<Omit<OfferPage, 'url'>> = {}): RetailerPageRead {
  return {
    kind: 'read',
    page: { url, title: 'Fixture', text: 'Fixture product page.', readAt: new Date().toISOString(), offers: [fakeOffer()], ...fields },
  };
}

export interface FakeRetailerPages extends RetailerPageReader {
  /** Every page asked for, in order. */
  readonly reads: string[];
}

/** A reader answering each page as `answer` says: by default a fakeRead of it. */
export function fakeRetailerPages(answer: (url: string) => RetailerPageRead = (url) => fakeRead(url)): FakeRetailerPages {
  const reads: string[] = [];
  return {
    reads,
    async read(_retailer, url) {
      reads.push(url);
      return answer(url);
    },
  };
}
