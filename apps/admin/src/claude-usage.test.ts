/**
 * The Claude subscription's usage as the Settings page words it, and how the
 * page wires the line and "Check usage now" in. The wording rules live in
 * claude-usage.ts and are run here; the panel has no component harness, so -
 * as in settings-engines.test.ts - the rest guards Settings.tsx's source.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSource as read } from './source-test.ts';
import { claudeUsageLine, claudeUsageNote, claudeUsageOutcome, usageTime } from './claude-usage.ts';
import type { ClaudeUsage } from './api.ts';

const settings = read('./pages/Settings.tsx');
const clock = { now: new Date('2026-12-12T12:00:00Z'), timeZone: 'UTC' };

function usage(overrides: Partial<ClaudeUsage> = {}): ClaudeUsage {
  return {
    five_hour: { utilization: 0.62, status: 'allowed', resets_at: '2026-12-12T14:30:00Z' },
    seven_day: { utilization: 0.4, status: 'allowed', resets_at: '2026-12-14T09:00:00Z' },
    read_at: '2026-12-12T11:58:00Z',
    read_from: 'run',
    checked_at: null,
    check_error: null,
    credential_rejected: false,
    hold_until: null,
    hold_reason: null,
    hold_at: 0.95,
    ...overrides,
  };
}

test('a reset is a time today, a weekday this week, and a date beyond it', () => {
  assert.equal(usageTime('2026-12-12T14:30:00Z', clock), '14:30');
  assert.equal(usageTime('2026-12-14T09:00:00Z', clock), 'Mon 09:00');
  assert.equal(usageTime('2026-12-21T09:00:00Z', clock), '21 Dec 09:00');
});

test('the line gives each window used and its reset, then the hold', () => {
  assert.equal(
    claudeUsageLine(usage(), clock),
    'Claude subscription: 62% of 5-hour window, resets 14:30 · 40% of 7-day window, resets Mon 09:00',
  );
  assert.equal(
    claudeUsageLine(
      usage({
        five_hour: { utilization: 0.97, status: 'allowed_warning', resets_at: '2026-12-12T14:30:00Z' },
        seven_day: null,
        hold_until: '2026-12-12T14:30:00Z',
        hold_reason: 'the 5-hour window is 97% used',
      }),
      clock,
    ),
    'Claude subscription: 97% of 5-hour window, resets 14:30 · paused until 14:30',
  );
});

test('a window at its limit with no figure, one that has reset, and no reading at all are each said plainly', () => {
  assert.equal(
    claudeUsageLine(
      usage({ five_hour: { utilization: null, status: 'rejected', resets_at: '2026-12-12T14:30:00Z' }, seven_day: null }),
      clock,
    ),
    'Claude subscription: 5-hour window at its limit, resets 14:30',
  );
  assert.equal(
    claudeUsageLine(usage({ five_hour: { utilization: 1, status: 'rejected', resets_at: '2026-12-12T11:00:00Z' } }), clock),
    'Claude subscription: 5-hour window reset since the last reading · 40% of 7-day window, resets Mon 09:00',
  );
  assert.equal(
    claudeUsageLine(usage({ five_hour: null, seven_day: null, read_at: null, read_from: null }), clock),
    'Claude subscription: not read yet',
  );
});

test('the note says why work is paused, that a failed check does not stop it, and when the reading was taken', () => {
  assert.equal(
    claudeUsageNote(usage({ hold_until: '2026-12-12T14:30:00Z', hold_reason: 'the 5-hour window is at its limit' }), clock),
    'Paused because the 5-hour window is at its limit. Claude stages wait in the queue as they are and carry on ' +
      'by themselves after the reset; stages on other engines keep running.',
  );
  assert.equal(
    claudeUsageNote(usage({ check_error: 'Anthropic answered 500 with no usage headers' }), clock),
    'The last check brought no reading (Anthropic answered 500 with no usage headers). Claude stages carry on meanwhile.',
  );
  assert.match(claudeUsageNote(usage({ credential_rejected: true, check_error: 'refused' }), clock) ?? '', /Replace it below/);
  assert.equal(
    claudeUsageNote(usage(), clock),
    'Read from a run at 11:58. Claude stages pause at 95% of either window, until it resets.',
  );
});

/** The source of one top-level function in Settings.tsx. */
function functionBody(name: string): string {
  const start = settings.indexOf(`function ${name}(`);
  assert.ok(start !== -1, `Settings.tsx no longer has ${name}`);
  return settings.slice(start, settings.indexOf('\n}\n', start));
}

test('the Claude section shows the usage line when the site is on the token, with Check usage now', () => {
  assert.match(settings, /\{settings\.claude_usage && \(\s*<ClaudeUsageRow/);
  const row = functionBody('ClaudeUsageRow');
  assert.match(row, /claudeUsageLine\(usage, clock\)/);
  assert.match(row, /claudeUsageNote\(usage, clock\)/);
  assert.match(row, /api<\{ claude_usage: ClaudeUsage \}>\(CLAUDE_USAGE_CHECK_PATH, \{ method: 'POST' \}\)/);
  assert.match(row, /Check usage now/);
  assert.match(row, /captureError\(e, \{ action: ACTIONS\.claudeUsageCheck, surface: SURFACES\.settings \}\)/);
});

test('a check updates only the usage, so edits not yet saved are kept', () => {
  assert.match(settings, /setSettings\(\(current\) => \(current \? \{ \.\.\.current, claude_usage \} : current\)\)/);
});

test('a usage check reports what it found: a refused token, no reading, a hold or a clear allowance', () => {
  assert.equal(claudeUsageOutcome(usage({ credential_rejected: true, check_error: 'HTTP 401' })), 'credential_rejected');
  assert.equal(claudeUsageOutcome(usage({ check_error: 'timed out' })), 'not_read');
  assert.equal(claudeUsageOutcome(usage({ hold_until: '2026-12-12T14:30:00Z' })), 'held');
  assert.equal(claudeUsageOutcome(usage()), 'clear');
});
