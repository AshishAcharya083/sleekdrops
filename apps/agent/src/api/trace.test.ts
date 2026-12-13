import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { captureConsole } from '../lib/captureConsole.js';
import { generateTraceId, resolveRequestTraceId, resolveTraceId, traceMiddleware } from './trace.js';

const generate = () => 'generated-trace-id';

test('adopts the trace id the panel sent', () => {
  assert.equal(resolveTraceId('0199b3e7c2f97c9aa4b1d2e3f4a5b6c7', generate), '0199b3e7c2f97c9aa4b1d2e3f4a5b6c7');
});

test('accepts a dashed uuid, which is what a hand-written client tends to send', () => {
  const uuid = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
  assert.equal(resolveTraceId(uuid, generate), uuid);
});

test('generates an id when the header is absent or blank', () => {
  assert.equal(resolveTraceId(undefined, generate), 'generated-trace-id');
  assert.equal(resolveTraceId('', generate), 'generated-trace-id');
  assert.equal(resolveTraceId('   ', generate), 'generated-trace-id');
});

test('trims surrounding whitespace rather than rejecting the id', () => {
  assert.equal(resolveTraceId('  abcd1234efgh  ', generate), 'abcd1234efgh');
});

test('rejects ids that could poison a log line or a response header', () => {
  for (const hostile of [
    'abc"}\n{"level":"error"',
    'trace id with spaces',
    'trace\r\nX-Injected: 1',
    '../../etc/passwd',
    'short',
    'x'.repeat(65),
  ]) {
    assert.equal(resolveTraceId(hostile, generate), 'generated-trace-id', hostile);
  }
});

test('generated ids are 32 hex characters and unique per call', () => {
  const first = generateTraceId();
  const second = generateTraceId();
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.notEqual(first, second);
  assert.equal(resolveTraceId(first), first, 'a generated id must itself be acceptable');
});

const SESSION = '0199B3E7C2F97C9AA4B1D2E3F4A5B6C7';

test('adopts the analytics session the panel sends as X-Devteam-Trace-Id, lower-cased', () => {
  assert.equal(resolveRequestTraceId({ devteam: SESSION }, generate), SESSION.toLowerCase());
});

test('still adopts X-Trace-Id from a panel built before the new header', () => {
  assert.equal(
    resolveRequestTraceId({ legacy: '3f2504e0-4f89-11d3-9a0c-0305e82c3301' }, generate),
    '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  );
});

test('prefers the analytics session when a panel sends both headers', () => {
  assert.equal(
    resolveRequestTraceId({ devteam: SESSION, legacy: 'abcd1234efgh' }, generate),
    SESSION.toLowerCase(),
  );
});

test('refuses an X-Devteam-Trace-Id that is not 32 hex characters', () => {
  for (const malformed of ['3f2504e0-4f89-11d3-9a0c-0305e82c3301', 'z'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), 'trace\r\nX: 1']) {
    assert.equal(resolveRequestTraceId({ devteam: malformed }, generate), 'generated-trace-id', malformed);
  }
  assert.equal(resolveRequestTraceId({ devteam: 'not-a-session', legacy: 'abcd1234efgh' }, generate), 'abcd1234efgh');
});

/** The request lines the middleware logs for each of `requests`, against routes answering `status`. */
async function requestLines(status: 200 | 503, paths: string[]): Promise<Array<Record<string, unknown>>> {
  const app = new Hono();
  app.use('/api/*', traceMiddleware());
  app.get('/api/health', (c) => c.json({ ok: status === 200 }, status));
  app.get('/api/platforms', (c) => c.json({ platforms: [] }, status));
  const captured = captureConsole(['log', 'warn', 'error']);
  try {
    for (const path of paths) await app.fetch(new Request(`http://localhost${path}`));
  } finally {
    captured.restore();
  }
  return captured.lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.message === 'request');
}

test('a successful health probe writes no log line, while any other request does', async () => {
  const lines = await requestLines(200, ['/api/health', '/api/health', '/api/platforms']);
  assert.deepEqual(
    lines.map(({ path, status }) => ({ path, status })),
    [{ path: '/api/platforms', status: 200 }],
  );
});

test('a failed health probe is logged once, with its status', async () => {
  const lines = await requestLines(503, ['/api/health']);
  assert.deepEqual(
    lines.map(({ path, status }) => ({ path, status })),
    [{ path: '/api/health', status: 503 }],
  );
});
