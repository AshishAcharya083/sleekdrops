// config.ts reads the environment once when it loads, so each case has its own
// file: the first import in a process fixes the values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from './lib/testEnv.js';

const { config } = await withEnv(
  { POLL_MS: '-1', WORKER_CONCURRENCY: '1.5', DOTENV_CONFIG_PATH: '/nonexistent/.env', DOTENV_CONFIG_QUIET: 'true' },
  () => import('./config.js'),
);

test('a negative POLL_MS falls back to polling every 5000 ms', () => {
  assert.equal(config.pollMs, 5000);
});

test('a fractional WORKER_CONCURRENCY falls back to 2 stages at once', () => {
  assert.equal(config.workerConcurrency, 2);
});
