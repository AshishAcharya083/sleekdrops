import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plural } from './format.ts';

test('plural uses the singular only for exactly one', () => {
  assert.equal(plural(0, 'item'), '0 items');
  assert.equal(plural(1, 'item'), '1 item');
  assert.equal(plural(2, 'item'), '2 items');
  assert.equal(plural(3, 'resolved ASIN', 'resolved ASINs'), '3 resolved ASINs');
});
