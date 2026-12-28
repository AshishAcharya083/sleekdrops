// The Claude token pool: up to five Claude subscription tokens, kept as
// Supabase Vault secrets, that Claude runs rotate across so one token at its
// limit no longer stops both sites.
//
// The pool is the shared setting `claude_token_pool`, { version: 1, tokens:
// [{ id, name, enabled, vault_name }] }. Each entry names the Vault secret its
// value lives in, and only a secret named sleekdrops_claude_pool_NN is ever
// read: an entry naming any other secret is refused, so editing the row cannot
// point the agent at another secret. Values are read server-side for the run
// about to sign in and never stored, logged, traced or returned.
//
// Each pool token has its own usage record, keyed by entry id under
// `claude_pool_usage`, with the same reading, hold and probe the single token
// has in `claude_usage` (llm/claudeUsage.ts). The two never mix: the single
// token's record is neither read for a pool decision nor copied into one.
//
// Rotation is on for a site unless its `llm` settings row says
// claude_pool_rotation: false, which only setRotation writes. With rotation
// off, or when the pool row or Vault cannot be read, the site runs on the
// single token exactly as before; with it on and every pool token held, work
// waits for the first pool token to come free, with no fallback to the single
// token or to an API key.
//
// This is the only module that queries vault.* or reads `claude_token_pool`
// (checked in architecture.test.ts, [agent.claude-token-pool]).
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { z } from 'zod';
import { changeSharedSetting, getSetting, getSharedSetting, mergeSetting, q } from '../db/pool.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger, type LogFields, type Logger } from '../lib/log.js';
import { clearSettingsCaches, settingsCache } from '../lib/settingsCache.js';
import { databaseErrorSummary } from '../lib/telemetryPrivacy.js';
import {
  activeHold,
  ClaudeUsageHoldError,
  isSubscriptionToken,
  probeClaudeUsage,
  RETRY_LATER_HOLD_REASON,
  SENDABLE_TOKEN,
  tokenUsage,
  UNKNOWN_RESET_HOLD_MS,
  usageFor,
  usageView,
  type ClaudeUsageState,
  type ClaudeUsageView,
  type ProbeReading,
  type RateLimitInfo,
  type TokenUsage,
  type UsageGateOptions,
  type UsageRecord,
  type UsageWindow,
} from './claudeUsage.js';
import { LLM_SETTING } from './settingKeys.js';

const defaultLog = createLogger('claude-pool');

/** The shared setting that lists the pool's tokens. */
export const CLAUDE_TOKEN_POOL_SETTING = 'claude_token_pool';

/** The shared setting that keeps each pool token's usage, keyed by entry id. */
export const CLAUDE_POOL_USAGE_SETTING = 'claude_pool_usage';

/** The field of a site's `llm` settings row that turns rotation off when it is false. */
export const CLAUDE_POOL_ROTATION = 'claude_pool_rotation';

/** The most tokens the pool holds. */
export const POOL_TOKEN_LIMIT = 5;

/** The only Vault secrets a pool entry may name. */
const POOL_VAULT_NAME = /^sleekdrops_claude_pool_\d{2}$/;

const MAX_NAME_CHARS = 60;
const MAX_TOKEN_CHARS = 1000;

const poolEntrySchema = z.object({
  id: z.string().trim().min(1),
  name: z.string(),
  enabled: z.boolean(),
  vault_name: z.string(),
});

const poolSchema = z.object({
  version: z.literal(1),
  tokens: z
    .array(poolEntrySchema)
    .refine((tokens) => new Set(tokens.map((token) => token.id)).size === tokens.length, 'token ids repeat'),
});

/** One pool entry as the pool row lists it: never the token, only where it is kept. */
export type PoolTokenEntry = z.infer<typeof poolEntrySchema>;

type PoolRow = z.infer<typeof poolSchema>;

/** Why an entry cannot sign a run in, whatever its usage. */
export const POOL_TOKEN_REFUSALS = ['vault_name_refused', 'secret_missing', 'not_subscription_token'] as const;
export type PoolTokenRefusal = (typeof POOL_TOKEN_REFUSALS)[number];

export function isPoolTokenRefusal(value: unknown): value is PoolTokenRefusal {
  return typeof value === 'string' && (POOL_TOKEN_REFUSALS as readonly string[]).includes(value);
}

const REFUSAL_LOG_LINES: Record<PoolTokenRefusal, string> = {
  vault_name_refused: 'claude pool token refused: it names a Vault secret outside the pool',
  secret_missing: 'claude pool token skipped: its Vault secret is missing',
  not_subscription_token: 'claude pool token skipped: its Vault secret is not a subscription token',
};

/** The Vault calls the pool makes, so a test can stand in for Vault, which plain Postgres lacks. */
export interface VaultStore {
  /** The decrypted values of those of these secrets that exist, by name. */
  read(names: readonly string[]): Promise<Map<string, string>>;
  /** Set the secret's value, creating the secret when none of that name exists. */
  write(name: string, value: string): Promise<void>;
  remove(name: string): Promise<void>;
}

/** Supabase Vault, through the agent's own database pool. */
const supabaseVault: VaultStore = {
  async read(names) {
    if (names.length === 0) return new Map();
    const rows = await q<{ name: string; decrypted_secret: string | null }>(
      'SELECT name, decrypted_secret FROM vault.decrypted_secrets WHERE name = ANY($1::text[])',
      [names],
    );
    return new Map(rows.flatMap((row) => (row.decrypted_secret === null ? [] : [[row.name, row.decrypted_secret]])));
  },
  async write(name, value) {
    const updated = await q('SELECT vault.update_secret(id, $2) FROM vault.secrets WHERE name = $1', [name, value]);
    if (updated.length === 0) await q('SELECT vault.create_secret($2, $1)', [name, value]);
  },
  async remove(name) {
    await q('DELETE FROM vault.secrets WHERE name = $1', [name]);
  },
};

/** What the pool touches that a test stands in for. */
export interface ClaudePoolDeps {
  vault?: VaultStore;
  fetch?: typeof fetch;
  now?: () => Date;
  log?: Logger;
}

/**
 * A pool token's value. Private, and written as a placeholder by JSON,
 * util.inspect and the logger, so passing a choice around cannot leak it:
 * only reveal() gives it, to the run that signs in with it.
 */
export class PoolSecret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toJSON(): string {
    return '[pool token]';
  }

  toString(): string {
    return '[pool token]';
  }

  [inspect.custom](): string {
    return 'PoolSecret [pool token]';
  }
}

// ── Rotation ────────────────────────────────────────────────────────────────

const rotationCache = settingsCache<string, boolean>();

/**
 * Whether this site's Claude runs rotate across the pool: yes unless its `llm`
 * settings row says claude_pool_rotation: false. Nothing writes the default,
 * so an explicit off stays off across redeploys.
 */
export function rotationEnabled(platformId: string): Promise<boolean> {
  return rotationCache.get(platformId, async () => {
    const llm = await getSetting<unknown>(platformId, LLM_SETTING, {});
    return !(typeof llm === 'object' && llm !== null && (llm as Record<string, unknown>)[CLAUDE_POOL_ROTATION] === false);
  });
}

/** Turn rotation on or off for this site, leaving the rest of its `llm` row as it is. */
export async function setRotation(platformId: string, on: boolean, deps: ClaudePoolDeps = {}): Promise<void> {
  await mergeSetting(platformId, LLM_SETTING, { [CLAUDE_POOL_ROTATION]: on }, []);
  clearSettingsCaches();
  (deps.log ?? defaultLog).info('claude pool rotation set', { platform_id: platformId, rotation: on });
}

// ── Usage records ───────────────────────────────────────────────────────────

/** Every pool token's usage, and which one the last run took. */
interface PoolUsageState {
  lastUsedId?: string | null;
  tokens?: Record<string, ClaudeUsageState>;
}

function readPoolUsage(): Promise<PoolUsageState> {
  return getSharedSetting<PoolUsageState>(CLAUDE_POOL_USAGE_SETTING, {});
}

function poolUsageRecord(id: string): UsageRecord {
  return {
    logFields: { pool_token_id: id },
    holdsOnRetryAfter: true,
    read: async () => (await readPoolUsage()).tokens?.[id] ?? {},
    change: async (change) => {
      const { before, after } = await changeSharedSetting<PoolUsageState>(CLAUDE_POOL_USAGE_SETTING, (pool) => {
        const state = pool.tokens?.[id] ?? {};
        const next = change(state);
        return next === state ? pool : { ...pool, tokens: { ...pool.tokens, [id]: next } };
      });
      return { before: before.tokens?.[id] ?? {}, after: after.tokens?.[id] ?? {} };
    },
  };
}

/** One TokenUsage per entry, so each keeps its own single-flight probe in this process. */
const usageById = new Map<string, TokenUsage>();

function poolTokenUsage(id: string): TokenUsage {
  const existing = usageById.get(id);
  if (existing) return existing;
  const usage = tokenUsage(poolUsageRecord(id));
  usageById.set(id, usage);
  return usage;
}

// ── Reading the pool ────────────────────────────────────────────────────────

/** A pool entry with what was found for it in Vault. */
interface PoolToken {
  entry: PoolTokenEntry;
  refusal: PoolTokenRefusal | null;
  /** Set only for an enabled entry with no refusal. */
  secret: PoolSecret | null;
}

/** A pool token a run may sign in with, as far as Vault goes: enabled, refused for nothing. */
interface SignableToken extends PoolToken {
  secret: PoolSecret;
}

type PoolLoad =
  | { ok: true; tokens: PoolToken[] }
  /**
   * `entries` is set when the row was read and Vault was not. `unavailable`
   * when the pool exists but cannot be used: a row of another shape, or Vault
   * unreadable; not when no pool is saved yet.
   */
  | { ok: false; reason: string; unavailable: boolean; entries: PoolTokenEntry[] };

type PoolRowRead = { ok: true; row: PoolRow } | { ok: false; reason: string; unavailable: boolean };

async function readPoolRow(): Promise<PoolRowRead> {
  const raw = await getSharedSetting<unknown>(CLAUDE_TOKEN_POOL_SETTING, null);
  if (raw === null) return { ok: false, reason: 'no token pool is saved', unavailable: false };
  const parsed = poolSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, row: parsed.data }
    : { ok: false, reason: POOL_NOT_VERSION_1_ERROR, unavailable: true };
}

function vaultFailure(err: unknown): string {
  return `Vault could not be read (${databaseErrorSummary(err) ?? (err instanceof Error ? err.name : typeof err)})`;
}

/** The pool row, and the value of each enabled entry from the Vault secret it names. */
async function loadPool(deps: ClaudePoolDeps): Promise<PoolLoad> {
  const read = await readPoolRow();
  if (!read.ok) return { ...read, entries: [] };
  const entries = read.row.tokens;
  const readable = entries.filter((entry) => entry.enabled && POOL_VAULT_NAME.test(entry.vault_name));
  let values: Map<string, string>;
  try {
    values = await (deps.vault ?? supabaseVault).read(readable.map((entry) => entry.vault_name));
  } catch (err) {
    return { ok: false, reason: vaultFailure(err), unavailable: true, entries };
  }
  const log = deps.log ?? defaultLog;
  return {
    ok: true,
    tokens: entries.map((entry) => {
      const value = values.get(entry.vault_name);
      const refusal: PoolTokenRefusal | null = !POOL_VAULT_NAME.test(entry.vault_name)
        ? 'vault_name_refused'
        : !entry.enabled
          ? null
          : value === undefined
            ? 'secret_missing'
            : !isSubscriptionToken(value) || !SENDABLE_TOKEN.test(value)
              ? 'not_subscription_token'
              : null;
      if (refusal) noteOnce(log, `entry:${entry.id}:${refusal}`, REFUSAL_LOG_LINES[refusal], { pool_token_id: entry.id });
      else forgetNotes(log, `entry:${entry.id}:`);
      const secret = entry.enabled && refusal === null && value !== undefined ? new PoolSecret(value) : null;
      return { entry, refusal, secret };
    }),
  };
}

function signable(tokens: readonly PoolToken[]): SignableToken[] {
  return tokens.filter((token): token is SignableToken => token.secret !== null);
}

/** Lines said once per logger: a reason that holds on every run would otherwise fill the log. */
const notedByLogger = new WeakMap<Logger, Set<string>>();

function noteOnce(log: Logger, key: string, message: string, fields: LogFields): void {
  const noted = notedByLogger.get(log) ?? new Set<string>();
  notedByLogger.set(log, noted);
  if (noted.has(key)) return;
  noted.add(key);
  log.warn(message, fields);
}

function forgetNotes(log: Logger, prefix: string): void {
  const noted = notedByLogger.get(log);
  for (const key of noted ?? []) if (key.startsWith(prefix)) noted?.delete(key);
}

/** Why a saved pool with no entry leaves a site on the single token: there is nothing to rotate across. */
const POOL_EMPTY_REASON = 'the token pool is empty';

/** Which tokens this site's Claude runs use: the pool's, or the single token's and why. */
type PoolRoute = { route: 'pool'; tokens: PoolToken[] } | { route: 'legacy'; reason: string };

async function routeFor(platformId: string, deps: ClaudePoolDeps): Promise<PoolRoute> {
  const log = deps.log ?? defaultLog;
  const legacy = (reason: string): PoolRoute => {
    noteOnce(log, `legacy:${platformId}:${reason}`, 'claude token pool not used; runs use the single token', {
      platform_id: platformId,
      reason,
    });
    return { route: 'legacy', reason };
  };
  if (!(await rotationEnabled(platformId))) return legacy('rotation is off for this site');
  const pool = await loadPool(deps);
  if (!pool.ok) return legacy(pool.reason);
  if (pool.tokens.length === 0) return legacy(POOL_EMPTY_REASON);
  forgetNotes(log, `legacy:${platformId}:`);
  return { route: 'pool', tokens: pool.tokens };
}

// ── Choosing a token ────────────────────────────────────────────────────────

/** The share of a window used, while the window has not turned over; 0 once it has or when unknown. */
function windowUse(window: UsageWindow | null | undefined, now: Date): number {
  if (!window?.utilization) return 0;
  if (window.resetAt && new Date(window.resetAt).getTime() <= now.getTime()) return 0;
  return window.utilization;
}

function allowanceUsed(state: ClaudeUsageState, now: Date): number {
  return Math.max(windowUse(state.fiveHour, now), windowUse(state.sevenDay, now));
}

/** A token's usage as it bears on its current value: a replaced value's reading says nothing about it. */
function stateOf(pool: PoolUsageState, token: SignableToken): ClaudeUsageState {
  return usageFor(pool.tokens?.[token.entry.id] ?? {}, token.secret.reveal());
}

/**
 * The token the next run takes: of those neither refused nor held, the one
 * with the least of its 5-hour and 7-day windows used, the last one used on a
 * tie, else the first in the pool.
 */
function pickToken(tokens: readonly SignableToken[], pool: PoolUsageState, now: Date): SignableToken | null {
  let best: { token: SignableToken; used: number } | null = null;
  for (const token of tokens) {
    const state = stateOf(pool, token);
    if (state.credentialRejected || activeHold(state, now)) continue;
    const used = allowanceUsed(state, now);
    const better =
      !best || used < best.used || (used === best.used && token.entry.id === pool.lastUsedId);
    if (better) best = { token, used };
  }
  return best?.token ?? null;
}

/** When the first held token comes free, or a recheck when none is merely held. */
function firstFree(tokens: readonly SignableToken[], pool: PoolUsageState, now: Date): Date {
  const holds = tokens.flatMap((token) => {
    const state = stateOf(pool, token);
    const until = state.credentialRejected ? null : activeHold(state, now);
    return until ? [until.getTime()] : [];
  });
  return new Date(holds.length > 0 ? Math.min(...holds) : now.getTime() + UNKNOWN_RESET_HOLD_MS);
}

const POOL_HELD_REASON = 'every Claude pool token is held, refused or switched off';

/**
 * Bring each usable token's reading up to date: end a hold that has run out,
 * and probe a reading older than the freshness allowance. A token Anthropic
 * refused is left alone until it is replaced or checked by hand.
 */
async function refreshTokens(
  tokens: readonly SignableToken[],
  deps: ClaudePoolDeps,
  needed?: () => Promise<boolean>,
): Promise<void> {
  const now = deps.now ?? (() => new Date());
  await Promise.all(
    tokens.map(async (token) => {
      const value = token.secret.reveal();
      const usage = poolTokenUsage(token.entry.id);
      if (usageFor(await usage.current(now()), value).credentialRejected) return;
      await usage.holdUntil(value, { savedToken: async () => value, needed, fetch: deps.fetch, now });
    }),
  );
}

/** What the next Claude run of a site signs in with. */
export type PoolChoice =
  | { kind: 'token'; id: string; name: string; secret: PoolSecret }
  /** Every pool token is held, refused or off: the run waits until `until`. */
  | { kind: 'held'; until: Date; reason: string }
  /** The site runs on the single token, for `reason`. */
  | { kind: 'legacy'; reason: string };

/**
 * The token this site's next Claude run signs in with. Stale readings are
 * probed first, then the choice is made under the pool usage row's lock, so a
 * hold another process has just written is always seen, and the token taken is
 * remembered for the next tie.
 */
export async function choosePoolToken(platformId: string, deps: ClaudePoolDeps = {}): Promise<PoolChoice> {
  const route = await routeFor(platformId, deps);
  if (route.route === 'legacy') return { kind: 'legacy', reason: route.reason };
  const tokens = signable(route.tokens);
  await refreshTokens(tokens, deps);
  const now = (deps.now ?? (() => new Date()))();
  const outcome: { chosen: SignableToken | null; until: Date } = { chosen: null, until: now };
  await changeSharedSetting<PoolUsageState>(CLAUDE_POOL_USAGE_SETTING, (pool) => {
    const chosen = pickToken(tokens, pool, now);
    outcome.chosen = chosen;
    if (!chosen) {
      outcome.until = firstFree(tokens, pool, now);
      return pool;
    }
    return pool.lastUsedId === chosen.entry.id ? pool : { ...pool, lastUsedId: chosen.entry.id };
  });
  const token = outcome.chosen;
  if (!token) return { kind: 'held', until: outcome.until, reason: POOL_HELD_REASON };
  return { kind: 'token', id: token.entry.id, name: token.entry.name, secret: token.secret };
}

/**
 * Whether a pool token can sign this site's Claude runs in: rotation is on,
 * the pool and Vault were read, and some token is switched on, refused for
 * nothing and not refused by Anthropic. A held token counts: its work waits
 * for it rather than failing.
 */
export async function poolCanSignIn(platformId: string, deps: ClaudePoolDeps = {}): Promise<boolean> {
  const route = await routeFor(platformId, deps);
  if (route.route === 'legacy') return false;
  const pool = await readPoolUsage();
  return signable(route.tokens).some((token) => !stateOf(pool, token).credentialRejected);
}

/** What the gate says about a site's Claude work. */
export type PoolGate = { route: 'pool'; heldUntil: Date | null } | { route: 'legacy'; reason: string };

/**
 * Whether this site's Claude work may start, by the pool: null while any
 * pool token may take it, else when the first one comes free. Stale readings
 * are probed first, only when `needed` says work is waiting. `legacy` when
 * the site runs on the single token.
 */
export async function poolGate(
  platformId: string,
  options: Pick<UsageGateOptions, 'needed'> = {},
  deps: ClaudePoolDeps = {},
): Promise<PoolGate> {
  const route = await routeFor(platformId, deps);
  if (route.route === 'legacy') return route;
  const tokens = signable(route.tokens);
  await refreshTokens(tokens, deps, options.needed);
  const now = (deps.now ?? (() => new Date()))();
  const pool = await readPoolUsage();
  return { route: 'pool', heldUntil: pickToken(tokens, pool, now) ? null : firstFree(tokens, pool, now) };
}

/** Keep a reading a run on this pool token reported. Never throws. */
export function notePoolRunReading(choice: { id: string; secret: PoolSecret }, info: RateLimitInfo): Promise<void> {
  return poolTokenUsage(choice.id).noteRunReading(info, choice.secret.reveal());
}

/**
 * The hold a run that met this pool token's limit leaves behind: the token is
 * held until its reset, and the work is handed back to wait for the next free
 * pool token, which is at once when another has room. A hold that cannot be
 * saved still hands this run's work back, for the usual unknown-reset wait.
 */
export async function holdPoolTokenForLimit(
  platformId: string,
  choice: { id: string; name: string; secret: PoolSecret },
  limit: { resetAt: Date | null },
  deps: ClaudePoolDeps = {},
): Promise<ClaudeUsageHoldError> {
  const reason = `${choice.name} reached its usage limit`;
  try {
    await poolTokenUsage(choice.id).holdForLimit(limit, choice.secret.reveal(), { fetch: deps.fetch, now: deps.now });
    return await handBackFor(platformId, reason, deps);
  } catch (err) {
    (deps.log ?? defaultLog).warn('claude pool token hold not saved', { pool_token_id: choice.id, ...errorLogFields(err) });
    const now = (deps.now ?? (() => new Date()))();
    return new ClaudeUsageHoldError(limit.resetAt ?? new Date(now.getTime() + UNKNOWN_RESET_HOLD_MS), reason);
  }
}

/** The hold a run this pool token was refused for leaves: the token is skipped until replaced. */
export async function rejectPoolToken(
  platformId: string,
  choice: { id: string; name: string; secret: PoolSecret },
  httpStatus: number,
  deps: ClaudePoolDeps = {},
): Promise<ClaudeUsageHoldError> {
  const reason = `Anthropic refused ${choice.name}`;
  const now = deps.now ?? (() => new Date());
  try {
    await poolTokenUsage(choice.id).reject(choice.secret.reveal(), httpStatus, now());
    return await handBackFor(platformId, reason, deps);
  } catch (err) {
    (deps.log ?? defaultLog).warn('claude pool token refusal not saved', { pool_token_id: choice.id, ...errorLogFields(err) });
    return new ClaudeUsageHoldError(new Date(now().getTime() + UNKNOWN_RESET_HOLD_MS), reason);
  }
}

/** Work handed back until the pool next has a free token, without probing for it. */
async function handBackFor(platformId: string, reason: string, deps: ClaudePoolDeps): Promise<ClaudeUsageHoldError> {
  const gate = await poolGate(platformId, { needed: async () => false }, deps);
  const now = (deps.now ?? (() => new Date()))();
  const until = gate.route === 'pool' ? (gate.heldUntil ?? now) : now;
  return new ClaudeUsageHoldError(until, reason);
}

// ── What the admin panel sees ───────────────────────────────────────────────

/** One pool token as the admin panel shows it. Never any part of its value. */
export interface PoolTokenView extends PoolTokenEntry {
  refusal: PoolTokenRefusal | null;
  /** The token the last run took. */
  last_used: boolean;
  /** No run can sign in with it: its Vault secret is refused or missing, or Anthropic refused it. */
  unavailable: boolean;
  /** While Anthropic asked to retry later: when, which is also when its hold ends. */
  retry_at: string | null;
  usage: ClaudeUsageView;
}

export interface PoolUsageView {
  /**
   * Whether the pool can be used: false while its row is of another shape or
   * Vault cannot be read, and runs use the single token. No pool saved yet is
   * readable, and empty.
   */
  readable: boolean;
  unreadable_reason: string | null;
  limit: number;
  tokens: PoolTokenView[];
}

/** The pool as one site's Settings shows it: its tokens, the site's switch, and what its runs sign in with. */
export interface PoolPanelView extends PoolUsageView {
  /** The site's rotation switch: on unless turned off. */
  rotation: boolean;
  /** What this site's next Claude run signs in with: a pool token, or the single token as the rollback. */
  runs_on: 'pool' | 'single_token';
}

/** The pool's tokens as the row lists them: metadata only, never a value. */
export async function listPoolTokens(): Promise<PoolTokenEntry[]> {
  const read = await readPoolRow();
  return read.ok ? read.row.tokens : [];
}

function tokenView(token: PoolToken, pool: PoolUsageState, now: Date): PoolTokenView {
  const stored = pool.tokens?.[token.entry.id] ?? {};
  const usage = usageView(token.secret ? usageFor(stored, token.secret.reveal()) : stored, now);
  return {
    ...token.entry,
    refusal: token.refusal,
    last_used: pool.lastUsedId === token.entry.id,
    unavailable: token.refusal !== null || usage.credential_rejected,
    retry_at: usage.hold_reason === RETRY_LATER_HOLD_REASON ? usage.hold_until : null,
    usage,
  };
}

/** Every pool token with its usage and hold, for the admin panel. */
export async function poolUsageView(deps: ClaudePoolDeps = {}): Promise<PoolUsageView> {
  const now = (deps.now ?? (() => new Date()))();
  const [pool, usage] = await Promise.all([loadPool(deps), readPoolUsage()]);
  const tokens: PoolToken[] = pool.ok
    ? pool.tokens
    : pool.entries.map((entry) => ({ entry, refusal: null, secret: null }));
  const readable = pool.ok || !pool.unavailable;
  return {
    readable,
    unreadable_reason: readable ? null : pool.reason,
    limit: POOL_TOKEN_LIMIT,
    tokens: tokens.map((token) => tokenView(token, usage, now)),
  };
}

/**
 * The pool for one site's Settings. Its runs are on the pool while its switch
 * is on and the pool is readable and holds a token, which is when the agent
 * routes them there (routeFor).
 */
export async function poolPanelView(platformId: string, deps: ClaudePoolDeps = {}): Promise<PoolPanelView> {
  const [rotation, view] = await Promise.all([rotationEnabled(platformId), poolUsageView(deps)]);
  const onPool = rotation && view.readable && view.tokens.length > 0;
  return { ...view, rotation, runs_on: onPool ? 'pool' : 'single_token' };
}

/** "Check usage now" for one pool token: one probe, whatever the last reading says, then its view. */
export async function checkPoolToken(id: string, deps: ClaudePoolDeps = {}): Promise<PoolTokenView> {
  const pool = await loadPool(deps);
  if (!pool.ok) throw new PoolTokenError('pool_unreadable', pool.reason);
  const token = pool.tokens.find((candidate) => candidate.entry.id === id);
  if (!token) throw new PoolTokenError('not_found', POOL_TOKEN_NOT_FOUND_ERROR);
  if (!token.secret) throw new PoolTokenError('unusable', POOL_TOKEN_UNUSABLE_ERROR);
  const value = token.secret.reveal();
  const usage = poolTokenUsage(id);
  await usage.claim(value, async () => value);
  const outcome = await usage.check(value, { fetch: deps.fetch, now: deps.now });
  (deps.log ?? defaultLog).info('claude pool token checked', {
    pool_token_id: id,
    outcome: outcome.ok ? 'read' : outcome.credentialRejected ? 'refused' : 'not_read',
  });
  return tokenView(token, await readPoolUsage(), (deps.now ?? (() => new Date()))());
}

// ── Changing the pool ───────────────────────────────────────────────────────

/** Why a change to the pool was refused. */
export const POOL_TOKEN_ERROR_CODES = [
  'invalid_name',
  'invalid_token',
  'token_refused',
  'duplicate_token',
  'not_found',
  'pool_full',
  'pool_unreadable',
  'unusable',
  'token_unchecked',
] as const;
export type PoolTokenErrorCode = (typeof POOL_TOKEN_ERROR_CODES)[number];

export function isPoolTokenErrorCode(value: unknown): value is PoolTokenErrorCode {
  return typeof value === 'string' && (POOL_TOKEN_ERROR_CODES as readonly string[]).includes(value);
}

const POOL_TOKEN_ERROR_STATUS: Record<PoolTokenErrorCode, 400 | 404 | 409 | 503> = {
  invalid_name: 400,
  invalid_token: 400,
  token_refused: 400,
  duplicate_token: 409,
  not_found: 404,
  pool_full: 409,
  unusable: 409,
  pool_unreadable: 503,
  token_unchecked: 503,
};

export const POOL_TOKEN_NAME_ERROR = `the name must be 1 to ${MAX_NAME_CHARS} characters`;
export const POOL_TOKEN_VALUE_ERROR =
  'must be a Claude subscription token from `claude setup-token`, on one line with no spaces';
export const POOL_TOKEN_REFUSED_ERROR = 'Anthropic did not accept this token, so nothing was saved';
/** Followed by the name of the entry that already holds the token. */
export const POOL_TOKEN_DUPLICATE_ERROR = 'this token is already saved as';
/** Followed by why the usage check brought no answer. */
export const POOL_TOKEN_UNCHECKED_ERROR = 'the token could not be checked with Anthropic, so nothing was saved';
export const POOL_TOKEN_NOT_FOUND_ERROR = 'no pool token has that id';
export const POOL_FULL_ERROR = `the pool already holds ${POOL_TOKEN_LIMIT} tokens`;
export const POOL_TOKEN_UNUSABLE_ERROR = 'the pool token is switched off or has no usable Vault secret';
export const POOL_NOT_VERSION_1_ERROR = 'the token pool is not a version 1 pool';

/**
 * A pool change the operator can correct, with the status the API answers it
 * with. Its message never holds any part of a token.
 */
export class PoolTokenError extends Error {
  override readonly name = 'PoolTokenError';
  readonly status: 400 | 404 | 409 | 503;

  constructor(
    readonly code: PoolTokenErrorCode,
    message: string,
  ) {
    super(message);
    this.status = POOL_TOKEN_ERROR_STATUS[code];
  }
}

/** The body of an Add: the name the panel lists the token under, and the token. */
export const addPoolTokenSchema = z.object({ name: z.string(), token: z.string() });
/** The body of a Replace: the new token. */
export const replacePoolTokenSchema = z.object({ token: z.string() });
/** The body of switching one token on or off. */
export const poolTokenEnabledSchema = z.object({ enabled: z.boolean() });
/** The body of a site's rotation switch. */
export const poolRotationSchema = z.object({ rotation: z.boolean() });

export type AddPoolTokenInput = z.infer<typeof addPoolTokenSchema>;

export interface ReplacePoolTokenInput extends z.infer<typeof replacePoolTokenSchema> {
  id: string;
}

export interface RemovePoolTokenInput {
  id: string;
}

export interface SetPoolTokenEnabledInput extends z.infer<typeof poolTokenEnabledSchema> {
  id: string;
}

function checkedName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '' || trimmed.length > MAX_NAME_CHARS) {
    throw new PoolTokenError('invalid_name', POOL_TOKEN_NAME_ERROR);
  }
  return trimmed;
}

function checkedToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length > MAX_TOKEN_CHARS || !SENDABLE_TOKEN.test(trimmed) || !isSubscriptionToken(trimmed)) {
    throw new PoolTokenError('invalid_token', POOL_TOKEN_VALUE_ERROR);
  }
  return trimmed;
}

/** The pool row as a change starts from: an absent row is an empty pool; one of another shape is left alone. */
function writablePool(raw: unknown): PoolRow {
  if (typeof raw === 'object' && raw !== null && Object.keys(raw).length === 0) return { version: 1, tokens: [] };
  const parsed = poolSchema.safeParse(raw);
  if (!parsed.success) throw new PoolTokenError('pool_unreadable', POOL_NOT_VERSION_1_ERROR);
  return parsed.data;
}

function entryOf(pool: PoolRow, id: string): PoolTokenEntry {
  const entry = pool.tokens.find((token) => token.id === id);
  if (!entry) throw new PoolTokenError('not_found', POOL_TOKEN_NOT_FOUND_ERROR);
  return entry;
}

/** The first sleekdrops_claude_pool_NN no entry names. */
function freeVaultName(pool: PoolRow): string {
  const taken = new Set(pool.tokens.map((token) => token.vault_name));
  for (let n = 1; n < 100; n++) {
    const name = `sleekdrops_claude_pool_${String(n).padStart(2, '0')}`;
    if (!taken.has(name)) return name;
  }
  throw new PoolTokenError('pool_full', 'no pool Vault secret name is free');
}

/**
 * One usage probe for a token about to be saved: a token Anthropic answers
 * with a reading is accepted, at its limit or not. A refused token, or a
 * probe that brought no answer, saves nothing.
 */
async function probedToken(value: string, deps: ClaudePoolDeps): Promise<ProbeReading> {
  const now = (deps.now ?? (() => new Date()))();
  const outcome = await probeClaudeUsage(value, deps.fetch, now);
  if (outcome.ok) return outcome;
  if (outcome.credentialRejected) throw new PoolTokenError('token_refused', POOL_TOKEN_REFUSED_ERROR);
  throw new PoolTokenError('token_unchecked', `${POOL_TOKEN_UNCHECKED_ERROR} (${outcome.error})`);
}

/** Refuse a value another entry already holds: two entries on one token would double-count its allowance. */
async function refuseDuplicate(pool: PoolRow, value: string, exceptId: string | null, deps: ClaudePoolDeps): Promise<void> {
  const others = pool.tokens.filter((entry) => entry.id !== exceptId && POOL_VAULT_NAME.test(entry.vault_name));
  let values: Map<string, string>;
  try {
    values = await (deps.vault ?? supabaseVault).read(others.map((entry) => entry.vault_name));
  } catch (err) {
    throw new PoolTokenError('pool_unreadable', vaultFailure(err));
  }
  const holder = others.find((entry) => values.get(entry.vault_name)?.trim() === value);
  if (holder) throw new PoolTokenError('duplicate_token', `${POOL_TOKEN_DUPLICATE_ERROR} ${holder.name}`);
}

/** Keep the probe a saved token passed as its first reading, so the panel shows its usage at once. */
async function keepFirstReading(id: string, value: string, probe: ProbeReading, deps: ClaudePoolDeps): Promise<void> {
  const usage = poolTokenUsage(id);
  const now = (deps.now ?? (() => new Date()))();
  await usage.reset(value, now);
  await usage.recordReading(probe.reading, 'probe', value, now);
}

/** Change the pool row under its lock, so two changes cannot take the same slot or Vault secret. */
async function changePool(change: (pool: PoolRow) => Promise<PoolRow>): Promise<PoolRow> {
  const { after } = await changeSharedSetting<unknown>(CLAUDE_TOKEN_POOL_SETTING, async (raw) => {
    const pool = writablePool(raw);
    const next = await change(pool);
    return next === pool ? raw : next;
  });
  return writablePool(after);
}

/** Add a token to the pool, its value going straight into a new pool Vault secret. */
export async function addPoolToken(input: AddPoolTokenInput, deps: ClaudePoolDeps = {}): Promise<PoolTokenEntry> {
  const name = checkedName(input.name);
  const value = checkedToken(input.token);
  const probe = await probedToken(value, deps);
  const id = randomUUID();
  const pool = await changePool(async (current) => {
    if (current.tokens.length >= POOL_TOKEN_LIMIT) {
      throw new PoolTokenError('pool_full', POOL_FULL_ERROR);
    }
    await refuseDuplicate(current, value, null, deps);
    const vaultName = freeVaultName(current);
    await (deps.vault ?? supabaseVault).write(vaultName, value);
    return { ...current, tokens: [...current.tokens, { id, name, enabled: true, vault_name: vaultName }] };
  });
  await keepFirstReading(id, value, probe, deps);
  clearSettingsCaches();
  (deps.log ?? defaultLog).info('claude pool token added', { pool_token_id: id });
  return entryOf(pool, id);
}

/**
 * Put a new value in a pool token's Vault secret. Its usage starts over, which
 * also lifts a refusal, and an entry that named a secret outside the pool is
 * moved to a pool secret of its own.
 */
export async function replacePoolToken(input: ReplacePoolTokenInput, deps: ClaudePoolDeps = {}): Promise<PoolTokenEntry> {
  const value = checkedToken(input.token);
  const probe = await probedToken(value, deps);
  const pool = await changePool(async (current) => {
    const entry = entryOf(current, input.id);
    await refuseDuplicate(current, value, entry.id, deps);
    const vaultName = POOL_VAULT_NAME.test(entry.vault_name) ? entry.vault_name : freeVaultName(current);
    await (deps.vault ?? supabaseVault).write(vaultName, value);
    if (vaultName === entry.vault_name) return current;
    return {
      ...current,
      tokens: current.tokens.map((token) => (token.id === entry.id ? { ...token, vault_name: vaultName } : token)),
    };
  });
  await keepFirstReading(input.id, value, probe, deps);
  clearSettingsCaches();
  (deps.log ?? defaultLog).info('claude pool token replaced', { pool_token_id: input.id });
  return entryOf(pool, input.id);
}

/** Take a token out of the pool, with its Vault secret and its usage record. */
export async function removePoolToken(input: RemovePoolTokenInput, deps: ClaudePoolDeps = {}): Promise<void> {
  await changePool(async (current) => {
    const entry = entryOf(current, input.id);
    // Never delete a secret the pool does not own.
    if (POOL_VAULT_NAME.test(entry.vault_name)) await (deps.vault ?? supabaseVault).remove(entry.vault_name);
    return { ...current, tokens: current.tokens.filter((token) => token.id !== entry.id) };
  });
  await changeSharedSetting<PoolUsageState>(CLAUDE_POOL_USAGE_SETTING, (pool) => {
    if (!pool.tokens?.[input.id] && pool.lastUsedId !== input.id) return pool;
    const { [input.id]: _removed, ...tokens } = pool.tokens ?? {};
    return { ...pool, tokens, lastUsedId: pool.lastUsedId === input.id ? null : pool.lastUsedId };
  });
  usageById.delete(input.id);
  clearSettingsCaches();
  (deps.log ?? defaultLog).info('claude pool token removed', { pool_token_id: input.id });
}

/** Switch a pool token on or off; a token switched off is never read from Vault or chosen. */
export async function setPoolTokenEnabled(input: SetPoolTokenEnabledInput, deps: ClaudePoolDeps = {}): Promise<PoolTokenEntry> {
  const pool = await changePool(async (current) => {
    const entry = entryOf(current, input.id);
    if (entry.enabled === input.enabled) return current;
    return {
      ...current,
      tokens: current.tokens.map((token) => (token.id === entry.id ? { ...token, enabled: input.enabled } : token)),
    };
  });
  clearSettingsCaches();
  (deps.log ?? defaultLog).info('claude pool token switched', { pool_token_id: input.id, enabled: input.enabled });
  return entryOf(pool, input.id);
}
