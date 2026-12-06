// The boot telemetry check against a real batch span processor, with the
// ingest, the agent's own API and the clock faked through its deps.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { SpanKind } from '@opentelemetry/api';
import { ExportResultCode, type ExportResult } from '@opentelemetry/core';
import {
  BatchSpanProcessor,
  TracerProvider,
  type ReadableSpan,
  type SpanExporter,
} from '@opentelemetry/sdk-trace';
import {
  checkTelemetryDelivery,
  TELEMETRY_CHECK_TIMEOUT_MS,
  WatchedSpanExporter,
  type TelemetryCheckDeps,
} from './telemetryCheck.js';
import { SESSION_ATTRIBUTE, SESSION_HEADER } from './telemetrySession.js';

const ADMIN_TOKEN = 'admin-token-value-5d21';
const SESSION_ID = 'aaaabbbbccccddddeeeeffff00001111';
const TARGET = { baseUrl: 'http://127.0.0.1:8787', adminToken: ADMIN_TOKEN };
const ACCEPTED: ExportResult = { code: ExportResultCode.SUCCESS };
const REFUSED: ExportResult = {
  code: ExportResultCode.FAILED,
  error: Object.assign(new Error('Unauthorized: response-body-value-77e0'), { code: 401 }),
};

interface FakeIngest extends SpanExporter {
  /** The spans of every export it was sent, in order. */
  batches: ReadableSpan[][];
}

/** An ingest that gives the export of each attempt the answer `answerFor` returns. */
function fakeIngest(answerFor: (attempt: number) => ExportResult): FakeIngest {
  const batches: ReadableSpan[][] = [];
  return {
    batches,
    export(spans, resultCallback) {
      batches.push(spans);
      resultCallback(answerFor(batches.length));
    },
    shutdown: async () => {},
  };
}

const providers: TracerProvider[] = [];
afterEach(async () => {
  await Promise.all(providers.splice(0).map((provider) => provider.shutdown()));
});

/**
 * A tracer pipeline with the ingest behind a watched exporter, and the agent's
 * own API as a fetch that ends one server span per request, tagged with the
 * request's session header unless `tagged` is false.
 */
function harness(ingest: FakeIngest, { tagged = true } = {}) {
  const exporter = new WatchedSpanExporter(ingest);
  const processor = new BatchSpanProcessor({ exporter, scheduledDelayMillis: 3_600_000 });
  const provider = new TracerProvider({ spanProcessors: [processor] });
  providers.push(provider);
  const tracer = provider.getTracer('test');
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  let clockMs = 0;
  const deps: Required<TelemetryCheckDeps> = {
    fetch: async (url, init) => {
      const headers = init?.headers as Record<string, string>;
      requests.push({ url: String(url), headers });
      tracer.startSpan('pg.query:SELECT', { kind: SpanKind.CLIENT }).end();
      tracer
        .startSpan('GET /api/platforms', {
          kind: SpanKind.SERVER,
          attributes: tagged ? { [SESSION_ATTRIBUTE]: headers[SESSION_HEADER] } : {},
        })
        .end();
      return new Response('{"platforms":[]}');
    },
    now: () => clockMs,
    sleep: async (ms) => {
      clockMs += ms;
    },
    newSessionId: () => SESSION_ID,
  };
  return { pipeline: { exporter, flush: () => processor.forceFlush() }, requests, deps };
}

test('passes once the ingest accepts the export holding the tagged request span', async () => {
  const ingest = fakeIngest(() => ACCEPTED);
  const { pipeline, requests, deps } = harness(ingest);

  const result = await checkTelemetryDelivery(TARGET, pipeline, deps);

  assert.deepEqual(result, { ok: true, sessionId: SESSION_ID, elapsedMs: 0 });
  assert.deepEqual(requests, [
    {
      url: 'http://127.0.0.1:8787/api/platforms',
      headers: { [SESSION_HEADER]: SESSION_ID, Authorization: `Bearer ${ADMIN_TOKEN}` },
    },
  ]);
  assert.equal(ingest.batches.length, 1);
});

test('sends the tagged request without a token when the admin API asks for none', async () => {
  const { pipeline, requests, deps } = harness(fakeIngest(() => ACCEPTED));

  await checkTelemetryDelivery({ ...TARGET, adminToken: '' }, pipeline, deps);

  assert.deepEqual(requests[0].headers, { [SESSION_HEADER]: SESSION_ID });
});

test('the default session id is 32 hex characters, so the span records it as session_id', async () => {
  const { pipeline, requests, deps } = harness(fakeIngest(() => ACCEPTED));
  const { newSessionId: _generated, ...withRealIds } = deps;

  const result = await checkTelemetryDelivery(TARGET, pipeline, withRealIds);

  assert.equal(result.ok, true);
  assert.match(requests[0].headers[SESSION_HEADER], /^[0-9a-f]{32}$/);
  assert.equal(result.sessionId, requests[0].headers[SESSION_HEADER]);
});

test('sends a refused export again until the ingest accepts it', async () => {
  const ingest = fakeIngest((attempt) => (attempt < 3 ? REFUSED : ACCEPTED));
  const { pipeline, deps } = harness(ingest);

  const result = await checkTelemetryDelivery(TARGET, pipeline, deps);

  assert.equal(result.ok, true);
  assert.equal(ingest.batches.length, 3);
  const tagged = ingest.batches.map((spans) => spans.some((span) => span.attributes[SESSION_ATTRIBUTE] === SESSION_ID));
  assert.deepEqual(tagged, [true, true, true], 'every attempt carries the tagged span');
});

test('fails with the ingest status, and no response body, when every export is refused within the bound', async () => {
  const ingest = fakeIngest(() => REFUSED);
  const { pipeline, deps } = harness(ingest);

  const result = await checkTelemetryDelivery(TARGET, pipeline, deps);

  assert.deepEqual(result, {
    ok: false,
    sessionId: SESSION_ID,
    reason: `Hera Analytics did not accept the trace export within ${TELEMETRY_CHECK_TIMEOUT_MS}ms`,
    statusCode: 401,
  });
  assert.ok(ingest.batches.length > 2, 'the refused export was sent again');
  assert.equal(deps.now(), TELEMETRY_CHECK_TIMEOUT_MS, 'gave up exactly at the bound');
});

test('an accepted export without the tagged request span does not pass the check', async () => {
  const ingest = fakeIngest(() => ACCEPTED);
  const { pipeline, deps } = harness(ingest, { tagged: false });

  const result = await checkTelemetryDelivery(TARGET, pipeline, deps);

  assert.deepEqual(result, {
    ok: false,
    sessionId: SESSION_ID,
    reason: `no trace export carried the tagged request's span within ${TELEMETRY_CHECK_TIMEOUT_MS}ms`,
  });
  assert.equal(ingest.batches.length, 1, 'the untagged spans were exported');
});

test('fails at once when the agent cannot reach its own admin API', async () => {
  const ingest = fakeIngest(() => ACCEPTED);
  const { pipeline, deps } = harness(ingest);
  const refused = new TypeError('fetch failed');

  const result = await checkTelemetryDelivery(TARGET, pipeline, {
    ...deps,
    fetch: async () => {
      throw refused;
    },
  });

  assert.deepEqual(result, {
    ok: false,
    sessionId: SESSION_ID,
    reason: "the agent's own GET /api/platforms failed (TypeError)",
  });
  assert.equal(deps.now(), 0);
  assert.deepEqual(ingest.batches, []);
});
