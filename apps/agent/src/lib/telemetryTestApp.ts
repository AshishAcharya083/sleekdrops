// Test support for telemetry.db.test.ts: the admin API, which the test
// operator of api/testClient.ts signs in to, served under the real telemetry
// bootstrap (`node --import tsx --import ./src/lib/telemetryBootstrap.ts`),
// plus one background job that fetches the URL given as its first argument,
// queries Postgres with the second as a parameter and logs a line. Prints {"test_app_port":<port>} once it listens, and
// flushes its telemetry on SIGTERM the way src/index.ts does.
import { serve } from '@hono/node-server';
import { createApp } from '../api/server.js';
import { TEST_OPERATOR_AUTH } from '../api/testClient.js';
import { pool, q } from '../db/pool.js';
import { createLogger } from './log.js';
import { shutdownTelemetry, withJobSpan } from './telemetry.js';

const [fetchUrl, sqlParameter] = process.argv.slice(2);
if (!fetchUrl || !sqlParameter) throw new Error('telemetryTestApp needs a URL to fetch and a SQL parameter');

const server = serve({ fetch: createApp({ operatorAuth: TEST_OPERATOR_AUTH }).fetch, port: 0 }, (info) => {
  void withJobSpan('test.job', { platform_id: 'sleekdrops' }, async () => {
    await q('SELECT $1::text AS parameter', [sqlParameter]);
    await fetch(fetchUrl);
    createLogger('test').info('job ran');
  }).then(() => process.stdout.write(`${JSON.stringify({ test_app_port: info.port })}\n`));
});

process.on('SIGTERM', () => {
  server.close();
  void Promise.all([shutdownTelemetry(), pool.end()]).then(() => process.exit(0));
});
