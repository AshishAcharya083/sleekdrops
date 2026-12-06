// The withJobSpan contract other modules build on: the span it records, the
// error it marks and rethrows, and that with telemetry off it is the plain call.
import './testOffline.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { withJobSpan } from './telemetry.js';
import { recordSpans, type SpanRecording } from './telemetryTesting.js';

test('with telemetry off a job runs once and returns or rethrows exactly what it does', async () => {
  let runs = 0;
  const result = await withJobSpan('test.job', { article_id: 'a-1' }, async (span) => {
    runs += 1;
    span.setAttributes({ outcome: 'done' });
    span.fail('ignored');
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(runs, 1);

  const failure = new Error('boom');
  await assert.rejects(
    withJobSpan('test.job', {}, async () => {
      throw failure;
    }),
    (err) => err === failure,
  );
});

describe('with spans recorded', () => {
  let recording: SpanRecording;
  before(() => {
    recording = recordSpans();
  });
  after(() => recording.stop());

  const lastSpan = () => recording.spans().at(-1);

  test('a job is a span of its name with its attributes, skipping empty ones', async () => {
    await withJobSpan('test.attributes', { article_id: 'a-1', platform_id: null, stage: undefined }, async (span) => {
      span.setAttributes({ outcome: 'posted', provider: undefined, queue_item_id: null, attempt: 2 });
    });

    const span = lastSpan();
    assert.equal(span?.name, 'test.attributes');
    assert.deepEqual(span?.attributes, { article_id: 'a-1', outcome: 'posted', attempt: 2 });
    assert.equal(span?.status, 'unset');
  });

  test('fail marks the span as an error, and the last message wins', async () => {
    await withJobSpan('test.fail', {}, async (span) => {
      span.fail('first');
      span.fail('second');
    });

    assert.equal(lastSpan()?.status, 'error');
    assert.equal(lastSpan()?.statusMessage, 'second');
  });

  test('a throwing job marks its span with the scrubbed message and rethrows the same error', async () => {
    const failure = new Error('rejected key sk-ant-api03-abcdefghijklmnop');
    await assert.rejects(
      withJobSpan('test.throw', {}, async () => {
        throw failure;
      }),
      (err) => err === failure,
    );

    assert.equal(lastSpan()?.status, 'error');
    assert.equal(lastSpan()?.statusMessage, 'rejected key [redacted Anthropic credential]');
  });

  test('a job started inside another span starts a trace of its own', async () => {
    await withJobSpan('test.outer', {}, () => withJobSpan('test.inner', {}, async () => {}));

    const [inner, outer] = recording.spans().slice(-2);
    assert.equal(inner.name, 'test.inner');
    assert.equal(inner.parentSpanId, undefined);
    assert.notEqual(inner.traceId, outer.traceId);
  });
});
