/**
 * The engine settings as the Settings page offers them: three engines for the
 * article stages, a sign-in choice for the two that have one, and credentials
 * that are write-only. The panel has no component harness (a .tsx cannot be
 * imported by node's type stripping), so - as in platform-wiring.test.ts -
 * these guard the sources.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSource as read } from './source-test.ts';

const settings = read('./pages/Settings.tsx');
const api = read('./api.ts');

const CREDENTIALS = ['gemini_api_key', 'claude_token', 'anthropic_api_key', 'codex_auth', 'openai_api_key'];

/** The source of one top-level function in Settings.tsx. */
function functionBody(name: string): string {
  const start = settings.indexOf(`function ${name}(`);
  assert.ok(start !== -1, `Settings.tsx no longer has ${name}`);
  const end = settings.indexOf('\n}\n', start);
  return settings.slice(start, end);
}

test('every article stage can run on Claude, OpenAI Codex or Gemini', () => {
  const select = settings.slice(settings.indexOf('<select\n            id="settings-prose-engine"'));
  const options = [...select.slice(0, select.indexOf('</select>')).matchAll(/<option value="(\w+)">/g)].map((m) => m[1]);
  assert.deepEqual(options, ['claude', 'codex', 'gemini']);
  assert.match(settings, /<label htmlFor="settings-prose-engine">Every article stage uses<\/label>/);
  assert.match(settings, /const engine: ProseEngine = llm\.prose_engine \?\? 'claude';/, 'Claude stays the default');
  assert.match(api, /export type ProseEngine = 'claude' \| 'codex' \| 'gemini';/);
});

test('Claude and Codex each offer a sign-in choice that shows the matching credential', () => {
  for (const [id, field] of [
    ['settings-claude-auth', 'claude_auth'],
    ['settings-codex-auth-mode', 'codex_auth_mode'],
  ]) {
    const at = settings.indexOf(`id="${id}"`);
    assert.ok(at !== -1, `${id} select`);
    const select = settings.slice(at, settings.indexOf('</select>', at));
    assert.match(select, new RegExp(`setLlm\\(\\{ ${field}: e\\.target\\.value as AuthMode \\}\\)`));
    assert.match(select, /<option value="subscription">/);
    assert.match(select, /<option value="api_key">/);
  }
  assert.match(settings, /claudeAuth === 'subscription'\s*\? credentialField\('claude_token'[\s\S]*?: credentialField\('anthropic_api_key'/);
  assert.match(settings, /codexAuth === 'subscription'\s*\? credentialField\('codex_auth'[\s\S]*?: credentialField\('openai_api_key'/);
  assert.match(settings, /<label htmlFor="settings-codex-model">Codex model<\/label>/);
});

test('the missing-credential warning covers all three engines and the chosen sign-in', () => {
  const ready = functionBody('engineReady');
  assert.match(ready, /\[llm\.claude_auth, credentials\.claude_token\.set, credentials\.anthropic_api_key\.set\]/);
  assert.match(ready, /\[llm\.codex_auth_mode, credentials\.codex_auth\.set, credentials\.openai_api_key\.set\]/);
  assert.match(settings, /const engineBroken = engineReady\(engine, llm, credentials, engines\) === false;/);
  const warning = functionBody('MissingCredential');
  for (const env of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_AUTH_JSON', 'GOOGLE_GENAI_USE_VERTEXAI']) {
    assert.match(warning, new RegExp(`<code>${env}`), env);
  }
});

test('no credential value is ever rendered, nor read off what the API sent', () => {
  for (const key of CREDENTIALS) {
    assert.doesNotMatch(settings, new RegExp(`llm\\??\\.${key}\\b`), `Settings reads llm.${key}`);
    assert.doesNotMatch(settings, new RegExp(`value=\\{[^}]*${key}`), `Settings binds ${key} to a value`);
  }
  // The one input a credential is typed into holds only what was typed since the last save.
  const field = functionBody('CredentialField');
  assert.equal(field.match(/<input\b/g)?.length, 1);
  assert.match(field, /type="password"/);
  assert.match(field, /autoComplete="off"/);
  assert.match(field, /value=\{pending \?\? ''\}/);
});

test('a saved credential shows as Saved with Replace and Clear, and Clear sends an empty string', () => {
  const field = functionBody('CredentialField');
  assert.match(field, /<span className="badge green">Saved<\/span>/);
  assert.match(field, />\s*Replace\s*</);
  assert.match(field, /onClick=\{\(\) => onChange\(''\)\}\s*>\s*Clear\s*</);
  assert.match(field, /const savedHere = status\?\.source === 'admin-settings';/);
});

test('a save sends only typed credentials, and never the derived status back', () => {
  assert.match(settings, /const \{ engines: _engines, llm_credentials: _credentials, \.\.\.writable \} = settings;/);
  assert.match(settings, /body: JSON\.stringify\(\{ \.\.\.writable, llm: \{ \.\.\.writable\.llm, \.\.\.pending \} \}\)/);
  assert.match(settings, /setPending\(\{\}\);/, 'typed values are dropped once saved');
});

test('the analytics event reports whether each credential is set, never what it is', () => {
  const start = settings.indexOf('track(EVENTS.settingsSaved, {');
  const event = settings.slice(start, settings.indexOf('});', start));
  for (const key of CREDENTIALS) {
    for (const use of event.matchAll(new RegExp(`${key}\\b(.{0,6})`, 'g'))) {
      assert.equal(use[1].startsWith('?.set'), true, `${key} is reported as set or not, not by value`);
    }
  }
});

test("the API's types carry no credential value, only its status", () => {
  const start = api.indexOf('export interface LlmSettings {');
  const llm = api.slice(start, api.indexOf('\n}\n', start));
  for (const key of CREDENTIALS) assert.doesNotMatch(llm, new RegExp(`\\b${key}\\b`), key);
  assert.match(api, /llm_credentials\?: Record<LlmCredentialKey, CredentialStatus>;/);
  assert.match(api, /export interface CredentialStatus \{\s*set: boolean;\s*source: CredentialSource;\s*\}/);
});
