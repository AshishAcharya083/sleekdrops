// The budget around an isolated stage test.
//
// A test run is one HTTP request: it holds no lease, so the reaper cannot see
// it and nothing else will ever stop it. The hang that made the pipeline need
// a budget at all - a search-enabled review that never comes back - would
// simply move here and hold the request open forever, with the spend it made
// on the way never recorded. This file pins that it does not.
//
// Its own file because the budget has to be small to be testable, and
// AGENT_RUN_TIMEOUT_SECONDS is read once per process: a one-second budget
// inside retryStage.db.test.ts would race every other test-stage case there.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { poolSkip } from '../db/testProbe.js';

process.env.ADMIN_TOKEN = 'test-admin-token';
process.env.AGENT_RUN_TIMEOUT_SECONDS = '1';

const { pool, q } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { runTestStage } = await import('./testStage.js');
const { stageBudgetSeconds } = await import('./budgets.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { withModelStub } = await import('../llm/modelStub.js');

import type { ArticleRow } from './types.js';

const skip = await poolSkip(pool);
const reachable = skip === false;

if (reachable) {
  await migrate();
  await seedPlatforms();
}

const created: string[] = [];

after(async () => {
  if (reachable && created.length > 0) {
    await q('DELETE FROM agent_sessions WHERE article_id = ANY($1)', [created]);
    await q('DELETE FROM articles WHERE id = ANY($1)', [created]);
  }
  await pool.end();
});

async function seed(): Promise<ArticleRow> {
  const [row] = await q<ArticleRow>(
    `INSERT INTO articles (platform_id, edition_id, title, category, post_type, stage, status, draft_md, attempt)
     VALUES ('sleekdrops', 'au', 'Test-stage budget card', 'Tech', 'guide', 'assemble', 'failed', 'A draft.', 3)
     RETURNING *`,
  );
  created.push(row.id);
  return row;
}

/** A stage body that never settles - the failure the budget exists for. */
const neverSettles = () => new Promise<never>(() => {});

test('the budget is the one the pipeline gives the same stage', { skip }, () => {
  assert.equal(stageBudgetSeconds('assemble'), 1, 'AGENT_RUN_TIMEOUT_SECONDS governs a test run too');
});

test('a test run that never comes back is stopped at its budget', { skip }, async () => {
  const article = await seed();

  await assert.rejects(
    runTestStage(article, 'assemble', neverSettles),
    /Stopped after 1 second \(the limit for the assembler agent\) at the assemble stage/,
  );

  const [session] = await q<{
    status: string;
    kind: string;
    summary: string;
    error: string;
    attempt: number;
  }>('SELECT status, kind, summary, error, attempt FROM agent_sessions WHERE article_id = $1', [
    article.id,
  ]);
  // A stage stopped by its budget is not a stage that failed, and the row says
  // so - the same distinction the pipeline records.
  assert.equal(session.status, 'timed_out');
  assert.equal(session.kind, 'test');
  assert.equal(session.attempt, 3, 'recorded against the attempt the article is on');
  // The shared timeout sentence ends by pointing at a saved draft; the summary
  // beside it is what keeps a test run honest about writing nothing.
  assert.equal(session.summary, 'assemble test timed out - nothing was written to the article');
  assert.match(session.error, /limit for the assembler agent/);

  const [unchanged] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [article.id]);
  assert.equal(unchanged.status, 'failed', 'and the article is left exactly where it was');
  assert.equal(unchanged.stage, 'assemble');
  assert.equal(unchanged.frontmatter, null);
});

test('a test run of assemble repairs flagged wording in what it returns and writes none of it', { skip }, async () => {
  const flagged = 'The 2027 changes bring more schedule certainty for players.';
  const reworded = 'The 2027 changes give players a clearer schedule.';
  const draft = `The PGA Tour has moved three events for 2027.\n\n${flagged} Fields stay at 144.`;
  const brief = {
    seoTitle: '2027 PGA Tour schedule changes',
    dek: 'Three events move.',
    slug: 'pga-tour-schedule-test-stage',
    author: 'desk',
    kind: 'explainer',
    searchIntent: 'informational',
    primaryKeyword: 'pga tour schedule 2027',
    secondaryKeywords: [],
    tags: ['golf'],
    wordCountTarget: 900,
    sections: [],
    faq: [],
  };
  const [article] = await q<ArticleRow>(
    `INSERT INTO articles (platform_id, edition_id, title, category, post_type, stage, status, outline, draft_md)
     VALUES ('peakodds', 'au', $1, 'Golf', 'article', 'assemble', 'failed', $2, $3)
     RETURNING *`,
    [brief.seoTitle, JSON.stringify(brief), draft],
  );
  created.push(article.id);

  const result = await withModelStub(
    async () => JSON.stringify({ replacements: [{ field: 'body', original: flagged, replacement: reworded }] }),
    () => runTestStage(article, 'assemble'),
  );

  assert.ok((result.output as { body: string }).body.includes(reworded));
  assert.equal(result.llmCalls, 1, 'the repair call is recorded on the test session');
  const [unchanged] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [article.id]);
  assert.equal(unchanged.draft_md, draft, 'the stored draft keeps its wording');
  assert.equal(unchanged.status, 'failed');
});
