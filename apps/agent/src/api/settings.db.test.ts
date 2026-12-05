// The engine keys through /api/settings as the panel saves them: entered under
// one site, used by every site. A database of this file's own, because the
// shared credentials are read by every suite that checks for a Claude token.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { call, TEST_ADMIN_TOKEN } from './testClient.js';

const scratch = scratchDatabase('agent_settings_api');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}
process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN;
// With no key in the environment, a cleared admin key leaves an engine unconfigured.
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_GENAI_USE_VERTEXAI;

const { pool, q } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { visionJson } = await import('../llm/genai.js');
const { createApp } = await import('./server.js');

import type { GenaiClient } from '../llm/genai.js';
import type { EngineStatus, LlmSettings } from '../llm/index.js';

/** The fields of a GET or PUT /api/settings reply these tests read. */
interface SettingsReply {
  publish_mode?: unknown;
  llm: LlmSettings;
  engines: EngineStatus;
}

const app = createApp();

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const saveSettings = (platform: string, body: object) =>
  call<SettingsReply>(app, platform, '/api/settings', { method: 'PUT', body });

/** The engine-key fields any site's own `llm` row still holds. */
async function keysInSiteRows(): Promise<string[]> {
  const rows = await q<{ field: string }>(
    `SELECT DISTINCT field FROM settings, jsonb_object_keys(value) AS field
      WHERE key = 'llm' AND field IN ('gemini_api_key', 'claude_token')`,
  );
  return rows.map((row) => row.field);
}

test('keys saved under one site read back and make the engines ready under the other', { skip }, async () => {
  const saved = await saveSettings('sleekdrops', {
    llm: { gemini_api_key: 'AIza-shared', claude_token: 'sk-ant-oat-shared', prose_engine: 'claude' },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.engines.claude.configured, true);

  const peakodds = await call<SettingsReply>(app, 'peakodds', '/api/settings');
  assert.equal(peakodds.status, 200);
  assert.equal(peakodds.body.llm.gemini_api_key, 'AIza-shared');
  assert.equal(peakodds.body.llm.claude_token, 'sk-ant-oat-shared');
  assert.deepEqual(peakodds.body.engines, {
    claude: { configured: true, source: 'admin-settings' },
    gemini: { configured: true, source: 'admin-settings' },
  });
  assert.deepEqual(await keysInSiteRows(), []);
});

test("model choices and the engine toggle stay each site's own, and a save that names no key keeps it", { skip }, async () => {
  const saved = await saveSettings('peakodds', { llm: { gemini_model: 'gemini-2.5-pro', prose_engine: 'gemini' } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.llm, {
    gemini_model: 'gemini-2.5-pro',
    prose_engine: 'gemini',
    gemini_api_key: 'AIza-shared',
    claude_token: 'sk-ant-oat-shared',
  });

  const sleekdrops = await call<SettingsReply>(app, 'sleekdrops', '/api/settings');
  assert.equal(sleekdrops.body.llm.prose_engine, 'claude');
  assert.equal(sleekdrops.body.llm.gemini_model, undefined);
});

test('an emptied key is cleared for every site, which falls back to the environment', { skip }, async () => {
  const saved = await saveSettings('peakodds', { llm: { gemini_api_key: '', claude_token: '' } });
  assert.equal(saved.status, 200);

  for (const site of ['sleekdrops', 'peakodds']) {
    const { body } = await call<SettingsReply>(app, site, '/api/settings');
    assert.equal(body.llm.claude_token, undefined, site);
    assert.equal(body.llm.gemini_api_key, undefined, site);
    assert.deepEqual(body.engines, {
      claude: { configured: false, source: null },
      gemini: { configured: false, source: null },
    });
  }
  assert.deepEqual(await keysInSiteRows(), []);
});

test('an llm value of the wrong shape is refused before anything is saved', { skip }, async () => {
  const refused = await call<{ error: string }>(app, 'sleekdrops', '/api/settings', {
    method: 'PUT',
    body: { publish_mode: 'draft', llm: { claude_token: 'sk-ant-oat-refused', prose_engine: 'gpt' } },
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /^llm\.prose_engine: /);

  const { body } = await call<SettingsReply>(app, 'sleekdrops', '/api/settings');
  assert.equal(body.llm.claude_token, undefined);
  assert.notEqual(body.publish_mode, 'draft');
});

test('a changed Gemini key reaches image work without a restart', { skip }, async () => {
  const keysUsed: Array<string | undefined> = [];
  const createClient = ({ apiKey }: { apiKey?: string }): GenaiClient => {
    keysUsed.push(apiKey);
    return { models: { generateContent: async () => ({ text: '{"usable": true}' }) } };
  };
  const vet = () =>
    visionJson('gemini-2.5-flash', { data: Buffer.from('jpeg'), mimeType: 'image/jpeg' }, 'Usable?', {
      createClient,
    });

  await saveSettings('sleekdrops', { llm: { gemini_api_key: 'AIza-first' } });
  assert.deepEqual(await vet(), { usable: true });
  await saveSettings('peakodds', { llm: { gemini_api_key: 'AIza-second' } });
  await vet();

  assert.deepEqual(keysUsed, ['AIza-first', 'AIza-second']);
});
