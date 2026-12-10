// Migration 024 against a database of this file's own: built up to 023 with
// each platform holding its own copy of the engine keys, saved at different
// times, then migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const SHARED_SETTINGS_MIGRATION = '024_shared_settings.sql';

const scratch = scratchDatabase('agent_shared_settings');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { insertPeakOddsBeforeBetting } = await import('./testFixtures.js');

async function seedLlmRow(platformId: string, value: object, updatedAt: string): Promise<void> {
  await q(
    `INSERT INTO settings (platform_id, key, value, updated_at) VALUES ($1, 'llm', $2::jsonb, $3)
     ON CONFLICT (platform_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [platformId, JSON.stringify(value), updatedAt],
  );
}

before(async () => {
  if (!reachable) return;
  await migrate({ before: SHARED_SETTINGS_MIGRATION });
  await insertPeakOddsBeforeBetting();
  // SleekDrops saved last, but with its Gemini key emptied: PeakOdds' older
  // key is still the newest one anybody actually entered.
  await seedLlmRow(
    'sleekdrops',
    { gemini_api_key: '', claude_token: 'sk-ant-oat-newer', claude_model: 'claude-opus-5', prose_engine: 'claude' },
    '2026-11-20T09:00:00Z',
  );
  await seedLlmRow(
    'peakodds',
    { gemini_api_key: 'AIza-peakodds', claude_token: 'sk-ant-oat-older', gemini_model: 'gemini-2.5-pro', prose_engine: 'gemini' },
    '2026-11-02T09:00:00Z',
  );
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

async function sharedCredentials(): Promise<unknown> {
  const rows = await q<{ value: unknown }>("SELECT value FROM shared_settings WHERE key = 'llm_credentials'");
  return rows[0]?.value;
}

async function llmRows(): Promise<Array<{ platform_id: string; value: unknown; updated_at: Date }>> {
  return q("SELECT platform_id, value, updated_at FROM settings WHERE key = 'llm' ORDER BY platform_id");
}

test('each engine key carries over from the newest platform row that holds one', { skip }, async () => {
  assert.deepEqual(await sharedCredentials(), {
    gemini_api_key: 'AIza-peakodds',
    claude_token: 'sk-ant-oat-newer',
  });
});

test('platform rows keep their model choices and engine toggle but no longer hold a key', { skip }, async () => {
  const rows = await llmRows();
  assert.deepEqual(
    rows.map(({ platform_id, value }) => ({ platform_id, value })),
    [
      { platform_id: 'peakodds', value: { gemini_model: 'gemini-2.5-pro', prose_engine: 'gemini' } },
      { platform_id: 'sleekdrops', value: { claude_model: 'claude-opus-5', prose_engine: 'claude' } },
    ],
  );
});

test('running the migration again changes nothing', { skip }, async () => {
  const credentials = await sharedCredentials();
  const rows = await llmRows();
  const sql = readFileSync(new URL(`./migrations/${SHARED_SETTINGS_MIGRATION}`, import.meta.url), 'utf8');
  await pool.query(sql);
  assert.deepEqual(await sharedCredentials(), credentials);
  assert.deepEqual(await llmRows(), rows);
});
