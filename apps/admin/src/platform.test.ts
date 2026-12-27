/**
 * The selected platform: which header every request carries, how a switch
 * empties what the previous platform's polls were holding, which tabs and
 * offers a platform shows, and how an event time is read and written in its
 * edition's zone.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  bettingLinksEnabled,
  createPlatformSelection,
  dealsEnabled,
  editionToday,
  fmtCalendarDay,
  fmtEventTime,
  isEventExpired,
  isoToZonedInput,
  MONETISATION_MODES,
  offersEnabled,
  PLATFORM_HEADER,
  PLATFORM_STORAGE_KEY,
  platformHeaders,
  resolveSelection,
  scoutQueriesHint,
  siteAdvertiseUrl,
  siteArticleUrl,
  siteDealUrl,
  visibleTabs,
  zonedInputToIso,
  type KeyValueStore,
  type PlatformInfo,
} from './platform.ts';

function store(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

function platform(overrides: Partial<PlatformInfo> = {}): PlatformInfo {
  return {
    id: 'sleekdrops',
    name: 'SleekDrops',
    monetisation: 'amazon',
    distribution_enabled: true,
    deals_enabled: true,
    site_url: 'https://sleekdrops.example',
    // The reply shape apps/agent/src/api/platform.db.test.ts pins on the agent side.
    links: {
      production: { url: 'https://sleekdrops.example', branch: 'main' },
      development: { url: null, branch: 'develop' },
    },
    categories: ['Tech', 'Home'],
    post_types: ['article', 'guide'],
    editions: [{ id: 'au', name: 'Australia', time_zone: 'Australia/Sydney', locale: 'en-AU', currency: 'AUD' }],
    ...overrides,
  };
}

const peakodds = platform({
  id: 'peakodds',
  name: 'PeakOdds',
  monetisation: 'betting',
  distribution_enabled: false,
  deals_enabled: false,
  editions: [
    { id: 'au', name: 'Australia', time_zone: 'Australia/Sydney', locale: 'en-AU', currency: 'AUD' },
    { id: 'global', name: 'Global', time_zone: 'UTC', locale: 'en-GB', currency: null },
  ],
});

test('every request names the selected platform in X-Platform', () => {
  assert.equal(PLATFORM_HEADER, 'X-Platform');
  for (const [path, method] of [
    ['/api/topics', 'GET'],
    ['/api/topics/manual', 'POST'],
    ['/api/platform/profile', 'PUT'],
    ['/api/published/some-slug', 'DELETE'],
    ['/api/articles?stage=write', 'GET'],
  ]) {
    assert.deepEqual(platformHeaders(path, method, 'peakodds'), { 'X-Platform': 'peakodds' }, `${method} ${path}`);
  }
});

test('the platform list itself is fetched without one', () => {
  assert.deepEqual(platformHeaders('/api/platforms', 'GET', 'peakodds'), {});
  assert.deepEqual(platformHeaders('/api/platforms', 'get', 'peakodds'), {});
  assert.deepEqual(platformHeaders('/api/platforms?fresh=1', 'GET', 'peakodds'), {});
  // Only that one route: the profile endpoints share the prefix and are scoped.
  assert.deepEqual(platformHeaders('/api/platform/profile', 'GET', 'peakodds'), { 'X-Platform': 'peakodds' });
});

test('with nothing selected yet no header is invented', () => {
  assert.deepEqual(platformHeaders('/api/topics', 'GET', null), {});
});

test('the selection starts from what was remembered', () => {
  assert.equal(createPlatformSelection(store({ [PLATFORM_STORAGE_KEY]: 'peakodds' })).get(), 'peakodds');
  assert.equal(createPlatformSelection(store()).get(), null);
  assert.equal(createPlatformSelection(store({ [PLATFORM_STORAGE_KEY]: '' })).get(), null);
});

test('switching persists the choice and tells every cached poll to drop its data', () => {
  const storage = store({ [PLATFORM_STORAGE_KEY]: 'sleekdrops' });
  const selection = createPlatformSelection(storage);
  // Two polls holding SleekDrops data, as two mounted tabs would.
  const caches = [{ data: ['sleekdrops topic'] as string[] | null }, { data: ['sleekdrops post'] as string[] | null }];
  const seen: string[] = [];
  const unsubscribe = caches.map((cache) =>
    selection.subscribe((id) => {
      cache.data = null;
      seen.push(id);
    }),
  );

  assert.equal(selection.select('peakodds'), true);
  assert.equal(selection.get(), 'peakodds');
  assert.equal(storage.data[PLATFORM_STORAGE_KEY], 'peakodds');
  assert.deepEqual(caches.map((c) => c.data), [null, null], 'no SleekDrops data survives the switch');
  assert.deepEqual(seen, ['peakodds', 'peakodds']);

  // A poll that has unmounted is not called again.
  unsubscribe[0]();
  caches[0].data = ['peakodds topic'];
  selection.select('sleekdrops');
  assert.deepEqual(caches[0].data, ['peakodds topic']);
  assert.equal(caches[1].data, null);
});

test('re-selecting the current platform changes nothing and clears nothing', () => {
  const selection = createPlatformSelection(store({ [PLATFORM_STORAGE_KEY]: 'sleekdrops' }));
  let cleared = 0;
  selection.subscribe(() => cleared++);
  assert.equal(selection.select('sleekdrops'), false);
  assert.equal(cleared, 0);
});

test('a second browser tab switching platforms does not move this one', () => {
  const shared = store({ [PLATFORM_STORAGE_KEY]: 'sleekdrops' });
  const thisTab = createPlatformSelection(shared);
  const otherTab = createPlatformSelection(shared);
  otherTab.select('peakodds');
  assert.equal(thisTab.get(), 'sleekdrops', 'requests from this tab keep naming the platform it shows');
  assert.equal(platformHeaders('/api/topics', 'GET', thisTab.get())[PLATFORM_HEADER], 'sleekdrops');
});

test('the panel opens on the remembered platform, else the first one listed', () => {
  const listed = [platform(), peakodds];
  assert.equal(resolveSelection(listed, 'peakodds')?.id, 'peakodds');
  assert.equal(resolveSelection(listed, null)?.id, 'sleekdrops');
  assert.equal(resolveSelection(listed, 'retired')?.id, 'sleekdrops', 'a platform no longer listed is not kept');
  assert.equal(resolveSelection([peakodds, platform()], null)?.id, 'peakodds', 'no platform is hardcoded first');
  assert.equal(resolveSelection([], 'sleekdrops'), null);
});

const TABS = ['Overview', 'Topics', 'Pipeline', 'Published', 'Channels', 'Sessions', 'Settings'] as const;

test('Channels is hidden while a platform does not distribute', () => {
  assert.deepEqual(visibleTabs(TABS, platform()), [...TABS]);
  assert.deepEqual(
    visibleTabs(TABS, peakodds),
    ['Overview', 'Topics', 'Pipeline', 'Published', 'Sessions', 'Settings'],
  );
  assert.ok(visibleTabs(TABS, platform({ distribution_enabled: false })).every((t) => t !== 'Channels'));
});

test('the monetisation modes are the ones the agent declares', () => {
  // The same literal list is pinned in apps/agent/src/platform/types.test.ts.
  assert.deepEqual(MONETISATION_MODES, ['amazon', 'betting', 'none']);
});

test('offers show only on an Amazon platform', () => {
  assert.equal(offersEnabled(platform({ monetisation: 'amazon' })), true);
  assert.equal(offersEnabled(platform({ monetisation: 'betting' })), false);
  assert.equal(offersEnabled(platform({ monetisation: 'none' })), false);
});

test('an event-bound piece is expired from kick-off on, and only an event-bound one', () => {
  const kickOff = Date.parse('2026-10-03T09:30:00Z');
  assert.equal(isEventExpired('2026-10-03T19:30:00+10:00', kickOff - 1), false);
  assert.equal(isEventExpired('2026-10-03T19:30:00+10:00', kickOff), true);
  assert.equal(isEventExpired('2026-10-03T19:30:00+10:00', kickOff + 60_000), true);
  assert.equal(isEventExpired(null, kickOff), false);
  assert.equal(isEventExpired(undefined, kickOff), false);
  assert.equal(isEventExpired('not a date', kickOff), false);
});

test('an event time is shown in the edition zone, with the zone named', () => {
  const sydney = fmtEventTime('2026-10-03T09:30:00Z', peakodds.editions[0]);
  assert.match(sydney, /7:30/);
  assert.match(sydney, /AEST|GMT\+10/);
  const global = fmtEventTime('2026-10-03T09:30:00Z', peakodds.editions[1]);
  assert.match(global, /09:30|9:30/);
  assert.match(global, /UTC/);
  assert.equal(fmtEventTime('garbage', null), 'garbage');
});

test('a kick-off typed in the edition zone is sent as ISO 8601 with that offset', () => {
  assert.equal(zonedInputToIso('2026-10-03T19:30', 'Australia/Sydney'), '2026-10-03T19:30:00+10:00');
  // After the October daylight-saving change Sydney is +11.
  assert.equal(zonedInputToIso('2026-10-10T19:30', 'Australia/Sydney'), '2026-10-10T19:30:00+11:00');
  assert.equal(zonedInputToIso('2026-10-03T09:30', 'UTC'), '2026-10-03T09:30:00+00:00');
  assert.equal(zonedInputToIso('2026-10-03T20:00', 'America/New_York'), '2026-10-03T20:00:00-04:00');
  assert.equal(
    Date.parse(zonedInputToIso('2026-10-03T19:30', 'Australia/Sydney')!),
    Date.parse('2026-10-03T09:30:00Z'),
  );
  assert.equal(zonedInputToIso('', 'UTC'), null);
  assert.equal(zonedInputToIso('2026-10-03', 'UTC'), null);
});

test('a stored kick-off reads back into the input in the same zone', () => {
  assert.equal(isoToZonedInput('2026-10-03T09:30:00Z', 'Australia/Sydney'), '2026-10-03T19:30');
  assert.equal(isoToZonedInput('2026-10-03T19:30:00+10:00', 'UTC'), '2026-10-03T09:30');
  assert.equal(isoToZonedInput(null, 'UTC'), '');
  for (const wall of ['2026-10-03T19:30', '2026-12-31T23:59', '2027-04-05T01:15']) {
    assert.equal(isoToZonedInput(zonedInputToIso(wall, 'Australia/Sydney'), 'Australia/Sydney'), wall);
  }
});

test("a published slug links to its own platform's site, exactly as the agent distributes it", () => {
  assert.equal(
    siteArticleUrl({ site_url: 'https://sleekdrops.example' }, 'quiet-commutes'),
    'https://sleekdrops.example/blog/quiet-commutes',
  );
  const sports = { id: 'peakodds', site_url: 'https://puntergang.com' };
  for (const edition of ['au', 'global']) {
    assert.equal(siteArticleUrl(sports, 'grand-final-preview', edition),
      `https://puntergang.com/${edition}/grand-final-preview`);
  }
  assert.equal(siteArticleUrl(sports, 'grand-final-preview', null), null);
});

test('a platform with no site URL shows its slugs without a link', () => {
  assert.equal(siteArticleUrl({ site_url: null }, 'grand-final-preview'), null);
});

test('Betting links shows only on a platform that earns through betting links', () => {
  const tabs = ['Overview', 'Published', 'Betting links', 'Channels', 'Settings'] as const;
  assert.equal(bettingLinksEnabled(platform({ monetisation: 'betting' })), true);
  assert.equal(bettingLinksEnabled(platform({ monetisation: 'amazon' })), false);
  assert.equal(bettingLinksEnabled(platform({ monetisation: 'none' })), false);
  assert.deepEqual(visibleTabs(tabs, platform({ monetisation: 'betting', distribution_enabled: false })), [
    'Overview',
    'Published',
    'Betting links',
    'Settings',
  ]);
  assert.deepEqual(visibleTabs(tabs, platform({ monetisation: 'amazon' })), [
    'Overview',
    'Published',
    'Channels',
    'Settings',
  ]);
  assert.deepEqual(visibleTabs(tabs, platform({ monetisation: 'none' })), ['Overview', 'Published', 'Channels', 'Settings']);
});

test('Deals shows only on a platform the agent offers deals on', () => {
  const tabs = ['Overview', 'Published', 'Deals', 'Settings'] as const;
  assert.equal(dealsEnabled(platform()), true);
  assert.equal(dealsEnabled(peakodds), false);
  assert.deepEqual(visibleTabs(tabs, platform()), ['Overview', 'Published', 'Deals', 'Settings']);
  assert.deepEqual(visibleTabs(tabs, peakodds), ['Overview', 'Published', 'Settings']);
});

test("a deal links to its page on the site's live address, and to nothing without one", () => {
  assert.equal(siteDealUrl(platform(), 'sony-wh-1000xm5-jb-hi-fi'), 'https://sleekdrops.example/deals/sony-wh-1000xm5-jb-hi-fi');
  assert.equal(siteDealUrl({ site_url: null }, 'sony-wh-1000xm5-jb-hi-fi'), null);
});

// [repo.mirrored-code]: the words and periods apps/agent/src/tools/webSearch.test.ts (periodNamedIn) pins, on the
// platforms apps/agent/src/agents/topicScout.db.test.ts pins.
test('the scout queries hint explains the period words only where the agent goes by them', () => {
  const order = "Searched for every edition, before that edition's own queries below.";
  const periods =
    'In both, a query that says "this week", "this weekend" or "right now" gets pages from the last week only, ' +
    'and one that says "this month" from the last month. Older pages are used only when that finds none or fails.';
  assert.equal(scoutQueriesHint(platform({ monetisation: 'amazon' })), `${order} ${periods}`);
  assert.equal(scoutQueriesHint(platform({ monetisation: 'none' })), `${order} ${periods}`);
  assert.equal(scoutQueriesHint(platform({ monetisation: 'betting' })), order);
});

// [repo.mirrored-code]: the same literals as apps/peakodds/src/lib/advertise.test.ts (advertiseHref).
test("the Advertise link opens the first edition's Advertise page on the live site", () => {
  const editions = (first: string) => [
    { id: first, name: first, time_zone: 'UTC', locale: 'en-GB', currency: null },
    { id: 'other', name: 'Other', time_zone: 'UTC', locale: 'en-GB', currency: null },
  ];
  const site = { id: 'peakodds', site_url: 'https://puntergang.example' };
  assert.equal(siteAdvertiseUrl({ ...site, editions: editions('au') }), 'https://puntergang.example/au/advertise');
  assert.match(siteAdvertiseUrl({ ...site, editions: editions('global') }) ?? '', /\/global\/advertise$/);
});

test('there is no Advertise link without a live address, a PunterGang site or an edition', () => {
  const editions = [{ id: 'au', name: 'Australia', time_zone: 'Australia/Sydney', locale: 'en-AU', currency: 'AUD' }];
  assert.equal(siteAdvertiseUrl({ id: 'peakodds', site_url: null, editions }), null);
  assert.equal(siteAdvertiseUrl({ id: 'sleekdrops', site_url: 'https://sleekdrops.example', editions }), null);
  assert.equal(siteAdvertiseUrl({ id: 'peakodds', site_url: 'https://puntergang.example', editions: [] }), null);
});

// [repo.mirrored-code]: the same literals as apps/agent/src/db/bettingLinks.test.ts (earliestEndsOn).
test("today is the edition's own calendar day", () => {
  // 20:00 UTC on 31 Dec is already 1 Jan in Sydney.
  const now = new Date('2026-12-31T20:00:00Z');
  assert.equal(editionToday({ time_zone: 'Australia/Sydney' }, now), '2027-01-01');
  assert.equal(editionToday({ time_zone: 'UTC' }, now), '2026-12-31');
});

test('a stored calendar day reads as the same day in every zone', () => {
  assert.equal(fmtCalendarDay('2027-01-31', { locale: 'en-AU' }), '31 Jan 2027');
  assert.equal(fmtCalendarDay('2027-01-01', { locale: 'en-GB' }), '1 Jan 2027');
  assert.equal(fmtCalendarDay('not a day', null), 'not a day');
});
