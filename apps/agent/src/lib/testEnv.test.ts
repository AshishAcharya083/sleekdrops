import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from './testEnv.js';

const KEY = 'TEST_ENV_PROBE';

test('a synchronous run sees the overrides and leaves the environment as it found it', () => {
  process.env[KEY] = 'before';
  const seen = withEnv({ [KEY]: 'during' }, () => process.env[KEY]);
  assert.equal(seen, 'during');
  assert.equal(process.env[KEY], 'before');
  delete process.env[KEY];
});

test('an asynchronous run keeps the overrides until its promise settles', async () => {
  const pending = withEnv({ [KEY]: 'during' }, async () => {
    await Promise.resolve();
    return process.env[KEY];
  });
  assert.equal(process.env[KEY], 'during');
  assert.equal(await pending, 'during');
  assert.equal(process.env[KEY], undefined);
});

test('an undefined override deletes the key, and a run that throws still restores it', () => {
  process.env[KEY] = 'before';
  assert.throws(() =>
    withEnv({ [KEY]: undefined }, () => {
      assert.equal(process.env[KEY], undefined);
      throw new Error('boom');
    }),
  );
  assert.equal(process.env[KEY], 'before');
  delete process.env[KEY];
});
