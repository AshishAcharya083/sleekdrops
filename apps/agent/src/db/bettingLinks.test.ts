// The betting-link slug rule, pinned by the literal examples PeakOdds'
// /go/<slug> redirect (apps/peakodds/src/lib/go-redirect.ts) and the admin
// form (apps/admin/src/betting-links.ts) assert too, and the offer fields'
// own rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './noDatabase.js';
import {
  BETTING_LINK_ENDS_ON_FORMAT_ERROR,
  BETTING_LINK_ENDS_ON_TOO_LATE_ERROR,
  BETTING_LINK_PROMO_CODE_FORMAT_ERROR,
  BETTING_LINK_REPEATED_PLACEMENT_ERROR,
  BettingLinkError,
  earliestEndsOn,
  isOfferPlacement,
  OFFER_PLACEMENT_CAPACITY,
  OFFER_PLACEMENTS,
  parseBettingLinkCreate,
} from './bettingLinks.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';

const createBody = (slug: string) => ({
  slug,
  partner_name: 'Sportsbet',
  default_url: 'https://www.sportsbet.com.au/join',
  edition_id: 'au',
});

test('a betting link can be added under any slug the /go/ redirect resolves', () => {
  for (const slug of ['sportsbet', 'tab-au', 'bet365-global', 'ab']) {
    assert.equal(parseBettingLinkCreate(createBody(slug), peakoddsSeed).slug, slug);
  }
});

test('a slug the /go/ redirect cannot resolve is refused with 400 naming the slug', () => {
  for (const slug of ['a', 'a'.repeat(81), 'Sportsbet', 'bet_365', '-tab', 'tab-', 'tab--au']) {
    assert.throws(
      () => parseBettingLinkCreate(createBody(slug), peakoddsSeed),
      (error: unknown) => error instanceof BettingLinkError && error.status === 400 && /^slug: /.test(error.message),
      slug,
    );
  }
});

const offerBody = (offer: Record<string, unknown>) => ({ ...createBody('sportsbet-au'), ...offer });

function refusal(body: Record<string, unknown>): string {
  try {
    parseBettingLinkCreate(body, peakoddsSeed);
  } catch (error) {
    assert.ok(error instanceof BettingLinkError && error.status === 400, String(error));
    return error.message;
  }
  assert.fail(`${JSON.stringify(body)} was accepted`);
}

test('the offer spaces and their capacities match the PunterGang copy', () => {
  // The same literals as apps/peakodds/src/lib/offers.test.ts.
  assert.deepEqual([...OFFER_PLACEMENTS], ['home', 'preview_rail', 'guide_end']);
  assert.deepEqual(OFFER_PLACEMENT_CAPACITY, { home: 3, preview_rail: 1, guide_end: 2 });
  assert.equal(isOfferPlacement('preview_rail'), true);
  assert.equal(isOfferPlacement('sidebar'), false);
});

test('offer fields are trimmed and a promo code is uppercased before it is checked', () => {
  const input = parseBettingLinkCreate(
    offerBody({
      offer_title: '  Bonus bets on your first AFL multi  ',
      promo_code: ' pgang-26 ',
      terms: ' 18+. New customers only. T&Cs apply. ',
      placements: ['home', 'guide_end'],
      ends_on: '2027-02-28',
    }),
    peakoddsSeed,
  );
  assert.deepEqual(
    {
      offer_title: input.offer_title,
      promo_code: input.promo_code,
      terms: input.terms,
      placements: input.placements,
      ends_on: input.ends_on,
    },
    {
      offer_title: 'Bonus bets on your first AFL multi',
      promo_code: 'PGANG-26',
      terms: '18+. New customers only. T&Cs apply.',
      placements: ['home', 'guide_end'],
      ends_on: '2027-02-28',
    },
  );
});

test('a link with no offer fields leaves every offer field unset', () => {
  const input = parseBettingLinkCreate(createBody('tab-au'), peakoddsSeed);
  assert.deepEqual(
    [input.offer_title, input.promo_code, input.terms, input.placements, input.ends_on],
    [undefined, undefined, undefined, undefined, undefined],
  );
});

test('offer fields outside their limits are refused with 400 naming the field', () => {
  const cases: Array<[Record<string, unknown>, string | RegExp]> = [
    [{ offer_title: '   ' }, /^offer_title: /],
    [{ offer_title: 'x'.repeat(91) }, /^offer_title: /],
    [{ terms: '' }, /^terms: /],
    [{ terms: 'x'.repeat(201) }, /^terms: /],
    [{ promo_code: 'PGANG 26' }, `promo_code: ${BETTING_LINK_PROMO_CODE_FORMAT_ERROR}`],
    [{ promo_code: 'P'.repeat(25) }, `promo_code: ${BETTING_LINK_PROMO_CODE_FORMAT_ERROR}`],
    [{ promo_code: '  ' }, `promo_code: ${BETTING_LINK_PROMO_CODE_FORMAT_ERROR}`],
    [{ placements: ['home', 'home'] }, `placements: ${BETTING_LINK_REPEATED_PLACEMENT_ERROR}`],
    [{ placements: ['sidebar'] }, /^placements\.0: /],
    [{ ends_on: '28/02/2027' }, `ends_on: ${BETTING_LINK_ENDS_ON_FORMAT_ERROR}`],
    [{ ends_on: '2027-02-29' }, `ends_on: ${BETTING_LINK_ENDS_ON_FORMAT_ERROR}`],
    [{ ends_on: '2027-13-01' }, `ends_on: ${BETTING_LINK_ENDS_ON_FORMAT_ERROR}`],
    // Stored as expires_at 10000-01-01, which the site's build cannot read.
    [{ ends_on: '9999-12-31' }, `ends_on: ${BETTING_LINK_ENDS_ON_TOO_LATE_ERROR}`],
  ];
  for (const [offer, expected] of cases) {
    const message = refusal(offerBody(offer));
    if (typeof expected === 'string') assert.equal(message, expected, JSON.stringify(offer));
    else assert.match(message, expected, JSON.stringify(offer));
  }
  assert.equal(parseBettingLinkCreate(offerBody({ promo_code: 'P'.repeat(24), ends_on: '2028-02-29' }), peakoddsSeed).ends_on, '2028-02-29');
  assert.equal(parseBettingLinkCreate(offerBody({ ends_on: '9999-12-30' }), peakoddsSeed).ends_on, '9999-12-30');
});

test("an offer's earliest last day is today in the link's edition, and the strictest edition's for an all-editions link", () => {
  // 20:00 UTC on 31 Dec is already 1 Jan in Sydney.
  const now = new Date('2026-12-31T20:00:00Z');
  assert.equal(earliestEndsOn(peakoddsSeed.editions, 'au', now), '2027-01-01');
  assert.equal(earliestEndsOn(peakoddsSeed.editions, 'global', now), '2026-12-31');
  assert.equal(earliestEndsOn(peakoddsSeed.editions, null, now), '2027-01-01');
});
