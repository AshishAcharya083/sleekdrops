// The live-deal rule over a row, pinned by the literal examples the site's copy
// (apps/sleekdrops/src/lib/deal-expiry.test.ts) asserts too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './noDatabase.js';
import { DEAL_STALE_AFTER_HOURS, isDealLive, type DealRow } from './deals.js';

const NOW = new Date('2026-12-27T06:00:00Z');

function deal(fields: Partial<Pick<DealRow, 'status' | 'expires_at' | 'price_checked_at'>> = {}) {
  return {
    status: 'live' as const,
    expires_at: new Date('2026-12-31T13:00:00Z'),
    price_checked_at: new Date('2026-12-27T01:00:00Z'),
    ...fields,
  };
}

test('a deal is stale 24 hours after its last price check', () => {
  assert.equal(DEAL_STALE_AFTER_HOURS, 24);
});

test('a live deal checked within 24 hours and not yet expired is live', () => {
  assert.equal(isDealLive(deal(), NOW), true);
  assert.equal(isDealLive(deal({ price_checked_at: new Date('2026-12-26T06:00:01Z') }), NOW), true);
});

test('a deal checked 24 hours ago or more is not live', () => {
  assert.equal(isDealLive(deal({ price_checked_at: new Date('2026-12-26T06:00:00Z') }), NOW), false);
  assert.equal(isDealLive(deal({ price_checked_at: new Date('2026-12-20T06:00:00Z') }), NOW), false);
});

test('a deal is not live from the moment it expires', () => {
  assert.equal(isDealLive(deal({ expires_at: new Date('2026-12-27T06:00:00Z') }), NOW), false);
  assert.equal(isDealLive(deal({ expires_at: new Date('2026-12-27T06:00:01Z') }), NOW), true);
});

test('a deal with no end date never expires, but still goes stale', () => {
  assert.equal(isDealLive(deal({ expires_at: null }), NOW), true);
  assert.equal(isDealLive(deal({ expires_at: null, price_checked_at: new Date('2026-12-26T06:00:00Z') }), NOW), false);
});

test('a deal taken down or ended is not live however fresh its check', () => {
  assert.equal(isDealLive(deal({ status: 'taken_down' }), NOW), false);
  assert.equal(isDealLive(deal({ status: 'ended' }), NOW), false);
});
