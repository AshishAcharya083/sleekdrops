/**
 * The Settings page's Claude token pool: what each token card says about its
 * usage, hold and state, the site's rotation switch, the single token's
 * rollback row and the Add form's limit.
 *
 * Pure and dependency-free, like claude-usage.ts, so claude-pool.test.ts pins
 * every rule. The agent decides which token a run takes and whether the site
 * is on the pool; this only words what it reports.
 */
import type { ToneBadgeValue } from './components.tsx';
import type { ClaudePool, ClaudePoolRefusal, ClaudePoolToken, ClaudeUsage, ClaudeUsageWindow } from './api.ts';
import { usageTime, type UsageClock } from './claude-usage.ts';
import { formatShare } from './format.ts';

/** A window's share at or above this, below the hold share, reads as nearly full. */
const NEARLY_FULL = 0.8;

/** One window of a token card: its share, its bar and when it resets. */
export interface PoolMeter {
  label: string;
  /** "6%", or "-" while nothing is known. */
  shown: string;
  /** How much of the bar is filled, 0-100. */
  fill: number;
  tone: 'ok' | 'warn' | 'full';
  reset: string | null;
  ariaLabel: string;
}

function meter(label: string, window: ClaudeUsageWindow | null, holdAt: number, clock: UsageClock): PoolMeter {
  const turnedOver = window?.resets_at ? new Date(window.resets_at).getTime() <= clock.now.getTime() : false;
  if (!window || turnedOver) {
    return {
      label,
      shown: turnedOver ? '0%' : '-',
      fill: 0,
      tone: 'ok',
      reset: turnedOver ? 'Reset since the last reading' : null,
      ariaLabel: turnedOver ? `The ${label} has reset since the last reading` : `No reading of the ${label} yet`,
    };
  }
  const reported = window.utilization ?? (window.status === 'rejected' ? 1 : null);
  const share = reported === null ? null : Math.min(1, Math.max(0, reported));
  const shown = share === null ? null : formatShare(share);
  return {
    label,
    shown: shown ?? '-',
    fill: share === null ? 0 : Math.round(share * 100),
    tone: share !== null && share >= holdAt ? 'full' : share !== null && share >= NEARLY_FULL ? 'warn' : 'ok',
    reset: window.resets_at ? `Resets ${usageTime(window.resets_at, clock)}` : null,
    ariaLabel: shown === null ? `The ${label} has no share reported` : `${shown} of the ${label} used`,
  };
}

/** The 5-hour and 7-day meters of a token card. */
export function poolMeters(usage: ClaudeUsage, clock: UsageClock): [PoolMeter, PoolMeter] {
  return [
    meter('5-hour window', usage.five_hour, usage.hold_at, clock),
    meter('7-day window', usage.seven_day, usage.hold_at, clock),
  ];
}

/** Whether this token takes the site's Claude work now: the site is on the pool and its last run took it. */
function inUse(token: ClaudePoolToken, pool: ClaudePool): boolean {
  return pool.runs_on === 'pool' && token.last_used && token.enabled && !token.unavailable && !token.usage.hold_until;
}

/** The pill beside a token's name: Unavailable, Paused until a time, In use now, or none. */
export function poolTokenBadge(token: ClaudePoolToken, pool: ClaudePool, clock: UsageClock): ToneBadgeValue | null {
  if (token.unavailable) return { tone: 'red', glyph: '✕', label: 'Unavailable' };
  if (token.usage.hold_until) {
    return { tone: 'amber', glyph: '▲', label: `Paused until ${usageTime(token.usage.hold_until, clock)}` };
  }
  return inUse(token, pool) ? { tone: 'green', glyph: '●', label: 'In use now' } : null;
}

/** Whether a token's card is drawn as the one taking work now. */
export function poolTokenInUse(token: ClaudePoolToken, pool: ClaudePool): boolean {
  return inUse(token, pool);
}

const REFUSAL_TEXT: Record<ClaudePoolRefusal, string> = {
  secret_missing: 'Its Vault secret is missing',
  vault_name_refused: 'It names a Vault secret outside the pool',
  not_subscription_token: 'Its Vault secret is not a Claude subscription token',
};

/** The line under a token's meters, and how it reads: plain, a hold, or a fault to act on. */
export interface PoolTokenNote {
  text: string;
  tone: 'plain' | 'held' | 'err';
}

export function poolTokenNote(token: ClaudePoolToken, clock: UsageClock): PoolTokenNote {
  const { usage } = token;
  if (token.refusal) {
    return { tone: 'err', text: `${REFUSAL_TEXT[token.refusal]}, so no job uses it. Replace it with a new token.` };
  }
  if (usage.credential_rejected) {
    return { tone: 'err', text: 'Anthropic rejected this token, so no job uses it. Replace it with a new token.' };
  }
  if (!token.enabled) return { tone: 'plain', text: 'Switched off, so no job uses it.' };
  if (token.retry_at) return { tone: 'held', text: `Anthropic asked to retry at ${usageTime(token.retry_at, clock)}.` };
  if (usage.hold_until) return { tone: 'held', text: `Paused because ${usage.hold_reason ?? 'it is at its limit'}.` };
  if (usage.check_error) {
    return { tone: 'err', text: `Not checked: ${usage.check_error}. Claude stages carry on meanwhile.` };
  }
  if (!usage.read_at) return { tone: 'plain', text: 'Not read yet: read before the next Claude run, or check now.' };
  const from = usage.read_from === 'run' ? 'from a run' : 'by a check';
  return { tone: 'plain', text: `Read ${from} at ${usageTime(usage.read_at, clock)}.` };
}

/** "5 of 5 saved · all sites" beside the list's heading. */
export function poolSummary(pool: ClaudePool): string {
  return `${pool.tokens.length} of ${pool.limit} saved · all sites`;
}

/** Why Add is off, or null while there is room for another token. */
export function poolAddBlocker(pool: ClaudePool): string | null {
  return pool.tokens.length >= pool.limit
    ? `${pool.tokens.length} of ${pool.limit} saved. Remove one to add another.`
    : null;
}

/**
 * The line above the list while the site is on the pool and no token can
 * take its Claude work: when the first paused one carries on, or that none
 * can until one is switched on or replaced. Null while one can.
 */
export function poolHeldLine(pool: ClaudePool, clock: UsageClock): string | null {
  if (pool.runs_on !== 'pool') return null;
  const usable = pool.tokens.filter((token) => token.enabled && !token.unavailable);
  if (usable.some((token) => !token.usage.hold_until)) return null;
  const holds = usable.flatMap((token) => (token.usage.hold_until ? [new Date(token.usage.hold_until).getTime()] : []));
  if (holds.length === 0) return 'No token can take Claude work · switch one on or replace one';
  return `Every token is paused · Claude stages carry on at ${usageTime(new Date(Math.min(...holds)).toISOString(), clock)}`;
}

/** The site's "Rotate across the token pool" switch as drawn. */
export interface RotationSwitch {
  checked: boolean;
  /** A few words under the switch, or null. */
  note: string | null;
}

/**
 * Always the site's saved choice (on unless turned off), so an operator can
 * save a lasting rollback even while there is no pool to rotate across. While
 * the switch is on but the site runs on the single token, the note says why;
 * an unreadable pool says so in its own line instead.
 */
export function rotationSwitch(pool: ClaudePool, siteName: string): RotationSwitch {
  if (!pool.rotation) return { checked: false, note: null };
  if (!pool.readable) return { checked: true, note: null };
  if (pool.tokens.length === 0) return { checked: true, note: 'Runs use the single token until a token is added.' };
  return { checked: true, note: `Turn off to return ${siteName} to the single token.` };
}

/** Whether the single token is the rollback in use, or standing by while the site rotates. */
export type RollbackState = 'in_use' | 'standby';

export function rollbackState(pool: ClaudePool): RollbackState {
  return pool.runs_on === 'single_token' ? 'in_use' : 'standby';
}

/** The pill on the single token's row: "Rollback in use" while the site runs on it, a quiet "Standing by" otherwise. */
export function rollbackBadge(state: RollbackState): ToneBadgeValue {
  return state === 'in_use'
    ? { tone: 'amber', label: 'Rollback in use' }
    : { tone: 'neutral', label: 'Rollback standing by' };
}

/** The pill beside the pool-unavailable line. */
export const POOL_UNAVAILABLE_BADGE: ToneBadgeValue = { tone: 'red', glyph: '✕', label: 'Pool unavailable' };

/** The pool-unavailable line: why the pool cannot be used, and what runs instead. */
export function poolUnavailableLine(pool: ClaudePool): string {
  const reason = pool.unreadable_reason ?? 'The token pool could not be read';
  return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}, so Claude jobs run on the single token.`;
}
