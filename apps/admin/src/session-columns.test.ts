import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTestRun,
  SESSION_COLUMN_LABELS,
  SESSION_COLUMN_SETS,
  sessionArticleText,
  sessionSummaryText,
  type SessionCellSource,
} from './session-columns.ts';
import {
  elapsedBand,
  SESSION_STATUS_LABELS,
  SESSION_STATUSES,
  sessionBudgetSeconds,
  type StageBudgets,
} from './stages.ts';

const session = (fields: Partial<SessionCellSource> = {}): SessionCellSource => ({
  agent: 'researcher',
  status: 'done',
  started_at: '2026-12-18T00:00:00Z',
  scout_run_id: null,
  summary: null,
  error: null,
  ...fields,
});

test('the Sessions tab keeps its nine columns in order, and Overview drops only tokens', () => {
  assert.deepEqual(
    SESSION_COLUMN_SETS.sessions.map((column) => SESSION_COLUMN_LABELS[column]),
    ['Agent', 'Article', 'Status', 'Summary / error', 'Model', 'Tokens in/out', 'Cost', 'Elapsed', 'Started'],
  );
  assert.deepEqual(
    SESSION_COLUMN_SETS.overview,
    SESSION_COLUMN_SETS.sessions.filter((column) => column !== 'tokens'),
  );
});

test('the article cell names the article, a topic search, or nothing', () => {
  assert.equal(sessionArticleText(session({ article_title: 'Arsenal v Chelsea preview' })), 'Arsenal v Chelsea preview');
  assert.equal(sessionArticleText(session({ scout_run_id: 'run-1' })), 'topic search');
  assert.equal(sessionArticleText(session()), '—');
});

test('the summary cell shows the error, then the summary, or an ellipsis when it has neither', () => {
  assert.equal(
    sessionSummaryText(session({ error: 'Evidence is too thin.', summary: 'research failed; searches: 21 by SearXNG' })),
    'Evidence is too thin.\nresearch failed; searches: 21 by SearXNG',
  );
  assert.equal(sessionSummaryText(session({ error: 'process restarted mid-run' })), 'process restarted mid-run');
  assert.equal(sessionSummaryText(session({ summary: 'wrote it' })), 'wrote it');
  assert.equal(sessionSummaryText(session()), '…');
});

test('only a session of kind test is a test run', () => {
  assert.equal(isTestRun({ kind: 'test' }), true);
  assert.equal(isTestRun({ kind: 'pipeline' }), false);
  assert.equal(isTestRun({}), false);
});

test('one session gets the same budget verdict on the Sessions tab and on Overview', () => {
  // Both read the agent's one budgets() answer: GET /api/sessions sends it as
  // `budgets`, and Overview passes the board's `budgets ?? null`.
  const agentBudgets: StageBudgets = { default_seconds: 3600, per_stage: { research: 1200, write: 1200 } };
  const sessionsReplyBudgets: StageBudgets | null = structuredClone(agentBudgets);
  const boardBudgets: StageBudgets | undefined = structuredClone(agentBudgets);
  const run = session({ agent: 'researcher', status: 'running' });
  const elapsed = 25 * 60;

  const onSessions = sessionBudgetSeconds(run, sessionsReplyBudgets);
  const onOverview = sessionBudgetSeconds(run, boardBudgets ?? null);
  assert.equal(onSessions, 1200);
  assert.equal(onOverview, onSessions);
  assert.equal(elapsedBand(elapsed, onSessions ?? 0, run.status), 'over');
  assert.equal(elapsedBand(elapsed, onOverview ?? 0, run.status), 'over');
  // The verdict the tab gave before it passed the budgets: within the hour.
  assert.equal(elapsedBand(elapsed, sessionBudgetSeconds(run, null) ?? 0, run.status), 'normal');
});

test('the status filter offers the agent session statuses, each with its label', () => {
  // The same literals pin apps/agent/src/pipeline/types.ts, which refuses any other status.
  assert.deepEqual(SESSION_STATUSES, ['running', 'done', 'failed', 'timed_out']);
  assert.deepEqual(
    SESSION_STATUSES.map((status) => SESSION_STATUS_LABELS[status]),
    ['Running', 'Done', 'Failed', 'Timed out'],
  );
});
