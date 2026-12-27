// GET /api/sessions against a database of this file's own, with both sites
// seeded: the Sessions tab's one request, narrowed by status and agent, and
// the agents and budgets it draws its filter bar and elapsed bands from.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, TEST_OPERATOR_AUTH } from '../api/testClient.js';
import { withEnv } from '../lib/testEnv.js';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const scratch = scratchDatabase('agent_sessions_list');
if (reachable) await scratch.create();
// config.ts reads both values when the pool first imports it, so the pool and
// the server imported after it keep them once withEnv restores the environment.
const { pool, q } = await withEnv(
  { ...(reachable ? { DATABASE_URL: scratch.url } : {}) },
  () => import('./pool.js'),
);
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertArticle } = await import('./testFixtures.js');
const { createApp } = await import('../api/server.js');
const { SESSIONS_STATUS_ERROR } = await import('./sessions.js');

const SLEEKDROPS = 'sleekdrops';
const PEAKODDS = 'peakodds';

const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });

interface SessionReply {
  id: string;
  platform_id: string;
  article_id: string | null;
  scout_run_id: string | null;
  agent: string;
  model: string | null;
  status: string;
  summary: string | null;
  error: string | null;
  tokens_input: number;
  tokens_output: number;
  cost_usd: number;
  llm_calls: number;
  started_at: string;
  ended_at: string | null;
  attempt: number;
  kind: string;
  article_title: string | null;
  article_slug: string | null;
}
interface SessionsReply {
  sessions: SessionReply[];
  budgets: { default_seconds: number; per_stage: Record<string, number> };
  agents: string[];
  has_more: boolean;
}

/** SleekDrops sessions, newest first: [agent, status, minutes ago]. */
const SLEEKDROPS_SESSIONS: Array<[string, string, number]> = [
  ['writer', 'timed_out', 1],
  ['researcher', 'running', 2],
  ['writer', 'done', 3],
  ['writer', 'timed_out', 4],
  ['editor', 'failed', 5],
  ['writer', 'timed_out', 6],
];

let articleTitle = '';

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  const article = await insertArticle({ platform_id: SLEEKDROPS });
  articleTitle = article.title;
  for (const [agent, status, minutesAgo] of SLEEKDROPS_SESSIONS) {
    await q(
      `INSERT INTO agent_sessions (platform_id, article_id, agent, model, status, tokens_input, tokens_output, cost_usd, started_at, kind)
       VALUES ($1, $2, $3, 'claude-test', $4, 1200, 300, '0.250000', now() - make_interval(mins => $5), 'pipeline')`,
      [SLEEKDROPS, article.id, agent, status, minutesAgo],
    );
  }
  await q(
    `INSERT INTO agent_sessions (platform_id, agent, status, started_at)
     VALUES ($1, 'zz_peakodds_only', 'timed_out', now())`,
    [PEAKODDS],
  );
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const list = (query = '') => call<SessionsReply>(app, SLEEKDROPS, `/api/sessions${query}`);

test("the reply lists the site's sessions newest first with every field, its budgets, agents and has_more", { skip }, async () => {
  const { status, body } = await list();
  assert.equal(status, 200);
  assert.deepEqual(
    body.sessions.map((s) => [s.agent, s.status]),
    SLEEKDROPS_SESSIONS.map(([agent, sessionStatus]) => [agent, sessionStatus]),
  );
  const [newest] = body.sessions;
  assert.deepEqual(Object.keys(newest).sort(), [
    'agent',
    'article_id',
    'article_slug',
    'article_title',
    'attempt',
    'cost_usd',
    'ended_at',
    'error',
    'id',
    'kind',
    'llm_calls',
    'model',
    'platform_id',
    'scout_run_id',
    'started_at',
    'status',
    'summary',
    'tokens_input',
    'tokens_output',
  ]);
  assert.equal(newest.article_title, articleTitle);
  assert.equal(newest.tokens_input, 1200, 'tokens are numbers, not bigint strings');
  assert.equal(newest.cost_usd, 0.25, 'cost is a number, not a numeric string');
  assert.equal(typeof body.budgets.default_seconds, 'number');
  assert.equal(typeof body.budgets.per_stage.write, 'number');
  assert.equal(body.has_more, false);
});

test('the status and agent filters combine', { skip }, async () => {
  const { body } = await list('?status=timed_out&agent=writer');
  assert.equal(body.sessions.length, 3);
  assert.ok(body.sessions.every((s) => s.status === 'timed_out' && s.agent === 'writer'));
  assert.equal((await list('?status=running&agent=writer')).body.sessions.length, 0);
  assert.equal((await list('?agent=editor')).body.sessions.length, 1);
});

test('has_more is true only when more matching sessions exist past the limit', { skip }, async () => {
  assert.equal((await list('?status=timed_out&agent=writer&limit=3')).body.has_more, false);
  const short = await list('?status=timed_out&agent=writer&limit=2');
  assert.equal(short.body.sessions.length, 2);
  assert.equal(short.body.has_more, true);
  assert.equal((await list('?limit=6')).body.has_more, false);
  assert.equal((await list('?limit=5')).body.has_more, true);
});

test("agents are the site's own, sorted, whatever the list is filtered to", { skip }, async () => {
  const expected = ['editor', 'researcher', 'writer'];
  assert.deepEqual((await list()).body.agents, expected);
  assert.deepEqual((await list('?status=failed&agent=editor')).body.agents, expected);
  const other = await call<SessionsReply>(app, PEAKODDS, '/api/sessions');
  assert.deepEqual(other.body.agents, ['zz_peakodds_only']);
  assert.deepEqual(
    other.body.sessions.map((s) => s.agent),
    ['zz_peakodds_only'],
    "another site's sessions never reach this list",
  );
});

test('an unknown status or a malformed limit is refused with a 400 naming the parameter', { skip }, async () => {
  const badStatus = await call<{ error: string }>(app, SLEEKDROPS, '/api/sessions?status=queued');
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.error, `status: ${SESSIONS_STATUS_ERROR}`);
  const badLimit = await call<{ error: string }>(app, SLEEKDROPS, '/api/sessions?limit=lots');
  assert.equal(badLimit.status, 400);
  assert.match(badLimit.body.error, /^limit: /);
});
