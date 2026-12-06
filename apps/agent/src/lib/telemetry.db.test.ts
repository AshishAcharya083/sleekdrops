// The instrumented agent against a local OTLP receiver: the admin API and a
// background job run in a child process started the way `pnpm start` and the
// Dockerfile start the agent - with the telemetry bootstrap imported first -
// and everything it exports on its SIGTERM flush is read back here.
import './testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { skip } = await import('../db/testDb.js');
const { config } = await import('../config.js');

const PACKAGE_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const INGEST_KEY = 'test-ingest-key-5be1';
const ADMIN_TOKEN = 'admin-token-header-value-93f0';
const SESSION_ID = '0123456789abcdef0123456789ABCDEF';
const QUERY_VALUE = 'query-string-value-41aa';
const SQL_PARAMETER = 'sql-parameter-value-c27e';
const HEADER_VALUE = 'header-value-e80d';
const USER_AGENT = 'user-agent-value-1f3b';
const FETCH_QUERY_VALUE = 'fetch-query-value-6a90';
const JOB_SQL_PARAMETER = 'job-sql-parameter-value-7d1c';
/** Sent where Postgres expects a uuid, so the query fails and its error echoes the value. */
const FAILING_SQL_PARAMETER = 'failing-sql-parameter-value-93b2';
const COMMIT_SHA = '0123456789abcdef0123456789abcdef01234567';

interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface OtlpValue {
  stringValue?: string;
  intValue?: string | number;
  boolValue?: boolean;
}
interface OtlpAttribute {
  key: string;
  value: OtlpValue;
}
interface OtlpSpan {
  name: string;
  kind: number;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  attributes: OtlpAttribute[];
  status?: { code?: number; message?: string };
}
interface OtlpLogRecord {
  body: OtlpValue;
  severityText?: string;
  traceId?: string;
  attributes: OtlpAttribute[];
}

const SERVER_KIND = 2;
const STATUS_ERROR = 2;

function attributes(list: OtlpAttribute[]): Record<string, string | number | boolean | undefined> {
  return Object.fromEntries(
    list.map(({ key, value }) => [key, value.stringValue ?? value.boolValue ?? Number(value.intValue)]),
  );
}

/** An OTLP/HTTP endpoint that keeps every request it is sent. */
async function startReceiver(): Promise<{ url: string; received: Received[]; close(): Promise<void> }> {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      received.push({ path: request.url ?? '', headers: request.headers, body });
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

interface TestApp {
  port: number;
  stdout: string[];
  stop(): Promise<void>;
}

/** The test app under the telemetry bootstrap, resolved once it listens and its job has run. */
async function startTestApp(env: Record<string, string>, fetchUrl: string): Promise<TestApp> {
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      './src/lib/telemetryBootstrap.ts',
      'src/lib/telemetryTestApp.ts',
      fetchUrl,
      JOB_SQL_PARAMETER,
    ],
    {
      cwd: PACKAGE_ROOT,
      env: { ...process.env, DATABASE_URL: config.databaseUrl, ADMIN_TOKEN, ...env },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const stdout: string[] = [];
  let pending = '';
  const port = await new Promise<number>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`the test app exited with ${code} before it listened`)));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        stdout.push(line);
        const ready = /"test_app_port":(\d+)/.exec(line);
        if (ready) resolve(Number(ready[1]));
      }
    });
  });
  return {
    port,
    stdout,
    stop: async () => {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const [code] = (await exited) as [number | null];
      assert.equal(code, 0, 'the test app shut down cleanly');
    },
  };
}

interface Exported {
  spans: OtlpSpan[];
  logs: OtlpLogRecord[];
  /** The resource of every span and log batch, in the order they arrived. */
  resources: Array<Record<string, unknown>>;
}

function exportedIn(received: Received[]): Exported {
  const exported: Exported = { spans: [], logs: [], resources: [] };
  for (const { body } of received.filter(({ path }) => path.startsWith('/v1/ingest/otlp/'))) {
    const payload = JSON.parse(body) as {
      resourceSpans?: Array<{ resource: { attributes: OtlpAttribute[] }; scopeSpans: Array<{ spans: OtlpSpan[] }> }>;
      resourceLogs?: Array<{ resource: { attributes: OtlpAttribute[] }; scopeLogs: Array<{ logRecords: OtlpLogRecord[] }> }>;
    };
    for (const resource of payload.resourceSpans ?? []) {
      exported.resources.push(attributes(resource.resource.attributes));
      exported.spans.push(...resource.scopeSpans.flatMap((scope) => scope.spans));
    }
    for (const resource of payload.resourceLogs ?? []) {
      exported.resources.push(attributes(resource.resource.attributes));
      exported.logs.push(...resource.scopeLogs.flatMap((scope) => scope.logRecords));
    }
  }
  return exported;
}

const receiver = await startReceiver();
const exportedSpans: OtlpSpan[] = [];
const exportedLogs: OtlpLogRecord[] = [];
const exportedResources: Array<Record<string, unknown>> = [];

before(async () => {
  if (skip) return;
  const app = await startTestApp(
    {
      DEVTEAM_ANALYTICS_HOST: receiver.url,
      DEVTEAM_ANALYTICS_INGEST_KEY: INGEST_KEY,
      DEVTEAM_ENVIRONMENT: ' test-environment ',
      DEVTEAM_RELEASE_VERSION: ' v0.0.0-test ',
      DEVTEAM_COMMIT_SHA: ` ${COMMIT_SHA}\n`,
    },
    `${receiver.url}/fetched?token=${FETCH_QUERY_VALUE}`,
  );
  const base = `http://127.0.0.1:${app.port}`;
  const auth = { Authorization: `Bearer ${ADMIN_TOKEN}`, 'X-Platform': 'sleekdrops' };
  const replies = await Promise.all([
    fetch(`${base}/api/topics?status=${SQL_PARAMETER}&probe=${QUERY_VALUE}`, {
      headers: { ...auth, 'X-Devteam-Trace-Id': SESSION_ID, 'User-Agent': USER_AGENT, 'X-Probe': HEADER_VALUE },
    }),
    fetch(`${base}/api/articles/00000000-0000-0000-0000-000000000000`, {
      headers: { ...auth, 'X-Devteam-Trace-Id': 'not-a-session-id' },
    }),
    fetch(`${base}/api/health`),
    fetch(`${base}/api/topics/approve`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [FAILING_SQL_PARAMETER] }),
    }),
  ]);
  assert.deepEqual(
    replies.map((reply) => reply.status),
    [200, 404, 200, 500],
  );
  await app.stop();

  const exported = exportedIn(receiver.received);
  exportedSpans.push(...exported.spans);
  exportedLogs.push(...exported.logs);
  exportedResources.push(...exported.resources);
});

after(() => receiver.close());

function serverSpan(route: string): OtlpSpan {
  const span = exportedSpans.find((candidate) => candidate.kind === SERVER_KIND && attributes(candidate.attributes)['http.route'] === route);
  assert.ok(span, `exported a server span for ${route}`);
  return span;
}

function childrenOf(parent: OtlpSpan): OtlpSpan[] {
  const descendants: OtlpSpan[] = [];
  let frontier = [parent.spanId];
  while (frontier.length > 0) {
    const next = exportedSpans.filter((span) => span.parentSpanId && frontier.includes(span.parentSpanId));
    descendants.push(...next);
    frontier = next.map((span) => span.spanId);
  }
  return descendants;
}

function requestLogRecord(span: OtlpSpan): OtlpLogRecord {
  const record = exportedLogs.find(
    (candidate) => candidate.body.stringValue === 'request' && candidate.traceId === span.traceId,
  );
  assert.ok(record, `exported the request log line of ${span.name}`);
  return record;
}

test('exports traces and logs to the ingest paths with the ingest key', { skip }, () => {
  const paths = new Set(receiver.received.filter(({ path }) => path.startsWith('/v1/')).map(({ path }) => path));
  assert.deepEqual([...paths].sort(), ['/v1/ingest/otlp/v1/logs', '/v1/ingest/otlp/v1/traces']);
  for (const { path, headers } of receiver.received.filter(({ path }) => path.startsWith('/v1/'))) {
    assert.equal(headers['x-devteam-key'], INGEST_KEY, path);
  }
});

test('stamps the service, environment, release and full commit, trimmed, on every span and log batch', { skip }, () => {
  assert.ok(exportedResources.length >= 2, 'exported span and log batches');
  for (const resource of exportedResources) {
    assert.equal(resource['service.name'], 'hulaki-agent');
    assert.equal(resource['deployment.environment'], 'test-environment');
    assert.equal(resource['service.version'], 'v0.0.0-test');
    assert.equal(resource['devteam.commit_sha'], COMMIT_SHA);
  }
});

test('leaves out an empty version and commit and falls back to the local environment', { skip }, async () => {
  const before = receiver.received.length;
  const app = await startTestApp(
    {
      DEVTEAM_ANALYTICS_HOST: receiver.url,
      DEVTEAM_ANALYTICS_INGEST_KEY: INGEST_KEY,
      DEVTEAM_ENVIRONMENT: '  ',
      DEVTEAM_RELEASE_VERSION: '',
      DEVTEAM_COMMIT_SHA: '',
    },
    `${receiver.url}/fetched-without-release`,
  );
  await app.stop();

  const { resources } = exportedIn(receiver.received.slice(before));
  assert.ok(resources.length > 0, 'the job was exported');
  for (const resource of resources) {
    assert.equal(resource['deployment.environment'], 'local');
    assert.equal('service.version' in resource, false);
    assert.equal('devteam.commit_sha' in resource, false);
  }
});

test('names a request span by its route template and leaves the health check untraced', { skip }, () => {
  assert.equal(serverSpan('/api/topics').name, 'GET /api/topics');
  assert.equal(serverSpan('/api/articles/:id').name, 'GET /api/articles/:id');
  assert.equal(
    exportedSpans.some((span) => attributes(span.attributes)['url.path'] === '/api/health'),
    false,
  );
});

test('exports a logger line with its severity, scope, message and fields', { skip }, () => {
  const record = requestLogRecord(serverSpan('/api/topics'));
  assert.equal(record.severityText, 'INFO');
  assert.equal(record.body.stringValue, 'request');
  const fields = attributes(record.attributes);
  assert.equal(fields.scope, 'api');
  assert.equal(fields.method, 'GET');
  assert.equal(fields.path, '/api/topics');
  assert.equal(fields.status, 200);
});

test('records a valid X-Devteam-Trace-Id as session_id on the span and its log lines', { skip }, () => {
  const span = serverSpan('/api/topics');
  assert.equal(attributes(span.attributes).session_id, SESSION_ID);
  assert.equal(attributes(requestLogRecord(span).attributes).session_id, SESSION_ID);
});

test('records no session_id for an X-Devteam-Trace-Id that is not 32 hex characters', { skip }, () => {
  const span = serverSpan('/api/articles/:id');
  assert.equal('session_id' in attributes(span.attributes), false);
  assert.equal('session_id' in attributes(requestLogRecord(span).attributes), false);
});

test('nests database queries under the request and fetch calls under the job', { skip }, () => {
  const queries = childrenOf(serverSpan('/api/topics')).filter((span) => span.name.startsWith('pg.query'));
  assert.ok(queries.length > 0, 'the request has pg query spans');

  const job = exportedSpans.find((span) => span.name === 'test.job');
  assert.ok(job, 'exported the job span');
  assert.equal(job.parentSpanId ?? '', '', 'a job starts a trace of its own');
  const jobChildren = childrenOf(job);
  assert.ok(jobChildren.some((span) => span.name.startsWith('pg.query')), 'the job has a pg query span');
  const fetched = jobChildren.find((span) => attributes(span.attributes)['url.path'] === '/fetched');
  assert.ok(fetched, 'the job has a fetch span');
  const logged = exportedLogs.find((record) => record.body.stringValue === 'job ran');
  assert.equal(logged?.traceId, job.traceId, 'a line logged in the job carries its trace id');
});

test('exports no query string, header value or SQL parameter value', { skip }, () => {
  const exported = receiver.received.map(({ body }) => body).join('\n');
  for (const secret of [
    QUERY_VALUE,
    FETCH_QUERY_VALUE,
    SQL_PARAMETER,
    JOB_SQL_PARAMETER,
    FAILING_SQL_PARAMETER,
    HEADER_VALUE,
    USER_AGENT,
    ADMIN_TOKEN,
    INGEST_KEY,
  ]) {
    assert.equal(exported.includes(secret), false, `${secret} was exported`);
  }
});

test('records a failed query by its Postgres error type and code alone', { skip }, () => {
  const failed = childrenOf(serverSpan('/api/topics/approve')).find(
    (span) => span.name.startsWith('pg.query') && span.status?.code === STATUS_ERROR,
  );
  assert.ok(failed, 'the failed query has an error span');
  assert.equal(failed.status?.message, "PostgreSQL error of type 'error' occurred (code: 22P02)");

  const logged = exportedLogs.find((record) => record.body.stringValue === 'unhandled route error');
  assert.ok(logged, 'exported the route error line');
  assert.equal(attributes(logged.attributes).error, "PostgreSQL error of type 'error' occurred (code: 22P02)");
});

test('with no analytics host it starts nothing and says so once', { skip }, async () => {
  const before = receiver.received.length;
  const app = await startTestApp(
    { DEVTEAM_ANALYTICS_HOST: '', DEVTEAM_ANALYTICS_INGEST_KEY: INGEST_KEY },
    `${receiver.url}/fetched-while-off`,
  );
  await fetch(`http://127.0.0.1:${app.port}/api/topics`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'X-Platform': 'sleekdrops' },
  });
  await app.stop();

  const telemetryLines = app.stdout.filter((line) => line.includes('"scope":"telemetry"'));
  assert.equal(telemetryLines.length, 1);
  assert.equal(JSON.parse(telemetryLines[0]).message, 'telemetry off');
  assert.deepEqual(
    receiver.received.slice(before).map(({ path }) => path),
    ['/fetched-while-off'],
    'only the job fetch reached the receiver',
  );
});
