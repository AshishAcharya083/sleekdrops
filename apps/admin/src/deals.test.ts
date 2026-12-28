import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  canTakeDown,
  dailyTargetError,
  dealPrice,
  DEAL_STATUSES,
  DEAL_TAKE_DOWN_REASONS,
  DEALS_LIST_LIMIT,
  dealsSettingsBody,
  dealsSettingsForm,
  dealStatusBadge,
  isDealsSettingsDirty,
  lastCheckedText,
  liveDealPageUrl,
  MAX_DEALS_DAILY_TARGET,
  MIN_DEALS_DAILY_TARGET,
  takeDownNotice,
  takeDownReasonText,
  wasPriceProof,
} from './deals.ts';

const SYDNEY = { time_zone: 'Australia/Sydney', locale: 'en-AU' };

test('the deal statuses are the ones the agent stores', () => {
  // The same literal list is pinned in apps/agent/src/api/deals.db.test.ts.
  assert.deepEqual(DEAL_STATUSES, ['live', 'taken_down', 'ended']);
});

test('the tab asks for as many deals as the agent lists at once', () => {
  // The agent's side is pinned by apps/agent/src/api/deals.db.test.ts.
  assert.equal(DEALS_LIST_LIMIT, 200);
});

const NOW = new Date('2026-12-27T09:00:00.000Z');
const OPEN_ENDED = { expires_at: null };

test('a live deal the site shows reads as live, and one it hides unchecked reads as hidden as stale', () => {
  assert.equal(dealStatusBadge({ status: 'live', is_live: true, ...OPEN_ENDED }, NOW).label, 'Live');
  assert.equal(dealStatusBadge({ status: 'live', is_live: true, ...OPEN_ENDED }, NOW).tone, 'green');
  assert.equal(dealStatusBadge({ status: 'live', is_live: false, ...OPEN_ENDED }, NOW).label, 'Hidden as stale');
  assert.equal(dealStatusBadge({ status: 'live', is_live: false, ...OPEN_ENDED }, NOW).tone, 'amber');
  assert.equal(
    dealStatusBadge({ status: 'live', is_live: false, expires_at: '2026-12-28T00:00:00.000Z' }, NOW).label,
    'Hidden as stale',
  );
});

test('a live deal the site hides because its end has passed reads as past its end', () => {
  const ended = { status: 'live', is_live: false, expires_at: '2026-12-27T08:59:59.000Z' } as const;
  assert.equal(dealStatusBadge(ended, NOW).label, 'Past its end');
  assert.equal(dealStatusBadge(ended, NOW).tone, 'amber');
});

test('an ended or taken-down deal reads as such whatever its liveness says', () => {
  assert.equal(dealStatusBadge({ status: 'ended', is_live: false, ...OPEN_ENDED }, NOW).label, 'Ended');
  assert.equal(dealStatusBadge({ status: 'taken_down', is_live: false, ...OPEN_ENDED }, NOW).label, 'Taken down');
  assert.equal(dealStatusBadge({ status: 'taken_down', is_live: false, ...OPEN_ENDED }, NOW).tone, 'red');
});

test('only a deal the site shows links to its live page; any other shows its slug as text', () => {
  const site = { site_url: 'https://sleekdrops.example' };
  const slug = 'sony-wh-1000xm5-jb-hi-fi';
  assert.equal(liveDealPageUrl(site, { slug, is_live: true }), `https://sleekdrops.example/deals/${slug}`);
  assert.equal(liveDealPageUrl(site, { slug, is_live: false }), null);
  assert.equal(liveDealPageUrl({ site_url: null }, { slug, is_live: true }), null);
});

test('the take-down reasons are the ones the agent stores', () => {
  // The same literal list is pinned in apps/agent/src/api/deals.db.test.ts.
  assert.deepEqual(DEAL_TAKE_DOWN_REASONS, [
    'operator',
    'price_rose',
    'out_of_stock',
    'sale_ended',
    'page_gone',
    'page_refused',
    'retailer_not_allowed',
    'category_not_allowed',
  ]);
});

test('a taken-down deal says who took it down and why, and no other deal names a reason', () => {
  assert.equal(takeDownReasonText({ status: 'taken_down', taken_down_reason: 'operator' }), 'By an operator');
  assert.equal(
    takeDownReasonText({ status: 'taken_down', taken_down_reason: 'price_rose' }),
    'Automatically: the price rose',
  );
  assert.equal(
    takeDownReasonText({ status: 'taken_down', taken_down_reason: 'price_changed' }),
    'Reason: price_changed',
  );
  assert.equal(takeDownReasonText({ status: 'taken_down', taken_down_reason: null }), null);
  assert.equal(takeDownReasonText({ status: 'ended', taken_down_reason: 'operator' }), null);
});

test('only a live deal, shown or hidden, can be taken down', () => {
  assert.equal(canTakeDown({ status: 'live' }), true);
  assert.equal(canTakeDown({ status: 'ended' }), false);
  assert.equal(canTakeDown({ status: 'taken_down' }), false);
});

test('a price in cents reads as the site prints it', () => {
  assert.equal(dealPrice(19900), 'A$199');
  assert.equal(dealPrice(1250), 'A$12.50');
  assert.equal(dealPrice(129900), 'A$1,299');
});

test("a backed was-price names the days it held in the edition's zone", () => {
  const deal = {
    was_price_cents: 24900,
    // 14:00 UTC is already the next day in Sydney.
    was_price_from: '2026-11-26T14:00:00.000Z',
    was_price_to: '2026-12-24T01:00:00.000Z',
  };
  assert.equal(wasPriceProof(deal, SYDNEY), 'Was A$249, 27 Nov 2026 to 24 Dec 2026');
});

test('a was-price with one day or none known says only what is known', () => {
  const base = { was_price_cents: 24900, was_price_from: null, was_price_to: null };
  assert.equal(wasPriceProof(base, SYDNEY), 'Was A$249');
  assert.equal(wasPriceProof({ ...base, was_price_from: '2026-11-27T01:00:00.000Z' }, SYDNEY), 'Was A$249, from 27 Nov 2026');
  assert.equal(wasPriceProof({ ...base, was_price_to: '2026-12-24T01:00:00.000Z' }, null), 'Was A$249, until 24 Dec 2026');
});

test('a deal with no backed was-price says none is shown', () => {
  assert.equal(
    wasPriceProof({ was_price_cents: null, was_price_from: null, was_price_to: null }, SYDNEY),
    'No was-price shown',
  );
});

test('the last check is a time with its zone named', () => {
  assert.match(lastCheckedText({ price_checked_at: '2026-12-27T01:30:00.000Z' }, SYDNEY), /27 Dec 2026.*12:30.*AEDT/);
});

test('a take-down the rebuild picked up reads as done', () => {
  const notice = takeDownNotice({
    deal: { title: 'Sony WH-1000XM5' } as never,
    rebuild: { dispatched: true, dispatch_error: null },
  });
  assert.deepEqual(notice, { tone: 'ok', text: 'Taken down Sony WH-1000XM5 - site rebuild requested.' });
});

test('a take-down whose rebuild failed warns that the site has not rebuilt, and why', () => {
  const notice = takeDownNotice({
    deal: { title: 'Sony WH-1000XM5' } as never,
    rebuild: { dispatched: false, dispatch_error: 'GITHUB_TOKEN is not set' },
  });
  assert.equal(notice.tone, 'warn');
  assert.equal(
    notice.text,
    'Taken down Sony WH-1000XM5, but the site has not rebuilt, so it still shows the deal: GITHUB_TOKEN is not set.',
  );
});

test('the daily target takes whole numbers from 0 to 20, the limits the agent accepts', () => {
  // The agent's side is pinned by apps/agent/src/api/deals.db.test.ts.
  assert.equal(MIN_DEALS_DAILY_TARGET, 0);
  assert.equal(MAX_DEALS_DAILY_TARGET, 20);
  for (const ok of ['0', '5', '20']) assert.equal(dailyTargetError(ok), undefined, ok);
  for (const bad of ['', ' ', '21', '-1', '2.5', 'five']) {
    assert.equal(dailyTargetError(bad), 'Enter a whole number from 0 to 20', JSON.stringify(bad));
  }
});

test('the settings form round-trips what the agent saved and notices an edit', () => {
  const saved = { enabled: true, daily_target: 5 };
  const form = dealsSettingsForm(saved);
  assert.deepEqual(form, { enabled: true, daily_target: '5' });
  assert.equal(isDealsSettingsDirty(form, saved), false);
  assert.equal(isDealsSettingsDirty({ ...form, enabled: false }, saved), true);
  assert.equal(isDealsSettingsDirty({ ...form, daily_target: '8' }, saved), true);
  assert.deepEqual(dealsSettingsBody({ enabled: false, daily_target: '8' }), { enabled: false, daily_target: 8 });
});
