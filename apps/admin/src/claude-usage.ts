/**
 * The Settings page's line for the Claude subscription token's usage: how
 * much of each window is used, when each resets, and until when Claude stages
 * are paused.
 *
 * Pure and dependency-free, like settings-engines.ts, so claude-usage.test.ts
 * pins every sentence. The agent is the authority on the reading and the hold;
 * this only words them.
 */
import type { ClaudeUsage, ClaudeUsageWindow } from './api';

/** The time the line is read at, and the zone it is written in (the browser's, unless a test names one). */
export interface UsageClock {
  now: Date;
  timeZone?: string;
}

const DAY_MS = 86_400_000;

function dayOf(at: Date, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(at);
}

/** "14:30" today, "Mon 09:00" within the week, "21 Dec 09:00" beyond it. */
export function usageTime(iso: string, clock: UsageClock): string {
  const at = new Date(iso);
  const { timeZone } = clock;
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(at);
  if (dayOf(at, timeZone) === dayOf(clock.now, timeZone)) return time;
  if (Math.abs(at.getTime() - clock.now.getTime()) < 6 * DAY_MS) {
    return `${new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone }).format(at)} ${time}`;
  }
  return `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone }).format(at)} ${time}`;
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

function windowPart(label: string, window: ClaudeUsageWindow | null, clock: UsageClock): string | null {
  if (!window) return null;
  if (window.resets_at && new Date(window.resets_at).getTime() <= clock.now.getTime()) {
    return `${label} window reset since the last reading`;
  }
  const used =
    window.utilization !== null
      ? `${percent(window.utilization)} of ${label} window`
      : window.status === 'rejected'
        ? `${label} window at its limit`
        : `${label} window`;
  return window.resets_at ? `${used}, resets ${usageTime(window.resets_at, clock)}` : used;
}

/** "Claude subscription: 62% of 5-hour window, resets 14:30 · 40% of 7-day window, resets Mon 09:00 · paused until 14:30" */
export function claudeUsageLine(usage: ClaudeUsage, clock: UsageClock): string {
  const parts = [windowPart('5-hour', usage.five_hour, clock), windowPart('7-day', usage.seven_day, clock)].filter(
    (part): part is string => part !== null,
  );
  if (parts.length === 0) parts.push(usage.read_at ? 'no window reported' : 'not read yet');
  if (usage.hold_until) parts.push(`paused until ${usageTime(usage.hold_until, clock)}`);
  return `Claude subscription: ${parts.join(' · ')}`;
}

/** What the line needs said under it, if anything: a hold's reason, a failed check, or when it was read. */
export function claudeUsageNote(usage: ClaudeUsage, clock: UsageClock): string | null {
  if (usage.hold_until) {
    return (
      `Paused because ${usage.hold_reason ?? 'the subscription is at its limit'}. Claude stages wait in ` +
      'the queue as they are and carry on by themselves after the reset; stages on other engines keep running.'
    );
  }
  if (usage.credential_rejected) {
    return 'The last check was refused: Anthropic did not accept the subscription token. Replace it below.';
  }
  if (usage.check_error) {
    return `The last check brought no reading (${usage.check_error}). Claude stages carry on meanwhile.`;
  }
  const pause = `Claude stages pause at ${percent(usage.hold_at)} of either window, until it resets.`;
  if (!usage.read_at) return `Read before the next Claude run, or check now. ${pause}`;
  const from = usage.read_from === 'run' ? 'from a run' : 'by a check';
  return `Read ${from} at ${usageTime(usage.read_at, clock)}. ${pause}`;
}

/** What a usage check found, as the `status` of its Claude Usage Checked event. */
export type ClaudeUsageOutcome = 'credential_rejected' | 'not_read' | 'held' | 'clear';

export function claudeUsageOutcome(usage: ClaudeUsage): ClaudeUsageOutcome {
  if (usage.credential_rejected) return 'credential_rejected';
  if (usage.check_error) return 'not_read';
  return usage.hold_until ? 'held' : 'clear';
}
