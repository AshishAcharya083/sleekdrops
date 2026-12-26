// The address the outline stage gives an article, on a real database: never one
// that an article, a post or a page of the site already has.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_article_slug');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { insertArticle, insertPost } = await import('../db/testFixtures.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { runStage } = await import('./runner.js');

import type { ArticleRow } from './types.js';

const WANTED = 'dog-cooling-mats';
/** A model that needs no credential, so the stub answers wherever the suite runs. */
const MODEL = 'gemini-2.5-flash';

const BRIEF = {
  seoTitle: 'Dog cooling mats: which one lasts',
  dek: 'Which cooling mat keeps working on a hot day, and who each one suits.',
  kind: 'Comparison',
  searchIntent: 'Informational',
  primaryKeyword: 'dog cooling mat',
  secondaryKeywords: [],
  tags: ['dogs', 'summer'],
  wordCountTarget: 600,
  sections: [],
  faq: [],
  graphics: [],
};

const RESEARCH = {
  summary: 'Gel mats warm up within the hour.',
  facts: [],
  products: [],
  keywords: { primary: 'dog cooling mat', secondary: [] },
  competitorNotes: '',
  faqIdeas: [],
};

if (reachable) {
  await migrate();
  await seedPlatforms();
  for (const site of ['sleekdrops', 'peakodds']) await setSetting(site, 'models', { outliner: MODEL });
}

beforeEach(async () => {
  if (!reachable) return;
  await q('DELETE FROM articles');
  await q('DELETE FROM posts');
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** The slug an article is given when its outline asks for `wanted`. */
async function slugFor(wanted: string, fields: Partial<Record<keyof ArticleRow, unknown>> = {}): Promise<string | null> {
  const article = await insertArticle({
    platform_id: 'sleekdrops',
    post_type: 'article',
    stage: 'outline',
    slug: null,
    research: JSON.stringify(RESEARCH),
    ...fields,
  });
  await withModelStub(
    async () => JSON.stringify({ ...BRIEF, slug: wanted }),
    () => runStage(article),
  );
  const [outlined] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [article.id]);
  assert.equal(outlined.stage, 'write', outlined.error ?? '');
  return outlined.slug;
}

test('an article is not given the slug of a post, which it would replace', { skip }, async () => {
  await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: WANTED });
  await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: `${WANTED}-2`, status: 'archived' });
  assert.equal(await slugFor(WANTED), `${WANTED}-3`);
});

test("another article's slug is taken, and another site's post is not", { skip }, async () => {
  await insertPost(q, { platform_id: 'peakodds', edition_id: 'au', slug: WANTED });
  assert.equal(await slugFor(WANTED), WANTED);
  assert.equal(await slugFor(WANTED), `${WANTED}-2`);
});

test('an article that is live keeps its slug when it is written again', { skip }, async () => {
  // The oldest ones have no pub_date.
  for (const [slug, live] of Object.entries({ [WANTED]: { pub_date: new Date() }, 'cot-mattresses': { published_at: new Date() } })) {
    await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug });
    assert.equal(await slugFor(slug, { slug, ...live }), slug);
    // At a new address its old page would stay up beside the new one.
    assert.equal(await slugFor('another-address', { slug: `${slug}-live`, ...live }), `${slug}-live`);
  }
});

test('an article that never went out has no claim to the post at its slug', { skip }, async () => {
  await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: WANTED });
  assert.equal(await slugFor(WANTED, { slug: WANTED }), `${WANTED}-2`);
});

test("an article is not given the address of one of the site's own pages", { skip }, async () => {
  const punterGang = { platform_id: 'peakodds', edition_id: 'au', category: 'AFL' };
  assert.equal(await slugFor('each-way-calculator', punterGang), 'each-way-calculator-2');
});
