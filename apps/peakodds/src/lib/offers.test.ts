import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ADVERTISING_COLUMNS,
  advertisingContact,
  isOfferPlacement,
  isOpenSpacesMode,
  NO_ADVERTISING,
  OFFER_PLACEMENT_CAPACITY,
  OFFER_PLACEMENTS,
  OPEN_SPACES_MODES,
  offersFor,
  offerSpaceShows,
  selectOffers,
  type Advertising,
  type OfferLinkRow,
  type OfferQuery,
} from './offers.ts';

const HOUSE: Advertising = { contact_email: 'ads@puntergang.example', open_spaces: 'house' };
// Before every expiry below.
const BUILT = new Date('2027-02-01T00:00:00Z');

function link(slug: string, partner_name: string, overrides: Partial<OfferLinkRow> = {}): OfferLinkRow {
  return {
    slug,
    default_url: `https://partner.example/${slug}`,
    expires_at: null,
    partner_name,
    edition_id: 'au',
    offer_title: `${partner_name} bonus bets`,
    promo_code: null,
    terms: '18+. New customers only. T&Cs apply.',
    placements: ['home'],
    ...overrides,
  };
}

const query = (links: OfferLinkRow[], overrides: Partial<OfferQuery> = {}): OfferQuery => ({
  links,
  advertising: HOUSE,
  editionId: 'au',
  placement: 'home',
  now: BUILT,
  ...overrides,
});

const slugsOf = (q: OfferQuery) => selectOffers(q).offers.map((offer) => offer.slug);

test('the offer spaces and their capacities match the agent copy', () => {
  // The same literals as apps/agent/src/db/bettingLinks.test.ts.
  assert.deepEqual([...OFFER_PLACEMENTS], ['home', 'preview_rail', 'guide_end']);
  assert.deepEqual(OFFER_PLACEMENT_CAPACITY, { home: 3, preview_rail: 1, guide_end: 2 });
  assert.equal(isOfferPlacement('guide_end'), true);
  assert.equal(isOfferPlacement('sidebar'), false);
});

test('the open-space modes, the default settings and the columns match the agent copy', () => {
  // The same literals as apps/agent/src/db/advertising.test.ts.
  assert.deepEqual([...OPEN_SPACES_MODES], ['house', 'hide']);
  assert.deepEqual(NO_ADVERTISING, { contact_email: null, open_spaces: 'hide' });
  assert.deepEqual(ADVERTISING_COLUMNS.split(','), ['contact_email', 'open_spaces']);
  assert.equal(isOpenSpacesMode('hide'), true);
  assert.equal(isOpenSpacesMode('banner'), false);
});

test('an offer carries its partner, lines, code, end and paid /go/ link', () => {
  const space = selectOffers(
    query([link('sportsbet-au', 'Sportsbet', { promo_code: 'PGANG26', expires_at: '2027-03-01' })]),
  );
  assert.deepEqual(space.offers, [
    {
      slug: 'sportsbet-au',
      partner: 'Sportsbet',
      offerTitle: 'Sportsbet bonus bets',
      promoCode: 'PGANG26',
      terms: '18+. New customers only. T&Cs apply.',
      endsOn: '2027-02-28',
      // Midnight starting 1 March in Sydney (AEDT, UTC+11).
      endsAt: new Date('2027-02-28T13:00:00.000Z'),
      href: '/go/sportsbet-au',
    },
  ]);
});

test('a space shows its live offers by partner name, then slug, up to its capacity', () => {
  // The same links as apps/agent/src/db/adSlots.test.ts, which names the partners bet365, Ladbrokes, Sportsbet.
  const links = [
    link('tab-au', 'TAB'),
    link('bet365-au', 'bet365'),
    link('sportsbet-au-2', 'Sportsbet'),
    link('sportsbet-au', 'Sportsbet'),
    link('ladbrokes-au', 'Ladbrokes'),
  ];
  assert.deepEqual(slugsOf(query(links)), ['bet365-au', 'ladbrokes-au', 'sportsbet-au']);
  assert.deepEqual(slugsOf(query(links, { placement: 'preview_rail' })), []);
  assert.deepEqual(
    slugsOf(query(links.map((l) => ({ ...l, placements: ['preview_rail'] })), { placement: 'preview_rail' })),
    ['bet365-au'],
  );
});

test("an edition shows its own links' offers and those for every edition, never another edition's", () => {
  const links = [
    link('tab-au', 'TAB'),
    link('bet365', 'bet365', { edition_id: null }),
    link('betfair-global', 'Betfair', { edition_id: 'global' }),
  ];
  assert.deepEqual(slugsOf(query(links)), ['bet365', 'tab-au']);
  assert.deepEqual(slugsOf(query(links, { editionId: 'global' })), ['bet365', 'betfair-global']);
});

test("an offer that has ended by the build is left out, judged in the edition's time zone", () => {
  // Last day 28 Feb: it ends at 13:00 UTC in Sydney and at midnight UTC in the Global edition.
  const links = [link('neds', 'Neds', { edition_id: null, expires_at: '2027-03-01' })];
  const afterSydneyEnd = new Date('2027-02-28T13:00:00Z');
  assert.deepEqual(slugsOf(query(links, { now: afterSydneyEnd })), []);
  assert.deepEqual(slugsOf(query(links, { now: afterSydneyEnd, editionId: 'global' })), ['neds']);
  assert.deepEqual(
    selectOffers(query(links, { now: afterSydneyEnd, editionId: 'global' })).offers[0].endsAt,
    new Date('2027-03-01T00:00:00.000Z'),
  );
  assert.deepEqual(slugsOf(query(links, { now: new Date('2027-02-28T12:59:59Z') })), ['neds']);
});

test('a link without a partner, an offer line or a T&Cs line shows no offer', () => {
  const links = [
    link('pipeline', 'Neds', { partner_name: null }),
    link('no-title', 'TAB', { offer_title: null }),
    link('no-terms', 'Betfair', { terms: null }),
  ];
  assert.deepEqual(slugsOf(query(links)), []);
});

test("open places show 'Your brand here' with the contact email, or nothing", () => {
  const links = [link('tab-au', 'TAB')];
  assert.deepEqual(selectOffers(query(links)).open, { mode: 'house', count: 2, email: 'ads@puntergang.example' });
  assert.deepEqual(selectOffers(query(links, { advertising: NO_ADVERTISING })).open, { mode: 'hide', count: 2 });
  assert.deepEqual(selectOffers(query(links, { advertising: { contact_email: null, open_spaces: 'house' } })).open, {
    mode: 'hide',
    count: 2,
  });
  assert.deepEqual(selectOffers(query([], { placement: 'guide_end' })).open, {
    mode: 'house',
    count: 2,
    email: 'ads@puntergang.example',
  });
});

test("a space shows something while it has an offer or a 'Your brand here' place, and nothing otherwise", () => {
  const rail = (links: OfferLinkRow[], advertising: Advertising) =>
    offerSpaceShows(selectOffers(query(links, { placement: 'preview_rail', advertising })));
  const railLink = link('tab-au', 'TAB', { placements: ['preview_rail'] });
  assert.equal(rail([railLink], NO_ADVERTISING), true);
  assert.equal(rail([], HOUSE), true);
  assert.equal(rail([], NO_ADVERTISING), false);
  assert.equal(rail([link('tab-au', 'TAB', { placements: ['preview_rail'], expires_at: '2027-01-15' })], NO_ADVERTISING), false);
});

test('offersFor reads the offers the content fetch cached, and fails clearly when there are none', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'puntergang-offers-'));
  try {
    const cacheFile = join(directory, 'offers.json');
    await writeFile(cacheFile, JSON.stringify({ links: [link('tab-au', 'TAB')], advertising: HOUSE }));
    const space = await offersFor('au', 'home', BUILT, cacheFile);
    assert.deepEqual(
      { slugs: space.offers.map((offer) => offer.slug), open: space.open, capacity: space.capacity },
      { slugs: ['tab-au'], open: { mode: 'house', count: 2, email: 'ads@puntergang.example' }, capacity: 3 },
    );

    await writeFile(cacheFile, JSON.stringify({ links: [{ ...link('tab-au', 'TAB'), placements: ['sidebar'] }], advertising: HOUSE }));
    await assert.rejects(offersFor('au', 'home', BUILT, cacheFile), {
      message: "PeakOdds affiliate link 'tab-au' has an invalid placements: expected a list of home, preview_rail, guide_end",
    });

    await assert.rejects(offersFor('au', 'home', BUILT, join(directory, 'missing.json')), /fetch-content/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('advertisingContact reads the address the content fetch cached, or null when none is set', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'puntergang-offers-'));
  try {
    const cacheFile = join(directory, 'offers.json');
    await writeFile(cacheFile, JSON.stringify({ links: [], advertising: HOUSE }));
    assert.equal(await advertisingContact(cacheFile), 'ads@puntergang.example');

    await writeFile(cacheFile, JSON.stringify({ links: [], advertising: { contact_email: null, open_spaces: 'house' } }));
    assert.equal(await advertisingContact(cacheFile), null);

    await writeFile(cacheFile, JSON.stringify({ links: [], advertising: null }));
    assert.equal(await advertisingContact(cacheFile), null);

    await assert.rejects(advertisingContact(join(directory, 'missing.json')), /fetch-content/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
