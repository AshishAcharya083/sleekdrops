// Migration 034 against a database of this file's own: built up to 033 with a
// PunterGang row as its seed wrote it then (no myth-buster shape, fixture-only
// goals and scout queries, profile version 1), and migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const PUNTERGANG_EXPLAINERS_MIGRATION = '034_puntergang_explainers.sql';

const scratch = scratchDatabase('agent_puntergang_explainers');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');

/** The goals and platform scout queries the PunterGang seed wrote before 034. */
const SEEDED_GOALS = {
  scout:
    'Find upcoming team and individual sport fixtures, rounds and player or award markets worth a preview, each with a confirmed start time from a dated source. Never racing, never futures or market movers, never bookmaker reviews, promotions or calculators.',
  keyword:
    'Target the queries a punter types before a game ("<team> v <team> tips", "<round> preview"), never bookmaker, bonus or promo-code queries.',
  angle: 'Find the one fact the market may be underrating, and say plainly how it could be wrong.',
};
const SEEDED_QUERIES = [
  'major sporting fixtures this weekend team news and injuries',
  'player award markets favourites this season',
  'sports betting explainer questions punters ask',
];
const SHAPES_AFTER_033 = [
  'match-preview',
  'round-roundup',
  'player-markets',
  'punter-explainer',
  'punter-guide',
  'punter-questions',
];

interface StoredProfile {
  article_shapes: string[];
  agent_goals: Record<string, string>;
  scout_queries: string[];
  version: number;
  author: string;
  profile: { agent_goals: Record<string, string>; scout_queries: string[] };
}

/**
 * Put PunterGang's row and its profile back as the seed wrote them before 034,
 * with `goalEdits` standing in for goals an operator changed since.
 */
async function restoreBeforeExplainers(goalEdits: Record<string, string> = {}): Promise<void> {
  const goals = { ...peakoddsSeed.platform.agentGoals, ...SEEDED_GOALS, ...goalEdits };
  await q('UPDATE platforms SET profile_version = NULL WHERE id = $1', ['peakodds']);
  await q('DELETE FROM platform_profile_versions WHERE platform_id = $1 AND version > 1', ['peakodds']);
  await q(
    `UPDATE platform_profile_versions
        SET profile = profile || jsonb_build_object('agent_goals', $2::jsonb, 'scout_queries', $3::jsonb)
      WHERE platform_id = $1 AND version = 1`,
    ['peakodds', JSON.stringify(goals), JSON.stringify(SEEDED_QUERIES)],
  );
  await q(
    `UPDATE platforms
        SET article_shapes = $2::jsonb, agent_goals = $3::jsonb, scout_queries = $4::jsonb,
            profile_version = (SELECT id FROM platform_profile_versions WHERE platform_id = $1 AND version = 1)
      WHERE id = $1`,
    ['peakodds', JSON.stringify(SHAPES_AFTER_033), JSON.stringify(goals), JSON.stringify(SEEDED_QUERIES)],
  );
}

async function stored(platformId: string): Promise<StoredProfile> {
  const [row] = await q<StoredProfile>(
    `SELECT p.article_shapes, p.agent_goals, p.scout_queries, v.version, v.author, v.profile
       FROM platforms p JOIN platform_profile_versions v ON v.id = p.profile_version
      WHERE p.id = $1`,
    [platformId],
  );
  return row;
}

const runMigration = () =>
  q(readFileSync(new URL(`./migrations/${PUNTERGANG_EXPLAINERS_MIGRATION}`, import.meta.url), 'utf8'));

let sleekdropsBefore: StoredProfile;

before(async () => {
  if (!reachable) return;
  await migrate({ before: PUNTERGANG_EXPLAINERS_MIGRATION });
  await seedPlatforms();
  await restoreBeforeExplainers();
  sleekdropsBefore = await stored('sleekdrops');
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('PunterGang offers the myth-busting shape and asks its scout for explainers, as a fresh seed would', { skip }, async () => {
  const peakodds = await stored('peakodds');
  assert.deepEqual(peakodds.article_shapes, peakoddsSeed.platform.articleShapes);
  assert.deepEqual(peakodds.agent_goals, peakoddsSeed.platform.agentGoals);
  assert.deepEqual(peakodds.scout_queries, peakoddsSeed.platform.scoutQueries);
  assert.equal(peakodds.version, 2, 'a new profile version');
  assert.equal(peakodds.author, 'SLE-691');
  assert.deepEqual(peakodds.profile.agent_goals, peakoddsSeed.platform.agentGoals, 'the version records what is in force');
  assert.deepEqual(peakodds.profile.scout_queries, peakoddsSeed.platform.scoutQueries);
});

test("SleekDrops' row and profile are left exactly as they were", { skip }, async () => {
  assert.deepEqual(await stored('sleekdrops'), sleekdropsBefore);
});

test('running the migration again changes nothing', { skip }, async () => {
  const migrated = await stored('peakodds');
  await runMigration();
  assert.deepEqual(await stored('peakodds'), migrated);
});

test('a goal an operator edited keeps its text while the seeded ones are replaced', { skip }, async () => {
  const edited = 'Find the one injury the market is slow to price.';
  await restoreBeforeExplainers({ angle: edited });
  await runMigration();
  const peakodds = await stored('peakodds');
  assert.equal(peakodds.agent_goals.angle, edited);
  assert.equal(peakodds.agent_goals.scout, peakoddsSeed.platform.agentGoals.scout);
  assert.equal(peakodds.agent_goals.keyword, peakoddsSeed.platform.agentGoals.keyword);
  assert.deepEqual(peakodds.profile.agent_goals, peakodds.agent_goals);
});

test('a profile with nothing left as seeded gets the shape and no new version', { skip }, async () => {
  const edits = { scout: 'Edited scout.', keyword: 'Edited keyword.', angle: 'Edited angle.' };
  await restoreBeforeExplainers(edits);
  await q(`UPDATE platforms SET scout_queries = '["edited query"]'::jsonb WHERE id = 'peakodds'`);
  await q(
    `UPDATE platform_profile_versions SET profile = profile || '{"scout_queries": ["edited query"]}'::jsonb
      WHERE platform_id = 'peakodds' AND version = 1`,
  );
  await runMigration();
  const peakodds = await stored('peakodds');
  assert.equal(peakodds.version, 1);
  assert.deepEqual(peakodds.scout_queries, ['edited query']);
  assert.equal(peakodds.agent_goals.scout, edits.scout);
  assert.deepEqual(peakodds.article_shapes, peakoddsSeed.platform.articleShapes);
});
