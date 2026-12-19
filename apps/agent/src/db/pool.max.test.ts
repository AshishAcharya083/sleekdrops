// config.ts reads the environment once when it loads, so each pool size case
// has its own file: the first import in a process fixes the value. Nothing here
// opens a connection.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from '../lib/testEnv.js';

const { pool } = await withEnv(
  { DATABASE_POOL_MAX: '5', DEVTEAM_DB_POOL_MAX: '7', DOTENV_CONFIG_QUIET: 'true' },
  () => import('./pool.js'),
);

after(async () => {
  await pool.end();
});

test('DATABASE_POOL_MAX sets the largest number of connections the pool opens, over the figure Hera budgets', () => {
  assert.equal(pool.options.max, 5);
});
