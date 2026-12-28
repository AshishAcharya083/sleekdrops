// Claude engine — generation through the Claude Agent SDK, which is the only
// sanctioned consumer of a Claude subscription OAuth token
// (CLAUDE_CODE_OAUTH_TOKEN, minted by `claude setup-token`). Same pattern as
// devteam-platform: the credential is resolved per run and injected into the
// child process environment only (never an argv). Each platform chooses which
// credential signs in (`claude_auth`): the subscription token or an Anthropic
// API key. Left unset, a token outranks an API key so the subscription
// actually gets used. The admin-set token and key are platform-wide: pasted
// once in Settings, they serve every platform.
//
// The engine runs in one of two shapes:
//   single-shot  — one turn, no tools. The default: the stage was handed its
//                  evidence and answers from it.
//   verifying    — `search: true`. The model gets live web search and a page
//                  reader (llm/searchTools.ts) and several turns to use them
//                  before it answers. Every stage agent asks for this; the
//                  outliner, writer and editor also get record_fact
//                  (`recordFacts`), which adds a fact from a page they read to
//                  the research.
//
// Isolation is deliberate in both shapes: no built-in tools, no filesystem
// settings, no MCP config beyond the one server we pass, and a cwd outside any
// repo — so a CLAUDE.md or a ~/.claude/settings.json on the host can never
// change what a published article says.
import { tmpdir } from 'node:os';
import { query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { config } from '../config.js';
import { withDeadline } from '../lib/deadline.js';
import {
  ClaudeUsageLimitError,
  isAtLimit,
  isUsageLimitText,
  resetFromLimitText,
  type RateLimitInfo,
} from './claudeUsage.js';
import { FACT_FINDING_TOOLS, VERIFY_TOOLS, verificationServer } from './searchTools.js';
import type { AuthMode, ChatImage, ChatOptions, CredentialSource, LlmResult, LlmSettings } from './index.js';

/**
 * Turn budget when search is on. Generous enough for a handful of searches and
 * the pages behind them, bounded so a model that keeps looking can't spend the
 * whole of its stage's wall-clock budget on one call.
 */
const SEARCH_MAX_TURNS = 24;

/**
 * Turn budget without tools. Not 1, which is what this was and what broke the
 * outline stage the first time a real token was configured: a turn is one
 * assistant response, Opus 5 runs adaptive thinking by default, and a reply
 * that arrives as thinking-then-answer spends two. At 1 that failed outright
 * with `error_max_turns`, intermittently — the same call succeeded on a retry,
 * which is the worst kind of bug to read off a dashboard.
 *
 * Headroom is close to free here: with `tools: []` there is nothing to call,
 * so the only thing extra turns buy is the model finishing its sentence.
 */
const SINGLE_SHOT_MAX_TURNS = 6;

/**
 * The most one reply may run to, its thinking included. Left to itself the CLI
 * stops a reply at 32,000, and the edit of a long article with graphics gets
 * there.
 */
const MAX_OUTPUT_TOKENS = 64_000;

/**
 * Wall-clock allowance for one call.
 *
 * This used to be `setTimeout(() => abort.abort(), TIMEOUT_MS)` and nothing
 * else, which is not a timeout: aborting only asks the SDK to stop. If the
 * for-await over its stream never yields again - the exact failure this exists
 * for - the await never settles, the `finally` is never reached, and the call
 * outlives its own abort with nothing left to stop it. The deadline now
 * settles the promise the caller is waiting on, and the abort plus the timer
 * cleanup happen on the timeout path itself rather than in a `finally` that
 * may never run.
 */
const TIMEOUT_MS = 10 * 60 * 1000;

export interface ClaudeCredential {
  envName: 'CLAUDE_CODE_OAUTH_TOKEN' | 'ANTHROPIC_API_KEY';
  value: string;
  mode: AuthMode;
  source: CredentialSource;
}

/**
 * The credential a run signs in with, or null (engine disabled). Within each
 * kind the value saved in admin Settings, shared by every platform, wins over
 * apps/agent/.env.
 *
 *   'subscription' — the token only.
 *   'api_key'      — the API key only.
 *   unset          — the token, else the API key: the order from before the
 *                    choice existed, so a platform that never made it runs
 *                    exactly as it did.
 */
export function resolveClaudeCredential(settings: LlmSettings): ClaudeCredential | null {
  const subscription: ClaudeCredential | null = settings.claude_token
    ? { envName: 'CLAUDE_CODE_OAUTH_TOKEN', value: settings.claude_token, mode: 'subscription', source: 'admin-settings' }
    : config.claude.oauthToken
      ? { envName: 'CLAUDE_CODE_OAUTH_TOKEN', value: config.claude.oauthToken, mode: 'subscription', source: 'env-oauth-token' }
      : null;
  const apiKey: ClaudeCredential | null = settings.anthropic_api_key
    ? { envName: 'ANTHROPIC_API_KEY', value: settings.anthropic_api_key, mode: 'api_key', source: 'admin-settings' }
    : config.claude.apiKey
      ? { envName: 'ANTHROPIC_API_KEY', value: config.claude.apiKey, mode: 'api_key', source: 'env-api-key' }
      : null;
  if (settings.claude_auth === 'subscription') return subscription;
  if (settings.claude_auth === 'api_key') return apiKey;
  return subscription ?? apiKey;
}

/** What a Claude stage says when the credential its platform asked for is missing. */
export function claudeNotConfigured(mode?: AuthMode): string {
  if (mode === 'subscription') {
    return (
      'Claude engine not configured — Settings says to sign in with a subscription token, and none ' +
      'is saved there or set as CLAUDE_CODE_OAUTH_TOKEN in apps/agent/.env. Mint one with ' +
      '`claude setup-token` and paste it in admin Settings'
    );
  }
  if (mode === 'api_key') {
    return (
      'Claude engine not configured — Settings says to sign in with an Anthropic API key, and none ' +
      'is saved there or set as ANTHROPIC_API_KEY in apps/agent/.env'
    );
  }
  return CLAUDE_NOT_CONFIGURED;
}

export const CLAUDE_NOT_CONFIGURED =
  'Claude engine not configured — paste a subscription token (from `claude setup-token`) or an ' +
  'Anthropic API key in admin Settings, or set CLAUDE_CODE_OAUTH_TOKEN / ANTHROPIC_API_KEY in apps/agent/.env';

/**
 * The SDK options for one run. Split out so the isolation guarantees can be
 * asserted without a credential or a network: no built-in tools in either
 * shape, no host settings, no MCP config beyond ours, and search tools only
 * when the caller actually asked to verify something.
 */
export function queryOptions(
  opts: Pick<ChatOptions, 'system' | 'search' | 'recordFacts'>,
  model: string,
  env: Record<string, string>,
) {
  return {
    systemPrompt: opts.system ?? '',
    model,
    maxTurns: opts.search ? SEARCH_MAX_TURNS : SINGLE_SHOT_MAX_TURNS,
    // No built-in tools in either shape: no Bash, no file access, no network
    // beyond the search server below.
    tools: [],
    ...(opts.search
      ? {
          mcpServers: { verify: verificationServer({}, { recordFacts: opts.recordFacts }) },
          allowedTools: opts.recordFacts ? FACT_FINDING_TOOLS : VERIFY_TOOLS,
        }
      : { allowedTools: [] }),
    strictMcpConfig: true,
    settingSources: [], // ignore ~/.claude and any project settings
    env: { ...env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(MAX_OUTPUT_TOKENS) },
    cwd: tmpdir(), // keep the CLI away from any repo's CLAUDE.md/settings
  };
}

/**
 * What a run is asked. The SDK takes a picture only as message content, so a
 * prompt with pictures goes in as a stream of one message.
 */
export function claudePrompt(text: string, images: readonly ChatImage[] = []): string | AsyncIterable<SDKUserMessage> {
  return images.length === 0 ? text : messageWithImages(text, images);
}

async function* messageWithImages(text: string, images: readonly ChatImage[]): AsyncGenerator<SDKUserMessage> {
  yield {
    type: 'user',
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        ...images.flatMap(({ label, jpeg }) => [
          { type: 'text' as const, text: label },
          {
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: jpeg.toString('base64') },
          },
        ]),
        { type: 'text', text },
      ],
    },
  };
}

/** What a caller hears from a run while it goes. */
export interface ClaudeRunHooks {
  /**
   * Each rate-limit reading the run's replies carry: the subscription's usage,
   * kept fresh by the work itself (llm/claudeUsage.ts).
   */
  onRateLimit?: (info: RateLimitInfo) => void;
}

/**
 * The limit a run met, with the reset it was told: the last reading's, only
 * when that reading is the one at the limit, else the CLI's own words. A
 * reading with room left is another window's, and its reset says nothing about
 * when this limit lifts; without a reset, chat() asks a probe for it.
 */
function usageLimit(info: RateLimitInfo | null, text: string | null): ClaudeUsageLimitError {
  const resetAt =
    info && isAtLimit(info.status) && typeof info.resetsAt === 'number' && Number.isFinite(info.resetsAt)
      ? new Date(info.resetsAt * 1000)
      : resetFromLimitText(text);
  return new ClaudeUsageLimitError(resetAt);
}

/**
 * Anthropic refused the credential the run signed in with (HTTP 401 or 403).
 * Worded as any other error the run returned; the class is what lets chat()
 * skip a refused pool token instead of retrying on it.
 */
export class ClaudeCredentialRejectedError extends Error {
  override readonly name = 'ClaudeCredentialRejectedError';

  constructor(
    readonly httpStatus: number,
    message: string,
  ) {
    super(message);
  }
}

export function isClaudeCredentialRejected(err: unknown): err is ClaudeCredentialRejectedError {
  return (
    err instanceof ClaudeCredentialRejectedError || (err instanceof Error && err.name === 'ClaudeCredentialRejectedError')
  );
}

/** An answer that came in more than one message, of which a run's result has only the last. */
export class EngineAnswerCutError extends Error {
  override readonly name = 'EngineAnswerCutError';
  constructor() {
    super('Claude engine had its answer cut off at its output limit');
  }
}

/**
 * Read one run's messages to its answer. Split out of claudeChat so the
 * stream's handling, the usage limit above all, can be driven by a test
 * without a credential or a CLI.
 *
 * A run the CLI ends as an error comes back as `subtype: 'success'` with
 * `is_error` set and the error's text as its `result`, and that text used to be
 * returned as the model's answer. It is thrown now. When it is the
 * subscription's usage limit - the run's last rate-limit reading said
 * rejected, or the text says the limit was hit - it is a ClaudeUsageLimitError
 * carrying the reset, so the work can wait for it rather than fail.
 *
 * A reply that meets the output limit is finished by the CLI in a second
 * message, and the run's `result` is then that message alone: an edit once put
 * the last nine tokens of an article in place of the article. An answer in more
 * than one message is therefore an EngineAnswerCutError, and chat() asks again.
 */
export async function readClaudeRun(
  messages: AsyncIterable<SDKMessage>,
  run: { model: string; turnBudget: number; hooks?: ClaudeRunHooks },
): Promise<LlmResult> {
  let limit: RateLimitInfo | null = null;
  const limitMet = () => isAtLimit(limit?.status);
  /** The messages the answer is in: those with text since the last tool call. */
  const answeredIn = new Set<string>();
  try {
    for await (const message of messages) {
      if (message.type === 'rate_limit_event') {
        limit = message.rate_limit_info;
        run.hooks?.onRateLimit?.(message.rate_limit_info);
        continue;
      }
      if (message.type === 'assistant') {
        const { id, content } = message.message;
        if (content.some((block) => block.type === 'tool_use')) answeredIn.clear();
        else if (content.some((block) => block.type === 'text')) answeredIn.add(id);
        continue;
      }
      if (message.type !== 'result') continue;
      if (message.subtype !== 'success') {
        if (limitMet()) throw usageLimit(limit, null);
        throw new Error(
          message.subtype === 'error_max_turns'
            ? `Claude engine hit its ${run.turnBudget}-turn budget before answering`
            : `Claude engine failed (${message.subtype})`,
        );
      }
      if (message.is_error) {
        if (limitMet() || isUsageLimitText(message.result)) throw usageLimit(limit, message.result);
        const status = message.api_error_status ? ` (HTTP ${message.api_error_status})` : '';
        const text = `Claude engine returned an error${status}: ${(message.result ?? '').slice(0, 300)}`;
        if (message.api_error_status === 401 || message.api_error_status === 403) {
          throw new ClaudeCredentialRejectedError(message.api_error_status, text);
        }
        throw new Error(text);
      }
      if (!message.result) throw new Error('Claude engine returned an empty completion');
      if (answeredIn.size > 1) throw new EngineAnswerCutError();
      const usage = message.usage;
      return {
        text: message.result,
        model: run.model,
        usage: {
          tokensInput:
            (usage.input_tokens ?? 0) +
            (usage.cache_read_input_tokens ?? 0) +
            (usage.cache_creation_input_tokens ?? 0),
          tokensOutput: usage.output_tokens ?? 0,
          // 0 on a subscription; real USD when it signs in with an API key.
          costUsd: message.total_cost_usd ?? 0,
        },
      };
    }
  } catch (err) {
    // The CLI can also end the stream by throwing; at the limit that is the
    // same wait, not a failure.
    if (err instanceof ClaudeUsageLimitError) throw err;
    if (limitMet() || isUsageLimitText(err instanceof Error ? err.message : String(err))) {
      throw usageLimit(limit, err instanceof Error ? err.message : String(err));
    }
    throw err;
  }
  throw new Error('Claude engine ended without a result message');
}

/**
 * One Claude run. It signs in with `credential`, a pool token chat() chose,
 * or else the credential the platform's settings resolve to.
 */
export async function claudeChat(
  opts: ChatOptions,
  settings: LlmSettings,
  hooks: ClaudeRunHooks = {},
  credential: ClaudeCredential | null = resolveClaudeCredential(settings),
): Promise<LlmResult> {
  if (!credential) throw new Error(claudeNotConfigured(settings.claude_auth));

  // Exactly one Anthropic credential in the child env: an inherited API key
  // would silently outrank the subscription token in the CLI's precedence.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ANTHROPIC_API_KEY' && k !== 'CLAUDE_CODE_OAUTH_TOKEN') env[k] = v;
  }
  env[credential.envName] = credential.value;

  // Note: opts.maxTokens has no effect here. The Agent SDK exposes no output
  // budget per call, so MAX_OUTPUT_TOKENS applies to every one. It is a
  // Gemini-engine hint only — don't rely on it to bound a Claude reply.
  const model = opts.model.replace(/^anthropic\//, '');
  const prompt = opts.jsonMode
    ? `${opts.prompt}\n\nReply with ONLY the JSON value — no prose, no code fences.`
    : opts.prompt;

  const abort = new AbortController();
  const run = query({
    prompt: claudePrompt(prompt, opts.images),
    options: { ...queryOptions(opts, model, env), abortController: abort },
  });

  return withDeadline(
    TIMEOUT_MS,
    () =>
      readClaudeRun(run, {
        model,
        turnBudget: opts.search ? SEARCH_MAX_TURNS : SINGLE_SHOT_MAX_TURNS,
        hooks,
      }),
    () => {
      // Both of these on the timeout path, not in a `finally`: the abort tears
      // down the CLI child process, and closing the stream releases the
      // iterator the abort alone may never reach. Best effort - a stream that
      // has stopped yielding may not accept a return either.
      abort.abort();
      void run.return(undefined).catch(() => {});
      return new Error(
        `Claude engine did not answer within ${TIMEOUT_MS / 60_000} minutes`,
      );
    },
  );
}
