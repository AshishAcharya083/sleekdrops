import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from './source-test.ts';
import {
  poolAddBlocker,
  poolHeldLine,
  poolMeters,
  poolSummary,
  poolTokenBadge,
  poolTokenInUse,
  poolTokenNote,
  poolUnavailableLine,
  rollbackBadge,
  rollbackState,
  rotationSwitch,
} from './claude-pool.ts';
import type { ClaudePool, ClaudePoolToken, ClaudeUsage } from './api.ts';

const clock = { now: new Date('2026-12-28T12:00:00Z'), timeZone: 'UTC' };

function usage(overrides: Partial<ClaudeUsage> = {}): ClaudeUsage {
  return {
    five_hour: { utilization: 0.06, status: 'allowed', resets_at: '2026-12-28T15:10:00Z' },
    seven_day: { utilization: 0.12, status: 'allowed', resets_at: '2027-01-01T10:00:00Z' },
    read_at: '2026-12-28T11:49:00Z',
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

function token(overrides: Partial<ClaudePoolToken> = {}): ClaudePoolToken {
  return {
    id: 'claude-01',
    name: 'Claude 01',
    enabled: true,
    vault_name: 'sleekdrops_claude_pool_01',
    refusal: null,
    last_used: false,
    unavailable: false,
    retry_at: null,
    usage: usage(),
    ...overrides,
  };
}

function pool(overrides: Partial<ClaudePool> = {}): ClaudePool {
  return {
    readable: true,
    unreadable_reason: null,
    limit: 5,
    tokens: [token(), token({ id: 'claude-02', name: 'Claude 02' })],
    rotation: true,
    runs_on: 'pool',
    ...overrides,
  };
}

test('each window shows its share, a bar toned by how full it is, and when it resets', () => {
  const [fiveHour, sevenDay] = poolMeters(usage(), clock);
  assert.deepEqual(fiveHour, {
    label: '5-hour window',
    shown: '6%',
    fill: 6,
    tone: 'ok',
    reset: 'Resets 15:10',
    ariaLabel: '6% of the 5-hour window used',
  });
  assert.equal(sevenDay.reset, 'Resets Fri 10:00');

  const [nearly, full] = poolMeters(
    usage({
      five_hour: { utilization: 0.85, status: 'allowed_warning', resets_at: '2026-12-28T15:10:00Z' },
      seven_day: { utilization: 0.96, status: 'allowed_warning', resets_at: '2027-01-01T10:00:00Z' },
    }),
    clock,
  );
  assert.equal(nearly.tone, 'warn');
  assert.deepEqual([full.tone, full.fill], ['full', 96]);
});

test('a window never read, one at its limit with no share and one reset since are each said plainly', () => {
  const [sliver] = poolMeters(
    usage({ five_hour: { utilization: 0.003, status: 'allowed', resets_at: '2026-12-28T15:10:00Z' } }),
    clock,
  );
  assert.deepEqual([sliver.shown, sliver.ariaLabel], ['<1%', '<1% of the 5-hour window used']);

  const [unread, limited] = poolMeters(
    usage({ five_hour: null, seven_day: { utilization: null, status: 'rejected', resets_at: '2027-01-01T10:00:00Z' } }),
    clock,
  );
  assert.deepEqual([unread.shown, unread.fill, unread.reset], ['-', 0, null]);
  assert.deepEqual([limited.shown, limited.tone], ['100%', 'full']);

  const [turned] = poolMeters(
    usage({ five_hour: { utilization: 0.97, status: 'allowed_warning', resets_at: '2026-12-28T11:00:00Z' } }),
    clock,
  );
  assert.deepEqual([turned.shown, turned.fill, turned.reset], ['0%', 0, 'Reset since the last reading']);
});

test('the token the last run took is in use only while the site is on the pool and it can take work', () => {
  const last = token({ last_used: true });
  assert.deepEqual(poolTokenBadge(last, pool(), clock), { tone: 'green', glyph: '●', label: 'In use now' });
  assert.equal(poolTokenInUse(last, pool()), true);
  assert.equal(poolTokenBadge(last, pool({ runs_on: 'single_token' }), clock), null, 'not while the site is on the single token');
  assert.equal(poolTokenBadge(token(), pool(), clock), null);
  assert.equal(poolTokenInUse(token({ last_used: true, enabled: false }), pool()), false);
});

test('a paused or unavailable token says so before anything else', () => {
  const paused = token({
    last_used: true,
    usage: usage({ hold_until: '2026-12-28T15:10:00Z', hold_reason: 'the 5-hour window is 96% used' }),
  });
  assert.deepEqual(poolTokenBadge(paused, pool(), clock), { tone: 'amber', glyph: '▲', label: 'Paused until 15:10' });
  assert.deepEqual(poolTokenNote(paused, clock), { tone: 'held', text: 'Paused because the 5-hour window is 96% used.' });

  const rejected = token({ last_used: true, unavailable: true, usage: usage({ credential_rejected: true }) });
  assert.deepEqual(poolTokenBadge(rejected, pool(), clock), { tone: 'red', glyph: '✕', label: 'Unavailable' });
  assert.deepEqual(poolTokenNote(rejected, clock), {
    tone: 'err',
    text: 'Anthropic rejected this token, so no job uses it. Replace it with a new token.',
  });
  assert.deepEqual(poolTokenNote(token({ unavailable: true, refusal: 'secret_missing' }), clock), {
    tone: 'err',
    text: 'Its Vault secret is missing, so no job uses it. Replace it with a new token.',
  });
});

test('a token Anthropic asked to retry later gives the time it may be tried again', () => {
  const retrying = token({
    retry_at: '2026-12-28T12:30:00Z',
    usage: usage({ hold_until: '2026-12-28T12:30:00Z', hold_reason: 'Anthropic asked to retry later' }),
  });
  assert.deepEqual(poolTokenNote(retrying, clock), { tone: 'held', text: 'Anthropic asked to retry at 12:30.' });
});

test('the note under a usable token says where its reading came from, or why there is none', () => {
  assert.deepEqual(poolTokenNote(token(), clock), { tone: 'plain', text: 'Read from a run at 11:49.' });
  assert.equal(poolTokenNote(token({ usage: usage({ read_from: 'probe' }) }), clock).text, 'Read by a check at 11:49.');
  assert.deepEqual(poolTokenNote(token({ usage: usage({ check_error: 'the usage check could not reach Anthropic (TimeoutError)' }) }), clock), {
    tone: 'err',
    text: 'Not checked: the usage check could not reach Anthropic (TimeoutError). Claude stages carry on meanwhile.',
  });
  assert.equal(
    poolTokenNote(token({ usage: usage({ read_at: null, five_hour: null, seven_day: null }) }), clock).text,
    'Not read yet: read before the next Claude run, or check now.',
  );
  assert.equal(poolTokenNote(token({ enabled: false }), clock).text, 'Switched off, so no job uses it.');
});

test('the list counts its tokens against the limit, and Add stops at the limit', () => {
  assert.equal(poolSummary(pool()), '2 of 5 saved · all sites');
  assert.equal(poolAddBlocker(pool()), null);
  const full = pool({ tokens: [1, 2, 3, 4, 5].map((n) => token({ id: `claude-0${n}` })) });
  assert.equal(poolAddBlocker(full), '5 of 5 saved. Remove one to add another.');
});

test('with every usable token paused, the list says when Claude stages carry on', () => {
  const held = (until: string) => token({ usage: usage({ hold_until: until, hold_reason: 'the 7-day window is 97% used' }) });
  const allPaused = pool({ tokens: [held('2026-12-28T21:10:00Z'), held('2027-01-02T08:00:00Z'), token({ enabled: false })] });
  assert.equal(poolHeldLine(allPaused, clock), 'Every token is paused · Claude stages carry on at 21:10');
  assert.equal(poolHeldLine(pool(), clock), null);
  assert.equal(poolHeldLine({ ...allPaused, runs_on: 'single_token' }, clock), null, 'not while the site is on the single token');
  assert.equal(
    poolHeldLine(pool({ tokens: [token({ enabled: false }), token({ unavailable: true })] }), clock),
    'No token can take Claude work · switch one on or replace one',
  );
});

test('the rotation switch always shows the saved choice, on unless turned off, and can be flipped', () => {
  assert.deepEqual(rotationSwitch(pool(), 'SleekDrops'), {
    checked: true,
    note: 'Turn off to return SleekDrops to the single token.',
  });
  assert.deepEqual(rotationSwitch(pool({ rotation: false, runs_on: 'single_token' }), 'SleekDrops'), {
    checked: false,
    note: null,
  });
});

test('with no pool to rotate across, the switch still shows the saved choice', () => {
  assert.deepEqual(rotationSwitch(pool({ tokens: [], runs_on: 'single_token' }), 'SleekDrops'), {
    checked: true,
    note: 'Runs use the single token until a token is added.',
  });
  assert.deepEqual(rotationSwitch(pool({ readable: false, runs_on: 'single_token' }), 'SleekDrops'), {
    checked: true,
    note: null,
  });
  assert.deepEqual(rotationSwitch(pool({ readable: false, rotation: false, runs_on: 'single_token' }), 'SleekDrops'), {
    checked: false,
    note: null,
  });
});

test('the single token is labelled the rollback in use only while the site does not run on the pool', () => {
  assert.equal(rollbackState(pool()), 'standby');
  assert.equal(rollbackState(pool({ rotation: false, runs_on: 'single_token' })), 'in_use');
  assert.equal(rollbackState(pool({ readable: false, runs_on: 'single_token' })), 'in_use');
  assert.equal(rollbackState(pool({ tokens: [], runs_on: 'single_token' })), 'in_use');
  assert.deepEqual(rollbackBadge('in_use'), { tone: 'amber', label: 'Rollback in use' });
  assert.deepEqual(rollbackBadge('standby'), { tone: 'neutral', label: 'Rollback standing by' });
});

test('an unreadable pool says why and that Claude jobs run on the single token', () => {
  assert.equal(
    poolUnavailableLine(pool({ readable: false, unreadable_reason: 'Vault could not be read (database error 42501)' })),
    'Vault could not be read (database error 42501), so Claude jobs run on the single token.',
  );
});

// The panel has no component harness, so - as in claude-usage.test.ts - the
// wiring is guarded through the pages' source.
const settingsPage = readSource('./pages/Settings.tsx');
const poolPage = readSource('./pages/ClaudeTokenPool.tsx');

test('the pool section sits in the Claude engine panel, ahead of its fields, with the single token as its rollback row', () => {
  const panel = settingsPage.slice(settingsPage.indexOf('title="Claude engine"'));
  const pool = panel.indexOf('<ClaudeTokenPool');
  assert.ok(pool !== -1, 'the Claude engine panel renders the pool');
  assert.ok(pool < panel.indexOf('<div className="fields">'), 'before the sign-in fields');
  assert.match(panel.slice(pool), /rollbackRow=\{\(rollback\) => \([\s\S]*?<ClaudeUsageRow[\s\S]*?rollback=\{rollback\}/);
});

test('the single token keeps its usage line and Check usage now whether its rollback is in use or standing by', () => {
  const start = settingsPage.indexOf('function ClaudeUsageRow(');
  const row = settingsPage.slice(start, settingsPage.indexOf('\n}\n', start));
  assert.equal(row.match(/\n {2}return \(/g)?.length, 1, 'one row for both states');
  assert.doesNotMatch(row, /rollback === /);
  assert.match(row, /\{rollback && <ToneBadge value=\{rollbackBadge\(rollback\)\} \/>\}/);
});

test('the rotation switch is never disabled, so a rollback can be saved while there is no pool', () => {
  const rotationSwitchMarkup = poolPage.slice(poolPage.indexOf('<Switch'), poolPage.indexOf('</Switch>'));
  assert.match(rotationSwitchMarkup, /onChange=\{switchRotation\}/);
  assert.doesNotMatch(rotationSwitchMarkup, /disabled=/);
});

test('Remove asks first; switching, checking and the rotation switch run at once', () => {
  assert.match(poolPage, /<ConfirmDialog\s+title=\{`Remove \$\{token\.name\}\?`\}/);
  assert.match(poolPage, /claudePoolTokenPath\(token\.id\), \{ method: 'DELETE' \}/);
  assert.equal(poolPage.match(/method: 'DELETE'/g)?.length, 1, 'only the dialog deletes');
  assert.doesNotMatch(poolPage, /window\.confirm/);
});

test('no token value reaches analytics: events carry the action, a status and the surface only', () => {
  for (const call of poolPage.match(/track\([^)]*\)/g) ?? []) assert.doesNotMatch(call, /value|token\b|name/);
  for (const props of poolPage.match(/props: \{[^}]*\}/g) ?? []) assert.doesNotMatch(props, /value|name|id:/);
});
