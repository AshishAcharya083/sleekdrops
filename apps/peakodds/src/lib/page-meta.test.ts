import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bettingCountry } from '../data/betting-apps.ts';
import { bettingAppsPages } from './betting-app-pages.ts';
import { calculatorPage } from '../data/calculators.ts';
import { getEdition } from '../data/editions.ts';
import { bettingAppsMeta, calculatorMeta, editionHomeMeta, pageMeta, postKeywords, postMeta, roundMeta, sportMeta } from './page-meta.ts';

test('a page title and description name the page first, then the site and edition', () => {
  assert.deepEqual(
    pageMeta({ name: 'Australia' }, { heading: 'Football, Round 5', summary: 'Football Round 5 previews' }),
    {
      title: 'Football, Round 5 | PunterGang Australia',
      description: 'Football Round 5 previews, from the PunterGang Australia edition.',
    },
  );
  assert.equal(pageMeta({ name: 'Global' }, { heading: 'Tennis', summary: 'x' }).title, 'Tennis | PunterGang Global');
});

test("an edition home's title and description name the edition's lead sports, previews and tips", () => {
  assert.deepEqual(editionHomeMeta(getEdition('au')), {
    title: 'AFL, NRL and Cricket betting previews and tips | PunterGang Australia',
    description:
      'AFL, NRL and cricket previews and tips with the chance every price implies, plus betting guides and calculators, from the PunterGang Australia edition.',
  });
  assert.equal(editionHomeMeta(getEdition('global')).title, 'Football and Tennis betting previews and tips | PunterGang Global');
});

test('a sport and a round page name the sport, the round and what the page offers', () => {
  const au = getEdition('au');
  assert.deepEqual(sportMeta(au, { name: 'Rugby Union' }), {
    title: 'Rugby Union betting previews and tips | PunterGang Australia',
    description:
      'Rugby Union previews and tips with the chance every price implies, plus rugby union betting guides, from the PunterGang Australia edition.',
  });
  assert.deepEqual(roundMeta(au, { name: 'AFL' }, { name: 'Round 5' }), {
    title: 'AFL Round 5 previews and tips | PunterGang Australia',
    description: 'AFL Round 5 previews and tips, with the chance every price implies, from the PunterGang Australia edition.',
  });
});

test('the search-facing descriptions fit a search result without truncation', () => {
  const sports = ['AFL', 'NRL', 'Cricket', 'Football', 'Rugby Union', 'Basketball', 'Tennis', 'Golf', 'NFL', 'Combat Sports'];
  const descriptions = [
    ...['au', 'global'].map((id) => editionHomeMeta(getEdition(id as 'au' | 'global')).description),
    ...sports.map((name) => sportMeta(getEdition('global'), { name }).description),
  ];
  for (const description of descriptions) assert.ok(description.length <= 160, `${description.length}: ${description}`);
});

test("a calculator page is titled by the page title builder and described by its own copy", () => {
  const page = calculatorPage('au', 'lay-calculator');
  assert.deepEqual(calculatorMeta(getEdition('au'), page), { title: `${page.title} | PunterGang Australia`, description: page.description });
});

test('a post that already names a betting term keeps its own title and dek', () => {
  const post = { title: 'Why backing the favourite every time still loses at odds-on', description: 'The margin on every bet, worked through.', sport: 'AFL', postType: 'guide' } as const;
  assert.deepEqual(postMeta({ name: 'Australia' }, post), {
    title: 'Why backing the favourite every time still loses at odds-on | PunterGang Australia',
    description: 'The margin on every bet, worked through.',
  });
  assert.equal(postMeta({ name: 'Global' }, { ...post, title: 'Swans v Cats tips' }).title, 'Swans v Cats tips | PunterGang Global');
  assert.equal(postMeta({ name: 'Global' }, { ...post, title: 'Three bets to avoid' }).title, 'Three bets to avoid | PunterGang Global');
});

test("a short title without a betting term gains its sport and format's term after it", () => {
  assert.equal(postMeta({ name: 'Global' }, { title: 'Series score', description: 'Level at one-all.', sport: 'Cricket', postType: 'article' }).title, 'Series score: cricket betting preview | PunterGang Global');
  assert.equal(postMeta({ name: 'Global' }, { title: 'Grand Final: injuries', description: 'x odds', sport: 'AFL', postType: 'preview' }).title, 'Grand Final: injuries - AFL betting tips | PunterGang Global');
  assert.equal(postMeta({ name: 'Global' }, { title: 'How Golf majors work', description: 'x odds', sport: 'Golf', postType: 'guide' }).title, 'How Golf majors work: betting guide | PunterGang Global');
});

test('a title too long for its first term takes the first shorter term that keeps the search title within 60 characters', () => {
  const boxingDay = postMeta({ name: 'Global' }, { title: 'Boxing Day Test: day one', description: 'x odds', sport: 'Cricket', postType: 'preview' }).title;
  assert.equal(boxingDay, 'Boxing Day Test: day one - cricket odds | PunterGang Global');
  const adelaide = postMeta({ name: 'Global' }, { title: 'Series score after Adelaide', description: 'x odds', sport: 'Cricket', postType: 'article' }).title;
  assert.equal(adelaide, 'Series score after Adelaide: betting | PunterGang Global');
  for (const title of [boxingDay, adelaide]) assert.ok(title.length <= 60, `${title.length}: ${title}`);
});

test('a question leads with the first term that fits, and a title no term fits leads with its first term so a cut result shows it', () => {
  assert.equal(postMeta({ name: 'Global' }, { title: 'Who wins?', description: 'x odds', sport: 'Tennis', postType: 'preview' }).title, 'Tennis betting tips: Who wins? | PunterGang Global');
  assert.equal(
    postMeta({ name: 'Global' }, { title: 'Who wins the Bledisloe Cup?', description: 'x odds', sport: 'Rugby Union', postType: 'preview' }).title,
    'Odds: Who wins the Bledisloe Cup? | PunterGang Global',
  );
  const title = 'Trans-Tasman Trophy series score after the Boxing Day Test';
  assert.equal(
    postMeta({ name: 'Australia' }, { title, description: 'Level at one-all.', sport: 'Cricket', postType: 'article' }).title,
    `Cricket betting preview: ${title} | PunterGang Australia`,
  );
  assert.equal(
    postMeta({ name: 'Global' }, { title: 'Rugby Union: who wins the Bledisloe?', description: 'x odds', sport: 'Rugby Union', postType: 'article' }).title,
    'Betting preview - Rugby Union: who wins the Bledisloe? | PunterGang Global',
  );
});

test('a dek without a betting term leads with the term once, and a post with no dek is described by its search title', () => {
  const post = { title: 'Series score', description: 'Level at one-all with the MCG to come.', sport: 'Cricket', postType: 'article' } as const;
  assert.equal(postMeta({ name: 'Australia' }, post).description, 'Cricket betting preview: Level at one-all with the MCG to come.');
  assert.equal(
    postMeta({ name: 'Global' }, { ...post, description: '' }).description,
    'Series score: cricket betting preview, from the PunterGang Global edition.',
  );
  assert.equal(postMeta({ name: 'Global' }, { ...post, title: 'Series score odds', description: '' }).description, 'Series score odds, from the PunterGang Global edition.');
});

test('a dek too long for the term is cut at a word so the description fits a search result', () => {
  const description = 'New Zealand lead the series after a 77-run win in Adelaide, so Australia must win at the MCG to keep the Trans-Tasman Trophy alive into the new year.';
  const meta = postMeta({ name: 'Australia' }, { title: 'Series score', description, sport: 'Cricket', postType: 'article' });
  assert.equal(meta.description, 'Cricket betting preview: New Zealand lead the series after a 77-run win in Adelaide, so Australia must win at the MCG to keep the Trans-Tasman Trophy alive…');
  assert.ok(meta.description.length <= 160, String(meta.description.length));
});

test('a sport counts as named in a title only as whole words', () => {
  assert.equal(postMeta({ name: 'Global' }, { title: 'Second half fade', description: 'x odds', sport: 'AFL', postType: 'article' }).title, 'Second half fade: AFL betting preview | PunterGang Global');
});

test("a post's keywords name its sport with its format's betting searches", () => {
  assert.deepEqual(postKeywords({ sport: 'AFL', postType: 'preview' }), ['AFL betting tips', 'AFL betting preview', 'AFL odds']);
  assert.deepEqual(postKeywords({ sport: 'Cricket', postType: 'article' }), ['Cricket betting preview', 'Cricket betting', 'Cricket odds']);
  assert.deepEqual(postKeywords({ sport: 'Tennis', postType: 'guide' }), ['Tennis betting guide', 'Tennis betting tips', 'Tennis odds']);
});

test('every best-betting-apps page has its own title, description and canonical path', () => {
  const metas = bettingAppsPages().map(bettingAppsMeta);
  assert.equal(metas.length, 21);
  for (const field of ['title', 'description', 'canonicalPath'] as const) {
    assert.equal(new Set(metas.map((meta) => meta[field])).size, metas.length, `two pages share a ${field}`);
  }
});

test('the All, Global country and AU country pages are titled and described in their own edition', () => {
  assert.deepEqual(bettingAppsMeta({ kind: 'all' }), {
    title: 'Best betting apps by country | PunterGang Global',
    description:
      "The licensed betting apps in 20 regulated countries, each from its regulator's public register, with the legal age and where to get help, from the PunterGang Global edition.",
    canonicalPath: '/global/best-betting-apps',
  });
  const spain = bettingCountry('spain');
  assert.deepEqual(bettingAppsMeta({ kind: 'country', country: spain }), {
    title: 'Best betting apps in Spain | PunterGang Global',
    description: `The ${spain.apps.length} betting apps licensed in Spain, ranked, with the DGOJ register, the 18+ minimum age and where to get help, from the PunterGang Global edition.`,
    canonicalPath: '/global/best-betting-apps/spain',
  });
  const australia = bettingAppsMeta({ kind: 'country', country: bettingCountry('australia') });
  assert.equal(australia.title, 'Best betting apps in Australia | PunterGang Australia');
  assert.equal(australia.canonicalPath, '/au/best-betting-apps');
  assert.match(bettingAppsMeta({ kind: 'country', country: bettingCountry('kenya') }).description, /^Why no betting app is listed in Kenya for now/);
  assert.match(bettingAppsMeta({ kind: 'country', country: bettingCountry('new-zealand') }).description, /^The one betting operator licensed in New Zealand/);
  assert.match(bettingAppsMeta({ kind: 'country', country: bettingCountry('canada') }).description, /, with the AGCO and iGO register, /);
});
