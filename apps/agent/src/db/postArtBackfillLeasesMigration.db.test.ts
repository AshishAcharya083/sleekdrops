// Migration 043 against a database of this file's own: the post art backfill
// lease table, its constraints, its comments and its Data API lockdown.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const POST_ART_BACKFILL_LEASES_MIGRATION = '043_post_art_backfill_leases.sql';

const scratch = scratchDatabase('agent_post_art_backfill_leases_migration');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { asAnon, ensureDataApiRoles, sqlState } = await import('./testFixtures.js');

before(async () => {
  if (!reachable) return;
  await ensureDataApiRoles();
  await migrate();
  await seedPlatforms();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('a backfill lease is claimed by a copy with its lapse time, or by none, for a known platform', { skip }, async () => {
  assert.equal(
    await sqlState(`INSERT INTO post_art_backfill_leases (platform_id, claimed_by) VALUES ('peakodds', 'copy-a')`),
    '23514',
  );
  assert.equal(await sqlState(`INSERT INTO post_art_backfill_leases (platform_id) VALUES ('no-such-platform')`), '23503');
  await q(`INSERT INTO post_art_backfill_leases (platform_id) VALUES ('peakodds')`);
  assert.equal(await sqlState(`INSERT INTO post_art_backfill_leases (platform_id) VALUES ('peakodds')`), '23505');
  await q('DELETE FROM post_art_backfill_leases');
});

const INSUFFICIENT_PRIVILEGE = '42501';
const isInsufficientPrivilege = (err: unknown): boolean =>
  err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE;

test("the site's publishable key cannot read or write the backfill leases", { skip }, async () => {
  await assert.rejects(asAnon('SELECT 1 FROM post_art_backfill_leases'), isInsufficientPrivilege);
  await assert.rejects(asAnon('DELETE FROM post_art_backfill_leases'), isInsufficientPrivilege);
  assert.deepEqual(await q(`SELECT relrowsecurity FROM pg_class WHERE relname = 'post_art_backfill_leases'`), [
    { relrowsecurity: true },
  ]);
});

test('the table and every column are described, and every constraint is named', { skip }, async () => {
  const [table] = await q<{ comment: string | null }>(`SELECT obj_description('post_art_backfill_leases'::regclass) comment`);
  assert.ok(table.comment);
  const columns = await q<{ column_name: string; comment: string | null }>(
    `SELECT column_name, col_description('post_art_backfill_leases'::regclass, ordinal_position) comment
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'post_art_backfill_leases'`,
  );
  assert.equal(columns.length, 4);
  for (const column of columns) assert.ok(column.comment, `${column.column_name} has no comment`);
  const constraints = await q<{ conname: string }>(
    `SELECT conname FROM pg_constraint WHERE conrelid = 'post_art_backfill_leases'::regclass ORDER BY conname`,
  );
  assert.deepEqual(
    constraints.map(({ conname }) => conname),
    ['post_art_backfill_leases_claim_check', 'post_art_backfill_leases_platform_id_fkey', 'post_art_backfill_leases_platform_id_pkey'],
  );
});

test('running the migration again changes nothing', { skip }, async () => {
  await q(`INSERT INTO post_art_backfill_leases (platform_id, claimed_by, lease_expires_at) VALUES ('peakodds', 'copy-a', now())`);
  await q(readFileSync(new URL(`./migrations/${POST_ART_BACKFILL_LEASES_MIGRATION}`, import.meta.url), 'utf8'));
  assert.deepEqual(await q('SELECT platform_id, claimed_by FROM post_art_backfill_leases'), [
    { platform_id: 'peakodds', claimed_by: 'copy-a' },
  ]);
});
