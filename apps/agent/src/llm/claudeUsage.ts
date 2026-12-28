// Claude subscription usage: the reading Hera takes of a subscription token,
// and the hold that stops the pipeline spending the token past its limit.
//
// A subscription token has two windows of allowance, five hours and seven
// days. Anthropic reports them only as response headers on a real
// /v1/messages call (anthropic-ratelimit-unified-5h-* and -7d-*), so there are
// two ways to read them: a probe, the smallest message that brings the headers
// back (one "." to claude-haiku-4-5 with max_tokens 1, exactly as Hera sends
// it), and the rate_limit_event the Claude Agent SDK emits on the replies a
// run gets, which keeps the reading fresh without a probe while work is going.
//
// Without this, a token at its limit failed every Claude stage that ran: each
// run met the limit, its card failed, and the articles queued behind it went
// the same way until somebody noticed. Now a window at its limit, or at
// CLAUDE_USAGE_HOLD_AT of it, starts a hold until that window resets. Claude
// work is not started while the hold lasts and waits in its queue as it is, a
// run that meets the limit mid-stage is released back to the queue without an
// attempt counted, and the worker carries on at its first poll after the
// reset.
//
// One state per token, in shared_settings, so every agent process and the
// admin panel read the same reading and the same hold: the single token's
// under `claude_usage`, and each pool token's in its own record
// (llm/claudePool.ts). tokenUsage() works on either. Only a subscription token
// (sk-ant-oat...) is read or held: an API key is billed per token and has no
// windows to wait for. Nothing here writes, logs or returns the token; a state
// keeps only a short one-way id of it (usageTokenId), so what a replaced token
// saw never lands on the token that replaced it.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { config } from '../config.js';
import { changeSharedSetting, getSharedSetting } from '../db/pool.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger, type Logger } from '../lib/log.js';

const log = createLogger('claude-usage');

/** The shared_settings key of ClaudeUsageState. */
export const CLAUDE_USAGE_SETTING = 'claude_usage';

const HEADER_PREFIX = 'anthropic-ratelimit-unified-';

/**
 * The probe, as Hera sends it. Any model reports the same account-level
 * windows; Haiku 4.5 keeps the probe's own footprint a rounding error against
 * the budget it measures, and a subscription token answers it where a bare
 * call to a newer Haiku comes back as a 429 with no usage headers.
 */
export const USAGE_PROBE = {
  url: 'https://api.anthropic.com/v1/messages',
  model: 'claude-haiku-4-5',
  maxTokens: 1,
  /** api.anthropic.com accepts an OAuth token as a Bearer only behind this beta marker. */
  oauthBeta: 'oauth-2025-04-20',
  version: '2023-06-01',
} as const;

const PROBE_BODY = JSON.stringify({
  model: USAGE_PROBE.model,
  max_tokens: USAGE_PROBE.maxTokens,
  messages: [{ role: 'user', content: '.' }],
});

const PROBE_TIMEOUT_MS = 15_000;

/**
 * How long a limit with no reset time holds for. Long enough not to send the
 * next run straight into the same limit, short enough that the check after it
 * finds the real reset.
 */
export const UNKNOWN_RESET_HOLD_MS = 15 * 60_000;

/** The reason of a hold a probe's 429 started, until the time Anthropic gave in retry-after. */
export const RETRY_LATER_HOLD_REASON = 'Anthropic asked to retry later';

/** A Claude subscription OAuth token, as `claude setup-token` mints it. An API key is not one. */
export function isSubscriptionToken(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.startsWith('sk-ant-oat');
}

/** One window of allowance as Anthropic last reported it. */
export interface UsageWindow {
  /** Share of the window used, 0-1. */
  utilization: number | null;
  /** Anthropic's verdict: allowed, allowed_warning or rejected. */
  status: string | null;
  /** When the window refills, as an ISO timestamp. */
  resetAt: string | null;
}

/** The token's own status and reset, whichever window decides it. */
export interface UsageOverall {
  status: string | null;
  resetAt: string | null;
}

/** What one response says about the token. */
export interface UsageReading {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  overall: UsageOverall | null;
}

/** Where a reading came from: a probe, or a run's own replies. */
export type ReadingSource = 'probe' | 'run';

/** The shared state every process reads. Every field is optional: the row starts empty. */
export interface ClaudeUsageState {
  /** usageTokenId of the token the reading and hold are about. Unset until a token writes or a save stamps it. */
  tokenId?: string | null;
  fiveHour?: UsageWindow | null;
  sevenDay?: UsageWindow | null;
  overall?: UsageOverall | null;
  /** When the last reading came in. */
  readAt?: string | null;
  readFrom?: ReadingSource | null;
  /** When a probe was last sent, whether or not it brought a reading back. */
  checkedAt?: string | null;
  /** Why the last probe brought no reading, until one does. */
  checkError?: string | null;
  /** The last probe was answered 401/403: the token itself is refused. */
  credentialRejected?: boolean;
  /** Claude runs on the token wait until this time. */
  holdUntil?: string | null;
  holdReason?: string | null;
}

/** Anything a header can be read from: a fetch Headers, or a stand-in for one. */
export interface HeaderReader {
  get(name: string): string | null;
}

/**
 * A utilization as a fraction. Anthropic does not document whether it sends a
 * fraction or a percentage, and a fresh account reports 0 either way. Above 1
 * it can only be a percentage; at or below 1 it is read as a fraction. The one
 * misreading that leaves, a sub-1% percentage read as nearly full, holds a run
 * back rather than overspending, and a window's own status catches the
 * exhausted case regardless.
 */
export function parseUtilization(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.min(1, value > 1 ? value / 100 : value);
}

/** A unix-seconds reset as an ISO timestamp, or null when it is not one. */
export function resetFromSeconds(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const at = new Date(Number(text) * 1000);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function readWindow(headers: HeaderReader, window: '5h' | '7d'): UsageWindow | null {
  const prefix = `${HEADER_PREFIX}${window}-`;
  const status = headers.get(`${prefix}status`);
  const utilization = parseUtilization(headers.get(`${prefix}utilization`));
  const resetAt = resetFromSeconds(headers.get(`${prefix}reset`));
  return status === null && utilization === null && resetAt === null
    ? null
    : { utilization, status, resetAt };
}

/**
 * The subscription's usage off a response's headers, or null when it carries
 * none. The headers are undocumented, so their absence is "no reading" rather
 * than an error, and an API key, which reports none of them, never looks held.
 */
export function readUsageHeaders(headers: HeaderReader): UsageReading | null {
  const fiveHour = readWindow(headers, '5h');
  const sevenDay = readWindow(headers, '7d');
  const status = headers.get(`${HEADER_PREFIX}status`);
  const resetAt = resetFromSeconds(headers.get(`${HEADER_PREFIX}reset`));
  const overall = status === null && resetAt === null ? null : { status, resetAt };
  if (!fiveHour && !sevenDay && !overall) return null;
  return { fiveHour, sevenDay, overall };
}

/**
 * What the Claude Agent SDK says in a rate_limit_event, as far as it is read
 * here: the SDK's SDKRateLimitInfo, loosened so a field it adds or drops does
 * not stop a run.
 */
export interface RateLimitInfo {
  status?: string;
  /** Unix seconds. */
  resetsAt?: number;
  rateLimitType?: string;
  utilization?: number;
}

/**
 * A run's rate_limit_event as a reading. It names one window, the one that
 * decides the token's status: the five-hour window, or a seven-day one (the
 * plain weekly limit or a per-model one, which binds a run on that model just
 * the same). Anything else is the token's overall status.
 */
export function readingFromRateLimitInfo(info: RateLimitInfo): UsageReading | null {
  const status = typeof info.status === 'string' ? info.status : null;
  const resetAt = resetFromSeconds(info.resetsAt);
  const utilization = parseUtilization(info.utilization);
  if (status === null && resetAt === null && utilization === null) return null;
  const window: UsageWindow = { utilization, status, resetAt };
  const type = info.rateLimitType ?? '';
  if (type === 'five_hour') return { fiveHour: window, sevenDay: null, overall: null };
  if (type.startsWith('seven_day')) return { fiveHour: null, sevenDay: window, overall: null };
  return { fiveHour: null, sevenDay: null, overall: { status, resetAt } };
}

/** Anthropic's word for a window that will serve nothing more until it resets. */
export function isAtLimit(status: string | null | undefined): boolean {
  return status === 'rejected' || status === 'not_allowed';
}

const USAGE_LIMIT_WORDING =
  /hit your [\w' ]*limit|usage limit reached|session limit reached|weekly limit reached|out of usage credits/i;

/**
 * Whether a run's error text is the CLI saying the subscription's allowance is
 * spent ("You've hit your session limit · resets 8pm"), rather than one
 * request being refused.
 */
export function isUsageLimitText(text: string | null | undefined): boolean {
  return typeof text === 'string' && USAGE_LIMIT_WORDING.test(text);
}

/** The reset an older CLI writes into its limit message: "Claude AI usage limit reached|1767225600". */
export function resetFromLimitText(text: string | null | undefined): Date | null {
  const match = typeof text === 'string' ? /usage limit reached\|(\d{9,})/i.exec(text) : null;
  const at = match ? resetFromSeconds(match[1]) : null;
  return at ? new Date(at) : null;
}

/**
 * A Claude run met the subscription's usage limit. Thrown by the engine;
 * chat() turns it into a hold when the run signed in with the subscription
 * token. `resetAt` is when the run was told the window refills, if it was.
 */
export class ClaudeUsageLimitError extends Error {
  override readonly name = 'ClaudeUsageLimitError';

  constructor(readonly resetAt: Date | null) {
    super(`Claude usage limit reached${resetAt ? ` (resets ${resetAt.toISOString()})` : ''}`);
  }
}

export function isUsageLimitError(err: unknown): err is ClaudeUsageLimitError {
  return err instanceof ClaudeUsageLimitError || (err instanceof Error && err.name === 'ClaudeUsageLimitError');
}

/**
 * Claude work that has to wait: the subscription token is held until `until`.
 * Not a failure of anything, so nothing that catches it counts an attempt.
 */
export class ClaudeUsageHoldError extends Error {
  override readonly name = 'ClaudeUsageHoldError';

  constructor(
    readonly until: Date,
    readonly reason: string | null,
  ) {
    super(
      `Claude subscription usage is paused until ${until.toISOString()}` +
        `${reason ? ` (${reason})` : ''}; the work waits for the reset`,
    );
  }
}

/** Checked by name as well, like the stage runner's other error classes, in case it crosses a second copy of this module. */
export function isClaudeUsageHold(err: unknown): err is ClaudeUsageHoldError {
  return err instanceof ClaudeUsageHoldError || (err instanceof Error && err.name === 'ClaudeUsageHoldError');
}

/** The line a loop logs when the Claude usage hold hands its work back. */
export const USAGE_HOLD_MESSAGE = 'claude work handed back for the usage hold';

/** How a loop hands its work back when the Claude usage hold stops it. */
export interface UsageHoldHandBack {
  /** Puts the work back where it waits, unspent: no attempt counted, nothing failed. */
  release: () => Promise<void>;
  log: Logger;
  /** The ids of the work, for the hold line. */
  fields: Record<string, unknown>;
  /** The job span the work ran in, if any. */
  span?: { setAttributes(attributes: Record<string, string>): void };
}

/**
 * The one reaction to a Claude usage hold met mid-work: the work goes back
 * unspent, its span carries claude_usage_hold_until, and one warn line says
 * until when.
 */
export async function handBackForUsageHold(err: ClaudeUsageHoldError, handBack: UsageHoldHandBack): Promise<void> {
  await handBack.release();
  const holdUntil = err.until.toISOString();
  handBack.span?.setAttributes({ claude_usage_hold_until: holdUntil });
  handBack.log.warn(USAGE_HOLD_MESSAGE, { ...handBack.fields, hold_until: holdUntil });
}

/** Why and until when the token should be held, by one reading. */
export interface UsageHold {
  until: Date;
  reason: string;
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/**
 * The hold a reading calls for, or null. A window holds when it is at its
 * limit or at least `holdAt` used, until it resets; with both windows over,
 * the later reset wins, since nothing can run before then. A window that has
 * already turned over holds nothing, and one that never said when it resets
 * holds for UNKNOWN_RESET_HOLD_MS so the next check can find out.
 */
export function holdFor(
  reading: Pick<ClaudeUsageState, 'fiveHour' | 'sevenDay' | 'overall'>,
  now: Date,
  holdAt: number = config.claude.usageHoldAt,
): UsageHold | null {
  const holds: UsageHold[] = [];
  const consider = (label: string, window: UsageWindow | UsageOverall | null | undefined) => {
    if (!window) return;
    const reset = window.resetAt ? new Date(window.resetAt) : null;
    if (reset && reset.getTime() <= now.getTime()) return;
    const until = reset ?? new Date(now.getTime() + UNKNOWN_RESET_HOLD_MS);
    const utilization = 'utilization' in window ? window.utilization : null;
    if (isAtLimit(window.status)) holds.push({ until, reason: `the ${label} is at its limit` });
    else if (utilization !== null && utilization >= holdAt) {
      holds.push({ until, reason: `the ${label} is ${percent(utilization)} used` });
    }
  };
  consider('5-hour window', reading.fiveHour);
  consider('7-day window', reading.sevenDay);
  consider('subscription', reading.overall);
  return holds.reduce<UsageHold | null>(
    (latest, hold) => (latest && latest.until.getTime() >= hold.until.getTime() ? latest : hold),
    null,
  );
}

/**
 * A short id for the token a state is about: the first 12 hex of its SHA-256,
 * which cannot be turned back into the token. Never logged or shown.
 */
export function usageTokenId(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 12);
}

/** Whether the state is this token's, or not yet any token's. */
function ownedBy(state: ClaudeUsageState, id: string): boolean {
  return !state.tokenId || state.tokenId === id;
}

/** The state as it bears on this token: another token's reading and hold say nothing about it. */
export function usageFor(state: ClaudeUsageState, token: string): ClaudeUsageState {
  return ownedBy(state, usageTokenId(token)) ? state : {};
}

/** When the hold ends, while it is on; null when there is none or it has run out. */
export function activeHold(state: ClaudeUsageState, now: Date): Date | null {
  if (!state.holdUntil) return null;
  const until = new Date(state.holdUntil);
  return until.getTime() > now.getTime() ? until : null;
}

/** Whether the last reading, or the last try at one, is older than the freshness allowance. */
export function readingStale(
  state: ClaudeUsageState,
  now: Date,
  freshMinutes: number = config.claude.usageFreshMinutes,
): boolean {
  const last = Math.max(
    state.readAt ? new Date(state.readAt).getTime() : 0,
    state.checkedAt ? new Date(state.checkedAt).getTime() : 0,
  );
  return now.getTime() - last > freshMinutes * 60_000;
}

/**
 * Where one subscription token's usage state is kept: the single token's
 * `claude_usage` row, or one pool token's record (llm/claudePool.ts).
 */
export interface UsageRecord {
  read(): Promise<ClaudeUsageState>;
  /**
   * Change the state under a row lock, so two processes writing at once cannot
   * put back what the other wrote. `change` returns the state it was given to
   * leave it unwritten.
   */
  change(
    change: (state: ClaudeUsageState) => ClaudeUsageState,
  ): Promise<{ before: ClaudeUsageState; after: ClaudeUsageState }>;
  /** What names the record on its log lines: never any part of the token. */
  logFields: Readonly<Record<string, string>>;
  /**
   * Whether a probe answered 429 with a retry-after and no reading holds the
   * token until then. Off for the single token, which runs as it always has.
   */
  holdsOnRetryAfter?: boolean;
}

/** The single token's record: one row every process and the admin panel share. */
const SINGLE_TOKEN_RECORD: UsageRecord = {
  read: () => getSharedSetting<ClaudeUsageState>(CLAUDE_USAGE_SETTING, {}),
  change: (change) => changeSharedSetting<ClaudeUsageState>(CLAUDE_USAGE_SETTING, change),
  logFields: {},
};

function usageFields(state: ClaudeUsageState): Record<string, unknown> {
  return {
    five_hour_utilization: state.fiveHour?.utilization ?? undefined,
    five_hour_resets_at: state.fiveHour?.resetAt ?? undefined,
    seven_day_utilization: state.sevenDay?.utilization ?? undefined,
    seven_day_resets_at: state.sevenDay?.resetAt ?? undefined,
  };
}

function noteChange(record: UsageRecord, before: ClaudeUsageState, after: ClaudeUsageState, now: Date): void {
  const had = before.holdUntil ?? null;
  const has = after.holdUntil ?? null;
  const wasOn = activeHold(before, now) !== null;
  if (had && (has === null || (!wasOn && has !== had))) {
    log.info('claude usage hold ended', { ...record.logFields, held_until: had, ...usageFields(after) });
  }
  if (has && has !== had && !wasOn && activeHold(after, now)) {
    log.warn('claude usage hold started', {
      ...record.logFields,
      until: has,
      reason: after.holdReason ?? undefined,
      ...usageFields(after),
    });
  }
  if (!before.checkError && after.checkError) {
    log.warn('claude usage check failed; runs carry on without a fresh reading', {
      ...record.logFields,
      error: after.checkError,
      credential_rejected: after.credentialRejected ?? false,
    });
  }
}

/** A window from a run, kept with what the state knew of it when the run did not say how much is used. */
function mergeWindow(previous: UsageWindow | null | undefined, next: UsageWindow): UsageWindow {
  if (next.utilization !== null || !previous || previous.resetAt !== next.resetAt) return next;
  return { ...next, utilization: previous.utilization };
}

/** A probe that brought a reading back: a 200, or a 429 that is itself the reading. */
export interface ProbeReading {
  ok: true;
  httpStatus: number;
  reading: UsageReading;
}

/** A probe that did not. `credentialRejected` separates a refused token from a passing failure. */
export interface ProbeFailure {
  ok: false;
  httpStatus: number | null;
  error: string;
  credentialRejected: boolean;
  /** When a 429 with no usage headers said to try again, as an ISO timestamp. */
  retryAt?: string | null;
}

export type ProbeOutcome = ProbeReading | ProbeFailure;

/**
 * What stopped a probe before any answer came back, by the error's kind and
 * its system code only. Never its message: fetch puts a header value it
 * refuses into the message whole, so a token with a line break in it would
 * land in the state, the log and the admin panel.
 */
function describeFetchError(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  const code = err instanceof Error ? (err.cause as NodeJS.ErrnoException | undefined)?.code : undefined;
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? `${name}, ${code}` : name;
}

/** A token fit to send as a header: one line of printable characters, no spaces. */
export const SENDABLE_TOKEN = /^[\x21-\x7e]+$/;

/**
 * Send the probe and read what comes back. Only the headers are read. A 429
 * with the usage headers is a reading, not a failure: it says which window is
 * full and when it turns over, which is exactly what the hold needs. Only a
 * 401/403 with no reading says the token itself is refused.
 */
export async function probeClaudeUsage(
  token: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  now: Date = new Date(),
): Promise<ProbeOutcome> {
  if (!SENDABLE_TOKEN.test(token)) {
    return {
      ok: false,
      httpStatus: null,
      error: 'the subscription token has a space, a line break or another character a header cannot carry',
      credentialRejected: false,
    };
  }
  let response: Response;
  try {
    response = await fetchImpl(USAGE_PROBE.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': USAGE_PROBE.oauthBeta,
        'anthropic-version': USAGE_PROBE.version,
        'content-type': 'application/json',
      },
      body: PROBE_BODY,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      error: `the usage check could not reach Anthropic (${describeFetchError(err)})`,
      credentialRejected: false,
    };
  }
  await response.body?.cancel().catch(() => {});
  const reading = readUsageHeaders(response.headers);
  if (reading) return { ok: true, httpStatus: response.status, reading };
  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      httpStatus: response.status,
      error: `Anthropic refused the subscription token (${response.status})`,
      credentialRejected: true,
    };
  }
  return {
    ok: false,
    httpStatus: response.status,
    error: `Anthropic answered ${response.status} with no usage headers`,
    credentialRejected: false,
    retryAt: response.status === 429 ? retryAfter(response.headers.get('retry-after'), now) : null,
  };
}

/** A retry-after header, in seconds or as an HTTP date, as an ISO timestamp; null when it is neither. */
export function retryAfter(raw: string | null, now: Date): string | null {
  const text = raw?.trim() ?? '';
  if (/^\d+$/.test(text)) return new Date(now.getTime() + Number(text) * 1000).toISOString();
  // Every HTTP-date form starts with the day's name; Date.parse alone would take '1.5' for a date in 2001.
  const at = /^[A-Za-z]{3}/.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/** Options for anything that may probe. `fetch` and `now` are there for the tests. */
export interface UsageCheckOptions {
  now?: () => Date;
  fetch?: typeof fetch;
}

export interface UsageGateOptions extends UsageCheckOptions {
  /**
   * Asked before a probe is sent: false when no Claude work is waiting, so a
   * check nobody needs costs nothing.
   */
  needed?: () => Promise<boolean>;
  /**
   * The subscription token saved now, read past every settings cache. Asked
   * only when the state is another token's, to tell which of the two is the
   * stale one (claimUsageState).
   */
  savedToken?: () => Promise<string | null>;
}

/** The usage, hold and probe of one subscription token, kept in one record. */
export interface TokenUsage {
  /** The state as every process shares it. */
  read(): Promise<ClaudeUsageState>;
  /** The state as it stands now, with a hold that has run out ended. */
  current(now?: Date): Promise<ClaudeUsageState>;
  /** Start over for `token`, the one in use from now on; null clears the record. */
  reset(token: string | null, now?: Date): Promise<ClaudeUsageState>;
  /** Make the record this token's when the record is another token's and `savedToken` says this one is current. */
  claim(token: string, savedToken: (() => Promise<string | null>) | undefined, now?: Date): Promise<boolean>;
  /** Take a reading into the record, starting, moving or ending the hold. */
  recordReading(
    reading: UsageReading,
    from: ReadingSource,
    token: string,
    now?: Date,
    holdAt?: number,
  ): Promise<ClaudeUsageState>;
  /** Probe once and keep what it says. Single-flight per record in each process. */
  check(token: string, options?: UsageCheckOptions): Promise<ProbeOutcome>;
  /** When the hold keeping a run off the token ends, after refreshing a stale reading; null when a run may start. */
  holdUntil(token: string, options?: UsageGateOptions): Promise<Date | null>;
  /** Throw a ClaudeUsageHoldError while the token is held. */
  assertNoHold(token: string, now?: Date): Promise<void>;
  /** Hold the token after a run met its limit, and say until when. */
  holdForLimit(
    limit: { resetAt: Date | null },
    token: string,
    options?: UsageCheckOptions,
  ): Promise<{ until: Date; reason: string }>;
  /** Mark the token refused by Anthropic, as a 401/403 to a run says it is. */
  reject(token: string, httpStatus: number, now?: Date): Promise<ClaudeUsageState>;
  /** Keep a reading a run reported, coalesced. Never throws. */
  noteRunReading(info: RateLimitInfo, token: string, now?: Date): Promise<void>;
}

/** The usage of the token whose state `record` keeps. */
export function tokenUsage(record: UsageRecord): TokenUsage {
  async function change(
    update: (state: ClaudeUsageState) => ClaudeUsageState,
    now: Date,
  ): Promise<ClaudeUsageState> {
    const { before, after } = await record.change(update);
    noteChange(record, before, after, now);
    return after;
  }

  /**
   * change() for what one token saw or did. Left alone when the state is
   * another token's: this token was replaced, by a save or by a process that
   * holds the new one, and what it says is about a token nothing runs on any
   * more. Otherwise the state is stamped with the token's id.
   */
  function changeFor(
    token: string,
    update: (state: ClaudeUsageState) => ClaudeUsageState,
    now: Date,
  ): Promise<ClaudeUsageState> {
    const id = usageTokenId(token);
    return change((state) => {
      if (!ownedBy(state, id)) return state;
      const next = update(state);
      return next === state || next.tokenId === id ? next : { ...next, tokenId: id };
    }, now);
  }

  /**
   * Take a reading into the state. A probe reads both windows, so it replaces
   * what was known and decides the hold outright: it can start one, move it,
   * or end it. A run's reading names one window, so it is merged in, and it may
   * start or extend a hold but never end one: a reply generated before the
   * limit was met can arrive after the hold it would wrongly lift.
   */
  function recordReading(
    reading: UsageReading,
    from: ReadingSource,
    token: string,
    now: Date = new Date(),
    holdAt: number = config.claude.usageHoldAt,
  ): Promise<ClaudeUsageState> {
    return changeFor(
      token,
      (state) => {
        const next: ClaudeUsageState = {
          ...state,
          readAt: now.toISOString(),
          readFrom: from,
          checkError: null,
          credentialRejected: false,
        };
        if (from === 'probe') {
          next.fiveHour = reading.fiveHour;
          next.sevenDay = reading.sevenDay;
          next.overall = reading.overall;
          next.checkedAt = now.toISOString();
        } else {
          if (reading.fiveHour) next.fiveHour = mergeWindow(state.fiveHour, reading.fiveHour);
          if (reading.sevenDay) next.sevenDay = mergeWindow(state.sevenDay, reading.sevenDay);
          if (reading.overall) next.overall = reading.overall;
        }
        const hold = holdFor(next, now, holdAt);
        const current = activeHold(state, now);
        if (from === 'probe') {
          next.holdUntil = hold?.until.toISOString() ?? null;
          next.holdReason = hold?.reason ?? null;
        } else if (hold && (!current || hold.until.getTime() > current.getTime())) {
          next.holdUntil = hold.until.toISOString();
          next.holdReason = hold.reason;
        }
        return next;
      },
      now,
    );
  }

  /**
   * A probe that brought no reading. It never ends a hold: it knows nothing.
   * It starts one only on a record that holds on a provider's retry-after,
   * until the time Anthropic gave.
   */
  function recordCheckFailure(failure: ProbeFailure, token: string, now: Date): Promise<ClaudeUsageState> {
    return changeFor(
      token,
      (state) => {
        const next: ClaudeUsageState = {
          ...state,
          checkedAt: now.toISOString(),
          checkError: failure.error,
          credentialRejected: failure.credentialRejected,
        };
        const retryAt = record.holdsOnRetryAfter && failure.retryAt ? new Date(failure.retryAt) : null;
        const on = activeHold(state, now);
        if (retryAt && retryAt.getTime() > now.getTime() && (!on || retryAt.getTime() > on.getTime())) {
          next.holdUntil = retryAt.toISOString();
          next.holdReason = RETRY_LATER_HOLD_REASON;
        }
        return next;
      },
      now,
    );
  }

  /**
   * End a hold whose time has passed. A row lock and a compare on the hold it
   * read, so of every process that notices at once, one ends it and logs it.
   */
  async function endHoldIfOver(state: ClaudeUsageState, now: Date): Promise<ClaudeUsageState> {
    if (!state.holdUntil || activeHold(state, now)) return state;
    const expired = state.holdUntil;
    return change(
      (current) => (current.holdUntil === expired ? { ...current, holdUntil: null, holdReason: null } : current),
      now,
    );
  }

  async function current(now: Date = new Date()): Promise<ClaudeUsageState> {
    return endHoldIfOver(await record.read(), now);
  }

  /**
   * Start over, for a token that was replaced or cleared: the readings and hold
   * were the old token's. The state is stamped with `token`, the one in use
   * from now on, so a process whose cache still holds the old one, or a run
   * that started on it, cannot write the old token's limit back.
   */
  function reset(token: string | null, now: Date = new Date()): Promise<ClaudeUsageState> {
    const fresh: ClaudeUsageState = token ? { tokenId: usageTokenId(token) } : {};
    return change((state) => (isDeepStrictEqual(state, fresh) ? state : fresh), now);
  }

  /**
   * Make the state this token's when it is another token's and this is the
   * token saved now (`savedToken`, read past every cache): the token changed
   * with no save to start the state over, as when CLAUDE_CODE_OAUTH_TOKEN is
   * replaced and the agent restarted, so the state is the stale one. False
   * when this token is the stale one, as in a process whose settings cache
   * still holds a token that was replaced: it neither probes with it nor holds
   * on it, and its cache catches up within seconds.
   */
  async function claim(
    token: string,
    savedToken: (() => Promise<string | null>) | undefined,
    now: Date = new Date(),
  ): Promise<boolean> {
    const id = usageTokenId(token);
    if (ownedBy(await record.read(), id)) return true;
    if (!savedToken || (await savedToken()) !== token) return false;
    await change((state) => (ownedBy(state, id) ? state : { tokenId: id }), now);
    return true;
  }

  let checking: Promise<ProbeOutcome> | null = null;

  /**
   * Probe once and keep what it says. Single-flight in each process: callers
   * that arrive while a probe is out share its answer instead of sending more.
   */
  function check(token: string, options: UsageCheckOptions = {}): Promise<ProbeOutcome> {
    checking ??= (async () => {
      const at = options.now?.() ?? new Date();
      const outcome = await probeClaudeUsage(token, options.fetch, at);
      if (outcome.ok) await recordReading(outcome.reading, 'probe', token, at);
      else await recordCheckFailure(outcome, token, at);
      return outcome;
    })().finally(() => {
      checking = null;
    });
    return checking;
  }

  /**
   * Take the next check for this process, while the reading is still stale:
   * the time of the check is written first, under the row lock, so a caller
   * here or in another process that reads the state after this one does not
   * send a probe of its own.
   */
  async function claimStaleCheck(token: string, at: Date): Promise<boolean> {
    let claimed = false;
    await changeFor(
      token,
      (state) => {
        if (!readingStale(state, at)) return state;
        claimed = true;
        return { ...state, checkedAt: at.toISOString() };
      },
      at,
    );
    return claimed;
  }

  let refreshing: Promise<void> | null = null;

  /** One probe for a stale reading, unless another caller has just taken it. */
  function refreshStale(token: string, options: UsageCheckOptions): Promise<void> {
    refreshing ??= (async () => {
      if (!(await claimStaleCheck(token, options.now?.() ?? new Date()))) return;
      await check(token, options);
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  /**
   * When the hold keeping a run off the token ends; null while a run may
   * start. A reading older than the freshness allowance is refreshed with one
   * probe first, unless a run has brought a fresher one. A probe that brings
   * no reading leaves the gate open - a check that failed proves nothing about
   * the token, and stopping every Claude run on it would be the outage this
   * exists to prevent.
   */
  async function holdUntil(token: string, options: UsageGateOptions = {}): Promise<Date | null> {
    const now = options.now ?? (() => new Date());
    let state = await current(now());
    if (!ownedBy(state, usageTokenId(token))) {
      if (!(await claim(token, options.savedToken, now()))) return null;
      state = usageFor(await record.read(), token);
    }
    const held = activeHold(state, now());
    if (held) return held;
    if (!readingStale(state, now())) return null;
    if (options.needed && !(await options.needed())) return null;
    await refreshStale(token, options);
    return activeHold(usageFor(await record.read(), token), now());
  }

  async function assertNoHold(token: string, now: Date = new Date()): Promise<void> {
    const state = usageFor(await current(now), token);
    const until = activeHold(state, now);
    if (until) throw new ClaudeUsageHoldError(until, state.holdReason ?? null);
  }

  /**
   * Hold the token after a run met its limit, and say until when. The reset
   * the run was told wins; without one a probe is asked for it; without that
   * the hold lasts UNKNOWN_RESET_HOLD_MS and the next check finds out. The
   * limit was met, so this holds even when a probe says the windows have room:
   * a run on a model with a limit of its own can be refused while the windows
   * are not.
   */
  async function holdForLimit(
    limit: { resetAt: Date | null },
    token: string,
    options: UsageCheckOptions = {},
  ): Promise<{ until: Date; reason: string }> {
    const now = options.now ?? (() => new Date());
    let until = limit.resetAt && limit.resetAt.getTime() > now().getTime() ? limit.resetAt : null;
    if (!until && ownedBy(await record.read(), usageTokenId(token))) {
      await check(token, options);
      until = activeHold(usageFor(await record.read(), token), now());
    }
    const hold = until ?? new Date(now().getTime() + UNKNOWN_RESET_HOLD_MS);
    const reason = 'a run reached the usage limit';
    const state = await changeFor(
      token,
      (state) => {
        const on = activeHold(state, now());
        if (on && on.getTime() >= hold.getTime()) return state;
        return { ...state, holdUntil: hold.toISOString(), holdReason: reason };
      },
      now(),
    );
    // A token replaced while its run was out holds only that run's work, not the new token.
    const mine = usageFor(state, token);
    return { until: activeHold(mine, now()) ?? hold, reason: mine.holdReason ?? reason };
  }

  function reject(token: string, httpStatus: number, now: Date = new Date()): Promise<ClaudeUsageState> {
    return recordCheckFailure(
      {
        ok: false,
        httpStatus,
        error: `Anthropic refused the subscription token (${httpStatus})`,
        credentialRejected: true,
      },
      token,
      now,
    );
  }

  let pendingRunReading: { reading: UsageReading; token: string; at: Date } | null = null;
  let savingRunReadings: Promise<void> | null = null;

  /**
   * Keep a reading a run reported. A run reports one on every reply, so the
   * writes are coalesced: one at a time in each process, and the newest
   * reading waiting replaces any older one. Never throws - a reading that
   * cannot be saved must not fail the run that brought it.
   */
  function noteRunReading(info: RateLimitInfo, token: string, now: Date = new Date()): Promise<void> {
    const reading = readingFromRateLimitInfo(info);
    if (!reading) return savingRunReadings ?? Promise.resolve();
    pendingRunReading = { reading, token, at: now };
    savingRunReadings ??= (async () => {
      while (pendingRunReading) {
        const next = pendingRunReading;
        pendingRunReading = null;
        try {
          await recordReading(next.reading, 'run', next.token, next.at);
        } catch (err) {
          log.warn('claude usage reading from a run was not saved', { ...record.logFields, ...errorLogFields(err) });
        }
      }
    })().finally(() => {
      savingRunReadings = null;
    });
    return savingRunReadings;
  }

  return {
    read: () => record.read(),
    current,
    reset,
    claim,
    recordReading,
    check,
    holdUntil,
    assertNoHold,
    holdForLimit,
    reject,
    noteRunReading,
  };
}

/** The single subscription token's usage: the token in llm_credentials or CLAUDE_CODE_OAUTH_TOKEN. */
const singleToken = tokenUsage(SINGLE_TOKEN_RECORD);

/** The usage state as every process shares it. */
export function readClaudeUsage(): Promise<ClaudeUsageState> {
  return singleToken.read();
}

/** The state as it stands now, with a hold that has run out ended. */
export function currentClaudeUsage(now: Date = new Date()): Promise<ClaudeUsageState> {
  return singleToken.current(now);
}

export function recordUsageReading(
  reading: UsageReading,
  from: ReadingSource,
  token: string,
  now: Date = new Date(),
  holdAt: number = config.claude.usageHoldAt,
): Promise<ClaudeUsageState> {
  return singleToken.recordReading(reading, from, token, now, holdAt);
}

export function resetClaudeUsage(token: string | null, now: Date = new Date()): Promise<ClaudeUsageState> {
  return singleToken.reset(token, now);
}

export function claimUsageState(
  token: string,
  savedToken: (() => Promise<string | null>) | undefined,
  now: Date = new Date(),
): Promise<boolean> {
  return singleToken.claim(token, savedToken, now);
}

export function checkClaudeUsage(token: string, options: UsageCheckOptions = {}): Promise<ProbeOutcome> {
  return singleToken.check(token, options);
}

/** Whether a Claude run on the single subscription token may start now: no while a hold is on. */
export async function usageAllowsStart(token: string, options: UsageGateOptions = {}): Promise<boolean> {
  return (await usageHoldUntil(token, options)) === null;
}

/** usageAllowsStart, as when the hold that keeps a run from starting ends; null when it may start. */
export function usageHoldUntil(token: string, options: UsageGateOptions = {}): Promise<Date | null> {
  return singleToken.holdUntil(token, options);
}

/** Throw a ClaudeUsageHoldError when this token is held. The guard in front of every Claude call on it. */
export function assertNoUsageHold(token: string, now: Date = new Date()): Promise<void> {
  return singleToken.assertNoHold(token, now);
}

export function holdForUsageLimit(
  limit: { resetAt: Date | null },
  token: string,
  options: UsageCheckOptions = {},
): Promise<{ until: Date; reason: string }> {
  return singleToken.holdForLimit(limit, token, options);
}

export function noteRunReading(info: RateLimitInfo, token: string, now: Date = new Date()): Promise<void> {
  return singleToken.noteRunReading(info, token, now);
}

/** One window as the admin panel shows it. */
export interface UsageWindowView {
  utilization: number | null;
  status: string | null;
  resets_at: string | null;
}

/** The usage the admin panel shows for the subscription token. Never any part of the token. */
export interface ClaudeUsageView {
  five_hour: UsageWindowView | null;
  seven_day: UsageWindowView | null;
  read_at: string | null;
  read_from: ReadingSource | null;
  checked_at: string | null;
  check_error: string | null;
  credential_rejected: boolean;
  /** Set only while the hold is on. */
  hold_until: string | null;
  hold_reason: string | null;
  /** The share of a window that starts a hold. */
  hold_at: number;
}

function windowView(window: UsageWindow | null | undefined): UsageWindowView | null {
  return window ? { utilization: window.utilization, status: window.status, resets_at: window.resetAt } : null;
}

export function usageView(
  state: ClaudeUsageState,
  now: Date = new Date(),
  holdAt: number = config.claude.usageHoldAt,
): ClaudeUsageView {
  const hold = activeHold(state, now);
  return {
    five_hour: windowView(state.fiveHour),
    seven_day: windowView(state.sevenDay),
    read_at: state.readAt ?? null,
    read_from: state.readFrom ?? null,
    checked_at: state.checkedAt ?? null,
    check_error: state.checkError ?? null,
    credential_rejected: state.credentialRejected ?? false,
    hold_until: hold?.toISOString() ?? null,
    hold_reason: hold ? (state.holdReason ?? null) : null,
    hold_at: holdAt,
  };
}
