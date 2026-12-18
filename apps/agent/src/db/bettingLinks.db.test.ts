// The betting-links admin API against a database of this file's own, with
// both sites seeded as the boot step seeds them: PeakOdds earns through
// betting links and SleekDrops through Amazon, and the two share
// affiliate_links keyed by (platform_id, slug). No GitHub token is set, so
// every write's rebuild request fails and is reported in its reply.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, TEST_ADMIN_TOKEN } from '../api/testClient.js';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN;

const scratch = scratchDatabase('agent_betting_links');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertPost } = await import('./testFixtures.js');
const { createApp } = await import('../api/server.js');
const {
  BETTING_LINK_ENDS_ON_PAST_ERROR,
  BETTING_LINK_OFFER_NEEDS_TERMS_ERROR,
  BETTING_LINK_PLACEMENTS_NEED_OFFER_ERROR,
  BETTING_LINK_PROMO_CODE_NEEDS_OFFER_ERROR,
  BETTING_LINK_GO_DESTINATION_ERROR,
  BETTING_LINK_HTTPS_ERROR,
  BETTING_LINK_IN_USE_ERROR,
  BETTING_LINK_SLUG_TAKEN_ERROR,
  BETTING_LINK_TAGGED_DESTINATION_ERROR,
  BETTING_LINKS_UNAVAILABLE_ERROR,
} = await import('./bettingLinks.js');

const PEAKODDS = 'peakodds';
const SLEEKDROPS = 'sleekdrops';

const app = createApp();

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

interface BettingLinkReply {
  slug: string;
  partner_name: string;
  default_url: string;
  edition_id: string | null;
  offer_title: string | null;
  promo_code: string | null;
  terms: string | null;
  placements: string[];
  ends_on: string | null;
  created_at: string;
  updated_at: string;
}
interface RebuildReply {
  dispatched: boolean;
  dispatch_error: string | null;
}
interface ErrorReply {
  error: string;
}

const linkBody = (slug: string, overrides: Record<string, unknown> = {}) => ({
  slug,
  partner_name: 'Sportsbet',
  default_url: `https://www.sportsbet.com.au/join?btag=${slug}`,
  edition_id: 'au',
  ...overrides,
});

async function addLink(slug: string, overrides: Record<string, unknown> = {}): Promise<BettingLinkReply> {
  const res = await call<{ betting_link: BettingLinkReply }>(app, PEAKODDS, '/api/betting-links', {
    method: 'POST',
    body: linkBody(slug, overrides),
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.betting_link;
}

async function listedSlugs(): Promise<string[]> {
  const res = await call<{ betting_links: BettingLinkReply[] }>(app, PEAKODDS, '/api/betting-links');
  assert.equal(res.status, 200);
  return res.body.betting_links.map((link) => link.slug);
}

async function storedRow(platformId: string, slug: string) {
  const [row] = await q(
    'SELECT platform_id, partner_name, default_url, edition_id FROM affiliate_links WHERE platform_id = $1 AND slug = $2',
    [platformId, slug],
  );
  return row ?? null;
}

test('PeakOdds staff add, list, edit and remove a betting link on their own site', { skip }, async () => {
  const added = await addLink('sportsbet-au', { partner_name: '  Sportsbet  ' });
  assert.deepEqual(
    { ...added, created_at: undefined, updated_at: undefined },
    {
      slug: 'sportsbet-au',
      partner_name: 'Sportsbet',
      default_url: 'https://www.sportsbet.com.au/join?btag=sportsbet-au',
      edition_id: 'au',
      offer_title: null,
      promo_code: null,
      terms: null,
      placements: [],
      ends_on: null,
      created_at: undefined,
      updated_at: undefined,
    },
  );
  assert.deepEqual(await storedRow(PEAKODDS, 'sportsbet-au'), {
    platform_id: PEAKODDS,
    partner_name: 'Sportsbet',
    default_url: 'https://www.sportsbet.com.au/join?btag=sportsbet-au',
    edition_id: 'au',
  });
  assert.ok((await listedSlugs()).includes('sportsbet-au'));

  const edited = await call<{ betting_link: BettingLinkReply }>(app, PEAKODDS, '/api/betting-links/sportsbet-au', {
    method: 'PUT',
    body: { partner_name: 'Sportsbet AU', default_url: 'https://www.sportsbet.com.au/promo', edition_id: 'global' },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.betting_link.partner_name, 'Sportsbet AU');
  assert.equal(edited.body.betting_link.edition_id, 'global');
  assert.deepEqual(await storedRow(PEAKODDS, 'sportsbet-au'), {
    platform_id: PEAKODDS,
    partner_name: 'Sportsbet AU',
    default_url: 'https://www.sportsbet.com.au/promo',
    edition_id: 'global',
  });

  const removed = await call<{ betting_link: BettingLinkReply; rebuild: RebuildReply }>(
    app,
    PEAKODDS,
    '/api/betting-links/sportsbet-au',
    { method: 'DELETE' },
  );
  assert.equal(removed.status, 200);
  assert.equal(removed.body.betting_link.slug, 'sportsbet-au');
  assert.equal(removed.body.betting_link.partner_name, 'Sportsbet AU');
  assert.equal(removed.body.rebuild.dispatched, false);
  assert.equal(await storedRow(PEAKODDS, 'sportsbet-au'), null);
  assert.ok(!(await listedSlugs()).includes('sportsbet-au'));
});

test('betting links list by edition, then partner name, then slug', { skip }, async () => {
  await addLink('order-tab-global', { partner_name: 'TAB', edition_id: 'global' });
  await addLink('order-tab-au', { partner_name: 'TAB' });
  await addLink('order-ladbrokes-au', { partner_name: 'Ladbrokes' });
  const ordered = (await listedSlugs()).filter((slug) => slug.startsWith('order-'));
  assert.deepEqual(ordered, ['order-ladbrokes-au', 'order-tab-au', 'order-tab-global']);
});

test('pipeline-authored and Amazon rows stay out of the betting-links list and cannot be edited there', { skip }, async () => {
  await q(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, note)
     VALUES ($1, 'pipeline-offer', 'https://www.neds.com.au/', 'Neds, used by afl-round-1-preview')`,
    [PEAKODDS],
  );
  assert.ok(!(await listedSlugs()).includes('pipeline-offer'));

  const edit = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links/pipeline-offer', {
    method: 'PUT',
    body: { partner_name: 'Neds', default_url: 'https://www.neds.com.au/join', edition_id: 'au' },
  });
  assert.deepEqual(edit, { status: 404, body: { error: 'no betting link with that slug' } });
  const remove = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links/pipeline-offer', { method: 'DELETE' });
  assert.equal(remove.status, 404);
  assert.equal((await storedRow(PEAKODDS, 'pipeline-offer'))?.default_url, 'https://www.neds.com.au/');
});

test('a slug the site already uses for any /go/ link is refused with 409', { skip }, async () => {
  await addLink('bet365-au', { partner_name: 'bet365' });
  const duplicate = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links', {
    method: 'POST',
    body: linkBody('bet365-au', { partner_name: 'Someone else' }),
  });
  assert.deepEqual(duplicate, { status: 409, body: { error: BETTING_LINK_SLUG_TAKEN_ERROR } });
  assert.equal((await storedRow(PEAKODDS, 'bet365-au'))?.partner_name, 'bet365');

  await q(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, note)
     VALUES ($1, 'pipeline-pointsbet', 'https://pointsbet.com.au/', 'PointsBet, used by nrl-preview')`,
    [PEAKODDS],
  );
  const overPipeline = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links', {
    method: 'POST',
    body: linkBody('pipeline-pointsbet'),
  });
  assert.deepEqual(overPipeline, { status: 409, body: { error: BETTING_LINK_SLUG_TAKEN_ERROR } });
  assert.equal((await storedRow(PEAKODDS, 'pipeline-pointsbet'))?.partner_name, null);
});

test('a link a published post still uses cannot be removed, and the refusal names the post', { skip }, async () => {
  await addLink('unibet-au', { partner_name: 'Unibet' });
  await addLink('unibet', { partner_name: 'Unibet' });
  await insertPost(q, {
    platform_id: PEAKODDS,
    edition_id: 'au',
    slug: 'afl-grand-final-preview',
    body_md: 'Odds from [Unibet](/go/unibet-au) as at Friday.',
  });
  await insertPost(q, {
    platform_id: PEAKODDS,
    edition_id: 'au',
    slug: 'parked-draft',
    status: 'draft',
    body_md: 'Draft that links [Unibet](/go/unibet).',
  });

  const refused = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links/unibet-au', { method: 'DELETE' });
  assert.deepEqual(refused, {
    status: 409,
    body: { error: `${BETTING_LINK_IN_USE_ERROR}: afl-grand-final-preview` },
  });
  assert.ok(await storedRow(PEAKODDS, 'unibet-au'));

  // Only a published post holds a link in place, and /go/unibet-au is not /go/unibet.
  const removed = await call(app, PEAKODDS, '/api/betting-links/unibet', { method: 'DELETE' });
  assert.equal(removed.status, 200);
});

test("another site's row answers like a missing one and is never changed", { skip }, async () => {
  await q(
    `INSERT INTO affiliate_links (platform_id, slug, default_url, partner_name)
     VALUES ($1, 'shared-slug', 'https://www.amazon.com.au/dp/B0TEST', 'Amazon')`,
    [SLEEKDROPS],
  );
  const edit = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links/shared-slug', {
    method: 'PUT',
    body: { partner_name: 'TAB', default_url: 'https://www.tab.com.au/', edition_id: 'au' },
  });
  assert.deepEqual(edit, { status: 404, body: { error: 'no betting link with that slug' } });
  const remove = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links/shared-slug', { method: 'DELETE' });
  assert.deepEqual(remove, { status: 404, body: { error: 'no betting link with that slug' } });
  assert.ok(!(await listedSlugs()).includes('shared-slug'));

  // The same slug is free on PeakOdds, and adding it leaves SleekDrops' row alone.
  await addLink('shared-slug', { partner_name: 'TAB' });
  assert.deepEqual(await storedRow(SLEEKDROPS, 'shared-slug'), {
    platform_id: SLEEKDROPS,
    partner_name: 'Amazon',
    default_url: 'https://www.amazon.com.au/dp/B0TEST',
    edition_id: null,
  });
});

test('a site that does not earn through betting links gets 409 from every betting-links route', { skip }, async () => {
  const requests: Array<[string, { method: string; body?: unknown }]> = [
    ['/api/betting-links', { method: 'GET' }],
    ['/api/betting-links/ad-slots', { method: 'GET' }],
    ['/api/betting-links', { method: 'POST', body: linkBody('sleek-link') }],
    ['/api/betting-links/shared-slug', { method: 'PUT', body: linkBody('shared-slug') }],
    ['/api/betting-links/shared-slug', { method: 'DELETE' }],
  ];
  for (const [path, request] of requests) {
    const res = await call<ErrorReply>(app, SLEEKDROPS, path, request);
    assert.deepEqual(res, { status: 409, body: { error: BETTING_LINKS_UNAVAILABLE_ERROR } }, `${request.method} ${path}`);
  }
  assert.equal(await storedRow(SLEEKDROPS, 'sleek-link'), null);
  assert.equal((await storedRow(SLEEKDROPS, 'shared-slug'))?.partner_name, 'Amazon');
});

test('a betting link the site cannot serve is refused with 400 naming the field', { skip }, async () => {
  const refusals: Array<[string, Record<string, unknown>, RegExp]> = [
    ['an edition the site does not have', { edition_id: 'nz' }, /^edition_id: must be one of au, global$/],
    ['an uppercase slug', { slug: 'Sportsbet' }, /^slug: /],
    ['a one-letter slug', { slug: 's' }, /^slug: /],
    ['a blank partner name', { partner_name: '   ' }, /^partner_name: /],
    ['a destination that is not a web address', { default_url: 'javascript:alert(1)' }, /^default_url: must be a web address$/],
    [
      'a plain-http destination',
      { default_url: 'http://www.tab.com.au/' },
      new RegExp(`^default_url: ${BETTING_LINK_HTTPS_ERROR}$`),
    ],
    [
      'a destination carrying an Associates tag',
      { default_url: 'https://www.tab.com.au/?tag=x-20' },
      new RegExp(`^default_url: ${BETTING_LINK_TAGGED_DESTINATION_ERROR}$`),
    ],
    [
      'a destination that is another /go/ link',
      { default_url: 'https://peakodds.example/go/tab-au' },
      new RegExp(`^default_url: ${BETTING_LINK_GO_DESTINATION_ERROR}$`),
    ],
  ];
  for (const [name, overrides, expected] of refusals) {
    const res = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links', {
      method: 'POST',
      body: linkBody('refused-link', overrides),
    });
    assert.equal(res.status, 400, name);
    assert.match(res.body.error, expected, name);
  }
  assert.equal(await storedRow(PEAKODDS, 'refused-link'), null);

  const noBody = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links', { method: 'POST' });
  assert.deepEqual(noBody, { status: 400, body: { error: 'Expected object, received null' } });

  await addLink('ladbrokes-global', { partner_name: 'Ladbrokes', edition_id: 'global' });
  const renamed = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links/ladbrokes-global', {
    method: 'PUT',
    body: linkBody('ladbrokes-renamed'),
  });
  assert.deepEqual(renamed, { status: 400, body: { error: 'slug not editable' } });
  assert.equal((await storedRow(PEAKODDS, 'ladbrokes-global'))?.edition_id, 'global');
});

// Far enough ahead that no edition's today reaches it while the suite runs.
const LAST_DAY = '2099-06-30';

const OFFER = {
  offer_title: 'Bonus bets on your first AFL multi',
  promo_code: 'pgang26',
  terms: '18+. New customers only. T&Cs apply.',
  placements: ['home', 'preview_rail'],
  ends_on: LAST_DAY,
};

async function storedOffer(slug: string) {
  const [row] = await q(
    `SELECT offer_title, promo_code, terms, placements, expires_at::text
       FROM affiliate_links WHERE platform_id = $1 AND slug = $2`,
    [PEAKODDS, slug],
  );
  return row ?? null;
}

test('a betting link carries an offer, stored to expire the day after its last day', { skip }, async () => {
  const res = await call<{ betting_link: BettingLinkReply; rebuild: RebuildReply }>(app, PEAKODDS, '/api/betting-links', {
    method: 'POST',
    body: linkBody('offer-sportsbet', OFFER),
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const { offer_title, promo_code, terms, placements, ends_on } = res.body.betting_link;
  assert.deepEqual(
    { offer_title, promo_code, terms, placements, ends_on },
    { ...OFFER, promo_code: 'PGANG26' },
  );
  assert.deepEqual(await storedOffer('offer-sportsbet'), {
    offer_title: OFFER.offer_title,
    promo_code: 'PGANG26',
    terms: OFFER.terms,
    placements: ['home', 'preview_rail'],
    expires_at: '2099-07-01',
  });

  const listed = await call<{ betting_links: BettingLinkReply[] }>(app, PEAKODDS, '/api/betting-links');
  assert.equal(listed.body.betting_links.find((link) => link.slug === 'offer-sportsbet')?.ends_on, LAST_DAY);
});

test("the admin's edit form, which sends no offer fields, leaves the offer as it was", { skip }, async () => {
  await addLink('offer-tab', { partner_name: 'TAB', ...OFFER });
  const before = await storedOffer('offer-tab');

  const res = await call<{ betting_link: BettingLinkReply }>(app, PEAKODDS, '/api/betting-links/offer-tab', {
    method: 'PUT',
    body: { partner_name: 'TAB', default_url: 'https://www.tab.com.au/promo', edition_id: 'global' },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.betting_link.ends_on, LAST_DAY);
  assert.deepEqual(await storedOffer('offer-tab'), before);
});

test('an edit clears an offer field sent as null and checks the offer as it will be stored', { skip }, async () => {
  await addLink('offer-ladbrokes', { partner_name: 'Ladbrokes', ...OFFER });
  const edit = (offer: Record<string, unknown>) =>
    call<{ betting_link: BettingLinkReply } & ErrorReply>(app, PEAKODDS, '/api/betting-links/offer-ladbrokes', {
      method: 'PUT',
      body: { partner_name: 'Ladbrokes', default_url: 'https://www.ladbrokes.com.au/', edition_id: 'au', ...offer },
    });

  // The stored promo code and offer spaces still need the T&Cs line.
  assert.deepEqual(await edit({ terms: null }), {
    status: 400,
    body: { error: `promo_code: ${BETTING_LINK_PROMO_CODE_NEEDS_OFFER_ERROR}` },
  });
  assert.equal((await storedOffer('offer-ladbrokes'))?.terms, OFFER.terms);

  const cleared = await edit({ promo_code: null, placements: null, ends_on: null });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.deepEqual(await storedOffer('offer-ladbrokes'), {
    offer_title: OFFER.offer_title,
    promo_code: null,
    terms: OFFER.terms,
    placements: [],
    expires_at: null,
  });

  const noOffer = await edit({ offer_title: null, terms: null });
  assert.equal(noOffer.status, 200, JSON.stringify(noOffer.body));
  assert.equal(noOffer.body.betting_link.offer_title, null);
});

test('an offer missing the lines it depends on is refused with its own message', { skip }, async () => {
  const refusals: Array<[Record<string, unknown>, string]> = [
    [{ promo_code: 'PGANG26' }, `promo_code: ${BETTING_LINK_PROMO_CODE_NEEDS_OFFER_ERROR}`],
    [{ offer_title: 'Bonus bets', promo_code: 'PGANG26' }, `promo_code: ${BETTING_LINK_PROMO_CODE_NEEDS_OFFER_ERROR}`],
    [{ placements: ['home'], terms: '18+. T&Cs apply.' }, `placements: ${BETTING_LINK_PLACEMENTS_NEED_OFFER_ERROR}`],
    [{ offer_title: 'Bonus bets' }, `terms: ${BETTING_LINK_OFFER_NEEDS_TERMS_ERROR}`],
    [{ ...OFFER, ends_on: '2020-01-01' }, `ends_on: ${BETTING_LINK_ENDS_ON_PAST_ERROR}`],
  ];
  for (const [offer, error] of refusals) {
    const res = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links', {
      method: 'POST',
      body: linkBody('refused-offer', offer),
    });
    assert.deepEqual(res, { status: 400, body: { error } }, JSON.stringify(offer));
  }
  assert.equal(await storedRow(PEAKODDS, 'refused-offer'), null);

  // A T&Cs line or a last day alone is not an offer, and needs nothing else.
  await addLink('terms-only', { terms: '18+. T&Cs apply.', ends_on: LAST_DAY });
});

test('an offer whose last day has passed can still be edited, but not given a new past day', { skip }, async () => {
  await addLink('offer-ended', { partner_name: 'Neds', ...OFFER });
  await q(`UPDATE affiliate_links SET expires_at = '2020-01-02' WHERE platform_id = $1 AND slug = 'offer-ended'`, [PEAKODDS]);
  const body = { partner_name: 'Neds', default_url: 'https://www.neds.com.au/', edition_id: 'au' };

  const kept = await call<{ betting_link: BettingLinkReply }>(app, PEAKODDS, '/api/betting-links/offer-ended', {
    method: 'PUT',
    body: { ...body, ends_on: '2020-01-01' },
  });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal(kept.body.betting_link.ends_on, '2020-01-01');

  const moved = await call<ErrorReply>(app, PEAKODDS, '/api/betting-links/offer-ended', {
    method: 'PUT',
    body: { ...body, ends_on: '2020-01-05' },
  });
  assert.deepEqual(moved, { status: 400, body: { error: `ends_on: ${BETTING_LINK_ENDS_ON_PAST_ERROR}` } });
});

test('every betting-link write asks for a rebuild and still saves when the request fails', { skip }, async () => {
  const added = await call<{ betting_link: BettingLinkReply; rebuild: RebuildReply }>(app, PEAKODDS, '/api/betting-links', {
    method: 'POST',
    body: linkBody('rebuild-link'),
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.rebuild.dispatched, false);
  assert.ok(added.body.rebuild.dispatch_error, 'the failed request says why');
  assert.ok(await storedRow(PEAKODDS, 'rebuild-link'));

  const edited = await call<{ rebuild: RebuildReply }>(app, PEAKODDS, '/api/betting-links/rebuild-link', {
    method: 'PUT',
    body: { partner_name: 'TAB', default_url: 'https://www.tab.com.au/', edition_id: 'au' },
  });
  assert.equal(edited.status, 200);
  assert.deepEqual(Object.keys(edited.body.rebuild).sort(), ['dispatch_error', 'dispatched']);
});

test('the ad-slot summary counts each edition and offer space of the site', { skip }, async () => {
  await addLink('slots-bet365', {
    partner_name: 'bet365',
    edition_id: 'global',
    offer_title: 'Bet builder boost',
    terms: '18+. T&Cs apply.',
    placements: ['guide_end'],
  });
  await addLink('slots-ended', {
    partner_name: 'Betfair',
    edition_id: 'global',
    offer_title: 'Ended offer',
    terms: '18+. T&Cs apply.',
    placements: ['guide_end'],
  });
  await q(`UPDATE affiliate_links SET expires_at = '2020-01-02' WHERE platform_id = $1 AND slug = 'slots-ended'`, [
    PEAKODDS,
  ]);

  const res = await call<{ ad_slots: Array<Record<string, unknown>> }>(app, PEAKODDS, '/api/betting-links/ad-slots');
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.ad_slots.map((slot) => `${slot.edition_id}/${slot.placement}`),
    ['au/home', 'au/preview_rail', 'au/guide_end', 'global/home', 'global/preview_rail', 'global/guide_end'],
  );
  assert.deepEqual(
    res.body.ad_slots.find((slot) => slot.edition_id === 'global' && slot.placement === 'guide_end'),
    { placement: 'guide_end', edition_id: 'global', capacity: 2, filled: 1, waiting: 0, partners: ['bet365'] },
  );
});
