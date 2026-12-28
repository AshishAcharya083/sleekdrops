import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordsOf } from './words.js';

test('two spellings of one word are the same word', () => {
  assert.deepEqual(wordsOf('Batteries, boxes & THE Citroën’s glass 5G TVs'), ['battery', 'box', 'the', 'citroen', 's', 'glass', '5g', 'tvs']);
  assert.deepEqual(wordsOf('Fold 8 versus Flip 8'), wordsOf('fold 8 v flip 8'));
  assert.deepEqual(wordsOf(' … '), []);
});
