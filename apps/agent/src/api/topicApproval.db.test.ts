// Both admin approve routes report each article they start as topic_approved,
// once the write has resolved, joined to the scout run that found the topic,
// and nothing for a topic that was no longer waiting.
import '../lib/testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, TEST_ADMIN_TOKEN } from './testClient.js';

process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN;

const { skip } = await import('../db/testDb.js');
const { pool, q } = await import('../db/pool.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { createApp } = await import('./server.js');

import type { AgentEvent } from '../lib/productEvents.js';

const SITE = 'sleekdrops';
const EDITION = 'au';

const events: AgentEvent[] = [];
const app = createApp({ trackEvent: (event) => events.push(event) });
const runs: string[] = [];
const topics: string[] = [];

after(async () => {
  if (!skip) {
    await q('DELETE FROM articles WHERE topic_id = ANY($1)', [topics]);
    await q('DELETE FROM topics WHERE id = ANY($1)', [topics]);
    await q('DELETE FROM scout_runs WHERE id = ANY($1)', [runs]);
  }
  await pool.end();
});

async function scoutRun(): Promise<string> {
  const [run] = await q<{ id: string }>(
    "INSERT INTO scout_runs (platform_id, edition_id, status) VALUES ($1, $2, 'done') RETURNING id",
    [SITE, EDITION],
  );
  runs.push(run.id);
  return run.id;
}

async function topic(status: 'suggested' | 'draft', scoutRunId: string | null): Promise<string> {
  const title = `Topic approval ${topics.length} ${Date.now()}`;
  const [row] = await q<{ id: string }>(
    `INSERT INTO topics (platform_id, edition_id, scout_run_id, title, norm_title, category, post_type, status, source)
     VALUES ($1, $2, $3, $4, $4, 'Tech', 'guide', $5, $6) RETURNING id`,
    [SITE, EDITION, scoutRunId, title, status, scoutRunId ? 'scout' : 'manual'],
  );
  topics.push(row.id);
  return row.id;
}

const approvedSince = (count: number) => events.slice(count).filter((event) => event.name === AGENT_EVENTS.topicApproved);

test('approving suggested topics reports each article started, with the scout run that found it', { skip }, async () => {
  const run = await scoutRun();
  const first = await topic('suggested', run);
  const second = await topic('suggested', run);
  const before = events.length;

  const reply = await call<{ created: Array<{ id: string }> }>(app, SITE, '/api/topics/approve', {
    method: 'POST',
    body: { ids: [first, second] },
  });

  assert.equal(reply.status, 200);
  const [firstArticle, secondArticle] = reply.body.created;
  assert.deepEqual(approvedSince(before), [
    {
      name: AGENT_EVENTS.topicApproved,
      distinctId: SITE,
      properties: {
        topic_id: first,
        article_id: firstArticle.id,
        platform_id: SITE,
        edition_id: EDITION,
        post_type: 'guide',
        scout_run_id: run,
        approved_by: 'person',
        from: 'suggested',
      },
    },
    {
      name: AGENT_EVENTS.topicApproved,
      distinctId: SITE,
      properties: {
        topic_id: second,
        article_id: secondArticle.id,
        platform_id: SITE,
        edition_id: EDITION,
        post_type: 'guide',
        scout_run_id: run,
        approved_by: 'person',
        from: 'suggested',
      },
    },
  ]);
});

test('a topic that is no longer waiting starts nothing and reports nothing', { skip }, async () => {
  const id = await topic('suggested', await scoutRun());
  await call(app, SITE, '/api/topics/approve', { method: 'POST', body: { ids: [id] } });
  const before = events.length;

  const again = await call<{ created: unknown[] }>(app, SITE, '/api/topics/approve', { method: 'POST', body: { ids: [id] } });

  assert.deepEqual(again.body.created, []);
  assert.deepEqual(approvedSince(before), []);
});

test("approving a person's draft reports it with no scout run, and once only", { skip }, async () => {
  const id = await topic('draft', null);
  const before = events.length;

  const reply = await call<{ article: { id: string } }>(app, SITE, `/api/topics/${id}/approve`, { method: 'POST' });
  const again = await call(app, SITE, `/api/topics/${id}/approve`, { method: 'POST' });

  assert.equal(reply.status, 200);
  assert.equal(again.status, 409);
  assert.deepEqual(approvedSince(before), [
    {
      name: AGENT_EVENTS.topicApproved,
      distinctId: SITE,
      properties: {
        topic_id: id,
        article_id: reply.body.article.id,
        platform_id: SITE,
        edition_id: EDITION,
        post_type: 'guide',
        scout_run_id: null,
        approved_by: 'person',
        from: 'draft',
      },
    },
  ]);
});
