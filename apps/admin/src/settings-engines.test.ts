/**
 * The engine settings as the Settings page offers them: three engines for the
 * article stages, a sign-in choice for the two that have one, and credentials
 * that are write-only. The rules live in settings-engines.ts and are run here;
 * the panel has no component harness (a .tsx cannot be imported by node's type
 * stripping), so - as in platform-wiring.test.ts - the rest guards how
 * Settings.tsx wires them in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSource as read } from './source-test.ts';
import {
  API_KEY_LOGIN_HINT,
  authFromChoice,
  codexLoginProblem,
  engineBadge,
  engineReady,
  LOGIN_PASTE_HINT,
  shownAuth,
} from './settings-engines.ts';
import type { AuthMode, CredentialStatus, LlmCredentialKey, Settings } from './api.ts';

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

/** What the API reports when exactly `set` are saved. */
function credentialsWith(...set: LlmCredentialKey[]): Record<LlmCredentialKey, CredentialStatus> {
  return Object.fromEntries(
    CREDENTIALS.map((key) => [
      key,
      set.includes(key as LlmCredentialKey) ? { set: true, source: 'admin-settings' } : { set: false, source: null },
    ]),
  ) as Record<LlmCredentialKey, CredentialStatus>;
}

const NO_ENGINES: Settings['engines'] = {
  claude: { configured: false, source: null },
  gemini: { configured: false, source: null },
  codex: { configured: false, source: null },
};

test('an engine is ready only with a credential of the kind it is set to sign in with', () => {
  const engines = [
    ['claude', 'claude_auth', 'claude_token', 'anthropic_api_key'],
    ['codex', 'codex_auth_mode', 'codex_auth', 'openai_api_key'],
  ] as const;
  for (const [engine, choice, subscription, apiKey] of engines) {
    // [sign-in choice, credentials saved, ready]
    const table: Array<[AuthMode | undefined, LlmCredentialKey[], boolean]> = [
      [undefined, [], false],
      [undefined, [subscription], true],
      [undefined, [apiKey], true],
      [undefined, [subscription, apiKey], true],
      ['subscription', [], false],
      ['subscription', [subscription], true],
      ['subscription', [apiKey], false],
      ['subscription', [subscription, apiKey], true],
      ['api_key', [], false],
      ['api_key', [subscription], false],
      ['api_key', [apiKey], true],
      ['api_key', [subscription, apiKey], true],
    ];
    for (const [mode, saved, ready] of table) {
      assert.equal(
        engineReady(engine, { [choice]: mode }, credentialsWith(...saved), NO_ENGINES),
        ready,
        `${engine} on ${mode ?? 'Automatic'} with ${saved.join(' + ') || 'nothing'} saved`,
      );
    }
  }
});

test('Gemini, and an agent that reports no credentials, go by the engine status the API derived', () => {
  const ready: Settings['engines'] = { ...NO_ENGINES, gemini: { configured: true, source: 'vertex-adc' } };
  assert.equal(engineReady('gemini', {}, credentialsWith(), ready), true);
  assert.equal(engineReady('gemini', {}, credentialsWith('gemini_api_key'), NO_ENGINES), false);
  assert.equal(engineReady('claude', { claude_auth: 'api_key' }, undefined, NO_ENGINES), false);
  assert.equal(
    engineReady('claude', {}, undefined, { ...NO_ENGINES, claude: { configured: true, source: 'env-oauth-token' } }),
    true,
  );
  assert.equal(engineReady('codex', {}, undefined, { claude: NO_ENGINES!.claude, gemini: NO_ENGINES!.gemini }), undefined);
});

test('a sign-in choice shows the chosen credential, and on Automatic the one the engine uses now', () => {
  assert.equal(shownAuth('api_key', 'subscription'), 'api_key');
  assert.equal(shownAuth('subscription', 'api_key'), 'subscription');
  assert.equal(shownAuth(undefined, 'api_key'), 'api_key');
  assert.equal(shownAuth(undefined, undefined), 'subscription');
  assert.equal(authFromChoice(''), undefined, 'Automatic saves no choice');
  assert.equal(authFromChoice('subscription'), 'subscription');
  assert.equal(authFromChoice('api_key'), 'api_key');
  assert.equal(authFromChoice('oauth'), undefined);
});

test('only a ChatGPT auth.json passes as a login, and the hint says what to paste', () => {
  assert.equal(codexLoginProblem('{"tokens":{"refresh_token":"rt"}}'), null);
  assert.equal(codexLoginProblem('  {"auth_mode":"chatgpt","tokens":{"refresh_token":"rt","access_token":"at"}}\n'), null);
  for (const pasted of ['sk-proj-a-key', '/Users/me/.codex/auth.json', '{}', '[]', '{"tokens":{}}', '{"tokens":{"refresh_token":" "}}']) {
    assert.equal(codexLoginProblem(pasted), LOGIN_PASTE_HINT, pasted);
  }
  assert.equal(codexLoginProblem('{"OPENAI_API_KEY":"sk-proj-a-key"}'), API_KEY_LOGIN_HINT);
});

test('every article stage can run on Claude, OpenAI Codex or Gemini', () => {
  const at = settings.indexOf('<Field id="settings-prose-engine" label="Every article stage uses">');
  assert.ok(at !== -1, 'the engine select is labelled through Field');
  const select = settings.slice(at, settings.indexOf('</select>', at));
  const options = [...select.matchAll(/<option value="(\w+)">/g)].map((m) => m[1]);
  assert.deepEqual(options, ['claude', 'codex', 'gemini']);
  assert.match(settings, /const engine: ProseEngine = llm\.prose_engine \?\? 'claude';/, 'Claude stays the default');
  assert.match(api, /export type ProseEngine = 'claude' \| 'codex' \| 'gemini';/);
});

test('Claude and Codex each offer Automatic or a fixed sign-in, and show the matching credential', () => {
  for (const [id, field, engine] of [
    ['settings-claude-auth', 'claude_auth', 'claude'],
    ['settings-codex-auth-mode', 'codex_auth_mode', 'codex'],
  ]) {
    const at = settings.indexOf(`id="${id}"`);
    assert.ok(at !== -1, `${id} select`);
    const select = settings.slice(at, settings.indexOf('</select>', at));
    assert.match(select, new RegExp(`value=\\{llm\\.${field} \\?\\? ''\\}`), 'unset shows as Automatic, not as a choice');
    assert.match(select, new RegExp(`setLlm\\(\\{ ${field}: authFromChoice\\(e\\.target\\.value\\) \\}\\)`));
    const options = [...select.matchAll(/<option value="(\w*)">/g)].map((m) => m[1]);
    assert.deepEqual(options, ['', 'subscription', 'api_key']);
    assert.match(settings, new RegExp(`shownAuth\\(llm\\.${field}, engines\\?\\.${engine}\\?\\.auth\\)`));
  }
  assert.match(settings, /claudeAuth === 'subscription'\s*\? credentialField\('claude_token'[\s\S]*?: credentialField\('anthropic_api_key'/);
  assert.match(settings, /codexAuth === 'subscription'\s*\? credentialField\(\s*'codex_auth',[\s\S]*?codexLoginProblem,\s*\)\s*: credentialField\('openai_api_key'/);
  assert.match(settings, /<Field id="settings-codex-model" label="Codex model">/);
});

test('the missing-credential warning comes from engineReady and covers all three engines', () => {
  assert.match(settings, /import \{[^}]*\bengineReady\b[^}]*\} from '\.\.\/settings-engines';/);
  assert.doesNotMatch(settings, /function engineReady\(/, 'the rule is not copied into the page');
  assert.match(settings, /const engineBroken = engineReady\(engine, llm, credentials, engines\) === false;/);
  const warning = functionBody('MissingCredential');
  for (const env of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_AUTH_JSON', 'GOOGLE_GENAI_USE_VERTEXAI']) {
    assert.match(warning, new RegExp(`<code>${env}`), env);
  }
});

test('a failed save keeps the form and says why in the save bar; only a failed load replaces the page', () => {
  assert.match(settings, /if \(loadErr\) return <ApiErrorBanner error=\{loadErr\} onRetry=\{loadSettings\} \/>;/);
  assert.doesNotMatch(settings, /if \(saveErr\) return/);
  assert.doesNotMatch(settings, /\bsetErr\(/);
  const save = settings.slice(settings.indexOf('const save = async () => {'), settings.indexOf('const llm = settings.llm'));
  assert.match(save, /const message = describeApiError\(toApiError\(settingsResult\.reason\)\);/);
  assert.match(save, /tone: 'fail', subject: 'Settings', text: `not saved: \$\{message\}`/);
  assert.doesNotMatch(save, /setLoadErr/);
  assert.doesNotMatch(save, /setSettings\(null\)/, 'the edits stay in the form');
});

test('no credential value is ever rendered, nor read off what the API sent', () => {
  for (const key of CREDENTIALS) {
    assert.doesNotMatch(settings, new RegExp(`llm\\??\\.${key}\\b`), `Settings reads llm.${key}`);
    assert.doesNotMatch(settings, new RegExp(`value=\\{[^}]*\\b${key}\\b`), `Settings binds ${key} to a value`);
  }
  // The one input a credential is typed into holds only what was typed since the last save.
  const field = functionBody('CredentialField');
  assert.equal(field.match(/<input\b/g)?.length, 1);
  assert.match(field, /type="password"/);
  assert.match(field, /autoComplete="off"/);
  assert.match(field, /value=\{pending \?\? ''\}/);
  assert.match(field, /error=\{problem \?\? undefined\}/, 'a problem is said, never the value');
});

test('a saved credential shows as Saved with Replace and Clear, and Clear sends an empty string', () => {
  const field = functionBody('CredentialField');
  assert.match(field, /<span className="badge green">Saved<\/span>/);
  assert.match(field, />\s*Replace\s*</);
  assert.match(field, /onClick=\{\(\) => onChange\(''\)\}\s*>\s*Clear\s*</);
  assert.match(field, /const savedHere = status\?\.source === 'admin-settings';/);
});

test('a save sends only typed credentials, and never the derived status back', () => {
  assert.match(
    settings,
    /const \{\s*engines: _engines,\s*llm_credentials: _credentials,\s*claude_usage: _usage,\s*\.\.\.writable\s*\} = settings;/,
  );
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

test("an engine panel's summary names the missing credential for the selected engine, else Ready or Not set up", () => {
  const configured = { configured: true, source: 'admin-settings' as const };
  const unset = { configured: false, source: null };
  assert.deepEqual(engineBadge('claude', 'claude', false, unset, 'subscription'), { tone: 'red', label: 'No token', glyph: '✕' });
  assert.deepEqual(engineBadge('claude', 'claude', false, configured, 'api_key'), { tone: 'red', label: 'No key', glyph: '✕' });
  assert.deepEqual(engineBadge('codex', 'codex', false, unset, 'subscription'), { tone: 'red', label: 'No login', glyph: '✕' });
  assert.deepEqual(engineBadge('gemini', 'gemini', false, unset, 'api_key'), { tone: 'red', label: 'No key', glyph: '✕' });
  assert.deepEqual(engineBadge('claude', 'claude', true, configured, 'subscription'), { tone: 'green', label: 'Ready' });
  assert.deepEqual(engineBadge('codex', 'claude', false, unset, 'subscription'), { tone: 'gray', label: 'Not set up' }, 'an engine not in use is never red');
  assert.deepEqual(engineBadge('gemini', 'claude', undefined, configured, 'api_key'), { tone: 'green', label: 'Ready' });
});
