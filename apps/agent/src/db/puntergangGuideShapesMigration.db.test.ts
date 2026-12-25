// Migration 033 against a database of this file's own: built up to 032 with a
// PunterGang row as its seed wrote it then (question-led among its shapes),
// and migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const PUNTERGANG_GUIDE_SHAPES_MIGRATION = '033_puntergang_guide_shapes.sql';

const scratch = scratchDatabase('agent_puntergang_guide_shapes');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');

/** PunterGang's platform row as the seed wrote it before 033, from SleekDrops' row for the columns 033 leaves alone. */
async function insertPunterGangBeforeGuideShapes(): Promise<void> {
  await q(
    `INSERT INTO platforms
       (id, name, byline_name, brand_text, audience, categories, post_types, article_shapes,
        editorial_rules, monetisation, blocked_link_domains, blocked_topics, scout_queries,
        agent_goals, publish_target)
     SELECT 'peakodds', 'PunterGang', 'PunterGang Editorial Team', brand_text, audience, '["AFL"]',
            '["article", "guide", "preview"]',
            '["match-preview", "round-roundup", "player-markets", "question-led"]',
            editorial_rules, 'betting', blocked_link_domains, blocked_topics, scout_queries, agent_goals,
            publish_target || '{"githubRepoEnv": "PEAKODDS_GITHUB_REPO", "siteUrlEnv": "PEAKODDS_SITE_URL", "dispatchEventType": "peakodds-content-updated"}'::jsonb
       FROM platforms WHERE id = 'sleekdrops'`,
  );
}

async function storedShapes(): Promise<Record<string, string[]>> {
  const rows = await q<{ id: string; article_shapes: string[] }>('SELECT id, article_shapes FROM platforms ORDER BY id');
  return Object.fromEntries(rows.map((row) => [row.id, row.article_shapes]));
}

let sleekdropsBefore: string[] = [];

before(async () => {
  if (!reachable) return;
  await migrate({ before: PUNTERGANG_GUIDE_SHAPES_MIGRATION });
  await insertPunterGangBeforeGuideShapes();
  sleekdropsBefore = (await storedShapes()).sleekdrops;
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('PunterGang offers its own guide shapes in place of the shopping question chain', { skip }, async () => {
  const shapes = await storedShapes();
  assert.deepEqual(shapes.peakodds, [
    'match-preview',
    'round-roundup',
    'player-markets',
    'punter-explainer',
    'punter-guide',
    'punter-questions',
    // Appended by 034, which runs after this one.
    'myth-buster',
  ]);
  assert.deepEqual(shapes.peakodds, peakoddsSeed.platform.articleShapes, 'the live row matches what a fresh seed writes');
});

test("SleekDrops' shapes are left exactly as they were", { skip }, async () => {
  const shapes = await storedShapes();
  assert.ok(sleekdropsBefore.includes('question-led'));
  assert.deepEqual(shapes.sleekdrops, sleekdropsBefore);
});

test('running the migration again changes nothing', { skip }, async () => {
  const sql = readFileSync(new URL(`./migrations/${PUNTERGANG_GUIDE_SHAPES_MIGRATION}`, import.meta.url), 'utf8');
  const migrated = await storedShapes();
  await q(sql);
  assert.deepEqual(await storedShapes(), migrated);
});
