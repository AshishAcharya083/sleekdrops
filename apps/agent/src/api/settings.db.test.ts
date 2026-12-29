// The engine keys through /api/settings as the panel saves them: entered under
// one site, used by every site, and never read back - a reply says whether
// each one is set and where from, nothing of its value. A database of this
// file's own, because the shared credentials are read by every suite that
// checks for a Claude token.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { captureConsole } from '../lib/captureConsole.js';
import { call, TEST_OPERATOR_AUTH } from './testClient.js';

const scratch = scratchDatabase('agent_settings_api');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}
// With no key in the environment, a cleared admin key leaves an engine unconfigured.
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.CODEX_AUTH_JSON;
delete process.env.OPENAI_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.GOOGLE_GENAI_USE_VERTEXAI;

const { pool, q } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { PLATFORM_SEEDS, seedPlatforms } = await import('../platform/profiles.js');
const { generateImage } = await import('../llm/genai.js');
const { llmCredentials, platformImageModel, replaceStoredCodexLogin } = await import('../llm/index.js');
const { createApp } = await import('./server.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { maxRevisionRounds } = await import('../pipeline/revisionRounds.js');

import type { GenaiClient } from '../llm/genai.js';
import type { CredentialKey, CredentialStatus, EngineStatus, LlmSettings } from '../llm/index.js';
import type { AgentEvent } from '../lib/productEvents.js';

/** The fields of a GET or PUT /api/settings reply these tests read. */
interface SettingsReply {
  publish_mode?: unknown;
  auto_articles_per_day?: unknown;
  explainer_rotation?: unknown;
  llm: LlmSettings;
  llm_credentials: Record<CredentialKey, CredentialStatus>;
  engines: EngineStatus;
}

const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });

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

const readSettings = (platform: string) => call<SettingsReply>(app, platform, '/api/settings');

const CREDENTIALS = ['gemini_api_key', 'claude_token', 'anthropic_api_key', 'codex_auth', 'openai_api_key'] as const;

/** The engine-key fields any site's own `llm` row still holds. */
async function keysInSiteRows(): Promise<string[]> {
  const rows = await q<{ field: string }>(
    `SELECT DISTINCT field FROM settings, jsonb_object_keys(value) AS field
      WHERE key = 'llm' AND field = ANY($1)`,
    [CREDENTIALS],
  );
  return rows.map((row) => row.field);
}

/** The credential fields a reply's `llm` carries. There must never be any. */
const credentialFields = (llm: LlmSettings): string[] =>
  Object.keys(llm).filter((key) => (CREDENTIALS as readonly string[]).includes(key));

const saved = { set: true, source: 'admin-settings' } as const;
const unset = { set: false, source: null } as const;

test('keys saved under one site are reported set, and make the engines ready, under the other', { skip }, async () => {
  const reply = await saveSettings('sleekdrops', {
    llm: { gemini_api_key: 'AIza-shared', claude_token: 'sk-ant-oat-shared', prose_engine: 'claude' },
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.body.engines.claude.configured, true);

  const peakodds = await readSettings('peakodds');
  assert.equal(peakodds.status, 200);
  assert.deepEqual(credentialFields(peakodds.body.llm), []);
  assert.deepEqual(peakodds.body.llm_credentials, {
    gemini_api_key: saved,
    claude_token: saved,
    anthropic_api_key: unset,
    codex_auth: unset,
    openai_api_key: unset,
  });
  assert.deepEqual(peakodds.body.engines, {
    claude: { configured: true, source: 'admin-settings', auth: 'subscription' },
    gemini: { configured: true, source: 'admin-settings' },
    codex: { configured: false, source: null },
  });
  assert.deepEqual(await llmCredentials(), { gemini_api_key: 'AIza-shared', claude_token: 'sk-ant-oat-shared' });
  assert.deepEqual(await keysInSiteRows(), []);
});

test("model choices, sign-in choices and the engine toggle stay each site's own, and a save that names no key keeps it", { skip }, async () => {
  const reply = await saveSettings('peakodds', {
    llm: { gemini_model: 'gemini-2.5-pro', prose_engine: 'gemini', claude_auth: 'api_key' },
  });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body.llm, { gemini_model: 'gemini-2.5-pro', prose_engine: 'gemini', claude_auth: 'api_key' });
  assert.equal(reply.body.llm_credentials.claude_token.set, true, 'a save that names no key keeps it');
  // PeakOdds now signs Claude in with an API key, and none is set anywhere.
  assert.deepEqual(reply.body.engines.claude, { configured: false, source: null });

  const sleekdrops = await readSettings('sleekdrops');
  assert.equal(sleekdrops.body.llm.prose_engine, 'claude');
  assert.equal(sleekdrops.body.llm.gemini_model, undefined);
  assert.equal(sleekdrops.body.llm.claude_auth, undefined);
  assert.deepEqual(sleekdrops.body.engines.claude, { configured: true, source: 'admin-settings', auth: 'subscription' });
});

test('an emptied key is cleared for every site, which falls back to the environment', { skip }, async () => {
  const reply = await saveSettings('peakodds', { llm: { gemini_api_key: '', claude_token: '' } });
  assert.equal(reply.status, 200);

  for (const site of ['sleekdrops', 'peakodds']) {
    const { body } = await readSettings(site);
    assert.equal(body.llm_credentials.claude_token.set, false, site);
    assert.equal(body.llm_credentials.gemini_api_key.set, false, site);
    assert.deepEqual(body.engines, {
      claude: { configured: false, source: null },
      gemini: { configured: false, source: null },
      codex: { configured: false, source: null },
    });
  }
  assert.deepEqual(await llmCredentials(), {});
  assert.deepEqual(await keysInSiteRows(), []);
});

test('the Anthropic key, the ChatGPT login and the OpenAI key are shared and cleared like the others', { skip }, async () => {
  const login = JSON.stringify({ tokens: { refresh_token: 'rt-shared-login' } });
  await saveSettings('sleekdrops', {
    llm: { anthropic_api_key: 'sk-ant-api-shared', codex_auth: login, openai_api_key: 'sk-proj-shared' },
  });
  const peakodds = await readSettings('peakodds');
  assert.equal(peakodds.body.llm_credentials.anthropic_api_key.source, 'admin-settings');
  assert.equal(peakodds.body.llm_credentials.codex_auth.source, 'admin-settings');
  assert.equal(peakodds.body.llm_credentials.openai_api_key.source, 'admin-settings');
  // No subscription token is set, so Claude signs in with the API key.
  assert.deepEqual(peakodds.body.engines.claude, { configured: true, source: 'admin-settings', auth: 'api_key' });
  assert.deepEqual(await keysInSiteRows(), []);

  await saveSettings('peakodds', { llm: { anthropic_api_key: '', codex_auth: '', openai_api_key: '' } });
  for (const site of ['sleekdrops', 'peakodds']) {
    const { body } = await readSettings(site);
    for (const key of ['anthropic_api_key', 'codex_auth', 'openai_api_key'] as const) {
      assert.deepEqual(body.llm_credentials[key], unset, `${site} ${key}`);
    }
  }
  assert.deepEqual(await llmCredentials(), {});
});

test('codex is an article engine, ready only with a credential of the kind the site chose', { skip }, async () => {
  const login = JSON.stringify({ tokens: { refresh_token: 'rt-codex-login' } });
  const chosen = await saveSettings('sleekdrops', {
    llm: { prose_engine: 'codex', codex_auth_mode: 'api_key', codex_model: 'gpt-6.2-astra', codex_auth: login },
  });
  assert.equal(chosen.status, 200);
  assert.equal(chosen.body.llm.prose_engine, 'codex');
  assert.equal(chosen.body.llm.codex_model, 'gpt-6.2-astra');
  assert.deepEqual(chosen.body.engines.codex, { configured: false, source: null }, 'a login is not an API key');

  const keyed = await saveSettings('sleekdrops', {
    llm: { prose_engine: 'codex', codex_auth_mode: 'api_key', openai_api_key: 'sk-proj-codex' },
  });
  assert.deepEqual(keyed.body.engines.codex, { configured: true, source: 'admin-settings', auth: 'api_key' });
  assert.equal(keyed.body.llm_credentials.codex_auth.set, true, 'the login a save leaves out is kept');

  const subscription = await saveSettings('sleekdrops', { llm: { prose_engine: 'codex' } });
  assert.deepEqual(
    subscription.body.engines.codex,
    { configured: true, source: 'admin-settings', auth: 'subscription' },
    'left unset, a login outranks an API key',
  );
  await saveSettings('sleekdrops', { llm: { prose_engine: 'claude', codex_auth: '', openai_api_key: '' } });
});

test('no reply ever carries a credential value, nor any part of one', { skip }, async () => {
  const values = {
    gemini_api_key: 'AIzaQx7Wv9Bn3Lm5Kp2Rt8Ys4',
    claude_token: 'sk-ant-oat01-Hj6Df2Gs8Ka4Lz1Xc9',
    anthropic_api_key: 'sk-ant-api03-Pq3Wn7Ev5Rb9Ty2Um6',
    codex_auth: JSON.stringify({ tokens: { access_token: 'eyJhbGciOi.Zx8Cv4Bn6Mm2', refresh_token: 'rtNw5Qe1Rt7Yu3Io9' } }),
    openai_api_key: 'sk-proj-Ka8Sd4Fg2Hj6Kl0Zx5',
  };
  const replies = [await saveSettings('sleekdrops', { llm: values }), await readSettings('sleekdrops'), await readSettings('peakodds')];

  // Every 8-character window of every value, the login's own tokens included.
  const fragments = Object.values(values)
    .flatMap((value) => [value, ...Object.values(JSON.parse(values.codex_auth).tokens as Record<string, string>)])
    .flatMap((value) => Array.from({ length: Math.max(0, value.length - 7) }, (_, i) => value.slice(i, i + 8)))
    .filter((fragment) => /[0-9]/.test(fragment) && /[A-Z]/.test(fragment));
  for (const reply of replies) {
    assert.equal(reply.status, 200);
    const text = JSON.stringify(reply.body);
    assert.deepEqual(fragments.filter((fragment) => text.includes(fragment)), []);
    assert.deepEqual(credentialFields(reply.body.llm), []);
    for (const key of CREDENTIALS) assert.deepEqual(reply.body.llm_credentials[key], saved, key);
  }
  await saveSettings('sleekdrops', {
    llm: Object.fromEntries(CREDENTIALS.map((key) => [key, ''])),
  });
});

test('an llm value of the wrong shape is refused before anything is saved', { skip }, async () => {
  const refused = await call<{ error: string }>(app, 'sleekdrops', '/api/settings', {
    method: 'PUT',
    body: { publish_mode: 'draft', llm: { claude_token: 'sk-ant-oat-refused', prose_engine: 'gpt' } },
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /^llm\.prose_engine: /);

  const { body } = await readSettings('sleekdrops');
  assert.equal(body.llm_credentials.claude_token.set, false);
  assert.notEqual(body.publish_mode, 'draft');
});

test('a ChatGPT login that is not an auth.json is refused without being repeated', { skip }, async () => {
  const refused = await call<{ error: string }>(app, 'sleekdrops', '/api/settings', {
    method: 'PUT',
    body: { llm: { codex_auth: 'sk-proj-pasted-in-the-wrong-field' } },
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, 'llm.codex_auth: must be the contents of a Codex auth.json file');
  assert.equal((await readSettings('sleekdrops')).body.llm_credentials.codex_auth.set, false);
});

test('a refreshed ChatGPT login replaces only the login it was refreshed from', { skip }, async () => {
  const first = JSON.stringify({ tokens: { refresh_token: 'rt-first' } });
  const refreshed = JSON.stringify({ tokens: { refresh_token: 'rt-refreshed' } });
  const pasted = JSON.stringify({ tokens: { refresh_token: 'rt-pasted' } });
  await saveSettings('sleekdrops', { llm: { codex_auth: first, gemini_api_key: 'AIza-kept' } });

  assert.equal(await replaceStoredCodexLogin(first, refreshed), true);
  assert.deepEqual(await llmCredentials(), { codex_auth: refreshed, gemini_api_key: 'AIza-kept' });

  // An operator pasted a new login while a run held the old one.
  await saveSettings('peakodds', { llm: { codex_auth: pasted } });
  assert.equal(await replaceStoredCodexLogin(refreshed, JSON.stringify({ tokens: { refresh_token: 'rt-late' } })), false);
  assert.equal((await llmCredentials()).codex_auth, pasted);

  await saveSettings('sleekdrops', { llm: { codex_auth: '', gemini_api_key: '' } });
});

/** Wait until a statement on this file's database is waiting for a lock another transaction holds. */
async function untilBlocked(): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    const [{ waiting }] = await q<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail('the save never waited on the row - it did not write the shared credentials');
}

test('a save that names one key never puts back another one a Codex run changed meanwhile', { skip }, async () => {
  const before = JSON.stringify({ tokens: { refresh_token: 'rt-before-the-save' } });
  const refreshed = JSON.stringify({ tokens: { refresh_token: 'rt-refreshed-during-the-save' } });
  await saveSettings('sleekdrops', { llm: { codex_auth: before } });

  // A run saves its refreshed login and has not committed yet, while an
  // operator saves a Gemini key.
  const run = await pool.connect();
  try {
    await run.query('BEGIN');
    await run.query(
      `UPDATE shared_settings SET value = jsonb_set(value, '{codex_auth}', to_jsonb($1::text)) WHERE key = 'llm_credentials'`,
      [refreshed],
    );
    const saving = saveSettings('peakodds', { llm: { gemini_api_key: 'AIza-saved-meanwhile' } });
    await untilBlocked();
    await run.query('COMMIT');
    assert.equal((await saving).status, 200);
  } catch (err) {
    await run.query('ROLLBACK');
    throw err;
  } finally {
    run.release();
  }

  assert.deepEqual(await llmCredentials(), { codex_auth: refreshed, gemini_api_key: 'AIza-saved-meanwhile' });
  await saveSettings('sleekdrops', { llm: { codex_auth: '', gemini_api_key: '' } });
  assert.deepEqual(await llmCredentials(), {});
});

test('a changed Gemini key reaches image work without a restart', { skip }, async () => {
  const PICTURE = Buffer.from('png').toString('base64');
  const keysUsed: Array<string | undefined> = [];
  const createClient = ({ apiKey }: { apiKey?: string }): GenaiClient => {
    keysUsed.push(apiKey);
    return {
      models: {
        generateContent: async () => ({ candidates: [{ content: { parts: [{ inlineData: { data: PICTURE, mimeType: 'image/png' } }] } }] }),
        generateImages: async () => assert.fail('Nano Banana answers generateContent'),
      },
    };
  };
  const draw = () => generateImage('a kettle on a gas stove', 'gemini-2.5-flash-image', { createClient });

  await saveSettings('sleekdrops', { llm: { gemini_api_key: 'AIza-first' } });
  assert.equal((await draw()).data.toString('base64'), PICTURE);
  await saveSettings('peakodds', { llm: { gemini_api_key: 'AIza-second' } });
  await draw();

  assert.deepEqual(keysUsed, ['AIza-first', 'AIza-second']);
});

test("the image model is each site's own choice, and a site that never picks one stays on Nano Banana", { skip }, async () => {
  const reply = await saveSettings('peakodds', { llm: { image_model: 'imagen-4.0-generate-001' } });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body.llm, { image_model: 'imagen-4.0-generate-001' });
  assert.equal((await readSettings('peakodds')).body.llm.image_model, 'imagen-4.0-generate-001');
  assert.equal(await platformImageModel('peakodds'), 'imagen-4.0-generate-001');

  assert.equal((await readSettings('sleekdrops')).body.llm.image_model, undefined);
  assert.equal(await platformImageModel('sleekdrops'), 'gemini-2.5-flash-image');
  assert.deepEqual(await keysInSiteRows(), [], 'the image model is no credential');
  assert.equal('image_model' in (await llmCredentials()), false);
});

test('an image model outside the offered ones is refused before anything is saved', { skip }, async () => {
  const refused = await call<{ error: string }>(app, 'sleekdrops', '/api/settings', {
    method: 'PUT',
    body: { publish_mode: 'draft', llm: { image_model: 'dall-e-3' } },
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /^llm\.image_model: /);

  const { body } = await readSettings('sleekdrops');
  assert.equal(body.llm.image_model, undefined);
  assert.notEqual(body.publish_mode, 'draft');
});

test('daily_auto_topic_enabled is sent only by the save that switches daily publishing on', { skip }, async () => {
  const events: AgentEvent[] = [];
  const recordingApp = createApp({ operatorAuth: TEST_OPERATOR_AUTH, trackEvent: (event) => events.push(event) });
  const save = async (body: object) => {
    const reply = await call(recordingApp, 'peakodds', '/api/settings', { method: 'PUT', body });
    assert.equal(reply.status, 200);
    return events.splice(0);
  };
  const enabled = (articlesPerDay: number): AgentEvent[] => [
    {
      name: AGENT_EVENTS.dailyAutoTopicEnabled,
      distinctId: 'peakodds',
      properties: {
        platform_id: 'peakodds',
        articles_per_day: articlesPerDay,
        scout_interval_hours: 12,
        worker_enabled: false,
      },
    },
  ];

  assert.deepEqual(await save({ auto_articles_per_day: 0, publish_mode: 'approval' }), [], 'off stays off');
  assert.deepEqual(await save({ auto_articles_per_day: 2 }), [], 'publishing still needs a person');
  assert.deepEqual(
    await save({ publish_mode: 'auto', scout_interval_hours: 12, worker_enabled: false }),
    enabled(2),
    'auto publishing completes the switch, reported with the settings it left',
  );
  assert.deepEqual(await save({ auto_articles_per_day: 3 }), [], 'on stays on, whatever the number');
  assert.deepEqual(await save({ publish_mode: 'draft' }), [], 'switching it off sends nothing');
  assert.deepEqual(await save({ publish_mode: 'auto' }), enabled(3));

  await save({ auto_articles_per_day: 0 });
  const refused = await call(recordingApp, 'peakodds', '/api/settings', {
    method: 'PUT',
    body: { auto_articles_per_day: 1, publish_mode: 'sometimes' },
  });
  assert.equal(refused.status, 400);
  assert.deepEqual(events, [], 'a refused save writes and reports nothing');
  assert.equal((await readSettings('peakodds')).body.auto_articles_per_day, 0);
});

test('articles a day starts at none, and only a whole number up to ten saves', { skip }, async () => {
  assert.equal((await readSettings('sleekdrops')).body.auto_articles_per_day, 0);
  for (const value of [11, -1, 1.5, '3', true, null]) {
    const refused = await call<{ error: string }>(app, 'sleekdrops', '/api/settings', {
      method: 'PUT',
      body: { auto_articles_per_day: value },
    });
    assert.equal(refused.status, 400, JSON.stringify(value));
    assert.match(refused.body.error, /^auto_articles_per_day/);
  }
  assert.equal((await saveSettings('sleekdrops', { auto_articles_per_day: 3 })).body.auto_articles_per_day, 3);
  assert.equal((await readSettings('peakodds')).body.auto_articles_per_day, 0, "another site's own number");
});

test('the explainer rotation starts on for PunterGang and off elsewhere, and only a boolean saves', { skip }, async () => {
  assert.equal((await readSettings('peakodds')).body.explainer_rotation, true);
  assert.equal((await readSettings('sleekdrops')).body.explainer_rotation, false);

  const refused = await call<{ error: string }>(app, 'peakodds', '/api/settings', {
    method: 'PUT',
    body: { explainer_rotation: 'every other day', publish_mode: 'draft' },
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /^explainer_rotation: /);
  assert.notEqual((await readSettings('peakodds')).body.publish_mode, 'draft', 'a refused save writes nothing');

  const off = await saveSettings('peakodds', { explainer_rotation: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.explainer_rotation, false);
  const on = await saveSettings('sleekdrops', { explainer_rotation: true });
  assert.equal(on.body.explainer_rotation, true);
  assert.equal((await readSettings('peakodds')).body.explainer_rotation, false, "each site's own");
});

test("every seeded site's settings, read back as GET gives them, save unchanged", { skip }, async () => {
  for (const { platform } of PLATFORM_SEEDS) {
    const read = await call<Record<string, unknown>>(app, platform.id, '/api/settings');
    assert.equal(read.status, 200);
    const saved = await call(app, platform.id, '/api/settings', { method: 'PUT', body: read.body });
    assert.equal(saved.status, 200, `${platform.id}: ${JSON.stringify(saved.body)}`);
  }
});

/** The stored row for `key` on SleekDrops, as jsonb gives it back; undefined with none. */
async function storedSetting(key: string): Promise<unknown> {
  const [row] = await q<{ value: unknown }>(
    "SELECT value FROM settings WHERE platform_id = 'sleekdrops' AND key = $1",
    [key],
  );
  return row?.value;
}

test('a value of the wrong shape for a pipeline setting is refused, naming the key, and nothing is saved', { skip }, async () => {
  const refusals: [string, unknown][] = [
    ['max_revision_rounds', 6],
    ['max_revision_rounds', 2.5],
    ['max_revision_rounds', '3'],
    ['worker_enabled', 'false'],
    ['distribution_enabled', 'true'],
    ['scout_interval_hours', -1],
    ['scout_interval_hours', 169],
    ['models', { writer: 5 }],
    ['models', { writer: '' }],
  ];
  for (const [key, value] of refusals) {
    const before = await storedSetting(key);
    const refused = await call<{ error: string }>(app, 'sleekdrops', '/api/settings', {
      method: 'PUT',
      body: { [key]: value, publish_mode: 'draft' },
    });
    assert.equal(refused.status, 400, `${key}: ${JSON.stringify(value)}`);
    assert.match(refused.body.error, new RegExp(`^${key}`));
    assert.deepEqual(await storedSetting(key), before, `${key} is left as it was`);
    assert.notEqual(await storedSetting('publish_mode'), 'draft', 'a refused save writes nothing');
  }
});

test('a refused save logs one line naming the platform and the key, never the submitted value', { skip }, async () => {
  const refusals: [string, unknown][] = [
    ['max_revision_rounds', 987654],
    ['publish_mode', 'sideways-mode'],
  ];
  for (const [key, value] of refusals) {
    const captured = captureConsole(['log']);
    try {
      const refused = await saveSettings('sleekdrops', { [key]: value });
      assert.equal(refused.status, 400);
    } finally {
      captured.restore();
    }
    const refusalLines = captured.lines.filter((line) => line.includes('settings refused'));
    assert.equal(refusalLines.length, 1, key);
    const line = JSON.parse(refusalLines[0]) as Record<string, unknown>;
    assert.equal(line.level, 'info');
    assert.equal(line.platform_id, 'sleekdrops');
    assert.equal(line.setting, key);
    assert.equal(line.outcome, 'refused');
    assert.equal(line.status, 400);
    assert.ok(!refusalLines[0].includes(String(value)), `${key}: the submitted value stays out of the log`);
  }
});

test('every scout interval the panel offers saves', { skip }, async () => {
  for (const hours of [0, 6, 12, 24, 72, 168]) {
    const reply = await saveSettings('sleekdrops', { scout_interval_hours: hours });
    assert.equal(reply.status, 200, String(hours));
    assert.equal(await storedSetting('scout_interval_hours'), hours);
  }
});

test('a max_revision_rounds stored out of range is run and shown as the default', { skip }, async () => {
  await q("UPDATE settings SET value = '9'::jsonb WHERE platform_id = 'sleekdrops' AND key = 'max_revision_rounds'");
  assert.equal(await storedSetting('max_revision_rounds'), 9);
  const read = await call<{ max_revision_rounds: unknown }>(app, 'sleekdrops', '/api/settings');
  assert.equal(read.body.max_revision_rounds, 2);
  assert.equal(await maxRevisionRounds('sleekdrops'), 2);
});
