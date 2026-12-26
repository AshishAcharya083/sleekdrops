// What the Codex engine is allowed to do. The Codex CLI is a coding agent, so
// these are the guarantees that turn it into a text engine: a run cannot run a
// command, cannot read the host's settings or files, cannot see a key from the
// agent's environment, and keeps its ChatGPT login in a directory of its own.
// None of this needs a credential or a network: the CLI is stood in for, or
// the bundled one talks to a stand-in for OpenAI on this machine.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { Codex, type CodexOptions, type Input, type ThreadOptions } from '@openai/codex-sdk';
import sharp from 'sharp';
import { config } from '../config.js';
import {
  codexChat,
  codexClientOptions,
  codexThreadOptions,
  prepareCodexRun,
  saveRefreshedCodexLogins,
  sweepStaleCodexRuns,
  type CodexClient,
  type CodexCredential,
  type CodexLoginStore,
  type CodexRunDir,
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

test('the CLI reads no AGENTS.md, keeps its login in a file, and signs in only the way it was given', () => {
  const { config: cli = {} } = codexClientOptions(subscription, home, 'You are the writer.', HOST_ENV);
  assert.equal(cli.project_doc_max_bytes, 0);
  assert.equal(cli.cli_auth_credentials_store, 'file');
  assert.deepEqual(cli.shell_environment_policy, { inherit: 'none' });
  assert.equal(cli.developer_instructions, 'You are the writer.');
  // A login file that holds an API key cannot sign a subscription run in on
  // per-token billing, and a stray login cannot take over an API-key run.
  assert.equal(cli.forced_login_method, 'chatgpt');
  const keyed = codexClientOptions(apiKey, home, undefined, HOST_ENV).config ?? {};
  assert.equal(keyed.forced_login_method, 'api');
  assert.equal('developer_instructions' in keyed, false);
});

/**
 * Every tool the bundled CLI offers the default model under a run's settings.
 * The default model works in code mode: its one way to act is `exec`, which
 * runs JavaScript in an isolate with no file system and no network, and can
 * reach only the tools nested in it (written `functions.exec>name`). The CLI
 * picks code mode from the model, whatever the code_mode feature says. Each
 * tool here was looked at: none runs a command or reads a file on the host.
 * apply_patch can change nothing, because the sandbox is read-only and a run
 * never approves; there are no MCP servers for the resource tools to read;
 * request_user_input has no one to ask in `codex exec`; and a spawned agent
 * runs under the same settings. A CLI upgrade that offers anything else fails
 * the test below until someone decides whether a run may have it.
 */
const REVIEWED_TOOLS = [
  'collaboration.followup_task',
  'collaboration.interrupt_agent',
  'collaboration.list_agents',
  'collaboration.send_message',
  'collaboration.spawn_agent',
  'collaboration.wait_agent',
  'functions.exec',
  'functions.exec>apply_patch',
  'functions.exec>clock__curr_time',
  'functions.exec>list_mcp_resource_templates',
  'functions.exec>list_mcp_resources',
  'functions.exec>read_mcp_resource',
  'functions.request_user_input',
  'functions.request_user_input_async',
  'functions.send_message_to_user_async',
  'functions.wait',
];

/** Tools that would run a command or code on the host, read its files, or drive a browser or the desktop. */
const HOST_TOOL = /exec_command|write_stdin|shell|view_image|js_repl|node_repl|browser|computer|image_gen/;

/** One WebSocket frame from the front of `data`, or null until all of it has arrived. */
function readFrame(data: Buffer): { fin: boolean; opcode: number; payload: Buffer; size: number } | null {
  if (data.length < 2) return null;
  let length = data[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (data.length < 4) return null;
    length = data.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (data.length < 10) return null;
    length = Number(data.readBigUInt64BE(2));
    offset = 10;
  }
  const masked = (data[1] & 0x80) !== 0;
  const mask = masked ? data.subarray(offset, offset + 4) : null;
  if (masked) offset += 4;
  if (data.length < offset + length) return null;
  const payload = Buffer.from(data.subarray(offset, offset + length));
  if (mask) for (let i = 0; i < length; i++) payload[i] ^= mask[i % 4];
  return { fin: (data[0] & 0x80) !== 0, opcode: data[0] & 0x0f, payload, size: offset + length };
}

/**
 * A stand-in for OpenAI's Responses endpoint on 127.0.0.1. It accepts the
 * WebSocket the CLI opens, keeps the first request the CLI sends the model,
 * and hangs up. Nothing leaves this machine.
 */
async function responsesStub() {
  let received!: (request: Record<string, unknown>) => void;
  const firstRequest = new Promise<Record<string, unknown>>((resolve) => (received = resolve));
  const sockets = new Set<Duplex>();
  const server = createServer((_req, res) => res.writeHead(404).end());
  server.on('upgrade', (req, socket: Duplex) => {
    sockets.add(socket);
    socket.on('error', () => {});
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buffered = Buffer.alloc(0);
    let message = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      for (let frame = readFrame(buffered); frame; frame = readFrame(buffered)) {
        buffered = buffered.subarray(frame.size);
        if (frame.opcode > 0x2) continue;
        message = Buffer.concat([message, frame.payload]);
        if (!frame.fin) continue;
        const request = JSON.parse(message.toString('utf8')) as Record<string, unknown>;
        message = Buffer.alloc(0);
        // A prewarm carries no turn; hung up on, the CLI sends the turn itself.
        if (request.generate !== false) received(request);
        socket.end(Buffer.from([0x88, 0x00]));
        return;
      }
    });
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    firstRequest,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

/** Every tool name a request offers the model, sorted; the tools nested in code mode's `exec` included. */
function offeredTools(request: Record<string, unknown>): { names: string[]; declarations: string } {
  const names: string[] = [];
  let declarations = '';
  const walk = (tools: unknown, prefix: string): void => {
    if (!Array.isArray(tools)) return;
    for (const tool of tools as Array<{ name?: string; type?: string; tools?: unknown; description?: unknown }>) {
      const name = `${prefix}${tool.name ?? tool.type}`;
      if (Array.isArray(tool.tools)) {
        walk(tool.tools, `${name}.`);
        continue;
      }
      names.push(name);
      const at = typeof tool.description === 'string' ? tool.description.indexOf('exec tool declaration:') : -1;
      if (at === -1) continue;
      const declaration = (tool.description as string).slice(at);
      declarations += declaration;
      for (const nested of declaration.matchAll(/(?:\{ |; |^)(\w+)\(\w+\??:/gm)) names.push(`${name}>${nested[1]}`);
    }
  };
  walk(request.tools, '');
  for (const item of (Array.isArray(request.input) ? request.input : []) as Array<{ type?: string; tools?: unknown }>) {
    if (item.type === 'additional_tools') walk(item.tools, '');
  }
  return { names: names.sort(), declarations };
}

/** The first request the bundled CLI sends the model for one API-key run of `model`. */
async function requestTheCliSends(
  model: string,
  search: boolean,
  inputFor: (run: CodexRunDir) => Promise<Input> = async () => 'Write the intro.',
): Promise<Record<string, unknown>> {
  const stub = await responsesStub();
  const run = await prepareCodexRun(apiKey);
  const abort = new AbortController();
  try {
    // Only the stand-in is reachable: anything else the CLI tries goes to a
    // proxy on a port nothing listens on.
    const nowhere = 'http://127.0.0.1:9';
    const offline = {
      PATH: process.env.PATH,
      HTTPS_PROXY: nowhere,
      HTTP_PROXY: nowhere,
      ALL_PROXY: nowhere,
      NO_PROXY: '127.0.0.1',
    };
    const codex = new Codex({ ...codexClientOptions(apiKey, run, 'You are the writer.', offline), baseUrl: stub.url });
    const thread = codex.startThread(codexThreadOptions({ search }, model, run));
    const running = thread.run(await inputFor(run), { signal: abort.signal }).catch(() => null);
    const request = await Promise.race([
      stub.firstRequest,
      running.then(() => assert.fail('the CLI stopped before it sent the model a request')),
      new Promise<never>((_, timedOut) => setTimeout(() => timedOut(new Error('no request within 60 s')), 60_000).unref()),
    ]);
    abort.abort();
    await running;
    return request;
  } finally {
    abort.abort();
    stub.close();
    await run.remove();
  }
}

test('the bundled CLI offers the default model no tool that runs a command or reads the host', async () => {
  const model = config.codex.modelDefault;
  for (const search of [false, true]) {
    const { names, declarations } = offeredTools(await requestTheCliSends(model, search));
    assert.ok(names.includes('functions.exec'), `${model} no longer works in code mode - review what it is offered`);
    assert.deepEqual(names.filter((name) => HOST_TOOL.test(name)), [], `search ${search}`);
    assert.doesNotMatch(declarations, HOST_TOOL, 'code mode nests no host tool, whatever it is called');
    const webTools = names.filter((name) => /web/.test(name));
    assert.deepEqual(
      names.filter((name) => !REVIEWED_TOOLS.includes(name) && !webTools.includes(name)),
      [],
      'offered and not reviewed: disable it in DISABLED_FEATURES if it lets a run act, else add it to REVIEWED_TOOLS',
    );
    if (search) assert.deepEqual(webTools, ['functions.exec>web__run'], 'a verifying stage gets web search');
    else assert.deepEqual(webTools, [], 'a stage that does not verify gets no web search');
  }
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

test('a refreshed login is saved while the run is still going, not only when it ends', async () => {
  const { store, state } = memoryStore(LOGIN);
  const { createCodex } = fakeCli({
    onRun: async (options) => {
      await writeFile(join(options.env!.CODEX_HOME, 'auth.json'), REFRESHED);
      // A process stopped now never reaches the end of the run.
      for (let waited = 0; state.saved !== REFRESHED && waited < 2_000; waited += 5) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(state.saved, REFRESHED, 'saved before the run returned');
    },
  });
  await codexChat(chatOptions(), { codex_auth: LOGIN }, store, { createCodex, loginCheckMs: 5 });
  assert.deepEqual(state.replaced, [[LOGIN, REFRESHED]], 'saved once');
});

test('the agent on its way out saves a refresh the run made since, and a second refresh follows the first', async () => {
  const third = JSON.stringify({ tokens: { refresh_token: 'refresh-0003' } });
  const { store, state } = memoryStore(LOGIN);
  const { createCodex } = fakeCli({
    onRun: async (options) => {
      const loginPath = join(options.env!.CODEX_HOME, 'auth.json');
      await writeFile(loginPath, REFRESHED);
      await saveRefreshedCodexLogins();
      assert.equal(state.saved, REFRESHED);
      await writeFile(loginPath, third);
    },
  });
  // Checked far less often than the run lasts, so only the explicit save and the end of the run save.
  await codexChat(chatOptions(), { codex_auth: LOGIN }, store, { createCodex, loginCheckMs: 60_000 });
  assert.deepEqual(state.replaced, [
    [LOGIN, REFRESHED],
    [REFRESHED, third],
  ]);
  await saveRefreshedCodexLogins();
  assert.equal(state.replaced.length, 2, 'a finished run is no longer saved');
});

test('run directories older than any run can last are swept, and nothing else', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'codex-sweep-test-'));
  try {
    const now = Date.now();
    const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);
    for (const [name, minutesAgo] of [
      ['hulaki-codex-left-by-a-killed-run', 45],
      ['hulaki-codex-still-running', 5],
      ['someone-elses-old-dir', 45],
    ] as const) {
      await mkdir(join(parent, name, 'home'), { recursive: true });
      await writeFile(join(parent, name, 'home', 'auth.json'), LOGIN);
      await utimes(join(parent, name), at(minutesAgo), at(minutesAgo));
    }
    assert.equal(await sweepStaleCodexRuns(now, parent), 1);
    assert.deepEqual((await readdir(parent)).sort(), ['hulaki-codex-still-running', 'someone-elses-old-dir']);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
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
  const prompts: Input[] = [];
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
  assert.match(String(prompts[0]), /^Write the intro\.\n\nReply with ONLY the JSON value/);
  assert.equal(result.model, 'gpt-6.2-sol', 'the openai/ prefix is routing, not part of the id');
  assert.deepEqual(result.usage, { tokensInput: 0, tokensOutput: 0, costUsd: 0 });
});

test('pictures reach the CLI as files of the run, named by the prompt in their order, and are gone afterwards', async () => {
  const pictures = ['first', 'second'].map((name) => ({ label: `Photo of the ${name}`, jpeg: Buffer.from(name) }));
  const attached: Array<{ path: string; content: string }> = [];
  let asked = '';
  const createCodex = (): CodexClient => ({
    startThread: () => ({
      run: async (input) => {
        assert.ok(Array.isArray(input));
        for (const part of input) {
          if (part.type === 'text') asked = part.text;
          else attached.push({ path: part.path, content: await readFile(part.path, 'utf8') });
        }
        return { finalResponse: '{"pick":2}', usage: null };
      },
    }),
  });

  await codexChat(
    chatOptions({ prompt: 'Pick one.', images: pictures }),
    { openai_api_key: 'sk-proj-test-key-not-real' },
    memoryStore(undefined).store,
    { createCodex },
  );

  assert.equal(asked, 'The attached pictures are, in order: Photo of the first, Photo of the second.\n\nPick one.');
  assert.deepEqual(attached.map(({ content }) => content), ['first', 'second']);
  for (const { path } of attached) await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('the bundled CLI sends the model the pictures it is given', async () => {
  const jpeg = await sharp({ create: { width: 768, height: 432, channels: 3, background: '#0a5aa0' } }).jpeg().toBuffer();
  const request = await requestTheCliSends(config.codex.modelDefault, false, async (run) => [
    { type: 'text', text: 'Pick one.' },
    ...(await run.savePictures([jpeg, jpeg])).map((path) => ({ type: 'local_image' as const, path })),
  ]);

  const content = (request.input as Array<{ role?: string; content?: Array<{ type: string; image_url?: string }> }>)
    .filter(({ role }) => role === 'user')
    .flatMap((message) => message.content ?? []);
  const sent = content.filter(({ type }) => type === 'input_image').map(({ image_url }) => image_url?.slice(0, 22));
  assert.deepEqual(sent, ['data:image/jpeg;base64', 'data:image/jpeg;base64']);
});

test('an empty answer is an engine fault the pipeline retries', async () => {
  const { createCodex } = fakeCli({ reply: '' });
  const { store } = memoryStore(undefined);
  await assert.rejects(
    codexChat(chatOptions(), { openai_api_key: 'sk-proj-test-key-not-real' }, store, { createCodex }),
    /Codex engine returned an empty completion/,
  );
});
