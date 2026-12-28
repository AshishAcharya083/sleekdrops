// LLM abstraction layer — three engines, routed by model id at call time:
//
//   gemini  — every model id the other two do not claim. Runs through Google's
//             Agent Development Kit (@google/adk). Auth: admin-set API key,
//             else Vertex AI ADC (GOOGLE_GENAI_USE_VERTEXAI=true), else
//             GEMINI_API_KEY from .env.
//   claude  — model ids starting with "claude". Runs through the Claude Agent
//             SDK (@anthropic-ai/claude-agent-sdk), which signs in with a
//             Claude subscription token (CLAUDE_CODE_OAUTH_TOKEN, from `claude
//             setup-token`) or an Anthropic API key, billed per token. The
//             token only works through the Agent SDK/CLI; it is NOT an API
//             bearer, which is why this engine exists at all.
//   codex   — OpenAI model ids (gpt-*, o1/o3-style, codex-*, openai/*). Runs
//             through the Codex SDK (@openai/codex-sdk), which signs in with a
//             ChatGPT subscription login (the auth.json `codex login` writes)
//             or an OpenAI API key.
//
// The admin-set keys, tokens and logins are platform-wide: entered once, kept
// in shared_settings, and used by every platform. The model choices, the
// engine toggle and which credential each engine signs in with stay each
// platform's own, in its `llm` settings row. No credential value is ever sent
// back to the admin panel: it learns only whether each one is set, and where
// from.
//
// Which agents use which engine is decided in pipeline/runner.ts (modelFor):
// every stage that runs a prompt — topic scout, researcher, keyword
// strategist, outliner, writer, SEO reviewer, editor, image agent — follows the
// admin engine toggle, which defaults to Claude Opus 5. A per-agent model
// override may name any model from any engine. Generating an image is the one
// job no toggle moves: only Gemini does it (./genai.ts), on the platform's
// image model.
//
// Every engine can be shown pictures with a prompt (`images`), so choosing a
// photo is a stage like any other.
//
// Every engine can be given live web search (`search: true`) so a stage can
// check a fact instead of trusting its context: Gemini uses Google Search
// grounding, Claude uses the in-process tools in ./searchTools.ts, and Codex
// uses its own web search.
//
// A stage that may add what it finds to the research passes a ledger
// (`recordFacts`). Only the Claude engine offers record_fact to file into it,
// because only its tools see which pages a run read; on Gemini and Codex the
// ledger stays empty, and recordsFoundFacts tells the stage so beforehand.
//
// A Claude call that signs in with a subscription token runs on the least-used
// token of the Vault-backed pool (./claudePool.ts) while rotation is on for its
// site, else on the single token. Either way calls respect the token's usage
// hold (./claudeUsage.ts): a call made while it is held throws a
// ClaudeUsageHoldError instead of running, and a run that meets the usage
// limit starts the hold and throws the same, so the stage that made it is
// handed back to wait - for the next free pool token, or the single token's
// reset - rather than failing.
import { z } from 'zod';
import { config } from '../config.js';
import type { FoundFactLedger } from '../content/foundFacts.js';
import { getSetting, getSharedSetting, mergeSetting, mergeSharedSetting, q } from '../db/pool.js';
import { describeIssue } from '../lib/inputIssue.js';
import { clearSettingsCaches, settingsCache } from '../lib/settingsCache.js';
import { sleep } from '../lib/sleep.js';
import { noteLlmCall, noteLlmCallEnded } from './callTrace.js';
import { GEMINI_NOT_CONFIGURED, geminiChat } from './gemini.js';
import {
  claudeChat,
  claudeNotConfigured,
  CLAUDE_NOT_CONFIGURED,
  isClaudeCredentialRejected,
  resolveClaudeCredential,
  type ClaudeCredential,
  type ClaudeCredentialRejectedError,
  type ClaudeRunHooks,
} from './claude.js';
import {
  choosePoolToken,
  holdPoolTokenForLimit,
  notePoolRunReading,
  poolCanSignIn,
  poolGate,
  rejectPoolToken,
  rotationEnabled,
  type ClaudePoolDeps,
  type PoolChoice,
} from './claudePool.js';
import {
  assertNoUsageHold,
  checkClaudeUsage,
  claimUsageState,
  ClaudeUsageHoldError,
  currentClaudeUsage,
  holdForUsageLimit,
  isSubscriptionToken,
  isUsageLimitError,
  noteRunReading,
  resetClaudeUsage,
  UNKNOWN_RESET_HOLD_MS,
  usageFor,
  usageHoldUntil,
  usageView,
  type ClaudeUsageLimitError,
  type ClaudeUsageView,
  type UsageGateOptions,
} from './claudeUsage.js';
import { codexChat, codexNotConfigured, isLoginFile, resolveCodexCredential, type CodexLoginStore } from './codex.js';
import { activeModelStub } from './modelStub.js';
import { LLM_SETTING } from './settingKeys.js';

export { CLAUDE_NOT_CONFIGURED };

/** A platform's engine settings with the platform-wide credentials merged in. */
export interface LlmSettings {
  /** Google AI Studio key, shared by every platform. Empty = Vertex ADC or GEMINI_API_KEY. */
  gemini_api_key?: string;
  /** Default Gemini model for every agent without an override. */
  gemini_model?: string;
  /** Gemini model that generates heroes and social cards. Unset = Nano Banana. */
  image_model?: ImageModel;
  /** Claude subscription OAuth token from `claude setup-token`, shared by every platform. */
  claude_token?: string;
  /** Anthropic API key, billed per token, shared by every platform. Empty = ANTHROPIC_API_KEY. */
  anthropic_api_key?: string;
  /** Which credential the Claude engine signs in with. Unset = the token, else the API key. */
  claude_auth?: AuthMode;
  /** Model the Claude engine runs. Defaults to claude-opus-5. */
  claude_model?: string;
  /** A ChatGPT login for Codex: the contents of ~/.codex/auth.json. Shared by every platform. */
  codex_auth?: string;
  /** OpenAI API key, billed per token, shared by every platform. Empty = OPENAI_API_KEY. */
  openai_api_key?: string;
  /** Which credential the Codex engine signs in with. Unset = the login, else the API key. */
  codex_auth_mode?: AuthMode;
  /** Model the Codex engine runs. Defaults to CODEX_MODEL. */
  codex_model?: string;
  /**
   * Engine for every article-writing stage: Claude, OpenAI Codex or Gemini.
   * Named `prose_engine` for the settings rows already in the database — it
   * covered writer + editor only when it was introduced, and now covers
   * research, keyword strategy, outlining and review as well.
   */
  prose_engine?: ProseEngine;
}

export const PROSE_ENGINES = ['claude', 'gemini', 'codex'] as const;
export type ProseEngine = (typeof PROSE_ENGINES)[number];

export function isProseEngine(value: unknown): value is ProseEngine {
  return typeof value === 'string' && (PROSE_ENGINES as readonly string[]).includes(value);
}

/**
 * The Gemini models that may generate a hero or a social card. Nano Banana
 * comes first and is the default; Imagen 4 is reached through a different
 * Gemini API call (generateImages) than the other two (generateContent).
 *
 * Mirrors apps/admin/src/image-models.ts (IMAGE_MODELS), pinned on both sides
 * by a test of the same literal list.
 */
export const IMAGE_MODELS = ['gemini-2.5-flash-image', 'gemini-3-pro-image-preview', 'imagen-4.0-generate-001'] as const;
export type ImageModel = (typeof IMAGE_MODELS)[number];

export const NANO_BANANA: ImageModel = 'gemini-2.5-flash-image';

export function isImageModel(value: unknown): value is ImageModel {
  return typeof value === 'string' && (IMAGE_MODELS as readonly string[]).includes(value);
}

/** How an engine signs in: a subscription (token or login) or an API key billed per token. */
export const AUTH_MODES = ['subscription', 'api_key'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

const MAX_SETTING_CHARS = 1000;
/** A Codex auth.json holds three JWTs of a few kilobytes each. */
const MAX_LOGIN_CHARS = 50_000;
// A key or token is sent as a header, which cannot carry a space or a line
// break; fetch refuses one with the whole value in its error.
const credential = z
  .string()
  .trim()
  .max(MAX_SETTING_CHARS)
  .regex(/^[\x21-\x7e]*$/, 'must be a single line with no spaces')
  .optional();
const modelId = z.string().trim().max(MAX_SETTING_CHARS).optional();
const authMode = z.enum(AUTH_MODES).optional();
// Never echoes the value back: the message is all a refusal says.
const loginFile = z
  .string()
  .trim()
  .max(MAX_LOGIN_CHARS)
  .refine((value) => value === '' || isLoginFile(value), {
    message: 'must be the contents of a Codex auth.json file',
  })
  .optional();

/** What a settings save may write under `llm`. */
export const llmSettingsSchema = z.object({
  gemini_api_key: credential,
  gemini_model: modelId,
  image_model: z.enum(IMAGE_MODELS).optional(),
  claude_token: credential,
  anthropic_api_key: credential,
  claude_auth: authMode,
  claude_model: modelId,
  codex_auth: loginFile,
  openai_api_key: credential,
  codex_auth_mode: authMode,
  codex_model: modelId,
  prose_engine: z.enum(PROSE_ENGINES).optional(),
}) satisfies z.ZodType<LlmSettings>;

/** Every engine credential: shared by every platform, and never sent to the admin panel. */
export const CREDENTIAL_KEYS = [
  'gemini_api_key',
  'claude_token',
  'anthropic_api_key',
  'codex_auth',
  'openai_api_key',
] as const;
export type CredentialKey = (typeof CREDENTIAL_KEYS)[number];

function isCredentialKey(key: string): key is CredentialKey {
  return (CREDENTIAL_KEYS as readonly string[]).includes(key);
}

/** The admin-set engine credentials, shared by every platform. */
type LlmCredentials = Pick<LlmSettings, CredentialKey>;

/** The engine settings each platform keeps for itself. */
export type LlmPlatformSettings = Omit<LlmSettings, CredentialKey>;

export { LLM_SETTING };

/** The shared settings key of LlmCredentials. */
export const LLM_CREDENTIALS_SETTING = 'llm_credentials';

/** Every platform's engine credentials; none set means each engine falls back to apps/agent/.env. */
export function llmCredentials(): Promise<LlmCredentials> {
  return getSharedSetting<LlmCredentials>(LLM_CREDENTIALS_SETTING, {});
}

/** `llm` split into the credentials every platform shares and the rest, which is the platform's own. */
function splitLlmSettings(llm: LlmSettings): { credentials: LlmCredentials; platform: LlmPlatformSettings } {
  const credentials: LlmCredentials = {};
  const platform: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(llm)) {
    if (value === undefined) continue;
    if (isCredentialKey(key)) credentials[key] = value as string;
    else platform[key] = value;
  }
  return { credentials, platform: platform as LlmPlatformSettings };
}

/** Every field a settings save may write under `llm`. */
const LLM_SETTING_FIELDS = Object.keys(llmSettingsSchema.shape);

/**
 * Save a platform's `llm` settings. A credential it names goes to the
 * credentials every platform shares, and an empty one clears it everywhere;
 * one it leaves out is never written, so a ChatGPT login a Codex run saves
 * while this runs is not put back. The rest replaces the platform's own
 * settings, and a field the save does not own, such as the token pool's
 * rotation switch, is left as it is.
 */
export async function saveLlmSettings(platformId: string, llm: LlmSettings): Promise<void> {
  const { credentials, platform } = splitLlmSettings(llm);
  const named = Object.entries(credentials);
  if (named.length > 0) {
    await mergeSharedSetting(
      LLM_CREDENTIALS_SETTING,
      Object.fromEntries(named.filter(([, value]) => value !== '')),
      named.filter(([, value]) => value === '').map(([key]) => key),
    );
  }
  await mergeSetting(
    platformId,
    LLM_SETTING,
    platform,
    LLM_SETTING_FIELDS.filter((field) => !(field in platform)),
  );
  // A new or cleared token starts with no reading and no hold: both were the
  // old token's, and the next Claude run checks the new one before it starts.
  if ('claude_token' in credentials) await resetClaudeUsage(await savedUsageToken());
}

/**
 * Replace the saved ChatGPT login with the one the Codex CLI refreshed it
 * into, in one statement and only while `previous` is still the saved one:
 * a login an operator pasted meanwhile, or another run saved, is never
 * overwritten. The other credentials in the row are left as they are.
 */
export async function replaceStoredCodexLogin(previous: string, next: string): Promise<boolean> {
  const rows = await q<{ key: string }>(
    `UPDATE shared_settings
        SET value = jsonb_set(value, '{codex_auth}', to_jsonb($3::text)), updated_at = now()
      WHERE key = $1 AND value->>'codex_auth' = $2
      RETURNING key`,
    [LLM_CREDENTIALS_SETTING, previous, next],
  );
  if (rows.length > 0) clearSettingsCaches();
  return rows.length > 0;
}

/** The saved ChatGPT login as the Codex engine reads and replaces it. */
const codexLoginStore: CodexLoginStore = {
  read: async () => (await llmCredentials()).codex_auth,
  replace: replaceStoredCodexLogin,
};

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

/** The model that generates this platform's images: its saved pick, else Nano Banana. */
export function defaultImageModel(s: LlmSettings): ImageModel {
  // The row is read back from the database unchecked, so a value no longer offered falls back too.
  return isImageModel(s.image_model) ? s.image_model : NANO_BANANA;
}

/** The image model a platform's heroes and social cards are generated with. */
export async function platformImageModel(platformId: string): Promise<ImageModel> {
  return defaultImageModel(await llmSettings(platformId));
}

export function defaultClaudeModel(s: LlmSettings): string {
  return (s.claude_model || config.claude.modelDefault).replace(/^anthropic\//, '');
}

export function defaultCodexModel(s: LlmSettings): string {
  return (s.codex_model || config.codex.modelDefault).replace(/^openai\//, '');
}

/** The model an engine runs when nothing more specific names one. */
export function defaultModelForEngine(engine: ProseEngine, s: LlmSettings): string {
  switch (engine) {
    case 'claude':
      return defaultClaudeModel(s);
    case 'codex':
      return defaultCodexModel(s);
    case 'gemini':
      return defaultGeminiModel(s);
  }
}

/**
 * The model every article stage runs on unless it has an override of its
 * own: the default of the engine the toggle names, Claude when it names none.
 */
export function proseModel(s: LlmSettings): string {
  return defaultModelForEngine(s.prose_engine ?? 'claude', s);
}

/**
 * The engine a model id runs on. claude-* is Claude; OpenAI's ids (gpt-*,
 * o1/o3/o4-style, codex-*, anything written openai/...) are Codex; every
 * other id is Gemini, as it was before Codex existed.
 */
export function engineOf(model: string): ProseEngine {
  if (model.replace(/^anthropic\//, '').startsWith('claude')) return 'claude';
  if (/^(?:openai\/|gpt-|codex|o\d)/i.test(model)) return 'codex';
  return 'gemini';
}

/** Where an engine's credential came from — reported, never the value itself. */
export type CredentialSource =
  | 'admin-settings'
  | 'token-pool'
  | 'env-oauth-token'
  | 'env-api-key'
  | 'env-auth-file'
  | 'vertex-adc'
  | null;

export interface EngineReadiness {
  configured: boolean;
  source: CredentialSource;
  /** Which kind of credential the engine signs in with, for the engines that offer a choice. */
  auth?: AuthMode;
}

export interface EngineStatus {
  claude: EngineReadiness;
  gemini: EngineReadiness;
  codex: EngineReadiness;
}

function readiness(credential: { mode: AuthMode; source: CredentialSource } | null): EngineReadiness {
  return credential
    ? { configured: true, source: credential.source, auth: credential.mode }
    : { configured: false, source: null };
}

function geminiReadiness(settings: LlmSettings): EngineReadiness {
  if (settings.gemini_api_key) return { configured: true, source: 'admin-settings' };
  if (config.vertex.enabled) return { configured: true, source: 'vertex-adc' };
  if (config.geminiApiKey) return { configured: true, source: 'env-api-key' };
  return { configured: false, source: null };
}

/** Claude is ready on a pool token while the pool can sign its runs in, else on the credential its settings resolve to. */
async function claudeReadiness(platformId: string, settings: LlmSettings, pool: ClaudePoolDeps): Promise<EngineReadiness> {
  if (mayUsePool(settings) && (await poolCanSignIn(platformId, pool))) {
    return { configured: true, source: 'token-pool', auth: 'subscription' };
  }
  return readiness(resolveClaudeCredential(settings));
}

async function engineReadiness(
  engine: ProseEngine,
  platformId: string,
  settings: LlmSettings,
  pool: ClaudePoolDeps = {},
): Promise<EngineReadiness> {
  switch (engine) {
    case 'claude':
      return claudeReadiness(platformId, settings, pool);
    case 'codex':
      return readiness(resolveCodexCredential(settings));
    case 'gemini':
      return geminiReadiness(settings);
  }
}

/** True when the engine has a credential of the kind this platform signs it in with, a pool token included. */
export async function engineConfigured(
  engine: ProseEngine,
  platformId: string,
  pool: ClaudePoolDeps = {},
): Promise<boolean> {
  return (await engineReadiness(engine, platformId, await llmSettings(platformId), pool)).configured;
}

/** What a stage says when its engine has no credential of the kind its platform chose. */
export function engineNotConfigured(engine: ProseEngine, settings: LlmSettings): string {
  switch (engine) {
    case 'claude':
      return claudeNotConfigured(settings.claude_auth);
    case 'codex':
      return codexNotConfigured(settings.codex_auth_mode);
    case 'gemini':
      return GEMINI_NOT_CONFIGURED;
  }
}

/**
 * Which engines can actually run, for the admin panel.
 *
 * This exists because the failure it reports used to be invisible: the toggle
 * said Claude, no token was set anywhere, and every stage quietly ran on
 * Gemini and wrote `gemini-2.5-flash` into its session row. The panel now says
 * so before a single article is queued.
 */
export async function engineStatus(platformId: string, pool: ClaudePoolDeps = {}): Promise<EngineStatus> {
  const settings = await llmSettings(platformId);
  const [claude, gemini, codex] = await Promise.all(
    (['claude', 'gemini', 'codex'] as const).map((engine) => engineReadiness(engine, platformId, settings, pool)),
  );
  return { claude, gemini, codex };
}

/** Whether a credential is set, and where from. Never its value, nor any part of it. */
export interface CredentialStatus {
  set: boolean;
  source: CredentialSource;
}

/** Where each credential falls back to when none is saved in admin Settings. */
const CREDENTIAL_FALLBACKS: Record<CredentialKey, { value: () => string; source: CredentialSource }> = {
  gemini_api_key: { value: () => config.geminiApiKey, source: 'env-api-key' },
  claude_token: { value: () => config.claude.oauthToken, source: 'env-oauth-token' },
  anthropic_api_key: { value: () => config.claude.apiKey, source: 'env-api-key' },
  codex_auth: { value: () => config.codex.authJson, source: 'env-auth-file' },
  openai_api_key: { value: () => config.codex.apiKey, source: 'env-api-key' },
};

export function credentialStatus(credentials: LlmCredentials): Record<CredentialKey, CredentialStatus> {
  const status = {} as Record<CredentialKey, CredentialStatus>;
  for (const key of CREDENTIAL_KEYS) {
    const fallback = CREDENTIAL_FALLBACKS[key];
    const source: CredentialSource = credentials[key]
      ? 'admin-settings'
      : fallback.value()
        ? fallback.source
        : null;
    status[key] = { set: source !== null, source };
  }
  return status;
}

/**
 * A platform's `llm` settings as the admin panel may see them: the platform's
 * own choices, and for each shared credential only whether it is set and
 * where from. The panel can replace or clear a credential, never read one.
 */
export async function llmSettingsForPanel(platformId: string): Promise<{
  llm: LlmPlatformSettings;
  llm_credentials: Record<CredentialKey, CredentialStatus>;
}> {
  const { credentials, platform } = splitLlmSettings(await llmSettings(platformId));
  return { llm: platform, llm_credentials: credentialStatus(credentials) };
}

/**
 * The subscription token this platform's Claude runs sign in with, or null
 * when they sign in with an API key or not at all. Only this token is ever
 * read for usage or held (llm/claudeUsage.ts).
 */
function claudeUsageToken(settings: LlmSettings): string | null {
  const credential = resolveClaudeCredential(settings);
  return credential?.mode === 'subscription' && isSubscriptionToken(credential.value) ? credential.value : null;
}

/**
 * The subscription token as saved now, read past the settings cache: the one
 * the usage state belongs to. Another process may still hold the token it
 * replaced in its cache for a few seconds; this tells the two apart.
 */
async function savedUsageToken(): Promise<string | null> {
  const token = (await llmCredentials()).claude_token || config.claude.oauthToken;
  return isSubscriptionToken(token) ? token : null;
}

/**
 * Whether this platform's Claude runs may sign in with a pool token at all:
 * not when it chose to sign Claude in with an API key. Its rotation switch and
 * whether the pool can be read decide the rest (./claudePool.ts).
 */
function mayUsePool(settings: LlmSettings): boolean {
  return settings.claude_auth !== 'api_key';
}

/**
 * Whether this platform's Claude runs are on a subscription token - a pool
 * token or the single one - so a usage hold applies to them.
 */
export async function claudeUsageApplies(platformId: string): Promise<boolean> {
  const settings = await llmSettings(platformId);
  return (mayUsePool(settings) && (await rotationEnabled(platformId))) || claudeUsageToken(settings) !== null;
}

/** The gate's options, with what the token pool touches for a test to stand in for. */
export interface ClaudeGateOptions extends UsageGateOptions {
  pool?: ClaudePoolDeps;
}

/**
 * Whether a Claude run for this platform may start now: always, on an API
 * key; with rotation on, while any pool token is free; on the single token,
 * unless its usage hold is on. Stale readings are checked first (one probe a
 * token, shared by every caller in the process).
 */
export async function claudeMayStart(platformId: string, options: ClaudeGateOptions = {}): Promise<boolean> {
  return (await claudeHeldUntil(platformId, options)) === null;
}

/**
 * Whether work on `model` for this platform has to wait for the Claude usage
 * hold before it is claimed: it runs on Claude, on the subscription token,
 * and the hold is on.
 */
export async function waitsForUsageHold(
  platformId: string,
  model: string,
  options: ClaudeGateOptions = {},
): Promise<boolean> {
  if (engineOf(model) !== 'claude') return false;
  return !(await claudeMayStart(platformId, options));
}

/**
 * claudeMayStart, as when the hold keeping this platform's Claude runs from
 * starting ends; null when they may start. The one check every loop asks
 * before it claims Claude work. With rotation on it answers from the pool, and
 * the single token's hold does not stop the platform.
 */
export async function claudeHeldUntil(platformId: string, options: ClaudeGateOptions = {}): Promise<Date | null> {
  const { pool, ...gate } = options;
  const settings = await llmSettings(platformId);
  if (mayUsePool(settings)) {
    const decision = await poolGate(platformId, { needed: gate.needed }, { fetch: gate.fetch, now: gate.now, ...pool });
    if (decision.route === 'pool') return decision.heldUntil;
  }
  const token = claudeUsageToken(settings);
  return token ? usageHoldUntil(token, { savedToken: savedUsageToken, ...gate }) : null;
}

/** The subscription's usage and hold for the admin panel, or null when this platform's Claude runs are not on the token. */
export async function claudeUsageForPanel(platformId: string): Promise<ClaudeUsageView | null> {
  const token = claudeUsageToken(await llmSettings(platformId));
  return token ? usageView(usageFor(await currentClaudeUsage(), token)) : null;
}

/** "Check usage now": one probe, whatever the last reading says, then the usage as the panel shows it. */
export async function checkClaudeUsageNow(platformId: string): Promise<ClaudeUsageView | null> {
  const token = claudeUsageToken(await llmSettings(platformId));
  if (!token) return null;
  if (await claimUsageState(token, savedUsageToken)) await checkClaudeUsage(token);
  return usageView(usageFor(await currentClaudeUsage(), token));
}

/**
 * The hold a run that met the usage limit leaves behind, as the error its
 * stage is handed. A hold that cannot be saved still holds this one run's
 * work back, for the usual unknown-reset wait, rather than failing it.
 */
async function usageHoldAfter(limit: ClaudeUsageLimitError, token: string): Promise<ClaudeUsageHoldError> {
  try {
    const { until, reason } = await holdForUsageLimit(limit, token);
    return new ClaudeUsageHoldError(until, reason);
  } catch {
    return new ClaudeUsageHoldError(
      limit.resetAt ?? new Date(Date.now() + UNKNOWN_RESET_HOLD_MS),
      'a run reached the usage limit',
    );
  }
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

/** A picture shown to the model with a prompt. */
export interface ChatImage {
  /** What the prompt calls it, such as "Photo 3". */
  label: string;
  jpeg: Buffer;
}

export interface ChatOptions {
  /** The platform the call is made for: its engine settings and credentials answer it. */
  platformId: string;
  model: string;
  system?: string;
  prompt: string;
  /** Pictures the prompt asks about, in the order it names them. */
  images?: readonly ChatImage[];
  temperature?: number;
  maxTokens?: number;
  /** Ask the engine for a JSON object response (best effort). */
  jsonMode?: boolean;
  /** Give the model live web search so it can verify what it is about to say. */
  search?: boolean;
  /**
   * With search on, also offer record_fact, which files a fact from a page the
   * run read into this ledger. Only the Claude engine offers it.
   */
  recordFacts?: FoundFactLedger;
}

/** Whether a call on this model can file found facts: only Claude's tools see the pages a run read. */
export function recordsFoundFacts(model: string): boolean {
  return engineOf(model) === 'claude';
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

/** What chat() touches that a test stands in for: the Claude engine, the token pool and the wait between attempts. */
export interface ChatDeps {
  claude?: typeof claudeChat;
  pool?: ClaudePoolDeps;
  sleep?: (ms: number) => Promise<void>;
}

/** How one Claude call signs in, and what a limit or a refusal it meets turns into. */
interface ClaudeSignIn {
  credential: ClaudeCredential | null;
  hooks: ClaudeRunHooks;
  /** The hold a usage limit the run met becomes; null on an API key, whose cap is the operator's to raise. */
  afterLimit(limit: ClaudeUsageLimitError): Promise<ClaudeUsageHoldError | null>;
  /** The hold a refused credential becomes; null where a refusal is an ordinary failure. */
  afterRejected(err: ClaudeCredentialRejectedError): Promise<ClaudeUsageHoldError | null>;
}

/**
 * How this platform's next Claude call signs in: on the pool token chosen for
 * it while rotation is on, waiting when every pool token is held, else as its
 * settings say, on the single token or an API key.
 */
async function claudeSignIn(platformId: string, settings: LlmSettings, pool: ClaudePoolDeps): Promise<ClaudeSignIn> {
  if (mayUsePool(settings)) {
    const choice = await choosePoolToken(platformId, pool);
    if (choice.kind === 'held') throw new ClaudeUsageHoldError(choice.until, choice.reason);
    if (choice.kind === 'token') return poolSignIn(platformId, choice, pool);
  }
  return singleTokenSignIn(settings);
}

function poolSignIn(
  platformId: string,
  choice: Extract<PoolChoice, { kind: 'token' }>,
  pool: ClaudePoolDeps,
): ClaudeSignIn {
  return {
    credential: {
      envName: 'CLAUDE_CODE_OAUTH_TOKEN',
      value: choice.secret.reveal(),
      mode: 'subscription',
      source: 'token-pool',
    },
    hooks: { onRateLimit: (info) => void notePoolRunReading(choice, info) },
    afterLimit: (limit) => holdPoolTokenForLimit(platformId, choice, limit, pool),
    afterRejected: (err) => rejectPoolToken(platformId, choice, err.httpStatus, pool),
  };
}

/** The single token waits out its own hold before a call, and its replies keep its reading fresh. An API key is never held. */
async function singleTokenSignIn(settings: LlmSettings): Promise<ClaudeSignIn> {
  const usageToken = claudeUsageToken(settings);
  if (usageToken) await assertNoUsageHold(usageToken);
  return {
    credential: resolveClaudeCredential(settings),
    hooks: usageToken ? { onRateLimit: (info) => void noteRunReading(info, usageToken) } : {},
    afterLimit: async (limit) => (usageToken ? usageHoldAfter(limit, usageToken) : null),
    afterRejected: async () => null,
  };
}

function engineChat(
  engine: ProseEngine,
  opts: ChatOptions,
  settings: LlmSettings,
  signIn: ClaudeSignIn | null,
  deps: ChatDeps,
): Promise<LlmResult> {
  switch (engine) {
    case 'claude':
      return (deps.claude ?? claudeChat)(opts, settings, signIn?.hooks ?? {}, signIn?.credential ?? null);
    case 'codex':
      return codexChat(opts, settings, codexLoginStore);
    case 'gemini':
      return geminiChat(opts, settings);
  }
}

/** Attempts one chat() makes before giving up. Reported in a timeout message. */
export const CHAT_ATTEMPTS = 3;

export async function chat(opts: ChatOptions, deps: ChatDeps = {}): Promise<LlmResult> {
  const stub = activeModelStub();
  if (stub) {
    const text = await stub({
      kind: 'chat',
      model: opts.model,
      system: opts.system,
      prompt: opts.prompt,
      images: opts.images,
      temperature: opts.temperature,
      maxTokens: opts.maxTokens,
      jsonMode: opts.jsonMode,
      search: opts.search,
      recordFacts: opts.recordFacts,
    });
    return { text, usage: { tokensInput: 0, tokensOutput: 0, costUsd: 0 }, model: opts.model };
  }
  const settings = await llmSettings(opts.platformId);
  const engine = engineOf(opts.model);
  // A Claude call waits out a hold it already knows about instead of spending
  // a run on it, and its replies keep the token's reading fresh.
  const signIn = engine === 'claude' ? await claudeSignIn(opts.platformId, settings, deps.pool ?? {}) : null;
  let lastError: unknown;
  for (let attempt = 0; attempt < CHAT_ATTEMPTS; attempt++) {
    if (attempt > 0) await (deps.sleep ?? sleep)(2000 * attempt);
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
      const result = await engineChat(engine, opts, settings, signIn, deps);
      noteLlmCallEnded();
      return result;
    } catch (err) {
      noteLlmCallEnded();
      // The limit lasts hours: another attempt now meets it again. On a
      // subscription token it becomes the hold the work waits out; on an API
      // key it is the account's own cap, which is the operator's to raise.
      if (isUsageLimitError(err)) throw (await signIn?.afterLimit(err)) ?? err;
      // A refused pool token is skipped from now on and the work handed back
      // for the next one; anywhere else a refusal is retried as it always was.
      if (isClaudeCredentialRejected(err)) {
        const hold = await signIn?.afterRejected(err);
        if (hold) throw hold;
      }
      lastError = err;
      // Config errors won't fix themselves — only retry transient failures.
      if (err instanceof Error && /not configured|no credential/i.test(err.message)) throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** The fence a model sometimes wraps a whole markdown reply in. */
const MARKDOWN_REPLY_FENCE = /^```(?:markdown|md)?\s*\n/i;

/**
 * A stage's markdown reply as the body it should be: without the code fence or
 * the leading H1 a model sometimes adds anyway, trimmed.
 */
export function cleanMarkdownReply(text: string): string {
  // The closing fence goes only with an opening one: a body may end in a
  // fenced block of its own, such as a graphic.
  const unwrapped = MARKDOWN_REPLY_FENCE.test(text)
    ? text.replace(MARKDOWN_REPLY_FENCE, '').replace(/\n```\s*$/, '')
    : text;
  return unwrapped.replace(/^#\s+.*\n+/, '').trim();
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
 * The shape check a Zod schema makes: null when the reply parses, else every
 * failing field named by its path, which is what the reprompt hands back.
 */
export function schemaCheck<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>): ShapeCheck<T> {
  return (value) => {
    const parsed = schema.safeParse(value);
    return parsed.success ? null : parsed.error.issues.map((issue) => describeIssue('', issue)).join('; ');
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
