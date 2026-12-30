import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EDITIONS, type EditionId } from '../data/editions.ts';
import { SITE_SPORTS } from '../data/site.ts';
import { calculatorHref, calculatorRoutes } from './calculator-pages.ts';
import { editionListing, sportSlug } from './listing.ts';
import type { PeakOddsPost } from './posts.ts';
import { sectionsNav } from './sections-nav.ts';

const NOW = new Date('2026-11-18T00:00:00Z');

function post(editionId: EditionId, slug: string, fields: Partial<PeakOddsPost> = {}): PeakOddsPost {
  return {
    slug,
    title: slug,
    description: '',
    sport: 'AFL',
    postType: 'preview',
    editionId,
    tags: [],
    pubDate: '2026-11-10',
    updatedDate: null,
    eventStartsAt: new Date('2026-11-20T09:00:00Z'),
    oddsAsAt: null,
    body: '',
    heroImage: null,
    art: null,
    ...fields,
  };
}

function editionSports(editionId: EditionId) {
  const posts = [
    post(editionId, 'ashes-test-1-preview', { sport: 'Cricket', tags: ['Round 1'] }),
    post(editionId, 'ashes-test-2-preview', { sport: 'Cricket', tags: ['Round 2'] }),
    post(editionId, 'swans-v-lions-preview', { sport: 'AFL', tags: ['Round 5'] }),
    post(editionId, 'how-cricket-odds-work', { sport: 'Cricket', postType: 'guide', eventStartsAt: null }),
  ];
  return editionListing(posts, NOW, editionId).sports;
}

for (const { id } of EDITIONS) {
  test(`the ${id} Sections nav lists every edition sport in listing order, each linking its sport page`, () => {
    const sports = editionSports(id);
    const { sports: links } = sectionsNav(id, `/${id}`, sports);
    const expected = ['Cricket', 'AFL', 'Basketball', 'Combat Sports', 'Football', 'Golf', 'NFL', 'NRL', 'Rugby Union', 'Tennis'];
    assert.equal(expected.length, SITE_SPORTS.length);
    assert.deepEqual(
      links.map(({ label, href }) => ({ label, href })),
      expected.map((name) => ({ label: name, href: `/${id}/${sportSlug(name)}` })),
    );
  });

  test(`the ${id} Previews and Guides links land on the edition home's anchors, then the Bet calculator, then Betting apps on the All page`, () => {
    assert.deepEqual(sectionsNav(id, `/${id}/cookies`, editionSports(id)).main, [
      { label: 'Previews', href: `/${id}#games` },
      { label: 'Guides', href: `/${id}#guides` },
      { label: 'Bet calculator', href: `/${id}/bet-calculator`, current: undefined },
      { label: 'Betting apps', href: '/global/best-betting-apps', current: undefined },
    ]);
  });
}

test('each sport chip is filled with its own sport token', () => {
  const { sports } = sectionsNav('au', '/au', editionSports('au'));
  assert.equal(sports.find((sport) => sport.label === 'Cricket')?.fill, 'var(--sport-cricket)');
  assert.equal(sports.find((sport) => sport.label === 'Combat Sports')?.fill, 'var(--sport-combat-sports)');
});

function currentChips(editionId: EditionId, path: string) {
  return sectionsNav(editionId, path, editionSports(editionId))
    .sports.filter((sport) => sport.current)
    .map(({ label, current }) => ({ label, current }));
}

test('a sport page marks its own chip as the current page', () => {
  for (const path of ['/au/afl', '/au/afl.html', '/au/afl/']) {
    assert.deepEqual(currentChips('au', path), [{ label: 'AFL', current: 'page' }], path);
  }
});

test('a round, a preview or a guide within a sport marks that sport chip as current', () => {
  for (const path of ['/global/cricket/round-2.html', '/global/ashes-test-1-preview.html', '/global/how-cricket-odds-work']) {
    assert.deepEqual(currentChips('global', path), [{ label: 'Cricket', current: 'true' }], path);
  }
});

test('the edition home, a trust page, the 404 page and the other edition mark no sport chip', () => {
  for (const path of ['/au', '/au.html', '/au/cookies', '/404.html', '/global/afl', '/global/swans-v-lions-preview']) {
    assert.deepEqual(currentChips('au', path), [], path);
  }
});

test('the Betting apps link is the current page on the built All page and current within on a built country page', () => {
  const link = (editionId: EditionId, pathname: string) =>
    sectionsNav(editionId, pathname, editionSports(editionId)).main.find((section) => section.label === 'Betting apps');
  assert.equal(link('global', '/global/best-betting-apps.html')?.current, 'page');
  assert.equal(link('global', '/global/best-betting-apps/ireland.html')?.current, 'true');
  assert.equal(link('au', '/au/best-betting-apps.html')?.current, 'true');
  assert.equal(link('au', '/au/afl.html')?.current, undefined);
});

test('the Bet calculator link lands on a calculator page each edition builds', () => {
  for (const { id } of EDITIONS) {
    const href = sectionsNav(id, `/${id}`, editionSports(id)).main.find((section) => section.label === 'Bet calculator')?.href;
    const built = calculatorRoutes('bet').map(({ edition, page }) => calculatorHref(edition.id, page));
    assert.ok(href !== undefined && built.includes(href), `${id}: ${href}`);
  }
});

test('the Bet calculator link is the current page on the built main calculator and current within on every other calculator', () => {
  const link = (editionId: EditionId, pathname: string) =>
    sectionsNav(editionId, pathname, editionSports(editionId)).main.find((section) => section.label === 'Bet calculator');
  assert.equal(link('au', '/au/bet-calculator.html')?.current, 'page');
  assert.equal(link('global', '/global/bet-calculator')?.current, 'page');
  for (const path of ['/global/lucky-15-calculator.html', '/global/lay-calculator', '/global/odds-calculator.html']) {
    assert.equal(link('global', path)?.current, 'true', path);
  }
  assert.equal(link('au', '/au/flexi-calculator.html')?.current, 'true');
  assert.equal(link('au', '/au/lucky-15-calculator.html')?.current, undefined, 'the AU edition has no Lucky 15 page');
  assert.equal(link('global', '/global/afl.html')?.current, undefined);
});
