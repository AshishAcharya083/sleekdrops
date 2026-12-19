import { test } from 'node:test';
import assert from 'node:assert/strict';
import { platformEnvName } from './envName.js';

test("a platform's variable is its id in upper snake case, then the purpose", () => {
  assert.equal(platformEnvName('peakodds', 'DEV_SITE_URL'), 'PEAKODDS_DEV_SITE_URL');
  assert.equal(platformEnvName('sleekdrops', 'DEV_SITE_URL'), 'SLEEKDROPS_DEV_SITE_URL');
  // As migration 020 builds it in SQL: a hyphen in the id becomes an underscore.
  assert.equal(platformEnvName('odds-1a2b', 'CONTENT_DATABASE_URL'), 'ODDS_1A2B_CONTENT_DATABASE_URL');
});
