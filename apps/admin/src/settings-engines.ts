/**
 * The Settings page's engine rules: whether the article engine can sign in the
 * way it is set to, which credential a sign-in choice shows, and whether text
 * pasted as a ChatGPT login is one.
 *
 * Pure and dependency-free, like channels.ts, so settings-engines.test.ts can
 * pin each rule by running it. The agent is the authority on what a run signs
 * in with; these let the page warn before a save rather than after one.
 */
import type { AuthMode, EngineReadiness, LlmSettings, ProseEngine, Settings } from './api';

/** The sign-in choice for an engine that has one: '' is Automatic, the subscription if set, else the API key. */
export type AuthChoice = AuthMode | '';

/**
 * Whether the selected engine has a credential of the kind it is set to sign
 * in with. Worked out from what is saved, so changing the sign-in choice warns
 * at once rather than after a save. Gemini, and an agent too old to report
 * credentials, fall back to the engine status the API derived.
 */
export function engineReady(
  engine: ProseEngine,
  llm: LlmSettings,
  credentials: Settings['llm_credentials'],
  engines: Settings['engines'],
): boolean | undefined {
  if (engine === 'gemini' || !credentials) return engines?.[engine]?.configured;
  const [mode, subscription, apiKey] =
    engine === 'claude'
      ? [llm.claude_auth, credentials.claude_token.set, credentials.anthropic_api_key.set]
      : [llm.codex_auth_mode, credentials.codex_auth.set, credentials.openai_api_key.set];
  if (mode === 'subscription') return subscription;
  if (mode === 'api_key') return apiKey;
  return subscription || apiKey;
}

/**
 * The kind of credential whose field a sign-in choice shows: the one chosen,
 * else - on Automatic - the one the engine signs in with now, else the
 * subscription.
 */
export function shownAuth(chosen: AuthMode | undefined, current: AuthMode | undefined): AuthMode {
  return chosen ?? current ?? 'subscription';
}

/** What a sign-in select's value saves: Automatic is no choice at all. */
export function authFromChoice(choice: string): AuthMode | undefined {
  return choice === 'subscription' || choice === 'api_key' ? choice : undefined;
}

export const LOGIN_PASTE_HINT = 'Paste the whole contents of ~/.codex/auth.json';

export const API_KEY_LOGIN_HINT =
  'This auth.json holds an API key, not a ChatGPT login: run codex login with your ChatGPT account, or choose API key above';

/**
 * Why text pasted as a ChatGPT login is not one, or null when it is: the
 * auth.json of a `codex login`, a JSON object whose tokens.refresh_token is
 * set. The agent refuses anything else on save; this says so before then.
 */
export function codexLoginProblem(text: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return LOGIN_PASTE_HINT;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return LOGIN_PASTE_HINT;
  const { tokens, OPENAI_API_KEY: apiKey } = value as { tokens?: unknown; OPENAI_API_KEY?: unknown };
  const refresh: unknown =
    typeof tokens === 'object' && tokens !== null ? (tokens as { refresh_token?: unknown }).refresh_token : undefined;
  if (typeof refresh === 'string' && refresh.trim() !== '') return null;
  return apiKey ? API_KEY_LOGIN_HINT : LOGIN_PASTE_HINT;
}

/** The status an engine panel's summary shows, so a closed panel still says whether the engine can run. */
export interface EngineBadge {
  tone: 'green' | 'red' | 'gray';
  label: string;
  glyph?: '✕';
}

const MISSING_CREDENTIAL: Record<ProseEngine, Record<AuthMode, string>> = {
  claude: { subscription: 'No token', api_key: 'No key' },
  codex: { subscription: 'No login', api_key: 'No key' },
  gemini: { subscription: 'No key', api_key: 'No key' },
};

/**
 * Red, naming the missing credential, for the selected engine when it cannot
 * sign in the way it is set to; else Ready once it has a credential, else Not
 * set up. `auth` is the kind of credential the engine's field shows.
 */
export function engineBadge(
  engine: ProseEngine,
  selected: ProseEngine,
  ready: boolean | undefined,
  readiness: EngineReadiness | undefined,
  auth: AuthMode,
): EngineBadge {
  if (engine === selected && ready === false) {
    return { tone: 'red', label: MISSING_CREDENTIAL[engine][auth], glyph: '✕' };
  }
  if (readiness?.configured) return { tone: 'green', label: 'Ready' };
  return { tone: 'gray', label: 'Not set up' };
}
