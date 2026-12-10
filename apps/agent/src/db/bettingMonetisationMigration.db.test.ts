// Migration 025 against a database of this file's own: built up to 024 with a
// PeakOdds row as its seed wrote it then ('none'), and migrated.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';
import { MONETISATION_MODES } from '../platform/types.js';

const BETTING_MONETISATION_MIGRATION = '025_betting_monetisation.sql';

const scratch = scratchDatabase('agent_betting_monetisation');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { checkConstraintValues, insertPeakOddsBeforeBetting, sqlState } = await import('./testFixtures.js');

before(async () => {
  if (!reachable) return;
  await migrate({ before: BETTING_MONETISATION_MIGRATION });
  await insertPeakOddsBeforeBetting();
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** The platforms monetisation CHECK's allowed values, and every platform's stored mode. */
async function monetisationSnapshot(): Promise<{ modes: string[]; rows: Array<{ id: string; monetisation: string }> }> {
  return { modes: await checkConstraintValues('platforms', 'platforms_monetisation_check'), rows: await storedModes() };
}

async function storedModes(): Promise<Array<{ id: string; monetisation: string }>> {
  return q('SELECT id, monetisation FROM platforms ORDER BY id');
}

test('the database allows exactly the monetisation modes the agent knows', { skip }, async () => {
  assert.deepEqual(await checkConstraintValues('platforms', 'platforms_monetisation_check'), [...MONETISATION_MODES]);
});

test('PeakOdds earns through betting links after the upgrade, and SleekDrops through Amazon', { skip }, async () => {
  assert.deepEqual(await storedModes(), [
    { id: 'peakodds', monetisation: 'betting' },
    { id: 'sleekdrops', monetisation: 'amazon' },
  ]);
});

test('a monetisation mode the agent does not know is still refused', { skip }, async () => {
  assert.equal(await sqlState(`UPDATE platforms SET monetisation = 'bookmaker' WHERE id = 'peakodds'`), '23514');
  assert.deepEqual((await storedModes())[0], { id: 'peakodds', monetisation: 'betting' });
});

test('running the migration again changes nothing', { skip }, async () => {
  const sql = readFileSync(new URL(`./migrations/${BETTING_MONETISATION_MIGRATION}`, import.meta.url), 'utf8');
  const migrated = await monetisationSnapshot();
  await q(sql);
  assert.deepEqual(await monetisationSnapshot(), migrated);
});
