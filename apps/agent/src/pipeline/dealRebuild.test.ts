import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOUR_MS, MINUTE_MS } from '../lib/timeUnits.js';
import {
  CHECK_REFRESH_HOURS,
  DEAL_REBUILD_COALESCE_MINUTES,
  type DealRebuildCoverage,
  dealFingerprint,
  type FingerprintedDeal,
  rebuildDecision,
} from './dealRebuild.js';

const NOW = new Date('2026-12-27T06:00:00Z');

function deal(id: string, fields: Partial<FingerprintedDeal> = {}): FingerprintedDeal {
  return {
    id,
    price_now_cents: 19_900,
    was_price_cents: 24_900,
    expires_at: new Date('2027-01-03T00:00:00Z'),
    price_checked_at: new Date('2026-12-27T05:00:00Z'),
    ...fields,
  };
}

/** What a rebuild of `deals`, dispatched `minutesAgo` before NOW, covered. */
function coverageOf(deals: FingerprintedDeal[], minutesAgo = 60): DealRebuildCoverage {
  return {
    fingerprint: dealFingerprint(deals),
    checked_at: Object.fromEntries(deals.map((d) => [d.id, d.price_checked_at.toISOString()])),
    dispatched_at: new Date(NOW.getTime() - minutesAgo * MINUTE_MS).toISOString(),
  };
}

const NEVER_REBUILT: DealRebuildCoverage = { fingerprint: dealFingerprint([]), checked_at: {}, dispatched_at: null };

test('a fingerprint ignores the order of the deals and their check times', () => {
  const a = deal('a');
  const b = deal('b', { was_price_cents: null, expires_at: null });

  assert.equal(
    dealFingerprint([a, b]),
    dealFingerprint([b, { ...a, price_checked_at: new Date('2026-12-27T05:59:00Z') }]),
  );
});

test("a fingerprint changes with a deal's price, backed was-price, expiry or the set of deals", () => {
  const shown = dealFingerprint([deal('a'), deal('b')]);

  for (const changed of [
    [deal('a', { price_now_cents: 18_900 }), deal('b')],
    [deal('a', { was_price_cents: null }), deal('b')],
    [deal('a', { expires_at: new Date('2027-01-02T00:00:00Z') }), deal('b')],
    [deal('a', { expires_at: null }), deal('b')],
    [deal('a')],
    [deal('a'), deal('b'), deal('c')],
  ]) {
    assert.notEqual(dealFingerprint(changed), shown);
  }
});

test('a site never rebuilt for deals needs no rebuild until it has one, then rebuilds for the added deal', () => {
  assert.deepEqual(rebuildDecision(NEVER_REBUILT, [], NOW), { kind: 'current' });
  assert.deepEqual(rebuildDecision(NEVER_REBUILT, [deal('a')], NOW), { kind: 'due', reason: 'added' });
});

test('the build is current while its deals, prices and check times are what the last rebuild covered', () => {
  const deals = [deal('a'), deal('b')];

  assert.deepEqual(rebuildDecision(coverageOf(deals), deals, NOW), { kind: 'current' });
});

test('a rebuild is due for an added, removed or repriced deal, added named before removed and removed before repriced', () => {
  const coverage = coverageOf([deal('a'), deal('b')]);

  assert.deepEqual(rebuildDecision(coverage, [deal('a'), deal('b'), deal('c')], NOW), { kind: 'due', reason: 'added' });
  assert.deepEqual(rebuildDecision(coverage, [deal('a'), deal('c')], NOW), { kind: 'due', reason: 'added' });
  assert.deepEqual(rebuildDecision(coverage, [deal('a')], NOW), { kind: 'due', reason: 'removed' });
  assert.deepEqual(rebuildDecision(coverage, [], NOW), { kind: 'due', reason: 'removed' });
  assert.deepEqual(rebuildDecision(coverage, [deal('a', { price_now_cents: 17_900 }), deal('b')], NOW), {
    kind: 'due',
    reason: 'repriced',
  });
  assert.deepEqual(rebuildDecision(coverage, [deal('a'), deal('b', { expires_at: null })], NOW), {
    kind: 'due',
    reason: 'repriced',
  });
});

test('a re-check is rebuilt for only once it is more than 12 hours newer than the check time the build shows', () => {
  const shown = deal('a');
  const coverage = coverageOf([shown, deal('b')]);
  const checkedAfter = (ms: number) =>
    deal('a', { price_checked_at: new Date(shown.price_checked_at.getTime() + ms) });

  assert.deepEqual(rebuildDecision(coverage, [checkedAfter(CHECK_REFRESH_HOURS * HOUR_MS), deal('b')], NOW), {
    kind: 'current',
  });
  assert.deepEqual(rebuildDecision(coverage, [checkedAfter(CHECK_REFRESH_HOURS * HOUR_MS + 1), deal('b')], NOW), {
    kind: 'due',
    reason: 'check_refresh',
  });
});

test('a due rebuild is held until the last one is 30 minutes old', () => {
  const deals = [deal('a'), deal('b')];

  assert.deepEqual(rebuildDecision(coverageOf([deal('a')], DEAL_REBUILD_COALESCE_MINUTES - 1), deals, NOW), {
    kind: 'held',
    reason: 'added',
  });
  assert.deepEqual(rebuildDecision(coverageOf([deal('a')], DEAL_REBUILD_COALESCE_MINUTES), deals, NOW), {
    kind: 'due',
    reason: 'added',
  });
});
