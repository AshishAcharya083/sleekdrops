import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearSettingsCaches, SETTINGS_CACHE_TTL_MS, settingsCache } from './settingsCache.js';

test('a cached value is reused until the TTL passes, then loaded again', async () => {
  let clock = 0;
  let loads = 0;
  const cache = settingsCache<string, number>({ now: () => clock });
  const load = async () => ++loads;

  assert.equal(await cache.get('sleekdrops', load), 1);
  clock = SETTINGS_CACHE_TTL_MS - 1;
  assert.equal(await cache.get('sleekdrops', load), 1);
  clock = SETTINGS_CACHE_TTL_MS;
  assert.equal(await cache.get('sleekdrops', load), 2);
});

test('clearing the settings caches drops every cache, and a load already running is not kept', async () => {
  const first = settingsCache<string, string>();
  const second = settingsCache<string, string>();
  await first.get('key', async () => 'old');
  await second.get('key', async () => 'old');

  let finishSlowLoad: (value: string) => void = () => {};
  const slowLoad = first.get('other', () => new Promise<string>((resolve) => (finishSlowLoad = resolve)));
  clearSettingsCaches();
  finishSlowLoad('read before the save');
  assert.equal(await slowLoad, 'read before the save');

  assert.equal(await first.get('key', async () => 'new'), 'new');
  assert.equal(await second.get('key', async () => 'new'), 'new');
  assert.equal(await first.get('other', async () => 'read after the save'), 'read after the save');
});
