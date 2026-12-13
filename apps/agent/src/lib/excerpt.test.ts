import { test } from 'node:test';
import assert from 'node:assert/strict';
import { excerpt } from './excerpt.js';

test('excerpt collapses whitespace and keeps text within the limit whole', () => {
  assert.equal(excerpt('  A lean,\n\tnot   a certainty. ', 40), 'A lean, not a certainty.');
});

test('excerpt cuts text over the limit and marks the cut', () => {
  const cut = excerpt('The Swans are a certainty at the line this week.', 20);
  assert.equal(cut, 'The Swans are a cer…');
  assert.equal(cut.length, 20);
});
