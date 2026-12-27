// The edit stage on a PunterGang article whose meta description was sent back
// for its betting term, run the way the worker runs it: claimed, then runStage
// with the real executor, every model call answered by a stub. The revised
// description has to land in the brief the review reads it back from, or the
// article loops between edit and review until it is forced through. A database
// of this file's own, because the suite sets the site's models, which every
// suite on the shared database reads.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { TEST_ADMIN_TOKEN } from '../api/testClient.js';

const scratch = scratchDatabase('agent_edit_stage');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(
  reachable ? { DATABASE_URL: scratch.url, ADMIN_TOKEN: TEST_ADMIN_TOKEN } : {},
  () => import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { ISSUE_PREFIX } = await import('../agents/seoReviewer.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { runStage } = await import('./runner.js');
const { claimNext } = await import('./worker.js');

import type { ModelStub } from '../llm/modelStub.js';
import type { ArticleRow, SeoReview } from './types.js';

const PUNTERGANG = 'peakodds';
/** A model that needs no credential, so the stub answers wherever the suite runs. */
const MODEL = 'gemini-2.5-flash';

const SEO_TITLE = 'Boxing Day Test betting: what the series score means';
const NEWS_DEK = 'Where the series stands after the second Test, and what the selectors said about the third.';
const BETTING_DEK = 'What the series score means for the Boxing Day Test odds, and the one market worth a look.';
const BODY = `Australia lead the series 2-0 going into Melbourne.

## Bet or pass

A pass: the draw is too short to back at 3.40 on OddsChecker at 14:00 AEDT.`;

const outline = {
  seoTitle: SEO_TITLE,
  dek: NEWS_DEK,
  slug: 'boxing-day-test-betting-series-score',
  kind: 'Analysis',
  searchIntent: 'Informational',
  primaryKeyword: 'boxing day test betting',
  secondaryKeywords: [],
  tags: ['cricket', 'test', 'betting'],
  wordCountTarget: 600,
  sections: [],
  faq: [],
};

const SENT_BACK: SeoReview = {
  score: 70,
  pass: false,
  summary: 'The description reads as news.',
  issues: [
    {
      severity: 'high',
      issue: `${ISSUE_PREFIX.bettingTerm}the meta description carries no betting term.`,
      fix: 'Work one betting term into the meta description.',
    },
  ],
};

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  await setSetting(PUNTERGANG, 'models', { editor: MODEL, seo_reviewer: MODEL });
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const article = async (id: string): Promise<ArticleRow> =>
  (await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]))[0];

/** Claim the queued article the way the worker does and run its stage. */
async function runNext(model: ModelStub): Promise<ArticleRow> {
  const claimed = await claimNext([PUNTERGANG]);
  assert.ok(claimed, 'the worker claims the article');
  await withModelStub(model, () => runStage(claimed, undefined, { trackEvent: () => {} }));
  return article(claimed.id);
}

const stages: ModelStub = async ({ prompt }) => {
  if (prompt.startsWith('Revise this draft')) return `Meta description: ${BETTING_DEK}\n\n${BODY}`;
  if (prompt.startsWith('Audit every specific')) return '{"claims": [], "notes": ""}';
  if (prompt.startsWith('Grade one thing')) return '{"additions": [], "verdict": "adds-substantially"}';
  return '{"dimensions": {}, "score": 92, "pass": true, "issues": [], "position": {"takesStance": true}, "summary": ""}';
};

test('a meta description revised for its betting term lands in the brief, and the review stops asking for one', { skip }, async () => {
  const { id } = await insertArticle({
    platform_id: PUNTERGANG,
    category: 'Cricket',
    post_type: 'article',
    title: SEO_TITLE,
    slug: outline.slug,
    stage: 'edit',
    status: 'queued',
    lease_expires_at: null,
    outline: JSON.stringify(outline),
    draft_md: BODY,
    seo_review: JSON.stringify(SENT_BACK),
  });

  const edited = await runNext(stages);
  assert.deepEqual([edited.stage, edited.status], ['seo_review', 'queued']);
  assert.equal(edited.outline?.dek, BETTING_DEK);
  assert.equal(edited.outline?.seoTitle, SEO_TITLE, 'the SEO title is left alone');
  assert.equal(edited.title, SEO_TITLE);
  assert.equal(edited.draft_md, BODY);

  const reviewed = await runNext(stages);
  assert.ok(reviewed.seo_review, `article ${id} was reviewed again`);
  assert.deepEqual(
    reviewed.seo_review.issues.filter(({ issue }) => issue.startsWith(ISSUE_PREFIX.bettingTerm)),
    [],
  );
});
