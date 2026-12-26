import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BETTING_COUNTRIES, bettingCountry, type BettingCountry } from '../data/betting-apps.ts';
import {
  BETTING_APPS_HREF,
  assertNoBettingAppsSlugClash,
  bettingAppsCurrent,
  bettingAppsIndexPage,
  bettingAppsPageHref,
  bettingAppsPages,
  bettingAppsAlternates,
  bettingAppsStructuredData,
  countryHeading,
  countryInSentence,
  countryLede,
  countryPickerLinks,
  emptyListLine,
  homeEditionCountries,
  lastCheckedSpan,
  legalityAnswer,
  rankNote,
  rankingBasisLine,
  regulatorAnswer,
  regulatorInSentence,
} from './betting-app-pages.ts';

const SITE = new URL('https://puntergang.example');

test('the All page and Australia live at each edition\'s best-betting-apps address, every other country under the Global one', () => {
  const hrefs = bettingAppsPages().map(bettingAppsPageHref);
  assert.equal(hrefs.length, 21);
  assert.equal(new Set(hrefs).size, 21, 'two pages share an address');
  assert.equal(hrefs[0], '/global/best-betting-apps');
  assert.equal(bettingAppsPageHref({ kind: 'country', country: bettingCountry('australia') }), '/au/best-betting-apps');
  assert.equal(bettingAppsPageHref({ kind: 'country', country: bettingCountry('canada') }), '/global/best-betting-apps/canada');
  assert.deepEqual(
    homeEditionCountries().map((country) => country.slug),
    BETTING_COUNTRIES.filter((country) => country.slug !== 'australia').map((country) => country.slug),
  );
});

test("an edition's best-betting-apps page is All in Global, its own country elsewhere, and none for an edition with no country", () => {
  assert.deepEqual(bettingAppsIndexPage('global'), { kind: 'all' });
  assert.deepEqual(bettingAppsIndexPage('au'), { kind: 'country', country: bettingCountry('australia') });
  assert.equal(bettingAppsIndexPage('au', [bettingCountry('canada')]), null);
});

test('an edition with two countries fails the build rather than give both one address', () => {
  const second: BettingCountry = { ...bettingCountry('new-zealand'), edition: 'au' };
  assert.throws(
    () => bettingAppsIndexPage('au', [bettingCountry('australia'), second]),
    /The au edition has 2 betting countries \(australia, new-zealand\)/,
  );
});

test('the picker links All then every country, and marks only the page it is on', () => {
  for (const href of bettingAppsPages().map(bettingAppsPageHref)) {
    const links = countryPickerLinks(href);
    assert.equal(links.length, 21);
    assert.deepEqual(links[0], { label: 'All', href: BETTING_APPS_HREF, current: href === BETTING_APPS_HREF });
    assert.deepEqual(
      links.filter((link) => link.current).map((link) => link.href),
      [href],
    );
  }
  assert.deepEqual(countryPickerLinks('/au/best-betting-apps')[1], { label: 'Australia', href: '/au/best-betting-apps', current: true });
  assert.equal(countryPickerLinks('/global/afl').filter((link) => link.current).length, 0);
});

test("the Sections link is the current page on All, current within on a country's page, and unmarked elsewhere", () => {
  assert.equal(bettingAppsCurrent('/global/best-betting-apps'), 'page');
  assert.equal(bettingAppsCurrent('/global/best-betting-apps/spain'), 'true');
  assert.equal(bettingAppsCurrent('/au/best-betting-apps'), 'true');
  assert.equal(bettingAppsCurrent('/global/best-betting-apps/italy'), undefined);
  assert.equal(bettingAppsCurrent('/global'), undefined);
  assert.equal(bettingAppsCurrent('/global/afl/round-5'), undefined);
});

test("the build fails when a post or a sport would take the best-betting-apps address, and only then", () => {
  const sports = [{ slug: 'afl', name: 'AFL' }];
  assert.doesNotThrow(() => assertNoBettingAppsSlugClash('global', [{ slug: 'best-betting-apps-in-ireland' }], sports));
  assert.throws(
    () => assertNoBettingAppsSlugClash('global', [{ slug: 'best-betting-apps' }], sports),
    /post 'best-betting-apps' would both be \/global\/best-betting-apps\. Rename the post's slug\./,
  );
  assert.throws(
    () => assertNoBettingAppsSlugClash('au', [], [...sports, { slug: 'best-betting-apps', name: 'Best Betting Apps' }]),
    /sport 'Best Betting Apps' would both be under \/au\/best-betting-apps/,
  );
});

test("a country's lede, rank note and empty-list line follow its market", () => {
  const uk = bettingCountry('united-kingdom');
  assert.equal(countryLede(uk), `${uk.apps.length} betting apps licensed by the Gambling Commission, ranked.`);
  assert.equal(rankNote(uk), `Ranked 1 to ${uk.apps.length}`);
  assert.equal(emptyListLine(uk), null);

  const nz = bettingCountry('new-zealand');
  assert.equal(countryLede(nz), 'TAB NZ is the only betting operator licensed in New Zealand.');
  assert.equal(rankNote(nz), 'The one licensed operator');

  const brazil = bettingCountry('brazil');
  assert.equal(countryLede(brazil), 'Betting apps are banned in Brazil for now, so none is listed.');
  assert.equal(rankNote(brazil), null);
  assert.equal(emptyListLine(brazil), 'Betting apps are banned for now.');
  assert.match(legalityAnswer(brazil), /^Not for now\. Provisional Measure/);

  const kenya = bettingCountry('kenya');
  assert.equal(countryLede(kenya), 'Every betting licence in Kenya is being reissued, so none is listed for now.');
  assert.equal(emptyListLine(kenya), 'Every licence is being reissued.');
});

test('the ranking basis is stated on the All page and every ranked list, never for one operator or none', () => {
  const basis = rankingBasisLine();
  assert.match(basis ?? '', /range of sports and markets, app quality and safer-gambling tools\. Bonuses and offers count for nothing\.$/);
  assert.equal(rankingBasisLine(bettingCountry('united-kingdom')), basis);
  assert.equal(rankingBasisLine(bettingCountry('new-zealand')), null);
  assert.equal(rankingBasisLine(bettingCountry('brazil')), null);
});

test("the regulator answer names a short name only when it differs from the regulator's name", () => {
  assert.match(regulatorAnswer(bettingCountry('ireland')), /^Gambling Regulatory Authority of Ireland \(GRAI\)\. /);
  assert.match(regulatorAnswer(bettingCountry('colombia')), /^Coljuegos\. It keeps/);
});

test('the last-checked span runs from the oldest to the newest day, and an empty list has none', () => {
  assert.deepEqual(lastCheckedSpan([{ lastChecked: '2026-12-21' }, { lastChecked: '2026-11-03' }, { lastChecked: '2026-12-01' }]), {
    first: '2026-11-03',
    last: '2026-12-21',
  });
  assert.throws(() => lastCheckedSpan([]), /No betting countries/);
});

test("a country page's structured data ranks its apps by name alone under a breadcrumb trail, with no rating or review", () => {
  const ireland = bettingCountry('ireland');
  const data = bettingAppsStructuredData({ kind: 'country', country: ireland }, SITE);
  const [list, crumbs] = data['@graph'] as Record<string, unknown>[];
  assert.equal(list['@type'], 'ItemList');
  assert.equal(list.url, 'https://puntergang.example/global/best-betting-apps/ireland');
  assert.equal(list.numberOfItems, ireland.apps.length);
  assert.deepEqual(
    list.itemListElement,
    ireland.apps.map((app) => ({ '@type': 'ListItem', position: app.rank, name: app.name })),
  );
  assert.deepEqual(crumbs, {
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'PunterGang Global', item: 'https://puntergang.example/global' },
      { '@type': 'ListItem', position: 2, name: 'Best betting apps', item: 'https://puntergang.example/global/best-betting-apps' },
      { '@type': 'ListItem', position: 3, name: 'Ireland', item: 'https://puntergang.example/global/best-betting-apps/ireland' },
    ],
  });
  for (const page of bettingAppsPages()) {
    assert.doesNotMatch(JSON.stringify(bettingAppsStructuredData(page, SITE)), /rating|review/i);
  }
});

test("the All page's structured data lists every country's page, Australia's in the AU edition", () => {
  const [list, crumbs] = bettingAppsStructuredData({ kind: 'all' }, SITE)['@graph'] as Record<string, unknown>[];
  const items = list.itemListElement as { name: string; url: string }[];
  assert.equal(items.length, BETTING_COUNTRIES.length);
  assert.deepEqual(items[0], { '@type': 'ListItem', position: 1, name: 'Australia', url: 'https://puntergang.example/au/best-betting-apps' });
  assert.equal((crumbs.itemListElement as unknown[]).length, 2);
});

test("Australia's structured data starts its trail at the AU edition home", () => {
  const [, crumbs] = bettingAppsStructuredData({ kind: 'country', country: bettingCountry('australia') }, SITE)['@graph'] as Record<
    string,
    unknown
  >[];
  assert.deepEqual((crumbs.itemListElement as { name: string }[]).map((crumb) => crumb.name), [
    'PunterGang Australia',
    'Best betting apps',
    'Australia',
  ]);
});

test("a country that takes 'the' reads with it in its heading and sentences, and every other country without", () => {
  assert.equal(countryHeading(bettingCountry('united-kingdom')), 'Best betting apps in the United Kingdom');
  assert.equal(countryHeading(bettingCountry('netherlands')), 'Best betting apps in the Netherlands');
  assert.equal(countryInSentence(bettingCountry('united-states')), 'the United States');
  assert.equal(countryHeading(bettingCountry('canada')), 'Best betting apps in Canada');
  assert.equal(
    legalityAnswer(bettingCountry('united-states')),
    'Yes, with an app licensed by the New Jersey Division of Gaming Enforcement. Sports betting is legal state by state, and each app may only take bets from people inside a state that has licensed it.',
  );
});

test("a regulator named as a proper noun reads without 'the', every other regulator with it", () => {
  const sweden = bettingCountry('sweden');
  assert.equal(countryLede(sweden), `${sweden.apps.length} betting apps licensed by Spelinspektionen, ranked.`);
  assert.match(legalityAnswer(bettingCountry('colombia')), /^Yes, with an app licensed by Coljuegos\. /);
  assert.equal(regulatorInSentence(bettingCountry('netherlands')), 'Kansspelautoriteit');
  assert.equal(regulatorInSentence(bettingCountry('denmark')), 'Spillemyndigheden');
  assert.equal(regulatorInSentence(bettingCountry('united-kingdom')), 'the Gambling Commission');
});

test("each edition's own best-betting-apps page names the other's for hreflang, and a page under the All page names none", () => {
  const editionsOwn = [
    { hreflang: 'en-AU', href: '/au/best-betting-apps' },
    { hreflang: 'en-GB', href: '/global/best-betting-apps' },
    { hreflang: 'x-default', href: '/global/best-betting-apps' },
  ];
  assert.deepEqual(bettingAppsAlternates({ kind: 'all' }), editionsOwn);
  assert.deepEqual(bettingAppsAlternates({ kind: 'country', country: bettingCountry('australia') }), editionsOwn);
  assert.deepEqual(bettingAppsAlternates({ kind: 'country', country: bettingCountry('canada') }), []);
  const withoutAustralia = BETTING_COUNTRIES.filter((country) => country.slug !== 'australia');
  assert.deepEqual(bettingAppsAlternates({ kind: 'all' }, withoutAustralia), [], 'no other edition has a page of its own');
});
