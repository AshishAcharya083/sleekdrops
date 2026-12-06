// Every pipeline stage run and topic scout run is one span of its own,
// identified by the row it ran for, and a failed run marks that span as an
// error with the message the run recorded. Against Postgres because the
// failure paths are the ones that write it.
import '../lib/testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArticleRow } from './types.js';

const { recordSpans } = await import('../lib/telemetryTesting.js');
const { skip, reachable } = await import('../db/testDb.js');
const { pool, q } = await import('../db/pool.js');
const { deleteInsertedArticles, insertArticle } = await import('../db/testFixtures.js');
const { llmCredentials } = await import('../llm/index.js');
const { runStage } = await import('./runner.js');
const { LEASE_LOST_MESSAGE } = await import('./lease.js');
const { runClaimedScout } = await import('./scout.js');

const recording = recordSpans();
const scoutRunIds: string[] = [];

/** The admin panel can store a Claude token; a scout that finds one would make a live model call. */
const scoutSkip =
  skip || ((await llmCredentials()).claude_token ? 'the database carries a Claude token' : false);

after(async () => {
  await recording.stop();
  if (reachable) {
    await deleteInsertedArticles();
    if (scoutRunIds.length > 0) await q('DELETE FROM scout_runs WHERE id = ANY($1)', [scoutRunIds]);
  }
  await pool.end();
});

/** A publish-stage article claimed by this test, so no model is picked and the runner's claim guard lets it write. */
function claimedPublishArticle(): Promise<ArticleRow> {
  return insertArticle({
    stage: 'publish',
    status: 'running',
    claimed_by: 'job-spans-test',
    claimed_at: new Date(),
  });
}

function spansNamed(name: string, attribute: string, value: string) {
  return recording.spans().filter((span) => span.name === name && span.attributes[attribute] === value);
}

test('a stage run is one root span carrying its article, stage and platform', { skip }, async () => {
  const article = await claimedPublishArticle();

  await runStage(article, async () => ({ next: { stage: 'done', status: 'done' }, summary: 'published' }));

  const [span, ...others] = spansNamed('pipeline.stage', 'article_id', article.id);
  assert.equal(others.length, 0);
  assert.deepEqual(span.attributes, { article_id: article.id, stage: 'publish', platform_id: 'sleekdrops' });
  assert.deepEqual(span.status, { code: 'unset' });
  assert.equal(span.parentSpanId, undefined, 'a stage starts a trace of its own');
});

test('a failed stage marks its span as an error with the failure it recorded', { skip }, async () => {
  const article = await claimedPublishArticle();

  await runStage(article, async () => {
    throw new Error('the rebuild target refused the dispatch');
  });

  const [row] = await q<{ status: string; error: string }>('SELECT status, error FROM articles WHERE id = $1', [
    article.id,
  ]);
  assert.equal(row.status, 'failed');
  const [span] = spansNamed('pipeline.stage', 'article_id', article.id);
  assert.equal(span.status.code, 'error');
  assert.equal(span.status.message, row.error);
  assert.match(span.status.message ?? '', /the rebuild target refused the dispatch/);
});

test('a stage run that lost its lease marks its span as an error', { skip }, async () => {
  const article = await claimedPublishArticle();
  await q("UPDATE articles SET claimed_by = 'another-worker' WHERE id = $1", [article.id]);

  await runStage(article, async () => ({ next: { stage: 'done', status: 'done' }, summary: 'published' }));

  const [span] = spansNamed('pipeline.stage', 'article_id', article.id);
  assert.deepEqual(span.status, { code: 'error', message: LEASE_LOST_MESSAGE });
});

test('a failed scout run marks its span as an error with the failure it recorded', { skip: scoutSkip }, async () => {
  const [run] = await q<{ id: string; platform_id: string; edition_id: string }>(
    `INSERT INTO scout_runs (status, platform_id, edition_id, claimed_at, heartbeat_at)
     VALUES ('running', 'sleekdrops', 'au', now(), now())
     RETURNING id, platform_id, edition_id`,
  );
  scoutRunIds.push(run.id);

  // The engine defaults to Claude and this process has no credential, so the
  // run fails before it reaches a model.
  await runClaimedScout(run);

  const [row] = await q<{ status: string; error: string }>('SELECT status, error FROM scout_runs WHERE id = $1', [
    run.id,
  ]);
  assert.equal(row.status, 'failed');
  const [span, ...others] = spansNamed('pipeline.scout', 'scout_run_id', run.id);
  assert.equal(others.length, 0);
  assert.deepEqual(span.attributes, { scout_run_id: run.id, platform_id: 'sleekdrops' });
  assert.equal(span.status.code, 'error');
  assert.equal(span.status.message, row.error);
  assert.match(span.status.message ?? '', /not configured/);
});
