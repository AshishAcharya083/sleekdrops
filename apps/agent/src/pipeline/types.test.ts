import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROVAL_DECISIONS,
  APPROVAL_FIELDS,
  isApprovalDecision,
  isApprovalField,
  isScoutRunStatus,
  SCOUT_RUN_STATUSES,
} from './types.js';

test('each guard accepts the values of its own set and nothing else', () => {
  const sets: [readonly string[], (value: unknown) => boolean][] = [
    [SCOUT_RUN_STATUSES, isScoutRunStatus],
    [APPROVAL_DECISIONS, isApprovalDecision],
    [APPROVAL_FIELDS, isApprovalField],
  ];
  for (const [values, accepts] of sets) {
    for (const value of values) assert.equal(accepts(value), true, value);
    for (const value of ['timed_out', 'Approved', '', null, undefined]) assert.equal(accepts(value), false, String(value));
  }
});
