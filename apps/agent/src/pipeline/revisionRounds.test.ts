// What maxRevisionRounds says when a stored value fails the check: one warn
// line naming the platform and the rejected value, and the default of 2.
import '../db/noDatabase.js';
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordingLogger } from '../lib/recordingLogger.js';
import { MAX_REVISION_ROUNDS_SETTING, maxRevisionRounds } from './revisionRounds.js';

/** maxRevisionRounds over a platform whose stored setting is `stored`, with the lines it logged. */
async function readWith(stored: unknown) {
  const { log, lines } = recordingLogger();
  const rounds = await maxRevisionRounds('sleekdrops', {
    log,
    getSetting: (async (_platformId: string, key: string, fallback: unknown) => {
      assert.equal(key, MAX_REVISION_ROUNDS_SETTING);
      return stored === undefined ? fallback : stored;
    }) as never,
  });
  return { rounds, lines };
}

test('an out-of-range stored value is replaced by the default and a warn line names the platform and the value', async () => {
  const { rounds, lines } = await readWith(9);
  assert.equal(rounds, 2);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].level, 'warn');
  assert.deepEqual(lines[0].fields, {
    operation: 'max_revision_rounds',
    outcome: 'fallback',
    platform_id: 'sleekdrops',
    setting: 'max_revision_rounds',
    rejected_value: '9',
    default_applied: 2,
  });
});

test('a stored value that is not a number is replaced by the default and logged', async () => {
  const { rounds, lines } = await readWith('three');
  assert.equal(rounds, 2);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].fields.rejected_value, '"three"');
});

test('a malformed stored value is cut short in the warn line', async () => {
  const { lines } = await readWith({ rounds: 'x'.repeat(500) });
  assert.ok(String(lines[0].fields.rejected_value).length <= 40);
});

test('a valid stored value is returned as it is and nothing is logged', async () => {
  for (const stored of [0, 3, 5]) {
    const { rounds, lines } = await readWith(stored);
    assert.equal(rounds, stored);
    assert.deepEqual(lines, []);
  }
});

test('no stored value gives the default and nothing is logged', async () => {
  const { rounds, lines } = await readWith(undefined);
  assert.equal(rounds, 2);
  assert.deepEqual(lines, []);
});
