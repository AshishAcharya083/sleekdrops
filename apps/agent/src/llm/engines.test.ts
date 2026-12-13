// Which engine a model id runs on, which model a platform's stages default
// to, and which credential each engine signs in with under each choice the
// admin panel offers. Pure: the environment values are set on `config`
// directly, after testOffline has made sure none came from a .env file.
import '../lib/testOffline.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../config.js';
import { resolveClaudeCredential } from './claude.js';
import { resolveCodexCredential } from './codex.js';
import {
  credentialStatus,
  defaultImageModel,
  defaultModelForEngine,
  IMAGE_MODELS,
  engineNotConfigured,
  engineOf,
  llmSettingsSchema,
  proseModel,
  type LlmSettings,
} from './index.js';

const LOGIN = '{"tokens":{"refresh_token":"admin-login"}}';
const ENV_LOGIN = '{"tokens":{"refresh_token":"env-login"}}';

const original = { claude: { ...config.claude }, codex: { ...config.codex }, gemini: config.geminiApiKey };
afterEach(() => {
  Object.assign(config.claude, original.claude);
  Object.assign(config.codex, original.codex);
  config.geminiApiKey = original.gemini;
});

test('model ids route to the engine that runs them', () => {
  for (const id of ['claude-opus-5', 'anthropic/claude-sonnet-5', 'claude-haiku-4-5']) {
    assert.equal(engineOf(id), 'claude', id);
  }
  for (const id of ['gpt-6.2-sol', 'gpt-5.5', 'o3', 'o4-mini', 'codex-mini-latest', 'openai/gpt-6.2-astra']) {
    assert.equal(engineOf(id), 'codex', id);
  }
  for (const id of ['gemini-2.5-flash', 'google/gemini-2.5-pro', 'imagen-4', 'omni-unknown']) {
    assert.equal(engineOf(id), 'gemini', id);
  }
});

test('every article stage follows the toggle, and Claude is the default', () => {
  assert.equal(proseModel({}), config.claude.modelDefault);
  assert.equal(proseModel({ prose_engine: 'claude', claude_model: 'claude-sonnet-5' }), 'claude-sonnet-5');
  assert.equal(proseModel({ prose_engine: 'gemini' }), config.geminiModelDefault);
  assert.equal(proseModel({ prose_engine: 'codex' }), config.codex.modelDefault);
  assert.equal(proseModel({ prose_engine: 'codex', codex_model: 'openai/gpt-6.2-astra' }), 'gpt-6.2-astra');
});

test("each engine's default model routes back to that engine", () => {
  for (const engine of ['claude', 'gemini', 'codex'] as const) {
    assert.equal(engineOf(defaultModelForEngine(engine, {})), engine, engine);
  }
});

// The admin panel offers the same list: apps/admin/src/image-models.ts mirrors it.
test('the image models are Nano Banana, then Nano Banana Pro and Imagen 4', () => {
  assert.deepEqual(IMAGE_MODELS, ['gemini-2.5-flash-image', 'gemini-3-pro-image-preview', 'imagen-4.0-generate-001']);
});

test('a platform that never picked an image model generates with Nano Banana', () => {
  assert.equal(defaultImageModel({}), 'gemini-2.5-flash-image');
  assert.equal(defaultImageModel({ image_model: 'gemini-3-pro-image-preview' }), 'gemini-3-pro-image-preview');
  assert.equal(defaultImageModel({ image_model: 'imagen-3.0-retired' as never }), 'gemini-2.5-flash-image');
});

test('the toggle accepts codex and still refuses an engine that does not exist', () => {
  assert.equal(llmSettingsSchema.safeParse({ prose_engine: 'codex' }).success, true);
  assert.equal(llmSettingsSchema.safeParse({ prose_engine: 'gpt' }).success, false);
  assert.equal(llmSettingsSchema.safeParse({ claude_auth: 'api_key', codex_auth_mode: 'subscription' }).success, true);
  assert.equal(llmSettingsSchema.safeParse({ claude_auth: 'oauth' }).success, false);
});

test('a key or token with a space or line break inside is refused, and the refusal never repeats it', () => {
  for (const key of ['claude_token', 'anthropic_api_key', 'openai_api_key', 'gemini_api_key'] as const) {
    for (const pasted of ['sk-ant-oat01-AAAApasted\nBBBBpasted', 'sk-ant-oat01-AAAApasted\r\nBBBBpasted', 'AAAApasted BBBBpasted', 'AAAA\u0000pasted']) {
      const refused = llmSettingsSchema.safeParse({ [key]: pasted });
      assert.equal(refused.success, false, `${key}: ${JSON.stringify(pasted)}`);
      assert.equal(refused.error?.issues[0]?.message, 'must be a single line with no spaces');
      assert.equal(JSON.stringify(refused.error?.issues).includes('pasted'), false);
    }
  }
  const trimmed = llmSettingsSchema.safeParse({ claude_token: '  sk-ant-oat01-test-only\n' });
  assert.equal(trimmed.success && trimmed.data.claude_token, 'sk-ant-oat01-test-only', 'spaces at the ends are trimmed');
  assert.equal(llmSettingsSchema.safeParse({ claude_token: '' }).success, true, 'empty clears it');
});

test('a Codex login must be a ChatGPT auth.json, and a refusal never repeats what was pasted', () => {
  const refused = llmSettingsSchema.safeParse({ codex_auth: 'sk-proj-pasted-in-the-wrong-box' });
  assert.equal(refused.success, false);
  assert.equal(JSON.stringify(refused.error?.issues).includes('sk-proj-pasted'), false);
  assert.equal(llmSettingsSchema.safeParse({ codex_auth: LOGIN }).success, true);
  assert.equal(llmSettingsSchema.safeParse({ codex_auth: '' }).success, true, 'empty clears it');
});

test('an auth.json that holds an API key, or no refresh token, is not a ChatGPT login', () => {
  // What `codex login --with-api-key` writes: saved as a login, it would sign
  // a subscription run in on per-token billing.
  const apiKeyFile = JSON.stringify({ OPENAI_API_KEY: 'sk-proj-in-an-auth-file' });
  for (const pasted of [apiKeyFile, '{}', '{"tokens":{}}', '{"tokens":{"refresh_token":"  "}}', '[]', 'null']) {
    const refused = llmSettingsSchema.safeParse({ codex_auth: pasted });
    assert.equal(refused.success, false, pasted);
    assert.equal(refused.error?.issues[0]?.message, 'must be the contents of a Codex auth.json file');
    assert.equal(JSON.stringify(refused.error?.issues).includes('sk-proj'), false);
  }
});

test('Claude, left unset: the token first, then the API key, admin Settings before the environment', () => {
  config.claude.oauthToken = 'env-token';
  config.claude.apiKey = 'env-key';
  const pick = (s: LlmSettings) => {
    const c = resolveClaudeCredential(s);
    return c && [c.envName, c.value, c.mode, c.source];
  };
  assert.deepEqual(pick({}), ['CLAUDE_CODE_OAUTH_TOKEN', 'env-token', 'subscription', 'env-oauth-token']);
  assert.deepEqual(pick({ claude_token: 'admin-token', anthropic_api_key: 'admin-key' }), [
    'CLAUDE_CODE_OAUTH_TOKEN',
    'admin-token',
    'subscription',
    'admin-settings',
  ]);
  config.claude.oauthToken = '';
  assert.deepEqual(pick({}), ['ANTHROPIC_API_KEY', 'env-key', 'api_key', 'env-api-key']);
  assert.deepEqual(pick({ anthropic_api_key: 'admin-key' }), ['ANTHROPIC_API_KEY', 'admin-key', 'api_key', 'admin-settings']);
  config.claude.apiKey = '';
  assert.equal(pick({}), null);
});

test('Claude on a subscription token never falls back to an API key, and the other way round', () => {
  config.claude.oauthToken = 'env-token';
  config.claude.apiKey = 'env-key';
  const both = { claude_token: 'admin-token', anthropic_api_key: 'admin-key' };
  assert.equal(resolveClaudeCredential({ ...both, claude_auth: 'subscription' })?.value, 'admin-token');
  assert.equal(resolveClaudeCredential({ ...both, claude_auth: 'api_key' })?.value, 'admin-key');
  assert.equal(resolveClaudeCredential({ claude_auth: 'subscription' })?.value, 'env-token');
  assert.equal(resolveClaudeCredential({ claude_auth: 'api_key' })?.value, 'env-key');
  config.claude.oauthToken = '';
  assert.equal(resolveClaudeCredential({ anthropic_api_key: 'admin-key', claude_auth: 'subscription' }), null);
  config.claude.apiKey = '';
  assert.equal(resolveClaudeCredential({ claude_token: 'admin-token', claude_auth: 'api_key' }), null);
});

test('Codex, left unset: the login first, then the API key, admin Settings before the environment', () => {
  config.codex.authJson = ENV_LOGIN;
  config.codex.apiKey = 'env-openai-key';
  const pick = (s: LlmSettings) => {
    const c = resolveCodexCredential(s);
    return c && [c.mode, c.value, c.source];
  };
  assert.deepEqual(pick({}), ['subscription', ENV_LOGIN, 'env-auth-file']);
  assert.deepEqual(pick({ codex_auth: LOGIN, openai_api_key: 'admin-openai-key' }), ['subscription', LOGIN, 'admin-settings']);
  config.codex.authJson = '';
  assert.deepEqual(pick({}), ['api_key', 'env-openai-key', 'env-api-key']);
  assert.deepEqual(pick({ openai_api_key: 'admin-openai-key' }), ['api_key', 'admin-openai-key', 'admin-settings']);
  config.codex.apiKey = '';
  assert.equal(pick({}), null);
});

test('Codex on a ChatGPT login never falls back to an API key, and the other way round', () => {
  config.codex.authJson = ENV_LOGIN;
  config.codex.apiKey = 'env-openai-key';
  const both = { codex_auth: LOGIN, openai_api_key: 'admin-openai-key' };
  assert.equal(resolveCodexCredential({ ...both, codex_auth_mode: 'subscription' })?.value, LOGIN);
  assert.equal(resolveCodexCredential({ ...both, codex_auth_mode: 'api_key' })?.value, 'admin-openai-key');
  assert.equal(resolveCodexCredential({ codex_auth_mode: 'subscription' })?.value, ENV_LOGIN);
  assert.equal(resolveCodexCredential({ codex_auth_mode: 'api_key' })?.value, 'env-openai-key');
  config.codex.authJson = '';
  assert.equal(resolveCodexCredential({ openai_api_key: 'admin-openai-key', codex_auth_mode: 'subscription' }), null);
  config.codex.apiKey = '';
  assert.equal(resolveCodexCredential({ codex_auth: LOGIN, codex_auth_mode: 'api_key' }), null);
});

test('a missing credential names the engine and the kind the platform chose', () => {
  const cases: Array<[Parameters<typeof engineNotConfigured>[0], LlmSettings, RegExp]> = [
    ['claude', {}, /Claude engine not configured — paste a subscription token/],
    ['claude', { claude_auth: 'subscription' }, /sign in with a subscription token.*CLAUDE_CODE_OAUTH_TOKEN/],
    ['claude', { claude_auth: 'api_key' }, /sign in with an Anthropic API key.*ANTHROPIC_API_KEY/],
    ['codex', {}, /Codex engine not configured — paste a ChatGPT login/],
    ['codex', { codex_auth_mode: 'subscription' }, /ChatGPT subscription.*CODEX_AUTH_JSON/],
    ['codex', { codex_auth_mode: 'api_key' }, /OpenAI API key.*OPENAI_API_KEY/],
    ['gemini', {}, /Gemini engine not configured/],
  ];
  for (const [engine, settings, expected] of cases) {
    const message = engineNotConfigured(engine, settings);
    assert.match(message, expected);
    // What the retry loop and the failure classifier both key on.
    assert.match(message, /not configured/);
  }
});

test('a credential reports whether it is set and where from, and nothing of its value', () => {
  config.claude.oauthToken = 'env-token-value';
  config.codex.apiKey = 'env-openai-key-value';
  const status = credentialStatus({ gemini_api_key: 'AIza-admin-value', codex_auth: LOGIN });
  assert.deepEqual(status, {
    gemini_api_key: { set: true, source: 'admin-settings' },
    claude_token: { set: true, source: 'env-oauth-token' },
    anthropic_api_key: { set: false, source: null },
    codex_auth: { set: true, source: 'admin-settings' },
    openai_api_key: { set: true, source: 'env-api-key' },
  });
  assert.equal(/value|admin-login/.test(JSON.stringify(status)), false);
});
