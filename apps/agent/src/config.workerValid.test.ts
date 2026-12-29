// config.ts reads the environment once when it loads, so each case has its own
// file: the first import in a process fixes the values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from './lib/testEnv.js';

const { config } = await withEnv(
  { POLL_MS: '1000', WORKER_CONCURRENCY: '3', DOTENV_CONFIG_PATH: '/nonexistent/.env', DOTENV_CONFIG_QUIET: 'true' },
  () => import('./config.js'),
);

test('a valid POLL_MS is kept', () => {
  assert.equal(config.pollMs, 1000);
});

test('a valid WORKER_CONCURRENCY is kept', () => {
  assert.equal(config.workerConcurrency, 3);
});
