import { test } from 'node:test';
import assert from 'node:assert/strict';
import { primaryAction } from './primary-action.ts';

test('a stopped run waits on a retry', () => {
  for (const status of ['failed', 'timed_out', 'cancelled']) {
    assert.equal(primaryAction(status, 'write'), 'retry', status);
  }
});

test('a run held for publishing waits on its approval', () => {
  assert.equal(primaryAction('waiting_approval', 'publish'), 'approve');
});

test('a live or queued run offers its cancel', () => {
  assert.equal(primaryAction('running', 'research'), 'cancel');
  assert.equal(primaryAction('queued', 'edit'), 'cancel');
});

test('a published article offers to publish again', () => {
  assert.equal(primaryAction('done', 'done'), 'republish');
});

test('a state with nothing to wait on has no primary action', () => {
  assert.equal(primaryAction('done', 'publish'), null, 'done only once the run reached the done stage');
  assert.equal(primaryAction('draft', 'research'), null);
  assert.equal(primaryAction('', ''), null);
});
