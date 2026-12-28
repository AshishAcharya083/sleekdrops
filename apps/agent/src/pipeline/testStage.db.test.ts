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
//
// Its own database too: the repair case pins PeakOdds' editor to a Gemini
// model, which needs no credential, so the stub answers the repair call
// wherever the suite runs.
import '../lib/testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';

const scratch = scratchDatabase('agent_test_stage');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

process.env.AGENT_RUN_TIMEOUT_SECONDS = '1';

const { pool, q, setSetting } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { runTestStage } = await import('./testStage.js');
const { stageBudgetSeconds } = await import('./budgets.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { saveOffer } = await import('../db/offers.js');
const { graphicBlockMarkdown, graphicBlocks } = await import('../content/graphics.js');

import type { AssembledArticle } from '../agents/assembler.js';
import type { ArticleApproval, ArticleRow } from './types.js';

if (reachable) {
  await migrate();
  await seedPlatforms();
  await setSetting('peakodds', 'models', { editor: 'gemini-2.5-flash', approver: 'gemini-2.5-flash' });
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

async function seed(): Promise<ArticleRow> {
  return insertArticle({ stage: 'assemble', status: 'failed', draft_md: 'A draft.', attempt: 3 });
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

async function seedGolfDraft(draft: string): Promise<ArticleRow> {
  return insertArticle({
    platform_id: 'peakodds',
    title: brief.seoTitle,
    category: 'Golf',
    post_type: 'article',
    stage: 'assemble',
    status: 'failed',
    outline: JSON.stringify(brief),
    draft_md: draft,
  });
}

test('a test run of assemble repairs flagged wording in what it returns and writes none of it', { skip }, async () => {
  const flagged = 'The 2027 changes bring more schedule certainty for players.';
  const reworded = 'The 2027 changes give players a clearer schedule.';
  const draft = `The PGA Tour has moved three events for 2027.\n\n${flagged} Fields stay at 144.`;
  const article = await seedGolfDraft(draft);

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

test('a test run of approve returns the decision and its edits, and writes none of it', { skip }, async () => {
  const claim = 'Prize money doubles.';
  const article = await seedGolfDraft(
    `The PGA Tour has moved three events for 2027.\n\n${claim} ${'Fields stay at 144 for every full event. '.repeat(6)}`,
  );
  const answers = [
    { problems: [{ quote: claim, why: 'Not in the research.' }], edits: [{ field: 'body', original: claim, replacement: '' }] },
    { issues: [{ number: 1, verdict: 'removed' }], summary: 'Nothing else needs research.' },
    { checks: [{ number: 1, ok: true }] },
  ];

  const result = await withModelStub(
    async () => JSON.stringify({ issues: [], problems: [], edits: [], canGoOut: true, summary: '', ...answers.shift() }),
    () => runTestStage(article, 'approve'),
  );

  const { decision, edits } = result.output as ArticleApproval;
  assert.equal(decision, 'approved');
  assert.deepEqual(edits, [{ field: 'body', before: claim, after: '' }]);
  const [unchanged] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [article.id]);
  assert.deepEqual([unchanged.draft_md, unchanged.approval], [article.draft_md, null]);
  assert.deepEqual([unchanged.stage, unchanged.status], ['assemble', 'failed'], 'and it moves nowhere');
});

test('a test run of assemble drops a graphic the research cannot back, as the pipeline does', { skip }, async () => {
  const invented = {
    type: 'stat-tiles',
    title: 'The new schedule',
    alt: 'Three events move and fields stay at 144.',
    sources: [{ label: 'PGA Tour' }],
    assumptions: [],
    data: { tiles: [{ label: 'Events moved', value: 3 }, { label: 'Field size', value: 144 }] },
  };
  const draft = `The PGA Tour has moved three events for 2027.\n\n${graphicBlockMarkdown(invented)}\n\nFields stay at 144.`;
  const article = await seedGolfDraft(draft);

  const result = await withModelStub(
    async () => JSON.stringify({ graphics: [{ block: 1, graphic: null }] }),
    () => runTestStage(article, 'assemble'),
  );

  const body = (result.output as { body: string }).body;
  assert.deepEqual(graphicBlocks(body), [], 'the failing graphic is not in what the test shows');
  assert.ok(body.includes('Fields stay at 144.'));
  assert.equal(result.llmCalls, 1, 'the graphic repair call is recorded on the test session');
  const [unchanged] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [article.id]);
  assert.equal(unchanged.draft_md, draft, 'the stored draft keeps its graphic');
});

test('a test run of assemble links the offers attached to the article, as the pipeline does', { skip }, async () => {
  const offerUrl = 'https://www.jbhifi.com.au/products/google-pixel-11-pro-256gb';
  const article = await insertArticle({
    title: 'Should you pre-order the Pixel 11 Pro?',
    stage: 'assemble',
    status: 'failed',
    outline: JSON.stringify({ ...brief, slug: 'pixel-11-pro-test-stage', tags: ['phones'] }),
    draft_md: 'The [Google Pixel 11 Pro](/go/pixel-11-pro) is the only one of the three worth the money.',
  });
  await saveOffer(article.id, {
    goSlug: 'pixel-11-pro',
    productName: 'Google Pixel 11 Pro',
    url: offerUrl,
    price: '1699',
    currency: 'AUD',
    priceObservedOn: '2026-12-20',
    preorder: true,
    releaseDate: '2099-10-02',
    merchant: 'JB Hi-Fi',
    source: 'editor',
    enteredBy: 'operator',
  });

  const result = await runTestStage(article, 'assemble');

  const { offerSlugs, affiliateLinks } = result.output as AssembledArticle;
  assert.deepEqual(offerSlugs, ['pixel-11-pro']);
  assert.equal(affiliateLinks.length, 1);
  assert.equal(affiliateLinks[0].manual, true);
  assert.equal(affiliateLinks[0].default_url, offerUrl, 'the offer’s destination, not a search link');
  const [unchanged] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [article.id]);
  assert.deepEqual(unchanged, article, 'the article row is untouched');
  assert.deepEqual([unchanged.stage, unchanged.status], ['assemble', 'failed']);
});
