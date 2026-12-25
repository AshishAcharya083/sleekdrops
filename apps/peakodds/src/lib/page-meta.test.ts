import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bettingCountry } from '../data/betting-apps.ts';
import { bettingAppsPages } from './betting-app-pages.ts';
import { calculatorPage } from '../data/calculators.ts';
import { getEdition } from '../data/editions.ts';
import { bettingAppsMeta, calculatorMeta, editionHomeMeta, pageMeta, postMeta, roundMeta, sportMeta } from './page-meta.ts';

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

test('a post is titled by the page title builder and described by its own dek, or the builder when it has none', () => {
  const post = { title: 'Why backing the favourite every time still loses', description: 'The margin, worked through.' };
  assert.deepEqual(postMeta({ name: 'Australia' }, post), {
    title: 'Why backing the favourite every time still loses | PunterGang Australia',
    description: 'The margin, worked through.',
  });
  assert.equal(
    postMeta({ name: 'Global' }, { ...post, description: '' }).description,
    'Why backing the favourite every time still loses, from the PunterGang Global edition.',
  );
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
