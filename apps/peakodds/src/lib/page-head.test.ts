import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editionListing } from './listing.ts';
import { ALL_EDITIONS, editionAlternates, listingEditions, openGraphLocale, postEditions } from './page-head.ts';
import type { PeakOddsPost } from './posts.ts';

test('a page on both editions names each copy by its locale, then the Global copy as x-default', () => {
  assert.deepEqual(editionAlternates(ALL_EDITIONS, 'afl', 'round-5'), [
    { hreflang: 'en-AU', href: '/au/afl/round-5' },
    { hreflang: 'en-GB', href: '/global/afl/round-5' },
    { hreflang: 'x-default', href: '/global/afl/round-5' },
  ]);
  assert.deepEqual(editionAlternates(['global', 'au']), [
    { hreflang: 'en-AU', href: '/au' },
    { hreflang: 'en-GB', href: '/global' },
    { hreflang: 'x-default', href: '/global' },
  ]);
});

test('a page on one edition, or none, names no copies', () => {
  assert.deepEqual(editionAlternates(['au'], 'flexi-calculator'), []);
  assert.deepEqual(editionAlternates([], 'privacy'), []);
});

test('a post has a copy on another edition only where that edition has a post at the same slug', () => {
  const posts = [
    { editionId: 'au', slug: 'how-odds-work' },
    { editionId: 'global', slug: 'how-odds-work' },
    { editionId: 'au', slug: 'swans-v-cats' },
  ] as const;
  assert.deepEqual(postEditions(posts, 'how-odds-work'), ['au', 'global']);
  assert.deepEqual(postEditions(posts, 'swans-v-cats'), ['au']);
});

function post(editionId: PeakOddsPost['editionId'], sport: string, title: string): PeakOddsPost {
  return {
    slug: `${editionId}-${title.toLowerCase().replace(/\W+/g, '-')}`,
    title,
    description: '',
    sport,
    postType: 'preview',
    editionId,
    tags: [],
    sources: [],
    pubDate: '2026-12-20',
    updatedDate: null,
    eventStartsAt: null,
    oddsAsAt: null,
    body: '',
    heroImage: null,
    art: null,
  };
}

test('a sport page is on every edition that lists the sport, and a round page only where both editions list that round', () => {
  const now = new Date('2026-12-25T00:00:00Z');
  const listings = new Map([
    ['au', editionListing([post('au', 'Cricket', 'Ashes First Test preview'), post('au', 'Cricket', 'Ashes Second Test preview')], now)],
    ['global', editionListing([post('global', 'Cricket', 'Ashes First Test: the toss')], now)],
  ] as const);
  assert.deepEqual(listingEditions(listings, 'cricket'), ['au', 'global']);
  assert.deepEqual(listingEditions(listings, 'golf'), ['au', 'global'], 'a sport with no posts still has its page');
  assert.deepEqual(listingEditions(listings, 'cricket', 'first-test'), ['au', 'global']);
  assert.deepEqual(listingEditions(listings, 'cricket', 'second-test'), ['au']);
});

test('og:locale writes the edition locale with an underscore', () => {
  assert.equal(openGraphLocale({ locale: 'en-AU' }), 'en_AU');
  assert.equal(openGraphLocale({ locale: 'en-GB' }), 'en_GB');
});
