import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plural } from './plural.js';

test('plural keeps the singular for one and adds an s, or the given plural, otherwise', () => {
  assert.equal(plural(1, 'round'), '1 round');
  assert.equal(plural(0, 'round'), '0 rounds');
  assert.equal(plural(2, 'entry', 'entries'), '2 entries');
});
