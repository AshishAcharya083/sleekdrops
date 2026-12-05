// The keyword stage's product-discovery pass through the real runner, against
// a database of this file's own seeded the way boot seeds it. A dossier with
// no products on a Transactional piece sends an Amazon platform looking for
// some; a betting platform links only what staff attached, so it has nothing
// to discover and nothing to fail on.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import type { StubbedCall } from '../llm/modelStub.js';
import type { ArticleRow } from './types.js';

const scratch = scratchDatabase('agent_product_discovery');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

// Configuration is read once, on first import: with no search key the SERP
// reads come back empty instead of reaching the network.
const { pool, q, setSetting } = await withEnv({ TAVILY_API_KEY: undefined }, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { runStage } = await import('./runner.js');

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  for (const platformId of ['sleekdrops', 'peakodds']) {
    // A Gemini pick needs no Claude credential; the stub answers every call.
    await setSetting(platformId, 'models', { keyword_strategist: 'gemini-2.5-flash', researcher: 'gemini-2.5-flash' });
  }
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const EMPTY_DOSSIER = {
  summary: 'Who to back this round, and why.',
  facts: [],
  products: [],
  keywords: { primary: 'afl round 1 tips', secondary: [] },
  competitorNotes: '',
  faqIdeas: [],
};

const TRANSACTIONAL_PLAN = {
  primaryKeyword: 'afl round 1 tips',
  rationale: 'The SERP is thin.',
  intent: 'Transactional',
  difficulty: 'Easy',
  zeroClickRisk: 'Low',
  wordCountTarget: 1600,
  contentGaps: [],
  entities: [],
};

/** Runs the keyword stage on a fresh row; returns the row afterwards and every model call it made. */
async function runKeywordStage(
  fields: Record<string, unknown>,
): Promise<{ article: ArticleRow; calls: StubbedCall[] }> {
  const article = await insertArticle({
    ...fields,
    post_type: 'guide',
    stage: 'keyword',
    status: 'running',
    claimed_by: 'test-worker',
    claimed_at: new Date(),
    research: JSON.stringify(EMPTY_DOSSIER),
  });
  const calls: StubbedCall[] = [];
  await withModelStub(async (call) => {
    calls.push(call);
    if (call.prompt.startsWith('Propose the search queries')) return JSON.stringify({ candidates: ['afl round 1 tips'] });
    if (call.prompt.startsWith('You are a senior SEO strategist')) return JSON.stringify(TRANSACTIONAL_PLAN);
    return JSON.stringify({ products: [] });
  }, () => runStage(article));
  const [ran] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [article.id]);
  return { article: ran, calls };
}

const isDiscovery = (call: StubbedCall): boolean => call.prompt.startsWith('Name the products a buyer');

test('a betting site skips product discovery and moves a product-less transactional piece on', { skip }, async () => {
  const { article, calls } = await runKeywordStage({ platform_id: 'peakodds', edition_id: 'au', category: 'AFL' });

  assert.equal(calls.some(isDiscovery), false);
  assert.equal(article.error, null);
  assert.equal(article.stage, 'angle');
  assert.equal(article.status, 'queued');
});

test('an Amazon site still looks for products, and fails the piece when it finds none', { skip }, async () => {
  const { article, calls } = await runKeywordStage({ platform_id: 'sleekdrops', edition_id: 'au', category: 'Home' });

  assert.equal(calls.filter(isDiscovery).length, 1);
  assert.equal(article.stage, 'keyword');
  assert.equal(article.status, 'failed');
  assert.match(article.error ?? '', /the dossier has no products and a discovery pass/);
});
