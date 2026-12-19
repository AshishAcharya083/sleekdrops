import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heraStorage } from './hera-storage.ts';
import type { VisitStorage } from './visit.ts';

function mapStorage(): VisitStorage & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, value),
    removeItem: (key) => void entries.delete(key),
  };
}

test('Hera storage reads, writes and removes through the backing store', () => {
  const backing = mapStorage();
  const store = heraStorage(() => backing);
  store.setItem('devteam_analytics.distinct_id', 'abc');
  assert.equal(store.getItem('devteam_analytics.distinct_id'), 'abc');
  store.removeItem('devteam_analytics.distinct_id');
  assert.equal(backing.entries.size, 0);
});

test('Hera storage never throws when storage is blocked, missing or full', () => {
  const blocked = heraStorage(() => {
    throw new DOMException('denied', 'SecurityError');
  });
  assert.equal(blocked.getItem('k'), null);
  assert.doesNotThrow(() => blocked.setItem('k', 'v'));
  assert.doesNotThrow(() => blocked.removeItem('k'));

  const missing = heraStorage(() => null);
  assert.equal(missing.getItem('k'), null);
  assert.doesNotThrow(() => missing.setItem('k', 'v'));

  const full = heraStorage(() => ({
    getItem: () => null,
    setItem: () => {
      throw new DOMException('full', 'QuotaExceededError');
    },
    removeItem: () => undefined,
  }));
  assert.doesNotThrow(() => full.setItem('k', 'v'));
});

test('after withdraw, writes are dropped while reads and removals still work', () => {
  const backing = mapStorage();
  const store = heraStorage(() => backing);
  store.setItem('devteam_analytics.queue', '[1]');
  store.withdraw();
  store.setItem('devteam_analytics.queue', '[1,2]');
  store.setItem('devteam_analytics.distinct_id', 'abc');
  assert.equal(store.getItem('devteam_analytics.queue'), '[1]');
  assert.equal(backing.entries.has('devteam_analytics.distinct_id'), false);
  store.removeItem('devteam_analytics.queue');
  assert.equal(backing.entries.size, 0);
});
