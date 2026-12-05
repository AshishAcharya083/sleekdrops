import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SLEEKDROPS_PLATFORM_ID } from './index.js';

test('the platform id matches the id the SleekDrops site build filters its content by', () => {
  assert.equal(SLEEKDROPS_PLATFORM_ID, 'sleekdrops');
});
