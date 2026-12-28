// Migration 041 against a database of this file's own: built up to 040 with a
// PunterGang row whose profile carries the assemble goal its seed wrote, and
// migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const RETIRE_ASSEMBLE_GOAL_MIGRATION = '041_retire_assemble_goal.sql';

/** The two assemble goals the PunterGang seed ever wrote, oldest first. */
const FIRST_SEEDED_GOAL =
  'Reject the article on any bookmaker link, certainty phrase or inducement term, then append the edition footer.';
const SEEDED_GOAL =
  'Reject the article on any direct bookmaker link, any bookmaker named outside a /go/ link editors attached to that bookmaker, any link to an offshore operator, any certainty phrase or inducement term, then append the edition footer.';

const scratch = scratchDatabase('agent_retire_assemble_goal');
if (reachable) await scratch.create();
// The pool binds its target when first imported, so it keeps the scratch
// database once withEnv restores DATABASE_URL.
const { pool, q } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('./pool.js'));
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { peakoddsSeed } = await import('../platform/peakodds/index.js');

interface StoredProfile {
  agent_goals: Record<string, string>;
  scout_queries: string[];
  version: number;
  author: string;
  profile: { agent_goals: Record<string, string>; scout_queries: string[] };
}

/**
 * Put PunterGang's row and its only profile version back as the seed wrote
 * them before 041, carrying `assemble` as its assemble goal.
 */
async function restoreBeforeRetirement(assemble: string): Promise<void> {
  const goals = { ...peakoddsSeed.platform.agentGoals, assemble };
  await q('UPDATE platforms SET profile_version = NULL WHERE id = $1', ['peakodds']);
  await q('DELETE FROM platform_profile_versions WHERE platform_id = $1 AND version > 1', ['peakodds']);
  await q(
    `UPDATE platform_profile_versions SET profile = jsonb_set(profile, '{agent_goals}', $2::jsonb)
      WHERE platform_id = $1 AND version = 1`,
    ['peakodds', JSON.stringify(goals)],
  );
  await q(
    `UPDATE platforms
        SET agent_goals = $2::jsonb,
            profile_version = (SELECT id FROM platform_profile_versions WHERE platform_id = $1 AND version = 1)
      WHERE id = $1`,
    ['peakodds', JSON.stringify(goals)],
  );
}

async function stored(platformId: string): Promise<StoredProfile> {
  const [row] = await q<StoredProfile>(
    `SELECT p.agent_goals, p.scout_queries, v.version, v.author, v.profile
       FROM platforms p JOIN platform_profile_versions v ON v.id = p.profile_version
      WHERE p.id = $1`,
    [platformId],
  );
  return row;
}

async function firstVersionAssembleGoal(): Promise<string | null> {
  const [row] = await q<{ assemble: string | null }>(
    `SELECT profile->'agent_goals'->>'assemble' AS assemble FROM platform_profile_versions
      WHERE platform_id = 'peakodds' AND version = 1`,
  );
  return row.assemble;
}

const runMigration = () =>
  q(readFileSync(new URL(`./migrations/${RETIRE_ASSEMBLE_GOAL_MIGRATION}`, import.meta.url), 'utf8'));

let sleekdropsBefore: StoredProfile;

before(async () => {
  if (!reachable) return;
  await migrate({ before: RETIRE_ASSEMBLE_GOAL_MIGRATION });
  await seedPlatforms();
  await restoreBeforeRetirement(SEEDED_GOAL);
  sleekdropsBefore = await stored('sleekdrops');
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('the seeded assemble goal is removed in a new profile version, and nothing else changes', { skip }, async () => {
  const peakodds = await stored('peakodds');
  assert.equal(peakodds.version, 2, 'a new profile version');
  assert.equal(peakodds.author, 'SLE-839');
  assert.deepEqual(peakodds.agent_goals, peakoddsSeed.platform.agentGoals, 'every other goal as seeded');
  assert.deepEqual(peakodds.profile.agent_goals, peakodds.agent_goals, 'the version records what is in force');
  assert.deepEqual(peakodds.scout_queries, peakoddsSeed.platform.scoutQueries);
  assert.deepEqual(peakodds.profile.scout_queries, peakoddsSeed.platform.scoutQueries);
});

test('the earlier version keeps the assemble goal it was saved with', { skip }, async () => {
  assert.equal(await firstVersionAssembleGoal(), SEEDED_GOAL);
});

test("SleekDrops' row and profile are left exactly as they were", { skip }, async () => {
  assert.deepEqual(await stored('sleekdrops'), sleekdropsBefore);
});

test('running the migration again adds no version', { skip }, async () => {
  const migrated = await stored('peakodds');
  await runMigration();
  assert.deepEqual(await stored('peakodds'), migrated);
});

test('the assemble goal the first seed wrote is removed too', { skip }, async () => {
  await restoreBeforeRetirement(FIRST_SEEDED_GOAL);
  await runMigration();
  const peakodds = await stored('peakodds');
  assert.equal(peakodds.version, 2);
  assert.deepEqual(peakodds.agent_goals, peakoddsSeed.platform.agentGoals);
  assert.equal(await firstVersionAssembleGoal(), FIRST_SEEDED_GOAL);
});

test('an assemble goal an operator edited stays, with no new version', { skip }, async () => {
  const edited = 'Reject any article that names a bookmaker, in my words.';
  await restoreBeforeRetirement(edited);
  await runMigration();
  const peakodds = await stored('peakodds');
  assert.equal(peakodds.version, 1);
  assert.equal(peakodds.agent_goals.assemble, edited);
  assert.equal(peakodds.profile.agent_goals.assemble, edited);
});
