// What the Claude engine is allowed to do. These are the guarantees an
// operator cannot check by reading a session row: that a stage which was not
// asked to verify anything cannot reach the network, and that neither shape
// can read the host's files or settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import sharp from 'sharp';
import {
  claudePrompt,
  ClaudeCredentialRejectedError,
  EngineAnswerCutError,
  isClaudeCredentialRejected,
  queryOptions,
  readClaudeRun,
} from './claude.js';
import { isUsageLimitError } from './claudeUsage.js';
import { FoundFactLedger } from '../content/foundFacts.js';
import { READ_PAGE_TOOL, RECORD_FACT_TOOL, VERIFY_TOOLS, WEB_SEARCH_TOOL } from './searchTools.js';

const env = { PATH: '/usr/bin' };

test('a stage that does not verify gets no tools at all', () => {
  const options = queryOptions({ system: 'you are a writer' }, 'claude-opus-5', env);
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.allowedTools, []);
  assert.equal('mcpServers' in options, false);
});

test('even a single-shot stage gets more than one turn', () => {
  // At maxTurns 1 the outline stage failed with error_max_turns the first time
  // a real token was configured: Opus 5 thinks by default, and a reply that
  // arrives as thinking-then-answer spends two turns. With no tools attached
  // the headroom cannot be spent on anything but finishing the answer.
  const options = queryOptions({}, 'claude-opus-5', env);
  assert.ok(options.maxTurns > 1, `single-shot budget was ${options.maxTurns}`);
  assert.ok(options.maxTurns < queryOptions({ search: true }, 'claude-opus-5', env).maxTurns);
});

test('a verifying stage gets the search tools and room to use them', () => {
  const options = queryOptions({ search: true }, 'claude-opus-5', env);
  assert.ok(options.maxTurns > 1, 'tool use needs more than one turn');
  assert.deepEqual(options.allowedTools, VERIFY_TOOLS);
  assert.deepEqual(VERIFY_TOOLS, [WEB_SEARCH_TOOL, READ_PAGE_TOOL]);
  assert.ok('mcpServers' in options, 'the search server has to be attached');
});

const recordFacts = new FoundFactLedger(null, { id: 'sleekdrops', monetisation: 'amazon' }, 'write');

test('a writing stage that may add what it finds is also allowed record_fact, and nothing hosted', () => {
  const options = queryOptions({ search: true, recordFacts }, 'claude-opus-5', env);
  assert.deepEqual(options.allowedTools, [WEB_SEARCH_TOOL, READ_PAGE_TOOL, RECORD_FACT_TOOL]);
  assert.ok(options.allowedTools.every((tool) => tool.startsWith('mcp__verify__')), 'no hosted WebSearch or WebFetch');
});

test('search adds tools without opening the built-in set', () => {
  // The MCP server is the complete list of what an agent can do. If the
  // built-in preset ever leaked in, a stage could read files and run commands.
  for (const opts of [{}, { search: true }, { search: true, recordFacts }]) {
    assert.deepEqual(queryOptions(opts, 'claude-opus-5', env).tools, []);
  }
});

test('the host machine cannot steer a run', () => {
  // No ~/.claude/settings.json, no project CLAUDE.md, no MCP servers from a
  // config file — a published article must not depend on the box it ran on.
  for (const opts of [{}, { search: true }]) {
    const options = queryOptions(opts, 'claude-opus-5', env);
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.strictMcpConfig, true);
    assert.notEqual(options.cwd, process.cwd());
  }
});

test('the credential env is passed through untouched', () => {
  const options = queryOptions({}, 'claude-opus-5', { ...env, CLAUDE_CODE_OAUTH_TOKEN: 'tok' });
  assert.equal(options.env.CLAUDE_CODE_OAUTH_TOKEN, 'tok');
});

// How a run's stream is read: an answer, an error result, and the usage limit.
// The stream is a stand-in for the SDK's, so nothing here needs a credential.

type StreamMessage = Record<string, unknown>;

async function* stream(...messages: StreamMessage[]): AsyncGenerator<SDKMessage> {
  for (const message of messages) yield message as unknown as SDKMessage;
}

const USAGE = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const RESET = Math.floor(new Date('2026-12-12T14:30:00Z').getTime() / 1000);

function result(fields: StreamMessage): StreamMessage {
  return { type: 'result', subtype: 'success', is_error: false, usage: USAGE, total_cost_usd: 0, ...fields };
}

function rateLimit(info: StreamMessage): StreamMessage {
  return { type: 'rate_limit_event', rate_limit_info: info };
}

const run = (hooks?: Parameters<typeof readClaudeRun>[1]['hooks']) => ({ model: 'claude-opus-5', turnBudget: 6, hooks });

test("a run's answer is its result, and each rate-limit reading reaches the hook", async () => {
  const seen: unknown[] = [];
  const answer = await readClaudeRun(
    stream(
      rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: RESET }),
      result({ result: 'the answer' }),
    ),
    run({ onRateLimit: (info) => seen.push(info) }),
  );
  assert.equal(answer.text, 'the answer');
  assert.equal(answer.usage.tokensInput, 10);
  assert.deepEqual(seen, [{ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: RESET }]);
});

test("the usage limit is a ClaudeUsageLimitError carrying the reset the run was told, never the run's answer", async () => {
  await assert.rejects(
    readClaudeRun(
      stream(
        rateLimit({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET }),
        result({ is_error: true, api_error_status: 429, result: "You've hit your session limit · resets 2:30pm" }),
      ),
      run(),
    ),
    (err: unknown) => {
      assert.ok(isUsageLimitError(err));
      assert.deepEqual(err.resetAt, new Date(RESET * 1000));
      return true;
    },
  );
});

test('the limit is recognised by its wording alone, with the reset an older CLI writes into it', async () => {
  await assert.rejects(readClaudeRun(stream(result({ is_error: true, result: "You've hit your weekly limit" })), run()), (err: unknown) => {
    assert.ok(isUsageLimitError(err));
    assert.equal(err.resetAt, null);
    return true;
  });
  await assert.rejects(
    readClaudeRun(stream(result({ is_error: true, result: 'Claude AI usage limit reached|1767225600' })), run()),
    (err: unknown) => isUsageLimitError(err) && err.resetAt?.getTime() === 1767225600 * 1000,
  );
});

test("a reading with room left is another window's, and its reset is never taken for the limit's", async () => {
  const weekly = Math.floor(new Date('2026-12-18T09:00:00Z').getTime() / 1000);
  await assert.rejects(
    readClaudeRun(
      stream(
        rateLimit({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.8, resetsAt: weekly }),
        result({ is_error: true, result: "You've hit your session limit · resets 2:30pm" }),
      ),
      run(),
    ),
    (err: unknown) => {
      assert.ok(isUsageLimitError(err));
      assert.equal(err.resetAt, null, 'no reset known, so chat() asks a probe for it');
      return true;
    },
  );
  async function* thrown(): AsyncGenerator<SDKMessage> {
    yield rateLimit({ status: 'allowed', rateLimitType: 'five_hour', resetsAt: RESET }) as unknown as SDKMessage;
    throw new Error("You've hit your weekly limit");
  }
  await assert.rejects(readClaudeRun(thrown(), run()), (err: unknown) => isUsageLimitError(err) && err.resetAt === null);
});

test('a CLI that ends the stream by throwing at the limit is the same limit', async () => {
  async function* thrown(): AsyncGenerator<SDKMessage> {
    yield rateLimit({ status: 'rejected', rateLimitType: 'seven_day_opus', resetsAt: RESET }) as unknown as SDKMessage;
    throw new Error('Claude Code process exited with code 1');
  }
  await assert.rejects(readClaudeRun(thrown(), run()), (err: unknown) => isUsageLimitError(err));
});

test('an error result that is not the limit is thrown as an error, not returned as text', async () => {
  await assert.rejects(
    readClaudeRun(stream(result({ is_error: true, api_error_status: 500, result: 'API Error: 500 internal' })), run()),
    (err: unknown) => {
      assert.ok(err instanceof Error && !isUsageLimitError(err));
      assert.equal(err.message, 'Claude engine returned an error (HTTP 500): API Error: 500 internal');
      return true;
    },
  );
  // A rejected reading earlier in a run that then answered is not a limit.
  const answer = await readClaudeRun(
    stream(rateLimit({ status: 'rejected', rateLimitType: 'overage' }), result({ result: 'still answered' })),
    run(),
  );
  assert.equal(answer.text, 'still answered');
});

test('an error result Anthropic answered 401 or 403 is a refused credential, and any other status a plain error', async () => {
  for (const status of [401, 403]) {
    await assert.rejects(
      readClaudeRun(stream(result({ is_error: true, api_error_status: status, result: 'Invalid bearer token' })), run()),
      (err: unknown) => {
        assert.ok(err instanceof ClaudeCredentialRejectedError);
        assert.equal(err.httpStatus, status);
        assert.equal(err.message, `Claude engine returned an error (HTTP ${status}): Invalid bearer token`);
        return true;
      },
    );
  }
  for (const status of [400, 500, undefined]) {
    await assert.rejects(
      readClaudeRun(stream(result({ is_error: true, api_error_status: status, result: 'API Error' })), run()),
      (err: unknown) => {
        assert.ok(err instanceof Error && !isClaudeCredentialRejected(err) && !isUsageLimitError(err), String(status));
        return true;
      },
    );
  }
});

test('a failed run with no limit reading keeps its own message', async () => {
  await assert.rejects(
    readClaudeRun(stream({ type: 'result', subtype: 'error_max_turns', is_error: true, usage: USAGE }), run()),
    /hit its 6-turn budget before answering/,
  );
});

/** One message of a run, as the SDK hands it on: a block at a time, all under the message's id. */
function reply(id: string, block: StreamMessage): StreamMessage {
  return { type: 'assistant', parent_tool_use_id: null, message: { id, content: [block] } };
}

const text = (words: string): StreamMessage => ({ type: 'text', text: words });

test('an answer finished in a second message is refused, never taken for its last part', async () => {
  const cut = [reply('msg_8', text('The first half, cut in the mid')), reply('msg_9', text('dle.')), result({ result: 'dle.' })];
  const searched = [reply('msg_1', text('Let me look.')), reply('msg_1', { type: 'tool_use' }), ...cut];
  for (const messages of [cut, searched]) {
    await assert.rejects(readClaudeRun(stream(...messages), run()), EngineAnswerCutError);
  }
});

test('what comes before the answer does not make it one in pieces', async () => {
  const thinking = reply('msg_1', { type: 'thinking' });
  const search = [reply('msg_1', text('Let me look.')), reply('msg_1', { type: 'tool_use' }), reply('msg_2', text('One more.')), reply('msg_2', { type: 'tool_use' })];
  for (const before of [[thinking], search, [...search, reply('msg_3', { type: 'thinking' })]]) {
    const answer = await readClaudeRun(stream(...before, reply('msg_3', text('The answer.')), result({ result: 'The answer.' })), run());
    assert.equal(answer.text, 'The answer.');
  }
});

type ContentBlock = { type: string; text?: string; source?: { media_type: string; data: string } };

interface MessagesRequest {
  max_tokens: number;
  messages: Array<{ content: ContentBlock[] }>;
}

/**
 * A stand-in for Anthropic's API on this machine: keeps each request, and
 * answers it with `text`. With `cut` the first reply of a run ends at the
 * output limit.
 */
async function messagesStub(text: string, { cut = false } = {}) {
  const asked: MessagesRequest[] = [];
  const events = (id: string, stopReason: string) => [
    ['message_start', { message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5', content: [], usage: { input_tokens: 9, output_tokens: 1 } } }],
    ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 4 } }],
    ['message_stop', {}],
  ] as const;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages')) return void res.writeHead(404).end('{}');
      const request = JSON.parse(body) as MessagesRequest;
      asked.push(request);
      const answer = events(`msg_${asked.length}`, cut && request.messages.length === 1 ? 'max_tokens' : 'end_turn');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(answer.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join(''));
    });
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  return { asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

/** The bundled CLI's answer to `prompt`, with only the stand-in at `url` to ask: anything else it tries goes to a proxy on a port nothing listens on. */
async function askCli(url: string, system: string, prompt: ReturnType<typeof claudePrompt>) {
  const home = await mkdtemp(join(tmpdir(), 'claude-test-'));
  const nowhere = 'http://127.0.0.1:9';
  const cliEnv = {
    PATH: process.env.PATH ?? '',
    HOME: home,
    ANTHROPIC_API_KEY: 'sk-ant-test-key-not-real',
    ANTHROPIC_BASE_URL: url,
    HTTPS_PROXY: nowhere,
    HTTP_PROXY: nowhere,
    NO_PROXY: '127.0.0.1',
  };
  try {
    const options = queryOptions({ system }, 'claude-opus-5', cliEnv);
    return await readClaudeRun(query({ prompt, options }), { model: 'claude-opus-5', turnBudget: options.maxTurns });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test('a prompt with no pictures is the text itself', () => {
  assert.equal(claudePrompt('Write the intro.'), 'Write the intro.');
  assert.equal(claudePrompt('Write the intro.', []), 'Write the intro.');
});

test('the bundled CLI sends the model every picture as it was given, each after its label, then the prompt', async () => {
  // The CLI reads each picture before it sends it, and one it cannot read
  // reaches the model as a line of text saying so, with no error anywhere.
  const pictures = await Promise.all(
    [10, 200].map((shade) =>
      sharp({ create: { width: 768, height: 432, channels: 3, background: { r: shade, g: 90, b: 160 } } }).jpeg().toBuffer(),
    ),
  );
  const stub = await messagesStub('{"pick": 2}');
  try {
    const images = pictures.map((jpeg, i) => ({ label: `Photo ${i + 1}`, jpeg }));
    const answer = await askCli(stub.url, 'You are the picture editor.', claudePrompt('Pick one.', images));

    assert.equal(answer.text, '{"pick": 2}');
    // The CLI also asks for a title for the session, and adds the date to the prompt.
    const sent = stub.asked.map(({ messages }) => messages[0].content).find((content) => content.at(-1)?.text === 'Pick one.');
    assert.ok(sent, 'no request ended in the prompt');
    assert.deepEqual(
      sent.filter(({ text }) => !text?.startsWith('<system-reminder>')).map(({ type, text, source }) => (source ? [type, source.media_type, source.data] : [type, text])),
      [
        ['text', 'Photo 1'],
        ['image', 'image/jpeg', pictures[0].toString('base64')],
        ['text', 'Photo 2'],
        ['image', 'image/jpeg', pictures[1].toString('base64')],
        ['text', 'Pick one.'],
      ],
    );
  } finally {
    stub.close();
  }
});

test('the bundled CLI gives a reply twice its own output limit, and one it had to finish in a second message is refused', async () => {
  const stub = await messagesStub('Half an article.', { cut: true });
  try {
    await assert.rejects(askCli(stub.url, 'You are the editor.', 'Write it.'), EngineAnswerCutError);
    const run = stub.asked.filter(({ messages }) => messages.length > 1);
    assert.deepEqual(run.map((request) => request.max_tokens), [64_000]);
  } finally {
    stub.close();
  }
});
