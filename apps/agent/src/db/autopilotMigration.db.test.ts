// Migration 035 against a database of this file's own: built up to 034 with
// the rows the release before it left - a site on its daily switch, one off
// it, and articles stopped for different reasons - and migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const AUTOPILOT_MIGRATION = '035_autopilot.sql';

const scratch = scratchDatabase('agent_autopilot_migration');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { getSetting, pool, q, setSetting } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { checkConstraintValues, insertArticle, sqlState } = await import('./testFixtures.js');
const { FAILURE_CLASSES } = await import('../pipeline/failures.js');

const THIN = 'Evidence is too thin to write a guide from: owner reviews 0/3.';

/** Articles as the release before 035 filed them, by the title each is looked up by. */
const FILED: Record<string, { stage: string; status: string; failure_class: string | null; error: string | null }> = {
  'thin evidence': { stage: 'research', status: 'failed', failure_class: 'genuine', error: THIN },
  'no credential': { stage: 'research', status: 'failed', failure_class: 'genuine', error: 'Claude engine not configured' },
  'engine fault': { stage: 'research', status: 'failed', failure_class: 'transient', error: 'socket hang up' },
  'running again': { stage: 'research', status: 'queued', failure_class: null, error: null },
};

async function classes(): Promise<Record<string, string | null>> {
  const rows = await q<{ title: string; failure_class: string | null }>('SELECT title, failure_class FROM articles');
  return Object.fromEntries(rows.map((row) => [row.title, row.failure_class]));
}

const EXPECTED = { 'thin evidence': 'content', 'no credential': 'genuine', 'engine fault': 'transient', 'running again': null };

before(async () => {
  if (!reachable) return;
  await migrate({ before: AUTOPILOT_MIGRATION });
  await q(`INSERT INTO platforms (id, name, byline_name, brand_text, audience, categories, post_types, article_shapes,
                                  editorial_rules, monetisation, blocked_link_domains, blocked_topics, scout_queries,
                                  agent_goals, publish_target)
           SELECT other, other, byline_name, brand_text, audience, categories, post_types, article_shapes,
                  editorial_rules, monetisation, blocked_link_domains, blocked_topics, scout_queries, agent_goals, publish_target
             FROM platforms, unnest(ARRAY['switched-off', 'never-set']) AS other WHERE id = 'sleekdrops'`);
  await setSetting('sleekdrops', 'daily_auto_topic', true);
  await setSetting('switched-off', 'daily_auto_topic', false);
  for (const [title, fields] of Object.entries(FILED)) await insertArticle({ title, lease_expires_at: null, ...fields });
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** Each site's stored number, or null where it has none. */
async function perDay(): Promise<Array<number | null>> {
  return Promise.all(
    ['sleekdrops', 'switched-off', 'never-set'].map((id) => getSetting<number | null>(id, 'auto_articles_per_day', null)),
  );
}

test('a site on its daily switch keeps one article a day, and the others stay off', { skip }, async () => {
  assert.deepEqual(await perDay(), [1, 0, null]);
  assert.equal(await getSetting('sleekdrops', 'daily_auto_topic', false), true, 'the release being replaced still reads it');
});

test('only an article its evidence stopped is filed as turned down on its content', { skip }, async () => {
  assert.deepEqual(await classes(), EXPECTED);
});

test('an article is filed under the classes the pipeline has, or under none', { skip }, async () => {
  assert.deepEqual(await checkConstraintValues('articles', 'articles_failure_class_check'), [...FAILURE_CLASSES]);
  const file = "UPDATE articles SET failure_class = 'unheard-of' WHERE title = 'engine fault'";
  assert.equal(await sqlState(file), '23514', 'a check violation');
});

test('running the migration again changes nothing, a number saved since included', { skip }, async () => {
  await setSetting('sleekdrops', 'auto_articles_per_day', 4);
  await q(readFileSync(new URL(`./migrations/${AUTOPILOT_MIGRATION}`, import.meta.url), 'utf8'));
  assert.deepEqual(await perDay(), [4, 0, null]);
  assert.deepEqual(await classes(), EXPECTED);
});
