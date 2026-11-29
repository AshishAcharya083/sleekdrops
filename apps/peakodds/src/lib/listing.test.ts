import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertNoSportSlugClash,
  editionListing,
  groupByDay,
  postRound,
  sportCounts,
  sportSlug,
  type EditionListing,
  type SportListing,
} from './listing.ts';
import type { PeakOddsPost } from './posts.ts';

const SYDNEY = { locale: 'en-AU', timeZone: 'Australia/Sydney' };
const NOW = new Date('2026-11-18T00:00:00Z');

function post(slug: string, fields: Partial<PeakOddsPost> = {}): PeakOddsPost {
  return {
    slug,
    title: slug,
    description: '',
    sport: 'Football',
    postType: 'preview',
    editionId: 'au',
    author: 'PeakOdds Editorial Team',
    tags: [],
    pubDate: '2026-11-10',
    updatedDate: null,
    eventStartsAt: null,
    oddsAsAt: null,
    body: '',
    ...fields,
  };
}

const preview = (slug: string, startsAt: string, fields: Partial<PeakOddsPost> = {}) =>
  post(slug, { eventStartsAt: new Date(startsAt), ...fields });

function sport(listing: EditionListing, name: string): SportListing {
  const found = listing.sports.find((candidate) => candidate.name === name);
  assert.ok(found, `no ${name} in the listing`);
  return found;
}

const slugs = (posts: readonly PeakOddsPost[]) => posts.map((item) => item.slug);

test('a sport slug is the lower-case name with dashes, and a name with nothing to slug is refused', () => {
  assert.equal(sportSlug('AFL'), 'afl');
  assert.equal(sportSlug('Rugby Union'), 'rugby-union');
  assert.equal(sportSlug(' Combat  Sports '), 'combat-sports');
  assert.equal(sportSlug('Pétanque'), 'petanque');
  assert.throws(() => sportSlug('  '), /PeakOdds sport '  ' has no letters or digits/);
});

test('a round comes from the tags before the title, in one spelling whatever the source wrote', () => {
  assert.deepEqual(postRound({ title: 'Harbour City v Ridgeway United', tags: ['A-League', 'round 05'] }), {
    slug: 'round-5',
    name: 'Round 5',
  });
  assert.deepEqual(postRound({ title: 'Football Round 6: a pick for every game', tags: ['Round 5'] })?.name, 'Round 5');
  assert.deepEqual(postRound({ title: 'Football Round 6: a pick for every game', tags: [] })?.name, 'Round 6');
  assert.deepEqual(postRound({ title: 'Northport v Calder Vale', tags: ['Matchday 12'] }), {
    slug: 'matchday-12',
    name: 'Matchday 12',
  });
  assert.equal(postRound({ title: 'Southern Heron v Northern Ridge: first Test preview', tags: [] })?.name, 'First Test');
  assert.deepEqual(postRound({ title: 'Grand final preview', tags: [] }), { slug: 'grand-final', name: 'Grand Final' });
  assert.deepEqual(postRound({ title: 'Okafor semi final', tags: [] }), { slug: 'semi-final', name: 'Semi-final' });
  assert.deepEqual(postRound({ title: 'Lindqvist v Moreau', tags: ['Final'] }), { slug: 'final', name: 'Final' });
});

test('a post that names no round has none, and a bare "final" in a title is not one', () => {
  assert.equal(postRound({ title: 'Draw no bet, explained with one worked example', tags: ['explainer'] }), null);
  assert.equal(postRound({ title: 'Why the final quarter decides close games', tags: [] }), null);
  assert.equal(postRound({ title: 'Grounds that suit a long round of spin', tags: [] }), null);
});

test('the edition lists upcoming previews by kick-off, and a preview expires the moment it starts', () => {
  const listing = editionListing(
    [
      preview('later', '2026-11-21T06:00:00Z'),
      preview('started-now', NOW.toISOString()),
      preview('sooner', '2026-11-19T08:30:00Z', { sport: 'Basketball' }),
      preview('no-start-yet', '2026-11-19T08:30:00Z', { eventStartsAt: null }),
      preview('last-week', '2026-11-12T08:30:00Z'),
      post('guide', { postType: 'guide', pubDate: '2026-11-16' }),
    ],
    NOW,
  );
  assert.deepEqual(slugs(listing.upcoming), ['sooner', 'later', 'no-start-yet']);
  assert.deepEqual(slugs(sport(listing, 'Football').expired), ['started-now', 'last-week']);
  assert.deepEqual([...listing.expiredSlugs].sort(), ['last-week', 'started-now']);
  assert.deepEqual(slugs(listing.reading), ['guide']);
});

test('sports with posts come first, most posts first, then sports only another edition has, each with an empty page', () => {
  const listing = editionListing(
    [
      preview('a', '2026-11-20T08:00:00Z', { sport: 'Tennis' }),
      preview('b', '2026-11-20T08:00:00Z', { sport: 'Cricket' }),
      post('c', { sport: 'Cricket', postType: 'article' }),
      post('d', { sport: 'Darts', postType: 'guide' }),
    ],
    NOW,
    ['NRL', 'Cricket', 'AFL', 'Tennis', 'NRL', 'Rugby Union'],
  );
  assert.deepEqual(
    listing.sports.map((item) => item.name),
    ['Cricket', 'Darts', 'Tennis', 'AFL', 'NRL', 'Rugby Union'],
  );
  const afl = sport(listing, 'AFL');
  assert.equal(afl.slug, 'afl');
  assert.deepEqual([afl.upcoming, afl.expired, afl.reading, afl.rounds], [[], [], [], []]);
});

test('an edition with no posts and no other edition\'s sports lists no sports', () => {
  assert.deepEqual(editionListing([], NOW).sports, []);
});

test('a sports-index card counts what its pages list: upcoming first, expired only when nothing is upcoming', () => {
  const listing = editionListing(
    [
      preview('up', '2026-11-20T08:00:00Z'),
      preview('gone', '2026-11-10T08:00:00Z'),
      post('g', { postType: 'guide' }),
      preview('c1', '2026-11-10T08:00:00Z', { sport: 'Cricket' }),
      preview('c2', '2026-11-11T08:00:00Z', { sport: 'Cricket' }),
      post('c3', { sport: 'Cricket', postType: 'article' }),
      post('c4', { sport: 'Cricket', postType: 'article' }),
      post('t', { sport: 'Tennis', postType: 'guide' }),
    ],
    NOW,
    ['Golf'],
  );
  assert.deepEqual(sportCounts(sport(listing, 'Football')), ['1 upcoming', '1 guide']);
  assert.deepEqual(sportCounts(sport(listing, 'Cricket')), ['2 expired previews', '2 articles']);
  assert.deepEqual(sportCounts(sport(listing, 'Tennis')), ['1 guide']);
  assert.deepEqual(sportCounts(sport(listing, 'Golf')), []);
});

test('rounds run newest first, and a round expires only once every preview has started', () => {
  const listing = editionListing(
    [
      preview('r4-a', '2026-11-13T08:35:00Z', { tags: ['Round 4'] }),
      preview('r4-b', '2026-11-15T05:00:00Z', { tags: ['Round 4'] }),
      preview('r5-a', '2026-11-17T08:35:00Z', { tags: ['Round 5'] }),
      preview('r5-b', '2026-11-20T08:35:00Z', { tags: ['Round 5'] }),
      post('r6-talk', { postType: 'article', title: 'Six things to know before round 6', pubDate: '2026-11-17' }),
      post('round-guide', { postType: 'guide', title: 'How round 1 prices settle' }),
    ],
    NOW,
  );
  const rounds = sport(listing, 'Football').rounds;
  assert.deepEqual(
    rounds.map(({ slug, expired }) => ({ slug, expired })),
    [
      { slug: 'round-5', expired: false },
      { slug: 'round-6', expired: false },
      { slug: 'round-4', expired: true },
    ],
  );
  const [round5, round6, round4] = rounds;
  assert.deepEqual(slugs(round5.previews), ['r5-a', 'r5-b']);
  assert.deepEqual(round5.lastPreviewStartsAt, new Date('2026-11-20T08:35:00Z'));
  assert.deepEqual(round4.startsBetween, {
    first: new Date('2026-11-13T08:35:00Z'),
    last: new Date('2026-11-15T05:00:00Z'),
  });
  assert.deepEqual([round6.previews, slugs(round6.reading), round6.startsBetween], [[], ['r6-talk'], null]);
  assert.equal(listing.roundOf.get('r4-b'), round4);
  assert.equal(listing.roundOf.has('round-guide'), false);
});

test('next season\'s round of the same name gets its own page, and the earlier one keeps its URL', () => {
  const listing = editionListing(
    [
      preview('2026-a', '2026-03-13T08:35:00Z', { tags: ['Round 5'] }),
      preview('2026-b', '2026-03-15T05:00:00Z', { tags: ['Round 5'] }),
      preview('2027-a', '2027-03-12T08:35:00Z', { tags: ['Round 5'] }),
      post('2027-recap', { postType: 'article', tags: ['Round 5'], pubDate: '2027-03-16' }),
    ],
    NOW,
  );
  const rounds = sport(listing, 'Football').rounds;
  assert.deepEqual(
    rounds.map(({ slug, name, previews, reading }) => ({ slug, name, previews: slugs(previews), reading: slugs(reading) })),
    [
      { slug: 'round-5-2027', name: 'Round 5', previews: ['2027-a'], reading: ['2027-recap'] },
      { slug: 'round-5', name: 'Round 5', previews: ['2026-a', '2026-b'], reading: [] },
    ],
  );
});

test('a sport page that would share its URL with a post fails the build, naming both', () => {
  const clash = editionListing([post('afl', { sport: 'Football', postType: 'guide' })], NOW, ['AFL']);
  assert.throws(
    () => assertNoSportSlugClash('au', clash),
    /sport page for 'AFL' and the post 'afl' would both be \/au\/afl/,
  );
  assert.doesNotThrow(() => assertNoSportSlugClash('au', editionListing([post('afl-round-5-tips')], NOW)));
});

test('upcoming previews are grouped by the day they start in the edition zone, not the UTC day', () => {
  const days = groupByDay(
    [
      preview('thu-evening', '2026-11-19T08:30:00Z'),
      // 10:30 on Friday in Sydney is still Thursday in UTC.
      preview('fri-morning', '2026-11-19T23:30:00Z'),
      preview('fri-evening', '2026-11-20T08:35:00Z'),
      preview('unscheduled', '2026-11-20T08:35:00Z', { eventStartsAt: null }),
    ],
    SYDNEY,
  );
  assert.deepEqual(
    days.map(({ day, previews }) => ({ day, previews: slugs(previews) })),
    [
      { day: 'Thu 19 Nov 2026', previews: ['thu-evening'] },
      { day: 'Fri 20 Nov 2026', previews: ['fri-morning', 'fri-evening'] },
      { day: null, previews: ['unscheduled'] },
    ],
  );
});
