import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMonetisationMode, MONETISATION_MODES, offersDeals } from './types.js';
import { peakoddsSeed } from './peakodds/index.js';
import { sleekdropsSeed } from './sleekdrops/index.js';

test('the monetisation modes are the ones the admin panel mirrors', () => {
  // The same literal list is pinned in apps/admin/src/platform.test.ts.
  assert.deepEqual(MONETISATION_MODES, ['amazon', 'betting', 'none']);
});

test('only a known monetisation mode is accepted', () => {
  for (const mode of MONETISATION_MODES) assert.equal(isMonetisationMode(mode), true);
  for (const value of ['bookmaker', 'Amazon', '', null, undefined]) assert.equal(isMonetisationMode(value), false);
});

test('SleekDrops offers deals and PunterGang does not', () => {
  assert.equal(offersDeals(sleekdropsSeed.platform.monetisation), true);
  assert.equal(offersDeals(peakoddsSeed.platform.monetisation), false);
  assert.equal(offersDeals('none'), false);
});
