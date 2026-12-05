import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMonetisationMode, MONETISATION_MODES } from './types.js';

test('the monetisation modes are the ones the admin panel mirrors', () => {
  // The same literal list is pinned in apps/admin/src/platform.test.ts.
  assert.deepEqual(MONETISATION_MODES, ['amazon', 'betting', 'none']);
});

test('only a known monetisation mode is accepted', () => {
  for (const mode of MONETISATION_MODES) assert.equal(isMonetisationMode(mode), true);
  for (const value of ['bookmaker', 'Amazon', '', null, undefined]) assert.equal(isMonetisationMode(value), false);
});

