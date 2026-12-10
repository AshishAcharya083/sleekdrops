// The withJobSpan contract other modules build on: the span it records, the
// error it marks and rethrows, and that with telemetry off it is the plain call.
import './testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { serviceVersionOf, withJobSpan } from './telemetry.js';
import { recordSpans } from './telemetryTesting.js';

const recording = recordSpans();
after(() => recording.stop());

const lastSpan = () => recording.spans().at(-1);

test('a job is a span of its name with its attributes, skipping empty ones', async () => {
  await withJobSpan('test.attributes', { article_id: 'a-1', platform_id: null, stage: undefined }, async (span) => {
    span.setAttributes({ outcome: 'posted', provider: undefined, queue_item_id: null, slug: '', attempt: 2 });
  });

  const span = lastSpan();
  assert.equal(span?.name, 'test.attributes');
  assert.deepEqual(span?.attributes, { article_id: 'a-1', outcome: 'posted', attempt: 2 });
  assert.deepEqual(span?.status, { code: 'unset' });
});

test('fail marks the span as an error, and the last message wins', async () => {
  await withJobSpan('test.fail', {}, async (span) => {
    span.fail('first');
    span.fail('second');
  });

  assert.equal(lastSpan()?.status.code, 'error');
  assert.equal(lastSpan()?.status.message, 'second');
});

test('a throwing job marks its span with the scrubbed message and rethrows the same error', async () => {
  const failure = new Error('rejected key sk-ant-api03-abcdefghijklmnop');
  await assert.rejects(
    withJobSpan('test.throw', {}, async () => {
      throw failure;
    }),
    (err) => err === failure,
  );

  assert.equal(lastSpan()?.status.code, 'error');
  assert.equal(lastSpan()?.status.message, 'rejected key [redacted Anthropic credential]');
});

test('a job failing on a Postgres error marks its span with the error type and code alone', async () => {
  // The shape pg gives a DatabaseError; its message echoes the bound value.
  const failure = Object.assign(new Error('invalid input syntax for type uuid: "bound-value-4c1e"'), {
    name: 'error',
    severity: 'ERROR',
    code: '22P02',
  });
  await assert.rejects(
    withJobSpan('test.database', {}, async () => {
      throw failure;
    }),
    (err) => err === failure,
  );

  assert.equal(lastSpan()?.status.message, "PostgreSQL error of type 'error' occurred (code: 22P02)");
});

test('a job started inside another span starts a trace of its own', async () => {
  await withJobSpan('test.outer', {}, () => withJobSpan('test.inner', {}, async () => {}));

  const [inner, outer] = recording.spans().slice(-2);
  assert.equal(inner.name, 'test.inner');
  assert.equal(inner.parentSpanId, undefined);
  assert.notEqual(inner.traceId, outer.traceId);
});

test('reset forgets the spans recorded so far', async () => {
  await withJobSpan('test.before-reset', {}, async () => {});
  recording.reset();
  await withJobSpan('test.after-reset', {}, async () => {});

  assert.deepEqual(
    recording.spans().map((span) => span.name),
    ['test.after-reset'],
  );
});

test('a second recording shares the recorder and sees only the spans that end after it starts', async () => {
  await withJobSpan('test.first-only', {}, async () => {});
  const second = recordSpans();
  await withJobSpan('test.both', {}, async () => {});
  await second.stop();
  await withJobSpan('test.after-second-stopped', {}, async () => {});

  assert.deepEqual(
    second.spans().map((span) => span.name),
    ['test.both'],
  );
  assert.deepEqual(
    recording.spans().slice(-3).map((span) => span.name),
    ['test.first-only', 'test.both', 'test.after-second-stopped'],
  );
});

const COMMIT_SHA = '0123456789abcdef0123456789abcdef01234567';

test('the service version is the release version when one is given', () => {
  assert.equal(serviceVersionOf({ releaseVersion: 'v1.4.0', commitSha: COMMIT_SHA }), 'v1.4.0');
});

test('the service version falls back to the first 7 characters of the commit', () => {
  assert.equal(serviceVersionOf({ releaseVersion: '', commitSha: COMMIT_SHA }), '0123456');
});

test('the service version is left out with neither a release version nor a commit', () => {
  assert.equal(serviceVersionOf({ releaseVersion: '', commitSha: '' }), undefined);
});

// Last: it stops the recording, and with no recorder registered telemetry is off.
test('with telemetry off a job runs once and returns or rethrows exactly what it does', async () => {
  await recording.stop();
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
