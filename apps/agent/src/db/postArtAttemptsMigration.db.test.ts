// Migration 044 against a database of this file's own: the post art attempt
// table, its constraints, its comments and its Data API lockdown.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const POST_ART_ATTEMPTS_MIGRATION = '044_post_art_attempts.sql';

const scratch = scratchDatabase('agent_post_art_attempts_migration');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { asAnon, ensureDataApiRoles, insertPost, sqlState } = await import('./testFixtures.js');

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

test('an attempt belongs to one existing post, and goes when the post does', { skip }, async () => {
  await insertPost(q, { platform_id: 'peakodds', edition_id: 'au', slug: 'a-post' });
  assert.equal(await sqlState(`INSERT INTO post_art_attempts (platform_id, slug) VALUES ('peakodds', 'no-such-post')`), '23503');
  await q(`INSERT INTO post_art_attempts (platform_id, slug) VALUES ('peakodds', 'a-post')`);
  assert.equal(await sqlState(`INSERT INTO post_art_attempts (platform_id, slug) VALUES ('peakodds', 'a-post')`), '23505');

  await q(`DELETE FROM posts WHERE platform_id = 'peakodds' AND slug = 'a-post'`);
  assert.deepEqual(await q('SELECT slug FROM post_art_attempts'), []);
});

const INSUFFICIENT_PRIVILEGE = '42501';
const isInsufficientPrivilege = (err: unknown): boolean =>
  err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE;

test("the site's publishable key cannot read or write the art attempts", { skip }, async () => {
  await assert.rejects(asAnon('SELECT 1 FROM post_art_attempts'), isInsufficientPrivilege);
  await assert.rejects(asAnon('DELETE FROM post_art_attempts'), isInsufficientPrivilege);
  assert.deepEqual(await q(`SELECT relrowsecurity FROM pg_class WHERE relname = 'post_art_attempts'`), [
    { relrowsecurity: true },
  ]);
});

test('the table and every column are described, and every constraint is named', { skip }, async () => {
  const [table] = await q<{ comment: string | null }>(`SELECT obj_description('post_art_attempts'::regclass) comment`);
  assert.ok(table.comment);
  const columns = await q<{ column_name: string; comment: string | null }>(
    `SELECT column_name, col_description('post_art_attempts'::regclass, ordinal_position) comment
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'post_art_attempts'`,
  );
  assert.equal(columns.length, 3);
  for (const column of columns) assert.ok(column.comment, `${column.column_name} has no comment`);
  const constraints = await q<{ conname: string }>(
    `SELECT conname FROM pg_constraint WHERE conrelid = 'post_art_attempts'::regclass ORDER BY conname`,
  );
  assert.deepEqual(
    constraints.map(({ conname }) => conname),
    ['post_art_attempts_platform_id_slug_fkey', 'post_art_attempts_platform_id_slug_pkey'],
  );
});

test('running the migration again changes nothing', { skip }, async () => {
  await insertPost(q, { platform_id: 'peakodds', edition_id: 'au', slug: 'kept-post' });
  await q(`INSERT INTO post_art_attempts (platform_id, slug) VALUES ('peakodds', 'kept-post')`);
  await q(readFileSync(new URL(`./migrations/${POST_ART_ATTEMPTS_MIGRATION}`, import.meta.url), 'utf8'));
  assert.deepEqual(await q('SELECT platform_id, slug FROM post_art_attempts'), [{ platform_id: 'peakodds', slug: 'kept-post' }]);
});
