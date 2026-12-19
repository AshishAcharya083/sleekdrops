// The GET /api/sessions query rules, checked without a database: what the
// Sessions tab and the Overview may ask for, and the sentence a bad request
// gets back.
import './noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeIssue } from '../lib/inputIssue.js';
import { SESSION_STATUSES } from '../pipeline/types.js';

const {
  DEFAULT_SESSIONS_LIMIT,
  MAX_SESSIONS_LIMIT,
  SESSIONS_LIMIT_ERROR,
  SESSIONS_STATUS_ERROR,
  sessionsQuerySchema,
} = await import('./sessions.js');

const refusal = (query: Record<string, string>): string => {
  const parsed = sessionsQuerySchema.safeParse(query);
  assert.equal(parsed.success, false, JSON.stringify(query));
  return parsed.success ? '' : describeIssue('', parsed.error.issues[0]);
};

test('a request with no limit lists the newest 50 sessions', () => {
  assert.equal(DEFAULT_SESSIONS_LIMIT, 50);
  assert.deepEqual(sessionsQuerySchema.parse({}), { limit: 50 });
});

test('a limit above 200 is capped to 200, and one within it is kept', () => {
  assert.equal(MAX_SESSIONS_LIMIT, 200);
  assert.equal(sessionsQuerySchema.parse({ limit: '500' }).limit, 200);
  assert.equal(sessionsQuerySchema.parse({ limit: '200' }).limit, 200);
  assert.equal(sessionsQuerySchema.parse({ limit: '1' }).limit, 1);
});

test('a malformed limit is refused naming the parameter, never clamped', () => {
  for (const limit of ['abc', '0', '-3', '2.5', '']) {
    assert.equal(refusal({ limit }), `limit: ${SESSIONS_LIMIT_ERROR}`, limit);
  }
});

test('status accepts only the session statuses and combines with agent', () => {
  // The same literals pin apps/admin/src/stages.ts, whose status filter sends them.
  assert.deepEqual(SESSION_STATUSES, ['running', 'done', 'failed', 'timed_out']);
  for (const status of SESSION_STATUSES) {
    assert.deepEqual(sessionsQuerySchema.parse({ status, agent: 'writer' }), { status, agent: 'writer', limit: 50 });
  }
  assert.equal(refusal({ status: 'queued' }), `status: ${SESSIONS_STATUS_ERROR}`);
  assert.equal(SESSIONS_STATUS_ERROR, 'must be one of running, done, failed, timed_out');
});
