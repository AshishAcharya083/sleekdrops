import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOfferPlacement, OFFER_PLACEMENTS } from './offer-placements.ts';

test('the offer spaces match the agent copy, in its order', () => {
  // The same literals as apps/agent/src/db/bettingLinks.test.ts.
  assert.deepEqual([...OFFER_PLACEMENTS], ['home', 'preview_rail', 'guide_end']);
});

test('every offer space passes the placement guard', () => {
  for (const placement of OFFER_PLACEMENTS) assert.equal(isOfferPlacement(placement), true);
});

test('the placement guard refuses unknown, differently cased, empty and non-string values', () => {
  for (const value of ['sidebar', 'Home', 'preview-rail', '', ' home', null, undefined, 1, ['home']]) {
    assert.equal(isOfferPlacement(value), false, `${JSON.stringify(value)} is not a placement`);
  }
});
