// What the Codex engine is allowed to do. The Codex CLI is a coding agent, so
// these are the guarantees that turn it into a text engine: a run cannot run a
// command, cannot read the host's settings or files, cannot see a key from the
// agent's environment, and keeps its ChatGPT login in a directory of its own.
// None of this needs a credential or a network: the CLI is stood in for.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CodexOptions, ThreadOptions } from '@openai/codex-sdk';
import {
  codexChat,
  codexClientOptions,
  codexThreadOptions,
  DISABLED_FEATURES,
  prepareCodexRun,
  type CodexClient,
  type CodexCredential,
  type CodexLoginStore,
} from './codex.js';
import type { ChatOptions } from './index.js';

const LOGIN = JSON.stringify({
  auth_mode: 'chatgpt',
  tokens: { id_token: 'id-token-value-0001', access_token: 'access-token-value-0001', refresh_token: 'refresh-0001' },
  last_refresh: '2026-12-01T00:00:00Z',
});
const REFRESHED = JSON.stringify({
  auth_mode: 'chatgpt',
  tokens: { id_token: 'id-token-value-0002', access_token: 'access-token-value-0002', refresh_token: 'refresh-0002' },
  last_refresh: '2026-12-10T00:00:00Z',
});

const subscription: CodexCredential = { mode: 'subscription', value: LOGIN, source: 'admin-settings' };
const apiKey: CodexCredential = { mode: 'api_key', value: 'sk-proj-test-key-not-real', source: 'admin-settings' };
const home = { home: '/private/run/home' };
const work = { work: '/private/run/work' };

const HOST_ENV = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/agent',
  LANG: 'en_US.UTF-8',
  HTTPS_PROXY: 'http://proxy.internal:3128',
  OPENAI_API_KEY: 'sk-host-key-must-not-reach-codex',
  OPENAI_BASE_URL: 'https://somewhere-else.example',
  CODEX_API_KEY: 'sk-host-codex-key',
  CODEX_HOME: '/home/agent/.codex',
  CODEX_AUTH_JSON: LOGIN,
  DATABASE_URL: 'postgres://agent:secret@db:5432/agent',
  ANTHROPIC_API_KEY: 'sk-ant-host-key',
};

const chatOptions = (extra: Partial<ChatOptions> = {}): ChatOptions => ({
  platformId: 'sleekdrops',
  model: 'gpt-6.2-sol',
  prompt: 'Write the intro.',
  ...extra,
});

test('a stage that does not verify gets a read-only sandbox, no web search and nobody to ask', () => {
  const options = codexThreadOptions({}, 'gpt-6.2-sol', work);
  assert.deepEqual(options, {
    model: 'gpt-6.2-sol',
    sandboxMode: 'read-only',
    workingDirectory: '/private/run/work',
    skipGitRepoCheck: true,
    approvalPolicy: 'never',
    networkAccessEnabled: false,
    webSearchMode: 'disabled',
  });
});

test('a verifying stage gets web search and nothing else', () => {
  const plain = codexThreadOptions({}, 'gpt-6.2-sol', work);
  const verifying = codexThreadOptions({ search: true }, 'gpt-6.2-sol', work);
  assert.equal(verifying.webSearchMode, 'live');
  assert.deepEqual({ ...verifying, webSearchMode: plain.webSearchMode }, plain);
});

test('a run inherits no OpenAI or Codex variable, and none of the agent\'s other secrets', () => {
  for (const credential of [subscription, apiKey]) {
    const { env = {} } = codexClientOptions(credential, home, undefined, HOST_ENV);
    const leaked = Object.keys(env).filter((name) => /^(OPENAI|CODEX)_/.test(name) && name !== 'CODEX_HOME');
    assert.deepEqual(leaked, [], credential.mode);
    assert.equal(env.DATABASE_URL, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(JSON.stringify(env).includes('sk-host'), false);
    // What a binary needs to start and to use a proxy does get through.
    assert.equal(env.PATH, '/usr/bin:/bin');
    assert.equal(env.HTTPS_PROXY, 'http://proxy.internal:3128');
  }
});

test('CODEX_HOME and HOME are the run\'s own directory, never the host\'s ~/.codex', () => {
  const { env = {} } = codexClientOptions(subscription, home, undefined, HOST_ENV);
  assert.equal(env.CODEX_HOME, '/private/run/home');
  assert.equal(env.HOME, '/private/run/home');
});

test('an API key goes to the SDK, which hands it to the CLI as its own variable', () => {
  assert.equal(codexClientOptions(apiKey, home, undefined, HOST_ENV).apiKey, 'sk-proj-test-key-not-real');
  assert.equal('apiKey' in codexClientOptions(subscription, home, undefined, HOST_ENV), false);
});

test('the CLI runs with no shell, no AGENTS.md, no plugins and a file login store', () => {
  const { config = {} } = codexClientOptions(subscription, home, 'You are the writer.', HOST_ENV);
  const features = config.features as Record<string, boolean>;
  for (const feature of DISABLED_FEATURES) assert.equal(features[feature], false, feature);
  assert.ok(DISABLED_FEATURES.includes('shell_tool'), 'without the shell tool a run cannot read a host file');
  assert.equal(config.project_doc_max_bytes, 0);
  assert.equal(config.cli_auth_credentials_store, 'file');
  assert.deepEqual(config.shell_environment_policy, { inherit: 'none' });
  assert.equal(config.developer_instructions, 'You are the writer.');
  assert.equal('developer_instructions' in (codexClientOptions(apiKey, home, undefined, HOST_ENV).config ?? {}), false);
});

test('a ChatGPT login is written to a private CODEX_HOME, readable by this user only', async () => {
  const first = await prepareCodexRun(subscription);
  const second = await prepareCodexRun(subscription);
  try {
    assert.notEqual(first.home, second.home, 'every run gets its own directory');
    assert.notEqual(first.work, first.home);
    assert.equal((await stat(join(first.home, 'auth.json'))).mode & 0o777, 0o600);
    assert.equal((await stat(first.home)).mode & 0o777, 0o700);
    assert.equal((await stat(join(first.home, '..'))).mode & 0o777, 0o700);
    assert.equal(await first.readLogin(), LOGIN);
  } finally {
    await first.remove();
    await second.remove();
  }
  await assert.rejects(stat(first.home), /ENOENT/, 'the login is deleted with the run');
});

test('an API-key run writes no login file at all', async () => {
  const run = await prepareCodexRun(apiKey);
  try {
    assert.equal(await run.readLogin(), null);
  } finally {
    await run.remove();
  }
});

/** A stand-in for the CLI: records what it was given, and may refresh the login as the real one does. */
function fakeCli(behaviour: {
  refreshTo?: string;
  reply?: string;
  fail?: string;
  onRun?: (options: CodexOptions, thread: ThreadOptions) => Promise<void>;
}) {
  const seen: Array<{ options: CodexOptions; thread: ThreadOptions; loginAtStart: string | null }> = [];
  const createCodex = (options: CodexOptions): CodexClient => ({
    startThread: (thread) => ({
      run: async () => {
        const { readFile, writeFile } = await import('node:fs/promises');
        const loginPath = join(options.env!.CODEX_HOME, 'auth.json');
        const loginAtStart = await readFile(loginPath, 'utf8').catch(() => null);
        seen.push({ options, thread, loginAtStart });
        await behaviour.onRun?.(options, thread);
        if (behaviour.refreshTo) await writeFile(loginPath, behaviour.refreshTo);
        if (behaviour.fail) throw new Error(behaviour.fail);
        return {
          finalResponse: behaviour.reply ?? 'An intro.',
          usage: {
            input_tokens: 120,
            cached_input_tokens: 100,
            cache_write_input_tokens: 0,
            output_tokens: 30,
            reasoning_output_tokens: 10,
          },
        };
      },
    }),
  });
  return { createCodex, seen };
}

/** An in-memory admin Settings login with the same compare-and-replace rule as the database's. */
function memoryStore(initial: string | undefined) {
  const state = { saved: initial, replaced: [] as Array<[string, string]> };
  const store: CodexLoginStore = {
    read: async () => state.saved,
    replace: async (previous, next) => {
      if (state.saved !== previous) return false;
      state.saved = next;
      state.replaced.push([previous, next]);
      return true;
    },
  };
  return { store, state };
}

test('a login the CLI refreshed is saved back, and the run directory is gone afterwards', async () => {
  const { createCodex, seen } = fakeCli({ refreshTo: REFRESHED });
  const { store, state } = memoryStore(LOGIN);
  const result = await codexChat(chatOptions(), { codex_auth: LOGIN }, store, { createCodex });

  assert.equal(result.text, 'An intro.');
  assert.equal(result.model, 'gpt-6.2-sol');
  assert.deepEqual(result.usage, { tokensInput: 120, tokensOutput: 30, costUsd: 0 });
  assert.equal(seen[0].loginAtStart, LOGIN);
  assert.deepEqual(state.replaced, [[LOGIN, REFRESHED]]);
  await assert.rejects(stat(seen[0].options.env!.CODEX_HOME), /ENOENT/);
});

test('a refreshed login never overwrites one an operator saved during the run', async () => {
  const pasted = JSON.stringify({ tokens: { refresh_token: 'pasted-by-the-operator' } });
  const { store, state } = memoryStore(LOGIN);
  const { createCodex } = fakeCli({
    refreshTo: REFRESHED,
    onRun: async () => {
      state.saved = pasted;
    },
  });
  await codexChat(chatOptions(), { codex_auth: LOGIN }, store, { createCodex });
  assert.equal(state.saved, pasted);
});

test('a refresh is kept even when the run then fails', async () => {
  const { createCodex } = fakeCli({ refreshTo: REFRESHED, fail: 'stream disconnected before completion' });
  const { store, state } = memoryStore(LOGIN);
  await assert.rejects(
    codexChat(chatOptions(), { codex_auth: LOGIN }, store, { createCodex }),
    /^Error: Codex engine failed \(stream disconnected before completion\)$/,
  );
  assert.equal(state.saved, REFRESHED);
});

test('each run starts from the login the previous one saved, and never at the same time', async () => {
  const { store, state } = memoryStore(LOGIN);
  let running = 0;
  let overlapped = false;
  const { createCodex, seen } = fakeCli({
    onRun: async () => {
      running += 1;
      if (running > 1) overlapped = true;
      await new Promise((resolve) => setTimeout(resolve, 20));
      running -= 1;
      // The CLI rotates the refresh token on every run in this stand-in.
      const { writeFile } = await import('node:fs/promises');
      const next = JSON.stringify({ tokens: { refresh_token: `rotated-${seen.length}` } });
      await writeFile(join(seen.at(-1)!.options.env!.CODEX_HOME, 'auth.json'), next);
    },
  });
  // The settings both runs were handed hold the login from before either ran.
  await Promise.all([
    codexChat(chatOptions(), { codex_auth: LOGIN }, store, { createCodex }),
    codexChat(chatOptions(), { codex_auth: LOGIN }, store, { createCodex }),
  ]);
  assert.equal(overlapped, false);
  assert.equal(seen[0].loginAtStart, LOGIN);
  assert.equal(seen[1].loginAtStart, JSON.stringify({ tokens: { refresh_token: 'rotated-1' } }));
  assert.equal(state.saved, JSON.stringify({ tokens: { refresh_token: 'rotated-2' } }));
});

test('an API-key run gets the key, no login file, and saves nothing', async () => {
  const { createCodex, seen } = fakeCli({});
  const { store, state } = memoryStore(undefined);
  await codexChat(chatOptions({ search: true }), { openai_api_key: 'sk-proj-test-key-not-real' }, store, {
    createCodex,
  });
  assert.equal(seen[0].options.apiKey, 'sk-proj-test-key-not-real');
  assert.equal(seen[0].loginAtStart, null);
  assert.equal(seen[0].thread.webSearchMode, 'live');
  assert.deepEqual(state.replaced, []);
});

test('a refused login reads as a missing credential and never quotes a token', async () => {
  const { createCodex } = fakeCli({
    fail: 'Your access token could not be refreshed. Please log out and sign in again. id-token-value-0001',
  });
  const { store } = memoryStore(LOGIN);
  const err = await codexChat(chatOptions(), { codex_auth: LOGIN }, store, { createCodex }).then(
    () => assert.fail('a refused login must fail the call'),
    (e: Error) => e,
  );
  assert.match(err.message, /^Codex engine not configured — the ChatGPT login was refused/);
  assert.equal(err.message.includes('id-token-value-0001'), false);
});

test('no credential of the chosen kind fails before anything is spawned', async () => {
  const { createCodex, seen } = fakeCli({});
  const { store } = memoryStore(undefined);
  await assert.rejects(
    codexChat(chatOptions(), { codex_auth_mode: 'api_key', codex_auth: LOGIN }, store, { createCodex }),
    /Codex engine not configured — Settings says to sign in with an OpenAI API key/,
  );
  assert.equal(seen.length, 0);
});

test('a JSON stage is told to answer with JSON only, and the prompt reaches the CLI as given', async () => {
  const prompts: string[] = [];
  const createCodex = (): CodexClient => ({
    startThread: () => ({
      run: async (input) => {
        prompts.push(input);
        return { finalResponse: '{"ok":true}', usage: null };
      },
    }),
  });
  const { store } = memoryStore(undefined);
  const result = await codexChat(
    chatOptions({ jsonMode: true, model: 'openai/gpt-6.2-sol' }),
    { openai_api_key: 'sk-proj-test-key-not-real' },
    store,
    { createCodex },
  );
  assert.match(prompts[0], /^Write the intro\.\n\nReply with ONLY the JSON value/);
  assert.equal(result.model, 'gpt-6.2-sol', 'the openai/ prefix is routing, not part of the id');
  assert.deepEqual(result.usage, { tokensInput: 0, tokensOutput: 0, costUsd: 0 });
});

test('an empty answer is an engine fault the pipeline retries', async () => {
  const { createCodex } = fakeCli({ reply: '' });
  const { store } = memoryStore(undefined);
  await assert.rejects(
    codexChat(chatOptions(), { openai_api_key: 'sk-proj-test-key-not-real' }, store, { createCodex }),
    /Codex engine returned an empty completion/,
  );
});
