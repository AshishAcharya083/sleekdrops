import { test } from 'node:test';
import assert from 'node:assert/strict';
import { excerpt, plural } from './format.ts';

test('plural uses the singular only for exactly one', () => {
  assert.equal(plural(0, 'item'), '0 items');
  assert.equal(plural(1, 'item'), '1 item');
  assert.equal(plural(2, 'item'), '2 items');
  assert.equal(plural(3, 'resolved ASIN', 'resolved ASINs'), '3 resolved ASINs');
});

test('a long text is cut after a whole word, and says so', () => {
  assert.equal(excerpt('Nothing backs it.', 17), 'Nothing backs it.');
  assert.equal(excerpt('Nothing backs it. There is more.', 20), 'Nothing backs it…', 'no stop before the ellipsis');
  assert.equal(excerpt('Nothing backs (it) at all.', 20), 'Nothing backs (it)…');
  assert.equal(excerpt('It fell by 40% - or so it says.', 18), 'It fell by 40%…');
  assert.equal(excerpt('two  lines\nas one', 40), 'two lines as one');
  assert.equal(excerpt('https://example.com/a-long-address', 10), 'https://e…', 'one word longer than the room');
  assert.equal(excerpt('- https://example.com/a-long-address', 10), '- https:/…', 'nor a dash and a word that long');
});
