import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bettingCountry } from '../data/betting-apps.ts';
import { FIXED_PAGES_UPDATED } from '../data/site.ts';
import type { PeakOddsPost } from './posts.ts';
import { sitemapLastmods } from './sitemap.ts';

const NOW = new Date('2026-12-25T00:00:00Z');

function post(overrides: Partial<PeakOddsPost> & Pick<PeakOddsPost, 'slug' | 'pubDate'>): PeakOddsPost {
  return {
    title: 'Swans v Cats, Round 5',
    description: '',
    sport: 'AFL',
    postType: 'preview',
    editionId: 'au',
    tags: [],
    sources: [],
    updatedDate: null,
    eventStartsAt: null,
    oddsAsAt: null,
    body: '',
    heroImage: null,
    art: null,
    ...overrides,
  };
}

const POSTS = [
  post({ slug: 'swans-v-cats', pubDate: '2026-12-18', updatedDate: '2026-12-21' }),
  post({ slug: 'lions-v-hawks', title: 'Lions v Hawks, Round 4', pubDate: '2026-12-19' }),
  post({ slug: 'ashes-first-test', title: 'Ashes First Test', sport: 'Cricket', pubDate: '2026-12-22' }),
  post({ slug: 'how-odds-work', title: 'How odds work', sport: 'Football', postType: 'guide', editionId: 'global', pubDate: '2026-12-10' }),
];

test("a post's lastmod is its updated day, or its published day when it was never revised", () => {
  const lastmods = sitemapLastmods(POSTS, NOW);
  assert.equal(lastmods.get('/au/swans-v-cats'), '2026-12-21');
  assert.equal(lastmods.get('/au/lions-v-hawks'), '2026-12-19');
  assert.equal(lastmods.get('/global/how-odds-work'), '2026-12-10');
});

test("a listing's lastmod is the newest of the posts it lists, from both editions", () => {
  const lastmods = sitemapLastmods(POSTS, NOW);
  assert.equal(lastmods.get('/au'), '2026-12-22');
  assert.equal(lastmods.get('/au/afl'), '2026-12-21');
  assert.equal(lastmods.get('/au/afl/round-5'), '2026-12-21');
  assert.equal(lastmods.get('/au/afl/round-4'), '2026-12-19');
  assert.equal(lastmods.get('/global'), '2026-12-22');
  assert.equal(lastmods.get('/global/afl/round-5'), '2026-12-21');
  assert.equal(lastmods.get('/au/football'), '2026-12-10');
});

test('a sport or edition with no posts yet, and every page built from code alone, takes the fixed pages day', () => {
  const lastmods = sitemapLastmods(POSTS, NOW);
  for (const path of ['/global/golf', '/au/golf', '/au/privacy', '/global/advertise', '/au/flexi-calculator', '/global/lucky-15-calculator']) {
    assert.equal(lastmods.get(path), FIXED_PAGES_UPDATED, path);
  }
  assert.equal(sitemapLastmods([], NOW).get('/global'), FIXED_PAGES_UPDATED);
});

test('a best-betting-apps page takes the day its countries were last checked', () => {
  const ireland = bettingCountry('ireland');
  const australia = bettingCountry('australia');
  const lastmods = sitemapLastmods([], NOW, [{ ...ireland, lastChecked: '2026-11-02' }, { ...australia, lastChecked: '2026-12-01' }]);
  assert.equal(lastmods.get('/global/best-betting-apps/ireland'), '2026-11-02');
  assert.equal(lastmods.get('/au/best-betting-apps'), '2026-12-01');
  assert.equal(lastmods.get('/global/best-betting-apps'), '2026-12-01');
});

test('a path the site does not build has no lastmod', () => {
  assert.equal(sitemapLastmods(POSTS, NOW).get('/au/no-such-post'), undefined);
});
