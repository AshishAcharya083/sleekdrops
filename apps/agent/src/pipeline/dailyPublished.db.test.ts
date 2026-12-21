// The publish stage's daily_article_published event, driven the way the worker
// drives it: executeStage on a real article row, then the outcome's
// onCommitted, which runStage calls only once the move to done is committed.
// A database of this file's own, because the draft case flips the site's
// publish_mode, which every suite on the shared database reads.
import '../lib/testOffline.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';

const scratch = scratchDatabase('agent_daily_published');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}
// SleekDrops' publish target, read once as config.ts is first imported.
process.env.SITE_URL = 'https://sleekdrops.com';
process.env.GITHUB_TOKEN = 'test-github-token';
process.env.GITHUB_REPO = 'example/sleekdrops';
const { pool, q, setSetting } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { executeStage } = await import('./runner.js');
const { UsageTracker } = await import('../llm/index.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');

import type { AgentEvent } from '../lib/productEvents.js';
import type { ArticleRow } from './types.js';

const realFetch = globalThis.fetch;

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  // The site rebuild dispatch, answered locally.
  globalThis.fetch = (async () => new Response(null, { status: 204 })) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  await pool.end();
  if (reachable) await scratch.drop();
});

const dailyArticle = (dailyAuto: boolean): Promise<ArticleRow> =>
  insertArticle({
    stage: 'publish',
    status: 'queued',
    draft_md: 'The body.',
    frontmatter: JSON.stringify({ title: 'A quiet commute', author: 'desk', pubDate: '2026-12-21' }),
    affiliate_links: '[]',
    daily_auto: dailyAuto,
  });

/** One publish pass, and the events it reports once its move is committed. */
async function publishPass(row: ArticleRow): Promise<AgentEvent[]> {
  const [current] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [row.id]);
  const outcome = await executeStage(current, 'publish', null, new UsageTracker());
  assert.deepEqual(outcome.next, { stage: 'done', status: 'done' });
  const events: AgentEvent[] = [];
  outcome.onCommitted?.((event) => events.push(event));
  return events;
}

test('a daily article going live for the first time is reported once, never on a later pass', { skip }, async () => {
  await setSetting('sleekdrops', 'publish_mode', 'auto');
  const row = await dailyArticle(true);

  assert.deepEqual(await publishPass(row), [
    {
      name: AGENT_EVENTS.dailyArticlePublished,
      distinctId: 'sleekdrops',
      properties: { platform_id: 'sleekdrops', article_id: row.id, edition_id: 'au', post_type: 'guide' },
    },
  ]);
  assert.deepEqual(await publishPass(row), [], 'a republish or a retry is not a new article live');
});

test('an editor-commissioned article and a daily draft report nothing', { skip }, async () => {
  await setSetting('sleekdrops', 'publish_mode', 'auto');
  assert.deepEqual(await publishPass(await dailyArticle(false)), []);

  await setSetting('sleekdrops', 'publish_mode', 'draft');
  assert.deepEqual(await publishPass(await dailyArticle(true)), [], 'a draft is not live');
});
