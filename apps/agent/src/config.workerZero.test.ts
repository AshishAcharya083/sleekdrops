// config.ts reads the environment once when it loads, so each case has its own
// file: the first import in a process fixes the values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from './lib/testEnv.js';

const { config } = await withEnv(
  { POLL_MS: '0', WORKER_CONCURRENCY: '0', DOTENV_CONFIG_PATH: '/nonexistent/.env', DOTENV_CONFIG_QUIET: 'true' },
  () => import('./config.js'),
);

test('a zero POLL_MS falls back to polling every 5000 ms', () => {
  assert.equal(config.pollMs, 5000);
});

test('a zero WORKER_CONCURRENCY falls back to 2 stages at once', () => {
  assert.equal(config.workerConcurrency, 2);
});
