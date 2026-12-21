/**
 * The Betting links form's rules. The agent is the authority, but these are
 * what the operator sees while typing, so they refuse the same examples
 * apps/agent/src/db/bettingLinks.db.test.ts sends the API.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { BettingLink } from './api.ts';
import {
  bettingLinkCreateBody,
  bettingLinkErrors,
  bettingLinkForm,
  bettingLinkUpdateBody,
  destinationHost,
  editionLabel,
  emptyBettingLinkForm,
  hostParts,
  isOfferEnded,
  OFFER_PLACEMENT_LABELS,
  OFFER_PLACEMENTS,
  offerFieldRefusal,
  togglePlacement,
  type BettingLinkCheck,
  type BettingLinkForm,
} from './betting-links.ts';

const EDITIONS = [
  { id: 'au', name: 'Australia', time_zone: 'Australia/Sydney', locale: 'en-AU', currency: 'AUD' },
  { id: 'global', name: 'Global', time_zone: 'UTC', locale: 'en-GB', currency: null },
];

// 20:00 UTC on 31 Dec 2026: already 1 Jan 2027 in Sydney, still 31 Dec in UTC.
const NOW = new Date('2026-12-31T20:00:00Z');
const ADD: BettingLinkCheck = { mode: 'add', now: NOW };
const EDIT: BettingLinkCheck = { mode: 'edit', now: NOW };

function form(overrides: Partial<BettingLinkForm> = {}): BettingLinkForm {
  return {
    slug: 'sportsbet-au',
    partner_name: 'Sportsbet',
    default_url: 'https://www.sportsbet.com.au/join',
    edition_id: 'au',
    offer_title: '',
    promo_code: '',
    terms: '',
    ends_on: '',
    placements: [],
    ...overrides,
  };
}

const OFFER = { offer_title: 'Big Bash markets on every game', terms: '18+. T&Cs apply.' };

function storedLink(overrides: Partial<BettingLink> = {}): BettingLink {
  return {
    slug: 'tab-au',
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: 'au',
    offer_title: null,
    promo_code: null,
    terms: null,
    placements: [],
    ends_on: null,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

test('a complete betting link has nothing to fix', () => {
  assert.deepEqual(bettingLinkErrors(form(), EDITIONS, ADD), {});
  assert.deepEqual(
    bettingLinkErrors(form({ ...OFFER, promo_code: 'PGANG-26', ends_on: '2027-01-01', placements: ['home'] }), EDITIONS, ADD),
    {},
  );
});

test('a new link starts on the first edition with every other field empty', () => {
  assert.deepEqual(emptyBettingLinkForm(EDITIONS), form({ slug: '', partner_name: '', default_url: '' }));
  assert.deepEqual(bettingLinkErrors(emptyBettingLinkForm(EDITIONS), EDITIONS, ADD), {
    slug: 'Use 2 to 80 characters.',
    partner_name: 'Name the betting app.',
    default_url: 'Paste where the link should send readers.',
  });
});

// The same slug examples apps/agent/src/db/bettingLinks.test.ts pins.
test('a slug the site serves as /go/<slug> can be added', () => {
  for (const slug of ['sportsbet', 'tab-au', 'bet365-global', 'ab']) {
    assert.equal(bettingLinkErrors(form({ slug }), EDITIONS, ADD).slug, undefined, slug);
  }
  assert.equal(bettingLinkErrors(form({ slug: 'a'.repeat(80) }), EDITIONS, ADD).slug, undefined);
});

test('a slug the site cannot serve as /go/<slug> is refused while adding', () => {
  for (const slug of ['Sportsbet', 'bet_365', '-tab', 'tab-', 'tab--au']) {
    assert.equal(
      bettingLinkErrors(form({ slug }), EDITIONS, ADD).slug,
      'Use lowercase letters and digits joined by single hyphens.',
      slug,
    );
  }
  assert.equal(bettingLinkErrors(form({ slug: 'a' }), EDITIONS, ADD).slug, 'Use 2 to 80 characters.');
  assert.equal(bettingLinkErrors(form({ slug: 'a'.repeat(81) }), EDITIONS, ADD).slug, 'Use 2 to 80 characters.');
});

test('an edit never checks the slug, which it cannot change', () => {
  assert.deepEqual(bettingLinkErrors(form({ slug: 'Legacy_Slug' }), EDITIONS, EDIT), {});
});

test('the partner name is required once trimmed, up to 80 characters', () => {
  assert.equal(bettingLinkErrors(form({ partner_name: '   ' }), EDITIONS, ADD).partner_name, 'Name the betting app.');
  assert.equal(
    bettingLinkErrors(form({ partner_name: 'x'.repeat(81) }), EDITIONS, ADD).partner_name,
    'Keep it to 80 characters.',
  );
});

test('the destination must be an https address of the betting app itself', () => {
  const urlError = (default_url: string) => bettingLinkErrors(form({ default_url }), EDITIONS, ADD).default_url;
  assert.equal(urlError('sportsbet.com.au'), 'Paste the full https:// address of the betting app’s page.');
  assert.equal(urlError('javascript:alert(1)'), 'The address must start with https://.');
  assert.equal(urlError('http://www.tab.com.au/'), 'The address must start with https://.');
  assert.equal(urlError('https://peakodds.example/go/tab-au'), 'Paste the betting app’s own address, not another /go/ link.');
  assert.equal(urlError('https://www.tab.com.au/?tag=abc-22'), 'Remove the tag= parameter from the address.');
});

test("an edition the site does not have can't be chosen", () => {
  assert.equal(bettingLinkErrors(form({ edition_id: 'nz' }), EDITIONS, ADD).edition_id, 'Choose an edition.');
  assert.equal(bettingLinkErrors(form({ edition_id: '' }), EDITIONS, EDIT).edition_id, 'Choose an edition.');
});

// The same limits apps/agent/src/db/bettingLinks.ts (offerFieldsSchema) refuses.
test('the offer line and the T&Cs line keep to the lengths the agent stores', () => {
  const errors = (overrides: Partial<BettingLinkForm>) => bettingLinkErrors(form({ ...OFFER, ...overrides }), EDITIONS, ADD);
  assert.equal(errors({ offer_title: 'x'.repeat(90) }).offer_title, undefined);
  assert.equal(errors({ offer_title: 'x'.repeat(91) }).offer_title, 'Keep it to 90 characters.');
  assert.equal(errors({ terms: 'x'.repeat(200) }).terms, undefined);
  assert.equal(errors({ terms: 'x'.repeat(201) }).terms, 'Keep it to 200 characters.');
});

test('a promo code is 1 to 24 letters, digits and hyphens once trimmed and uppercased', () => {
  const promoError = (promo_code: string) => bettingLinkErrors(form({ ...OFFER, promo_code }), EDITIONS, ADD).promo_code;
  for (const code of ['PGANG26', ' pgang-26 ', 'P'.repeat(24)]) assert.equal(promoError(code), undefined, code);
  for (const code of ['PG NRL!', 'P'.repeat(25), 'ÉTÉ']) {
    assert.equal(promoError(code), 'Use 1 to 24 letters, digits and hyphens.', code);
  }
});

test('an offer needs its T&Cs line, and a promo code or offer spaces need an offer line and a T&Cs line', () => {
  const errors = (overrides: Partial<BettingLinkForm>) => bettingLinkErrors(form(overrides), EDITIONS, ADD);
  const needsTerms = 'Add a T&Cs line - an offer needs one.';
  const needsOffer = 'Add an offer line - a promo code and offer spaces need one.';
  assert.deepEqual(errors({ offer_title: 'Odds boost' }), { terms: needsTerms });
  assert.deepEqual(errors({ terms: '18+' }), {});
  assert.deepEqual(errors({ promo_code: 'PGANG' }), { offer_title: needsOffer, terms: needsTerms });
  assert.deepEqual(errors({ placements: ['guide_end'] }), { offer_title: needsOffer, terms: needsTerms });
  assert.deepEqual(errors({ promo_code: 'PGANG', terms: '18+' }), { offer_title: needsOffer });
  assert.deepEqual(errors({ offer_title: '   ', terms: '   ' }), {});
});

test("a new last day may not be before today in the link's edition", () => {
  const endsError = (ends_on: string, edition_id = 'au', check = ADD) =>
    bettingLinkErrors(form({ ...OFFER, ends_on, edition_id }), EDITIONS, check).ends_on;
  assert.equal(endsError('2027-01-01'), undefined);
  assert.equal(endsError('2026-12-31'), 'Pick today or a later day.');
  assert.equal(endsError('2026-12-31', 'global'), undefined);
  assert.equal(endsError('2026-12-30', 'global'), 'Pick today or a later day.');
});

test('an edit that keeps a last day that has passed is not refused for it, as the agent allows', () => {
  const ended = form({ ...OFFER, ends_on: '2026-12-15' });
  assert.equal(bettingLinkErrors(ended, EDITIONS, { ...EDIT, storedEndsOn: '2026-12-15' }).ends_on, undefined);
  assert.equal(
    bettingLinkErrors(form({ ...OFFER, ends_on: '2026-12-20' }), EDITIONS, { ...EDIT, storedEndsOn: '2026-12-15' }).ends_on,
    'Pick today or a later day.',
  );
});

test('the create body is trimmed, and the edit body leaves the slug to the path', () => {
  const typed = form({
    slug: ' tab-au ',
    partner_name: ' TAB ',
    default_url: ' https://www.tab.com.au/ ',
    offer_title: ' Odds boost ',
    promo_code: ' pg-tab ',
    terms: ' 18+ ',
    ends_on: '2027-01-31',
    placements: ['guide_end', 'home'],
  });
  const offer = {
    offer_title: 'Odds boost',
    promo_code: 'PG-TAB',
    terms: '18+',
    ends_on: '2027-01-31',
    placements: ['home', 'guide_end'],
  };
  assert.deepEqual(bettingLinkCreateBody(typed), {
    slug: 'tab-au',
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: 'au',
    ...offer,
  });
  assert.deepEqual(bettingLinkUpdateBody(typed), {
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: 'au',
    ...offer,
  });
});

test('an emptied offer field is sent as a removal', () => {
  assert.deepEqual(bettingLinkUpdateBody(form({ offer_title: '  ', promo_code: ' ', terms: '', ends_on: '' })), {
    partner_name: 'Sportsbet',
    default_url: 'https://www.sportsbet.com.au/join',
    edition_id: 'au',
    offer_title: null,
    promo_code: null,
    terms: null,
    ends_on: null,
    placements: [],
  });
});

test('editing starts from the stored link, offer included', () => {
  assert.deepEqual(bettingLinkForm(storedLink({ edition_id: null })), {
    slug: 'tab-au',
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: '',
    offer_title: '',
    promo_code: '',
    terms: '',
    ends_on: '',
    placements: [],
  });
  const offer = { offer_title: 'Odds boost', promo_code: 'PGTAB', terms: '18+', ends_on: '2027-01-31' };
  assert.deepEqual(bettingLinkForm(storedLink({ ...offer, placements: ['preview_rail'] })), {
    slug: 'tab-au',
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: 'au',
    ...offer,
    placements: ['preview_rail'],
  });
});

// [repo.mirrored-code]: the same literals as apps/agent/src/db/bettingLinks.test.ts (OFFER_PLACEMENTS).
test('the offer spaces match the agent and read by their names', () => {
  assert.deepEqual([...OFFER_PLACEMENTS], ['home', 'preview_rail', 'guide_end']);
  assert.deepEqual(OFFER_PLACEMENT_LABELS, {
    home: 'Home offers board',
    preview_rail: 'Match preview rail',
    guide_end: 'End of guides',
  });
});

test('a ticked offer space keeps the spaces in their listed order', () => {
  assert.deepEqual(togglePlacement(['guide_end'], 'home', true), ['home', 'guide_end']);
  assert.deepEqual(togglePlacement(['home', 'guide_end'], 'home', false), ['guide_end']);
  assert.deepEqual(togglePlacement(['home'], 'home', true), ['home']);
});

test("an offer has ended once its last day is before today in its edition, or the first edition's for every edition", () => {
  assert.equal(isOfferEnded(storedLink({ ends_on: '2026-12-31' }), EDITIONS, NOW), true);
  assert.equal(isOfferEnded(storedLink({ ends_on: '2027-01-01' }), EDITIONS, NOW), false);
  assert.equal(isOfferEnded(storedLink({ ends_on: '2026-12-31', edition_id: 'global' }), EDITIONS, NOW), false);
  assert.equal(isOfferEnded(storedLink({ ends_on: '2026-12-31', edition_id: null }), EDITIONS, NOW), true);
  assert.equal(isOfferEnded(storedLink({ ends_on: null }), EDITIONS, NOW), false);
});

// The refusal strings apps/agent/src/db/bettingLinks.ts sends.
test("the agent's refusal of an offer field reads as that field's error", () => {
  assert.deepEqual(offerFieldRefusal("ends_on: must not be before today in the link's edition"), {
    field: 'ends_on',
    message: "Must not be before today in the link's edition.",
  });
  assert.deepEqual(offerFieldRefusal('promo_code: a promo code needs an offer line and a T&Cs line'), {
    field: 'promo_code',
    message: 'A promo code needs an offer line and a T&Cs line.',
  });
  assert.equal(offerFieldRefusal("placements.0: Invalid enum value. Expected 'home'")?.field, 'placements');
  assert.equal(offerFieldRefusal('this site already has a /go/ link with that slug'), null);
  assert.equal(offerFieldRefusal('default_url: must be an https address'), null);
  assert.equal(offerFieldRefusal('API unreachable - the agent server is not responding (offline).'), null);
});

test('the table shows the destination host, breakable after each dot, and the edition by name', () => {
  assert.equal(destinationHost('https://www.sportsbet.com.au/join?btag=1'), 'sportsbet.com.au');
  assert.equal(destinationHost('not a url'), 'not a url');
  assert.deepEqual(hostParts('promotions.ladbrokes.com.au'), ['promotions.', 'ladbrokes.', 'com.', 'au']);
  assert.equal(editionLabel(EDITIONS, 'global'), 'Global');
  assert.equal(editionLabel(EDITIONS, 'retired'), 'retired');
  assert.equal(editionLabel(EDITIONS, null), 'All editions');
});
