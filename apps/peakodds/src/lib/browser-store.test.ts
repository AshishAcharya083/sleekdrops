import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from './browser-fakes.ts';
import { clearStore, guardedStore, prefixedStore } from './browser-store.ts';

test('a guarded store reads back what it wrote', () => {
  const storage = memoryStorage();
  const guarded = guardedStore(() => storage);
  guarded.setItem('a', '1');
  assert.equal(guarded.getItem('a'), '1');
  assert.deepEqual(guarded.keys(), ['a']);
  guarded.removeItem('a');
  assert.equal(guarded.getItem('a'), null);
});

test('blocked storage reads as empty and ignores writes instead of throwing', () => {
  const blocked = guardedStore(() => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  });
  assert.equal(blocked.getItem('a'), null);
  assert.doesNotThrow(() => blocked.setItem('a', '1'));
  assert.doesNotThrow(() => blocked.removeItem('a'));
  assert.deepEqual(blocked.keys(), []);
});

test('clearing a prefixed store removes its keys and leaves every other key', () => {
  const storage = memoryStorage();
  const shared = guardedStore(() => storage);
  shared.setItem('peakodds_consent', 'kept');
  const analytics = prefixedStore(shared, 'peakodds_analytics.');
  analytics.setItem('distinct_id', 'abc');
  analytics.setItem('queue', '[]');
  assert.equal(shared.getItem('peakodds_analytics.distinct_id'), 'abc');
  assert.deepEqual(analytics.keys().sort(), ['distinct_id', 'queue']);

  clearStore(analytics);

  assert.deepEqual(shared.keys(), ['peakodds_consent']);
});
