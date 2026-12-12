// What the Claude engine is allowed to do. These are the guarantees an
// operator cannot check by reading a session row: that a stage which was not
// asked to verify anything cannot reach the network, and that neither shape
// can read the host's files or settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { queryOptions, readClaudeRun } from './claude.js';
import { isUsageLimitError } from './claudeUsage.js';
import { READ_PAGE_TOOL, VERIFY_TOOLS, WEB_SEARCH_TOOL } from './searchTools.js';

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

test('search adds tools without opening the built-in set', () => {
  // The MCP server is the complete list of what an agent can do. If the
  // built-in preset ever leaked in, a stage could read files and run commands.
  for (const opts of [{}, { search: true }]) {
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

test('a failed run with no limit reading keeps its own message', async () => {
  await assert.rejects(
    readClaudeRun(stream({ type: 'result', subtype: 'error_max_turns', is_error: true, usage: USAGE }), run()),
    /hit its 6-turn budget before answering/,
  );
});
