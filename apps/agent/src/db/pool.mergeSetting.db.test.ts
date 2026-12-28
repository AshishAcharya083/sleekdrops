// mergeSetting against the migrated database: one platform's JSONB object
// setting changed field by field, every other field kept as stored.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const { reachable, skip } = await import('./testDb.js');
const { getSetting, mergeSetting, pool, q, setSetting } = await import('./pool.js');
const { settingsCache } = await import('../lib/settingsCache.js');
const { seedPlatforms } = await import('../platform/profiles.js');

if (reachable) await seedPlatforms();

/** A settings key no other suite, or an earlier run, has written. */
const key = `merge_setting_test_${randomUUID().slice(0, 8)}`;

after(async () => {
  if (reachable) await q('DELETE FROM settings WHERE key = $1', [key]);
  await pool.end();
});

test('a merge writes the fields given, removes the fields named and keeps every other field', { skip }, async () => {
  await setSetting('sleekdrops', key, { enabled: true, daily_target: 5, note: 'keep me' });

  await mergeSetting('sleekdrops', key, { daily_target: 12 }, ['enabled']);

  assert.deepEqual(await getSetting('sleekdrops', key, null), { daily_target: 12, note: 'keep me' });
});

test("a merge creates a missing setting from the fields given and leaves another platform's row alone", { skip }, async () => {
  await setSetting('peakodds', key, { enabled: false });
  await q("DELETE FROM settings WHERE key = $1 AND platform_id = 'sleekdrops'", [key]);

  await mergeSetting('sleekdrops', key, { enabled: true }, []);

  assert.deepEqual(await getSetting('sleekdrops', key, null), { enabled: true });
  assert.deepEqual(await getSetting('peakodds', key, null), { enabled: false });
});

test('a merge replaces a stored value that is not an object', { skip }, async () => {
  await setSetting('sleekdrops', key, 3);

  await mergeSetting('sleekdrops', key, { daily_target: 4 }, []);

  assert.deepEqual(await getSetting('sleekdrops', key, null), { daily_target: 4 });
});

test('a merge drops settings-derived caches, so the next read sees the change', { skip }, async () => {
  await setSetting('sleekdrops', key, { daily_target: 1 });
  const cache = settingsCache<string, unknown>();
  const read = () => cache.get(key, () => getSetting('sleekdrops', key, null));
  assert.deepEqual(await read(), { daily_target: 1 });

  await mergeSetting('sleekdrops', key, { daily_target: 2 }, []);

  assert.deepEqual(await read(), { daily_target: 2 });
});
