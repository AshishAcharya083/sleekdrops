// Migration 023 against a database of this file's own: built up to 022, when
// every platform still named a content database of its own, given a PeakOdds
// row as its seed wrote it then, and migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const SHARED_CONTENT_TARGET_MIGRATION = '023_publish_target_shared_content.sql';

const scratch = scratchDatabase('agent_publish_target_shared');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { insertPost } = await import('./testFixtures.js');
const { POST_TYPE_CATALOGUE } = await import('../content/catalogue.js');

/** PeakOdds' row as the seed wrote it while it published to a database of its own. */
async function seedPeakOddsWithOwnDatabase(): Promise<void> {
  await q(
    `INSERT INTO platforms
       (id, name, byline_name, brand_text, audience, categories, post_types, article_shapes,
        editorial_rules, monetisation, blocked_link_domains, blocked_topics, scout_queries,
        agent_goals, publish_target)
     SELECT 'peakodds', 'PeakOdds', byline_name, brand_text, audience, '["AFL"]', post_types,
            article_shapes, editorial_rules, 'none', blocked_link_domains, blocked_topics,
            scout_queries, agent_goals, $1::jsonb
       FROM platforms WHERE id = 'sleekdrops'`,
    [
      JSON.stringify({
        contentDatabaseUrlEnv: 'PEAKODDS_CONTENT_DATABASE_URL',
        githubRepoEnv: 'PEAKODDS_GITHUB_REPO',
        siteUrlEnv: 'PEAKODDS_SITE_URL',
        rebuildHookEnv: null,
        dispatchEventType: 'peakodds-content-updated',
      }),
    ],
  );
}

before(async () => {
  if (!reachable) return;
  await migrate({ before: SHARED_CONTENT_TARGET_MIGRATION });
  await seedPeakOddsWithOwnDatabase();
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

async function publishTargets(): Promise<Array<{ id: string; publish_target: Record<string, unknown> }>> {
  return q('SELECT id, publish_target FROM platforms ORDER BY id');
}

test('no platform names a content database of its own after the upgrade', { skip }, async () => {
  assert.deepEqual(await publishTargets(), [
    {
      id: 'peakodds',
      publish_target: {
        githubRepoEnv: 'PEAKODDS_GITHUB_REPO',
        siteUrlEnv: 'PEAKODDS_SITE_URL',
        rebuildHookEnv: null,
        dispatchEventType: 'peakodds-content-updated',
      },
    },
    {
      id: 'sleekdrops',
      publish_target: {
        githubRepoEnv: 'GITHUB_REPO',
        siteUrlEnv: 'SITE_URL',
        rebuildHookEnv: null,
        dispatchEventType: 'content-updated',
      },
    },
  ]);
});

test('a publish target that names a content database again is refused', { skip }, async () => {
  await assert.rejects(
    q(
      `UPDATE platforms SET publish_target = publish_target || '{"contentDatabaseUrlEnv": "PEAKODDS_CONTENT_DATABASE_URL"}'
        WHERE id = 'peakodds'`,
    ),
    (err: unknown) => err instanceof pg.DatabaseError && err.code === '23514',
  );
});

test('every post type the pipeline writes, PeakOdds previews included, is one the shared posts table takes', { skip }, async () => {
  for (const { id } of POST_TYPE_CATALOGUE) {
    await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: `post-type-${id}`, post_type: id });
  }
  await assert.rejects(
    insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: 'post-type-listicle', post_type: 'listicle' }),
    (err: unknown) => err instanceof pg.DatabaseError && err.code === '23514',
  );
});

/** The platforms and posts checks, every publish target, and the posts columns 023 adds with their comments. */
async function snapshot(): Promise<unknown> {
  return {
    checks: await q(
      `SELECT conname, pg_get_constraintdef(oid) def FROM pg_constraint
        WHERE conrelid IN ('platforms'::regclass, 'posts'::regclass) AND contype = 'c' ORDER BY 1`,
    ),
    publishTargetComment: await q(
      `SELECT col_description('platforms'::regclass, attnum) comment FROM pg_attribute
        WHERE attrelid = 'platforms'::regclass AND attname = 'publish_target'`,
    ),
    eventColumns: await q(
      `SELECT column_name, data_type, is_nullable,
              col_description('posts'::regclass, ordinal_position::int) comment
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'posts'
          AND column_name IN ('event_starts_at', 'odds_as_at')
        ORDER BY 1`,
    ),
    targets: await publishTargets(),
  };
}

test('applying 023 again to a database that already has it changes nothing', { skip }, async () => {
  const before = await snapshot();
  const sql = readFileSync(new URL(`./migrations/${SHARED_CONTENT_TARGET_MIGRATION}`, import.meta.url), 'utf8');
  await pool.query(sql);
  assert.deepEqual(await snapshot(), before);
});
