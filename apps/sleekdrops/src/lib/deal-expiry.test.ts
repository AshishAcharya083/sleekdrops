// The live-deal rule, pinned by the literal examples the agent's copy
// (apps/agent/src/db/deals.test.ts) asserts too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEAL_STALE_AFTER_HOURS, dealStaleAfter, hasDealEnded, isDealLive } from './deal-expiry.ts';

const NOW = new Date('2026-12-27T06:00:00Z');

function deal(fields: Partial<{ status: string; expiresAt: Date | null; priceCheckedAt: Date }> = {}) {
  return {
    status: 'live',
    expiresAt: new Date('2026-12-31T13:00:00Z'),
    priceCheckedAt: new Date('2026-12-27T01:00:00Z'),
    ...fields,
  };
}

test('a deal is stale 24 hours after its last price check', () => {
  assert.equal(DEAL_STALE_AFTER_HOURS, 24);
  assert.equal(dealStaleAfter(new Date('2026-12-26T06:00:00Z')).toISOString(), '2026-12-27T06:00:00.000Z');
});

test('a live deal checked within 24 hours and not yet expired is live', () => {
  assert.equal(isDealLive(deal(), NOW), true);
  assert.equal(isDealLive(deal({ priceCheckedAt: new Date('2026-12-26T06:00:01Z') }), NOW), true);
});

test('a deal checked 24 hours ago or more is not live', () => {
  assert.equal(isDealLive(deal({ priceCheckedAt: new Date('2026-12-26T06:00:00Z') }), NOW), false);
  assert.equal(isDealLive(deal({ priceCheckedAt: new Date('2026-12-20T06:00:00Z') }), NOW), false);
});

test('a deal is not live from the moment it expires', () => {
  assert.equal(isDealLive(deal({ expiresAt: new Date('2026-12-27T06:00:00Z') }), NOW), false);
  assert.equal(isDealLive(deal({ expiresAt: new Date('2026-12-27T06:00:01Z') }), NOW), true);
});

test('a deal with no end date never expires, but still goes stale', () => {
  assert.equal(isDealLive(deal({ expiresAt: null }), NOW), true);
  assert.equal(isDealLive(deal({ expiresAt: null, priceCheckedAt: new Date('2026-12-26T06:00:00Z') }), NOW), false);
});

test('a deal taken down or ended is not live however fresh its check', () => {
  assert.equal(isDealLive(deal({ status: 'taken_down' }), NOW), false);
  assert.equal(isDealLive(deal({ status: 'ended' }), NOW), false);
});

test('a built deal has ended once either its expiry or its stale-after time has passed', () => {
  const ends = { expiresAt: new Date('2026-12-28T00:00:00Z'), staleAfter: new Date('2026-12-27T12:00:00Z') };
  assert.equal(hasDealEnded(ends, new Date('2026-12-27T11:59:59Z')), false);
  assert.equal(hasDealEnded(ends, new Date('2026-12-27T12:00:00Z')), true);
  assert.equal(hasDealEnded({ ...ends, expiresAt: new Date('2026-12-27T08:00:00Z') }, new Date('2026-12-27T08:00:00Z')), true);
});

test('a deal whose end cannot be read is treated as ended', () => {
  assert.equal(hasDealEnded({ expiresAt: new Date('soon'), staleAfter: new Date('2026-12-28T00:00:00Z') }, NOW), true);
  assert.equal(hasDealEnded({ expiresAt: new Date('2026-12-28T00:00:00Z'), staleAfter: new Date('') }, NOW), true);
});
