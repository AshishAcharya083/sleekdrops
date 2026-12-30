import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertNoSportSlugClash,
  editionListing,
  emptyRoundTitle,
  dayMarker,
  groupByDay,
  ownEditionFirst,
  postRound,
  sportCounts,
  sportInSentence,
  sportsColumns,
  SPORT_FILLS,
  sportFill,
  sportSlug,
  startWords,
  ticketStubTime,
  type EditionListing,
  type SportListing,
} from './listing.ts';
import type { PeakOddsPost } from './posts.ts';
import { SITE_SPORTS } from '../data/site.ts';

const SYDNEY = { id: 'au', locale: 'en-AU', timeZone: 'Australia/Sydney' } as const;
const NOW = new Date('2026-11-18T00:00:00Z');

function post(slug: string, fields: Partial<PeakOddsPost> = {}): PeakOddsPost {
  return {
    slug,
    title: slug,
    description: '',
    sport: 'Football',
    postType: 'preview',
    editionId: 'au',
    tags: [],
    sources: [],
    pubDate: '2026-11-10',
    updatedDate: null,
    eventStartsAt: null,
    oddsAsAt: null,
    body: '',
    heroImage: null,
    art: null,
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
    'au',
  );
  assert.deepEqual(slugs(listing.upcoming), ['sooner', 'later', 'no-start-yet']);
  assert.deepEqual(slugs(sport(listing, 'Football').expired), ['started-now', 'last-week']);
  assert.deepEqual([...listing.expiredSlugs].sort(), ['last-week', 'started-now']);
  assert.deepEqual(slugs(listing.reading), ['guide']);
});

test('sports with posts come first, most posts first, then the other sports the site covers, each with an empty page', () => {
  const listing = editionListing(
    [
      preview('a', '2026-11-20T08:00:00Z', { sport: 'Tennis' }),
      preview('b', '2026-11-20T08:00:00Z', { sport: 'Cricket' }),
      post('c', { sport: 'Cricket', postType: 'article' }),
      post('d', { sport: 'Darts', postType: 'guide' }),
    ],
    NOW,
    'au',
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

test('an edition with no posts and no other sports lists no sports', () => {
  assert.deepEqual(editionListing([], NOW, 'au', []).sports, []);
});

test('every sport the site covers gets a page, even one no edition has published', () => {
  const listing = editionListing([post('a', { sport: 'Cricket', postType: 'guide' })], NOW, 'au');
  assert.deepEqual(
    listing.sports.map((item) => item.name),
    ['Cricket', 'AFL', 'Basketball', 'Combat Sports', 'Football', 'Golf', 'NFL', 'NRL', 'Rugby Union', 'Tennis'],
  );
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
    'au',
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
    'au',
  );
  const rounds = sport(listing, 'Football').rounds;
  assert.deepEqual(
    rounds.map(({ slug, expired }) => ({ slug, expired })),
    [
      { slug: 'round-6', expired: false },
      { slug: 'round-5', expired: false },
      { slug: 'round-4', expired: true },
    ],
  );
  const [round6, round5, round4] = rounds;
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

test('rounds with no start yet sit in round order above or below the dated rounds of their series', () => {
  const listing = editionListing(
    [
      preview('r4', '2026-11-13T08:35:00Z', { tags: ['Round 4'] }),
      preview('r5', '2026-11-20T08:35:00Z', { tags: ['Round 5'] }),
      post('r7-talk', { postType: 'article', tags: ['Round 7'], pubDate: '2026-11-10' }),
      post('r6-talk', { postType: 'article', tags: ['Round 6'], pubDate: '2026-11-12' }),
      post('r3-talk', { postType: 'article', tags: ['Round 3'], pubDate: '2026-11-17' }),
    ],
    NOW,
    'au',
  );
  assert.deepEqual(
    sport(listing, 'Football').rounds.map(({ slug }) => slug),
    ['round-7', 'round-6', 'round-5', 'round-4', 'round-3'],
  );
});

test('a round page with articles but no previews says no previews yet, not nothing at all', () => {
  const listing = editionListing(
    [post('r6-talk', { postType: 'article', tags: ['Round 6'] })],
    NOW,
    'au',
  );
  const [round6] = sport(listing, 'Football').rounds;
  assert.equal(emptyRoundTitle(round6), 'No Round 6 previews yet');
  assert.equal(emptyRoundTitle({ name: 'Round 6', reading: [] }), 'Nothing in Round 6 yet');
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
    'au',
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
  const clash = editionListing([post('afl', { sport: 'Football', postType: 'guide' })], NOW, 'au', ['AFL']);
  assert.throws(
    () => assertNoSportSlugClash('au', clash),
    /sport page for 'AFL' and the post 'afl' would both be \/au\/afl/,
  );
  assert.doesNotThrow(() => assertNoSportSlugClash('au', editionListing([post('afl-round-5-tips')], NOW, 'au')));
});

test("an edition's own posts come first, then the other edition's, each group in the order given", () => {
  const posts = [
    post('global-newest', { editionId: 'global' }),
    post('au-newer'),
    post('global-older', { editionId: 'global' }),
    post('au-older'),
  ];
  assert.deepEqual(slugs(ownEditionFirst(posts, 'au')), ['au-newer', 'au-older', 'global-newest', 'global-older']);
  assert.deepEqual(slugs(ownEditionFirst(posts, 'global')), ['global-newest', 'global-older', 'au-newer', 'au-older']);
  assert.deepEqual(ownEditionFirst([], 'au'), []);
});

test('every list of an edition holds both editions\' posts, its own first', () => {
  const posts = [
    post('global-guide', { editionId: 'global', postType: 'guide', pubDate: '2026-11-17' }),
    post('au-guide', { postType: 'guide', pubDate: '2026-11-16' }),
    preview('global-round-5-sooner', '2026-11-19T08:00:00Z', { editionId: 'global', tags: ['Round 5'] }),
    preview('au-round-5-later', '2026-11-20T08:00:00Z', { tags: ['Round 5'] }),
    preview('global-started', '2026-11-17T08:00:00Z', { editionId: 'global', tags: ['Round 4'] }),
    preview('au-started-earlier', '2026-11-16T08:00:00Z', { tags: ['Round 4'] }),
    post('global-round-5-notes', { editionId: 'global', postType: 'article', tags: ['Round 5'], pubDate: '2026-11-15' }),
    post('au-round-5-notes', { postType: 'article', tags: ['Round 5'], pubDate: '2026-11-14' }),
  ];
  const au = editionListing(posts, NOW, 'au');
  const football = sport(au, 'Football');
  assert.deepEqual(slugs(au.reading), ['au-guide', 'au-round-5-notes', 'global-guide', 'global-round-5-notes']);
  assert.deepEqual(slugs(football.upcoming), ['au-round-5-later', 'global-round-5-sooner']);
  assert.deepEqual(slugs(football.expired), ['au-started-earlier', 'global-started']);
  const round5 = football.rounds.find((round) => round.slug === 'round-5');
  assert.deepEqual(slugs(round5?.previews ?? []), ['au-round-5-later', 'global-round-5-sooner']);
  assert.deepEqual(slugs(round5?.reading ?? []), ['au-round-5-notes', 'global-round-5-notes']);
  assert.equal(round5?.lastPreviewStartsAt?.toISOString(), '2026-11-20T08:00:00.000Z', 'a round expires at its last start, whatever the order');
  assert.deepEqual(slugs(au.upcoming), ['global-round-5-sooner', 'au-round-5-later'], 'the games board keeps start order for its days');

  const global = editionListing(posts, NOW, 'global');
  assert.deepEqual(slugs(sport(global, 'Football').upcoming), ['global-round-5-sooner', 'au-round-5-later']);
  assert.deepEqual(slugs(global.reading), ['global-guide', 'global-round-5-notes', 'au-guide', 'au-round-5-notes']);
});

test('only the edition\'s own posts can clash with its sport pages', () => {
  const otherEdition = editionListing([post('afl', { editionId: 'global', postType: 'guide' })], NOW, 'au', ['AFL']);
  assert.doesNotThrow(() => assertNoSportSlugClash('au', otherEdition));
  assert.throws(() => assertNoSportSlugClash('global', otherEdition), /would both be \/global\/afl/);
});

test("each day of upcoming previews lists the edition's own first, in the edition's zone", () => {
  const previews = [
    // 08:00 Saturday in Sydney, still Friday in UTC.
    preview('global-fri-utc', '2026-11-20T21:00:00Z', { editionId: 'global' }),
    preview('au-sat-sooner', '2026-11-21T02:00:00Z'),
    preview('global-sat', '2026-11-21T04:00:00Z', { editionId: 'global' }),
    preview('au-sat-later', '2026-11-21T06:00:00Z'),
    preview('global-unscheduled', '2026-11-21T06:00:00Z', { editionId: 'global', eventStartsAt: null }),
    preview('au-unscheduled', '2026-11-21T06:00:00Z', { eventStartsAt: null }),
  ];
  const byDay = (edition: Parameters<typeof groupByDay>[1]) =>
    groupByDay(previews, edition).map(({ day, previews: dayPreviews }) => [day?.key ?? null, slugs(dayPreviews)]);
  assert.deepEqual(byDay(SYDNEY), [
    ['2026-11-21', ['au-sat-sooner', 'au-sat-later', 'global-fri-utc', 'global-sat']],
    [null, ['au-unscheduled', 'global-unscheduled']],
  ]);
  assert.deepEqual(byDay({ id: 'global', locale: 'en-GB', timeZone: 'UTC' }), [
    ['2026-11-20', ['global-fri-utc']],
    ['2026-11-21', ['global-sat', 'au-sat-sooner', 'au-sat-later']],
    [null, ['global-unscheduled', 'au-unscheduled']],
  ]);
  assert.deepEqual(groupByDay([], SYDNEY), []);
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
      {
        day: { weekday: 'Thursday', date: '19 Nov 2026', shortDate: '19 Nov', key: '2026-11-19' },
        previews: ['thu-evening'],
      },
      {
        day: { weekday: 'Friday', date: '20 Nov 2026', shortDate: '20 Nov', key: '2026-11-20' },
        previews: ['fri-morning', 'fri-evening'],
      },
      { day: null, previews: ['unscheduled'] },
    ],
  );
});

test('a day is marked Today or Tomorrow by the calendar day in the edition\'s zone', () => {
  // 09:00 on Saturday 19 Dec in Sydney is still Friday in UTC.
  const now = new Date('2026-12-18T22:00:00Z');
  assert.equal(dayMarker('2026-12-19', now, SYDNEY), 'Today');
  assert.equal(dayMarker('2026-12-20', now, SYDNEY), 'Tomorrow');
  assert.equal(dayMarker('2026-12-21', now, SYDNEY), null);
  assert.equal(dayMarker('2026-12-18', now, SYDNEY), null);
  assert.equal(dayMarker('2026-12-18', now, { timeZone: 'UTC' }), 'Today');
});

test('the day after the last of a month or year is marked Tomorrow', () => {
  assert.equal(dayMarker('2027-01-01', new Date('2026-12-31T12:00:00Z'), { timeZone: 'UTC' }), 'Tomorrow');
  assert.equal(dayMarker('2027-03-01', new Date('2027-02-28T12:00:00Z'), { timeZone: 'UTC' }), 'Tomorrow');
});

test('sports cards run in three columns when four would leave one card alone on the last row', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(sportsColumns),
    [3, 4, 3, 4, 3, 3, 4, 4, 3, 4],
  );
});

test('football codes kick off and every other sport starts', () => {
  for (const sport of ['Football', 'AFL', 'NRL', 'Rugby Union', 'NFL', 'Soccer']) {
    assert.deepEqual(startWords(sport), { upcoming: 'Kick-off', started: 'Kicked off' }, sport);
  }
  for (const sport of ['Tennis', 'Cricket', 'Golf', 'Combat Sports', 'Basketball', 'Horse Racing']) {
    assert.deepEqual(startWords(sport), { upcoming: 'Start', started: 'Started' }, sport);
  }
});

test('a ticket stub prints the start time and day in the edition zone, as the when line does', () => {
  const start = new Date('2026-12-19T08:15:00Z');
  assert.deepEqual(ticketStubTime(start, { locale: 'en-AU', timeZone: 'Australia/Sydney' }), { time: '19:15', day: 'Sat 19' });
  assert.deepEqual(ticketStubTime(start, { locale: 'en-GB', timeZone: 'UTC' }), { time: '08:15', day: 'Sat 19' });
  // 23:30 UTC is already the next morning in Sydney.
  const late = new Date('2026-12-19T23:30:00Z');
  assert.deepEqual(ticketStubTime(late, { locale: 'en-AU', timeZone: 'Australia/Sydney' }), { time: '10:30', day: 'Sun 20' });
  assert.deepEqual(ticketStubTime(late, { locale: 'en-GB', timeZone: 'UTC' }), { time: '23:30', day: 'Sat 19' });
});

test('a sport reads in lower case mid-sentence, except an abbreviation', () => {
  assert.equal(sportInSentence('Rugby Union'), 'rugby union');
  assert.equal(sportInSentence('AFL'), 'AFL');
});

test('every site sport has its own fill, and any other sport is coloured paper', () => {
  assert.deepEqual(
    SITE_SPORTS.filter((name) => !Object.hasOwn(SPORT_FILLS, sportSlug(name))),
    [],
  );
  assert.equal(new Set(Object.values(SPORT_FILLS)).size, SITE_SPORTS.length);
  assert.equal(sportFill('Cricket'), 'var(--sport-cricket)');
  assert.equal(sportFill(' Rugby  Union '), 'var(--sport-rugby-union)');
  assert.equal(sportFill('Darts'), 'var(--sport-other)');
  assert.equal(sportFill('constructor'), 'var(--sport-other)');
  assert.equal(sportFill(''), 'var(--sport-other)');
});
