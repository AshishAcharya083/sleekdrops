import { test } from 'node:test';
import assert from 'node:assert/strict';

import { requestLogLine } from './api-log.ts';

const REQUEST = { method: 'POST', route: '/api/topics/approve', durationMs: 42 };

test('an answered request logs one info line with its outcome', () => {
  assert.deepEqual(requestLogLine(REQUEST, { status: 200 }), {
    level: 'info',
    message: 'api request ok',
    attributes: {
      operation: 'api_request',
      outcome: 'ok',
      method: 'POST',
      route: '/api/topics/approve',
      duration_ms: 42,
      status: 200,
    },
  });
});

test('a refused request logs a warning with its status', () => {
  const line = requestLogLine(REQUEST, { status: 409 });
  assert.equal(line.level, 'warn');
  assert.equal(line.message, 'api request refused');
  assert.equal(line.attributes.outcome, 'refused');
  assert.equal(line.attributes.status, 409);
});

test('a failed request logs an error with its status', () => {
  const line = requestLogLine(REQUEST, { status: 503 });
  assert.equal(line.level, 'error');
  assert.equal(line.attributes.outcome, 'failed');
  assert.equal(line.attributes.status, 503);
});

test('an unreachable agent logs a failed request with no status', () => {
  const line = requestLogLine(REQUEST, { unreachable: new TypeError('Failed to fetch') });
  assert.equal(line.level, 'error');
  assert.equal(line.message, 'api request failed');
  assert.equal(line.attributes.outcome, 'failed');
  assert.equal('status' in line.attributes, false);
  assert.equal(line.attributes.duration_ms, 42);
});

test('an abandoned request logs a timeout', () => {
  const aborted = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
  const line = requestLogLine(REQUEST, { unreachable: aborted });
  assert.equal(line.level, 'error');
  assert.equal(line.attributes.outcome, 'timeout');
});

test('the boundary statuses land on the right side', () => {
  assert.equal(requestLogLine(REQUEST, { status: 204 }).attributes.outcome, 'ok');
  assert.equal(requestLogLine(REQUEST, { status: 399 }).attributes.outcome, 'ok');
  assert.equal(requestLogLine(REQUEST, { status: 400 }).attributes.outcome, 'refused');
  assert.equal(requestLogLine(REQUEST, { status: 499 }).attributes.outcome, 'refused');
  assert.equal(requestLogLine(REQUEST, { status: 500 }).attributes.outcome, 'failed');
});
