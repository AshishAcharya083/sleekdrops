// LLM abstraction layer — two engines, routed by model id at call time:
//
//   gemini  — every model id that isn't claude-*. Runs through Google's Agent
//             Development Kit (@google/adk). Auth: admin-set API key, else
//             Vertex AI ADC (GOOGLE_GENAI_USE_VERTEXAI=true), else
//             GEMINI_API_KEY from .env.
//   claude  — model ids starting with "claude". Runs through the Claude Agent
//             SDK (@anthropic-ai/claude-agent-sdk), which authenticates with a
//             Claude subscription via CLAUDE_CODE_OAUTH_TOKEN (from `claude
//             setup-token`) — or ANTHROPIC_API_KEY as a pay-per-token fallback.
//             The token only works through the Agent SDK/CLI; it is NOT an API
//             bearer, which is why this engine exists at all.
//
// The admin-set key and token are platform-wide: entered once, kept in
// shared_settings, and used by every platform. The model choices and the
// engine toggle stay each platform's own, in its `llm` settings row.
//
// Which agents use which engine is decided in pipeline/runner.ts (modelFor):
// every stage that runs a prompt — topic scout, researcher, keyword
// strategist, outliner, writer, SEO reviewer, editor — follows the admin
// engine toggle, which defaults to Claude Opus 5. The image agent is the one
// exception and is pinned to Gemini, because vision checking and image
// generation are that engine's capabilities, not a preference. A per-agent
// model override may name any model from either engine.
//
// Both engines can be given live web search (`search: true`) so a stage can
// check a fact instead of trusting its context: Gemini uses Google Search
// grounding, Claude uses the in-process tools in ./searchTools.ts.
import { z } from 'zod';
import { config } from '../config.js';
import { getSetting, getSharedSetting, setSetting, setSharedSetting } from '../db/pool.js';
import { settingsCache } from '../lib/settingsCache.js';
import { noteLlmCall, noteLlmCallEnded } from './callTrace.js';
import { geminiChat } from './gemini.js';
import { claudeChat, CLAUDE_NOT_CONFIGURED, resolveClaudeCredential } from './claude.js';
import { activeModelStub } from './modelStub.js';

export { CLAUDE_NOT_CONFIGURED };

/** A platform's engine settings with the platform-wide credentials merged in. */
export interface LlmSettings {
  /** Google AI Studio key, shared by every platform. Empty = Vertex ADC or GEMINI_API_KEY. */
  gemini_api_key?: string;
  /** Default Gemini model for every agent without an override. */
  gemini_model?: string;
  /** Claude subscription OAuth token from `claude setup-token`, shared by every platform. */
  claude_token?: string;
  /** Model the Claude engine runs. Defaults to claude-opus-5. */
  claude_model?: string;
  /**
   * Engine for every article-writing stage: Claude subscription or Gemini.
   * Named `prose_engine` for the settings rows already in the database — it
   * covered writer + editor only when it was introduced, and now covers
   * research, keyword strategy, outlining and review as well.
   */
  prose_engine?: ProseEngine;
}

export const PROSE_ENGINES = ['claude', 'gemini'] as const;
export type ProseEngine = (typeof PROSE_ENGINES)[number];

export function isProseEngine(value: unknown): value is ProseEngine {
  return typeof value === 'string' && (PROSE_ENGINES as readonly string[]).includes(value);
}

const MAX_SETTING_CHARS = 1000;
const credential = z.string().trim().max(MAX_SETTING_CHARS).optional();
const modelId = z.string().trim().max(MAX_SETTING_CHARS).optional();

/** What a settings save may write under `llm`. */
export const llmSettingsSchema = z.object({
  gemini_api_key: credential,
  gemini_model: modelId,
  claude_token: credential,
  claude_model: modelId,
  prose_engine: z.enum(PROSE_ENGINES).optional(),
}) satisfies z.ZodType<LlmSettings>;

/** The admin-set engine credentials, shared by every platform. */
type LlmCredentials = Pick<LlmSettings, 'gemini_api_key' | 'claude_token'>;

/** The engine settings each platform keeps for itself. */
type LlmPlatformSettings = Omit<LlmSettings, keyof LlmCredentials>;

/** The per-platform settings key of LlmPlatformSettings. */
export const LLM_SETTING = 'llm';

/** The shared settings key of LlmCredentials. */
export const LLM_CREDENTIALS_SETTING = 'llm_credentials';

/** Every platform's engine credentials; none set means each engine falls back to apps/agent/.env. */
export function llmCredentials(): Promise<LlmCredentials> {
  return getSharedSetting<LlmCredentials>(LLM_CREDENTIALS_SETTING, {});
}

/** `llm` split into the credentials every platform shares and the rest, which is the platform's own. */
function splitLlmSettings(llm: LlmSettings): { credentials: LlmCredentials; platform: LlmPlatformSettings } {
  const { gemini_api_key, claude_token, ...platform } = llm;
  const credentials: LlmCredentials = {};
  if (gemini_api_key !== undefined) credentials.gemini_api_key = gemini_api_key;
  if (claude_token !== undefined) credentials.claude_token = claude_token;
  return { credentials, platform };
}

/**
 * Save a platform's `llm` settings. A key or token it names goes to the
 * credentials every platform shares, and an empty one clears it everywhere;
 * one it leaves out keeps its value. The rest replaces the platform's own row.
 */
export async function saveLlmSettings(platformId: string, llm: LlmSettings): Promise<void> {
  const { credentials, platform } = splitLlmSettings(llm);
  if (Object.keys(credentials).length > 0) {
    const merged = { ...(await llmCredentials()), ...credentials };
    const kept = Object.entries(merged).filter(([, value]) => value !== '');
    await setSharedSetting(LLM_CREDENTIALS_SETTING, Object.fromEntries(kept));
  }
  await setSetting(platformId, LLM_SETTING, platform);
}

const llmCache = settingsCache<string, LlmSettings>();

/**
 * A platform's admin-settable LLM config with the shared credentials, cached
 * to spare the DB. The settings save clears it, so pasting a Claude token
 * does not leave the engine reporting itself unconfigured until the cache
 * expires.
 */
export function llmSettings(platformId: string): Promise<LlmSettings> {
  return llmCache.get(platformId, async () => {
    const [own, credentials] = await Promise.all([
      getSetting<LlmSettings>(platformId, LLM_SETTING, {}),
      llmCredentials(),
    ]);
    return { ...splitLlmSettings(own).platform, ...credentials };
  });
}

export function defaultGeminiModel(s: LlmSettings): string {
  // Tolerate the old OpenRouter-style "google/gemini-*" ids in stale settings.
  return (s.gemini_model || config.geminiModelDefault).replace(/^google\//, '');
}

export function defaultClaudeModel(s: LlmSettings): string {
  return (s.claude_model || config.claude.modelDefault).replace(/^anthropic\//, '');
}

export const isClaudeModel = (model: string): boolean =>
  model.replace(/^anthropic\//, '').startsWith('claude');

/** True when the Claude engine has a usable credential (token or API key). */
export async function claudeConfigured(platformId: string): Promise<boolean> {
  return (await resolveClaudeCredential(await llmSettings(platformId))) !== null;
}

/** Where an engine's credential came from — reported, never the value itself. */
export type CredentialSource =
  | 'admin-settings'
  | 'env-oauth-token'
  | 'env-api-key'
  | 'vertex-adc'
  | null;

export interface EngineReadiness {
  configured: boolean;
  source: CredentialSource;
}

export interface EngineStatus {
  claude: EngineReadiness;
  gemini: EngineReadiness;
}

/**
 * Which engines can actually run, for the admin panel.
 *
 * This exists because the failure it reports used to be invisible: the toggle
 * said Claude, no token was set anywhere, and every stage quietly ran on
 * Gemini and wrote `gemini-2.5-flash` into its session row. The panel now says
 * so before a single article is queued.
 */
export async function engineStatus(platformId: string): Promise<EngineStatus> {
  const settings = await llmSettings(platformId);
  const credential = resolveClaudeCredential(settings);
  return {
    claude: {
      configured: credential !== null,
      source:
        credential === null
          ? null
          : settings.claude_token
            ? 'admin-settings'
            : credential.envName === 'CLAUDE_CODE_OAUTH_TOKEN'
              ? 'env-oauth-token'
              : 'env-api-key',
    },
    gemini: settings.gemini_api_key
      ? { configured: true, source: 'admin-settings' }
      : config.vertex.enabled
        ? { configured: true, source: 'vertex-adc' }
        : config.geminiApiKey
          ? { configured: true, source: 'env-api-key' }
          : { configured: false, source: null },
  };
}

export interface LlmUsage {
  tokensInput: number;
  tokensOutput: number;
  costUsd: number;
}

export interface LlmResult {
  text: string;
  usage: LlmUsage;
  model: string;
}

export interface ChatOptions {
  /** The platform the call is made for: its engine settings and credentials answer it. */
  platformId: string;
  model: string;
  system?: string;
  prompt: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask the engine for a JSON object response (best effort). */
  jsonMode?: boolean;
  /**
   * Give the model live web search so it can verify what it is about to say.
   * Only the stages that check facts turn this on — the writer and the editor
   * work from the dossier alone, so a draft can never quietly acquire a source
   * nobody reviewed.
   */
  search?: boolean;
}

/** Accumulates usage across the several LLM calls one agent run makes. */
export class UsageTracker {
  tokensInput = 0;
  tokensOutput = 0;
  costUsd = 0;
  llmCalls = 0;
  models = new Set<string>();

  add(result: LlmResult): void {
    this.tokensInput += result.usage.tokensInput;
    this.tokensOutput += result.usage.tokensOutput;
    this.costUsd += result.usage.costUsd;
    this.llmCalls += 1;
    this.models.add(result.model);
  }
}

/** Attempts one chat() makes before giving up. Reported in a timeout message. */
export const CHAT_ATTEMPTS = 3;

export async function chat(opts: ChatOptions): Promise<LlmResult> {
  const stub = activeModelStub();
  if (stub) {
    const text = await stub({
      kind: 'chat',
      model: opts.model,
      system: opts.system,
      prompt: opts.prompt,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      jsonMode: opts.jsonMode,
      search: opts.search,
    });
    return { text, usage: { tokensInput: 0, tokensOutput: 0, costUsd: 0 }, model: opts.model };
  }
  const settings = await llmSettings(opts.platformId);
  let lastError: unknown;
  for (let attempt = 0; attempt < CHAT_ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 2000 * attempt));
    // What the stage is waiting on, for the message it gets if it never
    // stops waiting. Costs nothing when no stage run is in scope.
    noteLlmCall({
      model: opts.model,
      search: opts.search ?? false,
      attempt: attempt + 1,
      attemptsAllowed: CHAT_ATTEMPTS,
      startedAt: Date.now(),
    });
    try {
      const result = isClaudeModel(opts.model)
        ? await claudeChat(opts, settings)
        : await geminiChat(opts, settings);
      noteLlmCallEnded();
      return result;
    } catch (err) {
      noteLlmCallEnded();
      lastError = err;
      // Config errors won't fix themselves — only retry transient failures.
      if (err instanceof Error && /not configured|no credential/i.test(err.message)) throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Extract a JSON value from an LLM response that may wrap it in prose or a
 * ```json fence.
 *
 * The balanced scan starts at whichever structural character comes FIRST and
 * only ever returns a COMPLETE outer value. That is deliberate and it is the
 * whole point of this function: the earlier version tried `{` and then fell
 * back to `[`, so a reply cut off mid-object would skip past the unterminated
 * `{` and return the first complete array nested inside it. A truncated
 * research dossier came back as its own `facts` array — valid JSON, plausible
 * shape, silently missing every product — and the pipeline published from it.
 * A truncated value must fail here so chatJson can reprompt.
 */
export function extractJson<T>(text: string): T {
  const stripped = text
    .replace(/^```(?:json)?\s*/im, '')
    .replace(/```\s*$/m, '')
    .trim();
  try {
    return JSON.parse(stripped) as T;
  } catch {
    /* fall through to the balanced scan */
  }

  const objectAt = text.indexOf('{');
  const arrayAt = text.indexOf('[');
  const candidates = [objectAt, arrayAt].filter((i) => i !== -1);
  if (candidates.length === 0) {
    throw new Error(`No JSON value in LLM response: ${text.slice(0, 200)}...`);
  }
  const start = Math.min(...candidates);
  const open = text[start];
  const close = open === '{' ? '}' : ']';

  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return JSON.parse(text.slice(start, i + 1)) as T;
    }
  }
  // Unbalanced: the value was cut off. Never reach inside it for a fragment.
  throw new Error(
    `Truncated JSON in LLM response — the outer ${open}...${close} never closes: ${text.slice(0, 200)}...`,
  );
}

/**
 * A shape check for a JSON stage. Returns null when the value is usable, or a
 * complaint that is fed back to the model verbatim on the reprompt.
 *
 * Valid JSON of the wrong shape is the failure mode worth guarding: it flows
 * through `?? []` and `?.field` defaults all the way to a published article
 * with nothing in it, and every stage in between reports success.
 */
export type ShapeCheck<T> = (value: unknown) => string | null;

/** The common case: a JSON object (not an array) carrying these keys. */
export function requireKeys<T>(...keys: Array<keyof T & string>): ShapeCheck<T> {
  return (value) => {
    if (value === null || typeof value !== 'object') return `Expected a JSON object, got ${value === null ? 'null' : typeof value}.`;
    if (Array.isArray(value)) {
      return 'Expected a JSON object, got an array — return the whole object, not one of its fields.';
    }
    const missing = keys.filter((k) => (value as Record<string, unknown>)[k] === undefined);
    return missing.length > 0 ? `Missing required field(s): ${missing.join(', ')}.` : null;
  };
}

/**
 * How many times a structured stage may be asked again for its JSON after a
 * parse or shape failure.
 *
 * It was one, and one was demonstrably too few: a card died on "Expected ','
 * or ']' in JSON at position 2546" out of the outliner, which means two
 * malformed replies in a row ended an article that would very likely have
 * parsed on a third. A reprompt is one call against a prompt the model has
 * already been paid to read; the stage it saves is the whole rest of the
 * article. Two is where that stops being cheap - a model that has now failed
 * three times is not having a bad moment, and the stage retry above it
 * (pipeline/failures.ts) is the better place to spend the next attempt.
 */
export const JSON_REPROMPT_BUDGET = 2;

/** What the model is told after a reply we could not use. */
function repromptFor(why: string, attemptsSoFar: number): string {
  const base =
    `Your previous reply could not be used: ${why}\n` +
    `Reply with ONLY the complete JSON value - no prose, no code fences, and do not omit any field.`;
  // Second time around the likeliest cause is length: the reply ran long and
  // stopped mid-value. Asking for the same thing again just buys the same cut.
  return attemptsSoFar < 2
    ? base
    : `${base}\nThat is now ${attemptsSoFar} unusable replies. If the value is long, keep every ` +
        `required field but make each one shorter - a complete, terse JSON value is worth far more ` +
        `than a detailed one that stops halfway.`;
}

/**
 * A structured stage's reply was still unusable after every reprompt the
 * budget allows. The message is the last complaint verbatim - it is what the
 * operator reads on a failed card - and the class is what the stage runner
 * classifies on, so a ShapeCheck is free to word its complaint however it
 * helps the model rather than however the taxonomy happens to match.
 */
export class UnusableJsonError extends Error {
  override readonly name = 'UnusableJsonError';

  constructor(
    readonly reason: 'parse' | 'shape',
    readonly replies: number,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/**
 * extractJson() + the shape check over a sender, with a bounded reprompt on a
 * parse failure OR a shape failure. `check` is what stops a well-formed reply
 * of the wrong shape reaching the database.
 *
 * Split out from chatJson so the reprompt budget can be exercised without a
 * live engine: `send` is handed the prompt and returns the raw reply text.
 * A throw from `send` itself is NOT reprompted - a transport fault has already
 * been retried inside chat(), and re-asking a socket that is down for better
 * JSON is nonsense. It propagates, and the stage runner decides what a
 * transport fault costs.
 */
export async function repromptJson<T>(
  send: (prompt: string) => Promise<string>,
  prompt: string,
  check?: ShapeCheck<T>,
): Promise<T> {
  let lastError: unknown;
  let lastReason: UnusableJsonError['reason'] = 'parse';
  for (let unusable = 0; unusable <= JSON_REPROMPT_BUDGET; unusable++) {
    const why = lastError instanceof Error ? lastError.message : String(lastError);
    const text = await send(
      unusable === 0 ? prompt : `${prompt}\n\n${repromptFor(why, unusable)}`,
    );
    let value: T;
    try {
      value = extractJson<T>(text);
    } catch (err) {
      lastError = err;
      lastReason = 'parse';
      continue;
    }
    const problem = check?.(value);
    if (!problem) return value;
    lastError = new Error(problem);
    lastReason = 'shape';
  }
  throw new UnusableJsonError(lastReason, JSON_REPROMPT_BUDGET + 1, lastError);
}

/** chat() + repromptJson(), accumulating usage for every call it takes. */
export async function chatJson<T>(
  opts: ChatOptions,
  tracker?: UsageTracker,
  check?: ShapeCheck<T>,
): Promise<T> {
  return repromptJson<T>(
    async (prompt) => {
      const result = await chat({ ...opts, jsonMode: true, prompt });
      tracker?.add(result);
      return result.text;
    },
    opts.prompt,
    check,
  );
}
