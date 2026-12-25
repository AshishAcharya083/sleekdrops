import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEdition } from '../data/editions.ts';
import { editionCardFacts } from './edition-picker.ts';

const SYDNEY_SUMMER = new Date('2026-12-19T02:00:00Z');
const SYDNEY_WINTER = new Date('2026-07-01T02:00:00Z');

test('the Australian card names its lead sports in a sentence and its zone by season', () => {
  assert.deepEqual(editionCardFacts(getEdition('au'), SYDNEY_SUMMER), { zone: 'AEDT', sports: 'AFL, NRL, cricket and more' });
  assert.equal(editionCardFacts(getEdition('au'), SYDNEY_WINTER).zone, 'AEST');
});

test('the Global card reads UTC all year', () => {
  assert.deepEqual(editionCardFacts(getEdition('global'), SYDNEY_SUMMER), { zone: 'UTC', sports: 'Football, tennis and more' });
  assert.equal(editionCardFacts(getEdition('global'), SYDNEY_WINTER).zone, 'UTC');
});

test('an edition with one lead sport still ends with and more', () => {
  assert.equal(editionCardFacts({ ...getEdition('global'), leadSports: ['Golf'] }, SYDNEY_SUMMER).sports, 'Golf and more');
});
