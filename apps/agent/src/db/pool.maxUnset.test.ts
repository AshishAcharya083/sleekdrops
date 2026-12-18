// config.ts reads the environment once when it loads, so each pool size case
// has its own file: the first import in a process fixes the value. Nothing here
// opens a connection.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from '../lib/testEnv.js';

const { pool } = await withEnv(
  { DEVTEAM_DB_POOL_MAX: undefined, DOTENV_CONFIG_PATH: '/nonexistent/.env', DOTENV_CONFIG_QUIET: 'true' },
  () => import('./pool.js'),
);

after(async () => {
  await pool.end();
});

test('an unset DEVTEAM_DB_POOL_MAX leaves the pool at 10 connections', () => {
  assert.equal(pool.options.max, 10);
});
