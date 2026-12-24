// The image stage on a site that publishes without approval, run the way the
// worker runs it: claimed, then runStage with the real executor. An article
// whose SEO review was forced through - it still failed when the revision
// rounds ran out - waits for an editor and says why; one whose review passed
// is queued to publish. The operator's hero is set, so no image model is
// called. A database of this file's own, because the suite flips the site's
// publish_mode, which every suite on the shared database reads.
import '../lib/testOffline.js';
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_failed_review_hold');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () =>
  import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { deleteInsertedArticles, insertArticle } = await import('../db/testFixtures.js');
const { FAILED_REVIEW_HOLD_MESSAGE, runStage } = await import('./runner.js');
const { claimNext } = await import('./worker.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');

import type { AgentEvent } from '../lib/productEvents.js';
import type { PublishMode } from './publishMode.js';
import type { ArticleRow, SeoReview } from './types.js';

const PLATFORM = 'sleekdrops';
const HERO = 'https://images.example/commuter-train.jpg';

const PASSED_REVIEW: SeoReview = {
  score: 86,
  pass: true,
  summary: 'Argues a clear pick and carries its evidence.',
  issues: [],
  claimAudit: { checked: 14, unsupported: 0 },
};

const FORCED_REVIEW: SeoReview = {
  score: 61,
  pass: false,
  summary: 'Two prices the dossier does not carry.',
  issues: [],
  claimAudit: { checked: 16, unsupported: 2 },
  forcedThrough: true,
};

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

afterEach(async () => {
  if (reachable) await deleteInsertedArticles();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** One image stage run on a site in this publish mode: where the article went, its session line and its events. */
async function imageStage(review: SeoReview, publishMode: PublishMode) {
  await setSetting(PLATFORM, 'publish_mode', publishMode);
  const inserted = await insertArticle({
    platform_id: PLATFORM,
    stage: 'image',
    status: 'queued',
    revision_round: 2,
    seo_review: JSON.stringify(review),
    hero_image_url: HERO,
    hero_alt: 'A commuter train at dawn',
    frontmatter: JSON.stringify({ title: 'A quiet commute', heroImage: HERO }),
  });
  const claimed = await claimNext([PLATFORM]);
  assert.ok(claimed, 'the worker claims the article');
  assert.equal(claimed.id, inserted.id);

  const events: AgentEvent[] = [];
  await runStage(claimed, undefined, { trackEvent: (event) => events.push(event) });

  const [article] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [inserted.id]);
  const [session] = await q<{ summary: string }>(
    "SELECT summary FROM agent_sessions WHERE article_id = $1 AND agent = 'image_agent'",
    [inserted.id],
  );
  return { article, summary: session.summary, events };
}

test('an auto-publish article whose review was forced through waits for an editor, saying why', { skip }, async () => {
  const { article, summary, events } = await imageStage(FORCED_REVIEW, 'auto');

  assert.equal(article.stage, 'publish');
  assert.equal(article.status, 'waiting_approval');
  assert.ok(summary.includes(`${FAILED_REVIEW_HOLD_MESSAGE} (2 unsupported specifics)`), summary);
  assert.deepEqual(events, [
    {
      name: AGENT_EVENTS.articleHeldAfterFailedReview,
      distinctId: article.id,
      properties: {
        article_id: article.id,
        platform_id: PLATFORM,
        revision_rounds: 2,
        unsupported_specifics: 2,
        daily_auto: false,
      },
    },
  ]);
});

test('an auto-publish article whose review passed is queued to publish', { skip }, async () => {
  const { article, summary, events } = await imageStage(PASSED_REVIEW, 'auto');

  assert.equal(article.stage, 'publish');
  assert.equal(article.status, 'queued');
  assert.ok(!summary.includes(FAILED_REVIEW_HOLD_MESSAGE), summary);
  assert.deepEqual(events, []);
});

test('a draft site still writes a forced-through article as a draft', { skip }, async () => {
  const { article, events } = await imageStage(FORCED_REVIEW, 'draft');

  assert.equal(article.status, 'queued', 'a draft never reaches the live site, so nothing is held');
  assert.deepEqual(events, []);
});
