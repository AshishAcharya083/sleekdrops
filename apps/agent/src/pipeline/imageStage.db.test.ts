// The image stage's funnel events, run the way the worker runs it: claimed,
// then runStage, with the image agent replaced through the stage's deps so any
// outcome can be given without a model or the web. article_image_stage_started
// and hero_image_found go out only once the move on is committed. A database
// of this file's own, because the suite sets the site's models, which every
// suite on the shared database reads.
import '../lib/testOffline.js';
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_image_stage');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { deleteInsertedArticles, insertArticle } = await import('../db/testFixtures.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { ClaudeUsageHoldError } = await import('../llm/claudeUsage.js');
const { imageStage, runStage } = await import('./runner.js');
const { claimNext } = await import('./worker.js');

import type { ImageResult } from '../agents/imageAgent.js';
import type { AgentEvent } from '../lib/productEvents.js';
import type { ArticleRow } from './types.js';
import type { StageExecutor } from './runner.js';

const SITE = 'sleekdrops';
/** A model that needs no credential, so the stage can start wherever the suite runs. */
const MODEL = 'gemini-2.5-flash';
const STORED = 'https://storage.example/heroes/sleekdrops/stubby-holders-abc.jpg';
const SEARCHED = { searches: 5, photosConsidered: 7 };

const FOUND: ImageResult = {
  heroImage: STORED,
  heroAlt: 'A stubby in a black metal cooler',
  summary: 'found web image (https://cdn.huski.example/cooler.jpg on https://www.huski.example/) → stored',
  source: 'found',
  webSearch: SEARCHED,
};
const GENERATED: ImageResult = { ...FOUND, heroAlt: 'Illustrative image', summary: 'generated one', source: 'generated' };
const NO_HERO: ImageResult = { heroImage: null, heroAlt: null, summary: 'no hero image', source: null, webSearch: SEARCHED };
const SKIPPED: ImageResult = { ...NO_HERO, summary: 'skipped — Supabase Storage not configured', webSearch: null };

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  await setSetting(SITE, 'models', { image_agent: MODEL });
});

afterEach(async () => {
  if (reachable) await deleteInsertedArticles();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

type ImageAgent = (article: ArticleRow) => Promise<ImageResult>;

const STARTED_AT = new Date('2026-12-27T03:00:00.000Z');
/** How long the fake image agent takes, by the stage's clock. */
const AGENT_MS = 4_200;

/** Queue an article for the image stage, claim it the way the worker does, and run the stage with this image agent. */
async function runImageStage(agent: ImageAgent, fields: Partial<Record<keyof ArticleRow, unknown>> = {}) {
  const { id } = await insertArticle({ platform_id: SITE, stage: 'image', status: 'queued', lease_expires_at: null, ...fields });
  const claimed = await claimNext([SITE]);
  assert.equal(claimed?.id, id, 'the worker claims the article');
  let agentRuns = 0;
  const clock = [STARTED_AT, new Date(STARTED_AT.getTime() + AGENT_MS)];
  const execute: StageExecutor = (row, _stage, model, tracker, ctx) =>
    imageStage(row, ctx, model!, tracker, {
      runImageAgent: (_ctx, article) => {
        agentRuns++;
        return agent(article);
      },
      now: () => clock.shift() ?? assert.fail('the clock was read more than twice'),
    });
  const events: AgentEvent[] = [];
  await runStage(claimed, execute, { sleep: async () => {}, trackEvent: (event) => events.push(event) });
  const [row] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]);
  return { row, events, agentRuns };
}

test('a found photo is reported after the started event, once the hero is stored and the move committed', { skip }, async () => {
  const { row, events } = await runImageStage(async () => FOUND);

  assert.notEqual(row.stage, 'image', 'the article moved on');
  assert.equal(row.hero_image_source, 'found');
  assert.equal(row.frontmatter?.heroImage, STORED);
  const ids = { article_id: row.id, platform_id: SITE };
  assert.deepEqual(events, [
    { name: AGENT_EVENTS.articleImageStageStarted, distinctId: row.id, occurredAt: STARTED_AT, properties: ids },
    {
      name: AGENT_EVENTS.heroImageFound,
      distinctId: row.id,
      properties: { ...ids, searches: 5, photos_considered: 7, duration_ms: AGENT_MS },
    },
  ]);
});

for (const [outcome, result] of [
  ['a generated picture', GENERATED],
  ['no hero at all', NO_HERO],
] as const) {
  test(`a search that ends with ${outcome} is reported as started, never as found`, { skip }, async () => {
    const { row, events } = await runImageStage(async () => result);

    assert.notEqual(row.stage, 'image');
    assert.deepEqual(events, [
      {
        name: AGENT_EVENTS.articleImageStageStarted,
        distinctId: row.id,
        occurredAt: STARTED_AT,
        properties: { article_id: row.id, platform_id: SITE },
      },
    ]);
  });
}

test('a stage that skips the search reports nothing', { skip }, async () => {
  const operator = await runImageStage(async () => FOUND, { hero_image_url: 'https://images.sleekdrops.com/own.jpg' });
  const stored = await runImageStage(async () => FOUND, { frontmatter: JSON.stringify({ heroImage: STORED }) });
  const agentSkipped = await runImageStage(async () => SKIPPED);

  assert.deepEqual([operator.agentRuns, stored.agentRuns, agentSkipped.agentRuns], [0, 0, 1]);
  for (const run of [operator, stored, agentSkipped]) {
    assert.notEqual(run.row.stage, 'image', 'the article still moves on');
    assert.deepEqual(run.events, []);
  }
});

// Each in a test of its own: a held article goes back to the queue, where the next claim would find it.
const STOPPED: Array<[string, ImageAgent, Pick<ArticleRow, 'stage' | 'status'>]> = [
  [
    'fails',
    async () => {
      throw new Error('the image stage broke');
    },
    { stage: 'image', status: 'failed' },
  ],
  [
    'waits out the Claude usage hold',
    async () => {
      throw new ClaudeUsageHoldError(new Date(Date.now() + 60 * 60_000), '5-hour limit');
    },
    { stage: 'image', status: 'queued' },
  ],
  [
    'loses its article to another worker',
    async (article) => {
      await q("UPDATE articles SET claimed_by = 'another-worker' WHERE id = $1", [article.id]);
      return FOUND;
    },
    { stage: 'image', status: 'running' },
  ],
];

for (const [what, agent, left] of STOPPED) {
  test(`a stage that ${what} reports nothing`, { skip }, async () => {
    const { row, events } = await runImageStage(agent);

    assert.deepEqual({ stage: row.stage, status: row.status }, left);
    assert.deepEqual(events, []);
  });
}
