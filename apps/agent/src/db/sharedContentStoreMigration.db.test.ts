// Migration 022 against a database of this file's own: built up to 021 with
// SleekDrops' posts and affiliate links in 019's slug-keyed shape, then
// migrated, then given PeakOdds as the boot step seeds it. The Data API roles
// are cluster-wide, so they are created when missing and left in place, and
// 019's lockdown runs here as it does on Supabase.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const SHARED_CONTENT_MIGRATION = '022_shared_content_store.sql';

const scratch = scratchDatabase('agent_shared_content');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { insertPost } = await import('./testFixtures.js');

const LEGACY_POST = 'best-anc-headphones';
const LEGACY_LINK = 'sony-wh-1000xm6';

async function ensureDataApiRoles(): Promise<void> {
  for (const role of ['anon', 'authenticated']) {
    await q(
      `DO $$
       BEGIN
         CREATE ROLE ${role} NOLOGIN;
       EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
       END $$`,
    );
  }
}

/** SleekDrops' content as 019 held it, before anything said whose it was. */
async function seedSlugKeyedContent(): Promise<void> {
  await q(
    `INSERT INTO posts (slug, status, title, category, post_type, author, pub_date, frontmatter_json, body_md)
     VALUES ($1, 'published', 'The best ANC headphones', 'Tech', 'roundup', 'desk', '2026-09-14',
             '{"title": "The best ANC headphones"}', $2),
            ('quiet-commutes-draft', 'draft', 'Quiet commutes', 'Travel', 'guide', 'desk', '2026-09-15',
             '{"title": "Quiet commutes"}', 'Draft body.')`,
    [LEGACY_POST, `The [Sony WH-1000XM6](/go/${LEGACY_LINK}) is the one.`],
  );
  await q(
    `INSERT INTO affiliate_links (slug, default_url, note)
     VALUES ($1, 'https://www.amazon.com.au/s?k=Sony%20WH-1000XM6', 'Sony WH-1000XM6, used by best-anc-headphones')`,
    [LEGACY_LINK],
  );
}

before(async () => {
  if (!reachable) return;
  await ensureDataApiRoles();
  await migrate({ before: SHARED_CONTENT_MIGRATION });
  await seedSlugKeyedContent();
  await migrate();
  await seedPlatforms();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** The Postgres error code a statement fails with. */
async function failureCode(sql: string, params: unknown[] = []): Promise<string> {
  try {
    await q(sql, params);
  } catch (err) {
    if (err instanceof pg.DatabaseError && err.code) return err.code;
    throw err;
  }
  assert.fail(`expected the statement to fail: ${sql}`);
}

const CHECK_VIOLATION = '23514';
const FOREIGN_KEY_VIOLATION = '23503';
const NOT_NULL_VIOLATION = '23502';
const UNIQUE_VIOLATION = '23505';

test('existing posts belong to SleekDrops Australia and existing links to every SleekDrops edition', { skip }, async () => {
  const posts = await q<{ slug: string; platform_id: string; edition_id: string }>(
    'SELECT slug, platform_id, edition_id FROM posts ORDER BY slug',
  );
  assert.deepEqual(posts, [
    { slug: LEGACY_POST, platform_id: 'sleekdrops', edition_id: 'au' },
    { slug: 'quiet-commutes-draft', platform_id: 'sleekdrops', edition_id: 'au' },
  ]);
  const links = await q('SELECT slug, platform_id, edition_id FROM affiliate_links');
  assert.deepEqual(links, [{ slug: LEGACY_LINK, platform_id: 'sleekdrops', edition_id: null }]);
});

test('both tables are keyed by platform and slug', { skip }, async () => {
  const keys = await q<{ table: string; key: string }>(
    `SELECT conrelid::regclass::text "table", pg_get_constraintdef(oid) key
       FROM pg_constraint
      WHERE conrelid IN ('posts'::regclass, 'affiliate_links'::regclass) AND contype = 'p'
      ORDER BY 1`,
  );
  assert.deepEqual(keys, [
    { table: 'affiliate_links', key: 'PRIMARY KEY (platform_id, slug)' },
    { table: 'posts', key: 'PRIMARY KEY (platform_id, slug)' },
  ]);
});

test('another platform owns a post and a link of the same slug without touching SleekDrops', { skip }, async () => {
  await insertPost(q, { platform_id: 'peakodds', edition_id: 'global', slug: LEGACY_POST, category: 'AFL' });
  await q(
    "INSERT INTO affiliate_links (platform_id, slug, default_url) VALUES ('peakodds', $1, 'https://peakodds.example/')",
    [LEGACY_LINK],
  );

  const posts = await q('SELECT platform_id, category FROM posts WHERE slug = $1 ORDER BY platform_id', [LEGACY_POST]);
  assert.deepEqual(posts, [
    { platform_id: 'peakodds', category: 'AFL' },
    { platform_id: 'sleekdrops', category: 'Tech' },
  ]);
  const links = await q('SELECT platform_id, default_url FROM affiliate_links WHERE slug = $1 ORDER BY platform_id', [
    LEGACY_LINK,
  ]);
  assert.deepEqual(links, [
    { platform_id: 'peakodds', default_url: 'https://peakodds.example/' },
    { platform_id: 'sleekdrops', default_url: 'https://www.amazon.com.au/s?k=Sony%20WH-1000XM6' },
  ]);

  assert.equal(
    await failureCode(
      "INSERT INTO affiliate_links (platform_id, slug, default_url) VALUES ('sleekdrops', $1, 'https://example.com/')",
      [LEGACY_LINK],
    ),
    UNIQUE_VIOLATION,
    'one platform still has one row per slug',
  );
});

test("a post's category must be one of its own platform's", { skip }, async () => {
  const code = await failureCode(
    `INSERT INTO posts (platform_id, edition_id, slug, status, title, category, post_type, author, pub_date,
                        frontmatter_json, body_md)
     VALUES ('sleekdrops', 'au', 'afl-on-sleekdrops', 'published', 'AFL', 'AFL', 'article', 'desk', '2026-09-14',
             '{}', 'Body.')`,
  );
  assert.equal(code, CHECK_VIOLATION);

  await insertPost(q, { platform_id: 'peakodds', edition_id: 'au', slug: 'grand-final-preview', category: 'AFL' });
  assert.equal(
    await failureCode("UPDATE posts SET category = 'Tech' WHERE platform_id = 'peakodds' AND slug = 'grand-final-preview'"),
    CHECK_VIOLATION,
    'an edit made after the insert is checked too',
  );
  await assert.rejects(
    q("UPDATE posts SET category = 'Tech' WHERE platform_id = 'peakodds' AND slug = 'grand-final-preview'"),
    /category Tech is not one of platform peakodds's categories/,
  );
});

test('a row names an existing edition of its own platform, and a post always names one', { skip }, async () => {
  assert.equal(
    await failureCode(
      `INSERT INTO posts (platform_id, edition_id, slug, status, title, category, post_type, author, pub_date,
                          frontmatter_json, body_md)
       VALUES ('sleekdrops', 'global', 'no-such-edition', 'published', 'x', 'Tech', 'article', 'desk', '2026-09-14',
               '{}', 'Body.')`,
    ),
    FOREIGN_KEY_VIOLATION,
    'SleekDrops has no global edition',
  );
  assert.equal(
    await failureCode(
      "INSERT INTO affiliate_links (platform_id, edition_id, slug, default_url) VALUES ('sleekdrops', 'global', 'x', 'https://example.com/')",
    ),
    FOREIGN_KEY_VIOLATION,
  );
  assert.equal(
    await failureCode(
      `INSERT INTO posts (platform_id, slug, status, title, category, post_type, author, pub_date,
                          frontmatter_json, body_md)
       VALUES ('sleekdrops', 'no-edition', 'published', 'x', 'Tech', 'article', 'desk', '2026-09-14', '{}', 'Body.')`,
    ),
    NOT_NULL_VIOLATION,
  );
});

test('a write that names no platform fails rather than landing on SleekDrops', { skip }, async () => {
  assert.equal(
    await failureCode("INSERT INTO affiliate_links (slug, default_url) VALUES ('unowned', 'https://example.com/')"),
    NOT_NULL_VIOLATION,
  );
});

test("019's status and post type checks still hold", { skip }, async () => {
  for (const [column, value] of [
    ['status', 'live'],
    ['post_type', 'listicle'],
  ]) {
    await assert.rejects(
      insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: `bad-${column}`, [column]: value }),
      (err: unknown) => err instanceof pg.DatabaseError && err.code === CHECK_VIOLATION,
    );
  }
});

test('an insert keeps the timestamps it names, and an update still stamps updated_at', { skip }, async () => {
  const stamp = '2026-01-02T03:04:05.000Z';
  await q(
    `INSERT INTO posts (platform_id, edition_id, slug, status, title, category, post_type, author, pub_date,
                        frontmatter_json, body_md, created_at, updated_at)
     VALUES ('sleekdrops', 'au', 'timestamped', 'published', 'x', 'Home', 'article', 'desk', '2026-01-02',
             '{}', 'Body.', $1, $1)`,
    [stamp],
  );
  const [inserted] = await q<{ created_at: Date; updated_at: Date }>(
    "SELECT created_at, updated_at FROM posts WHERE platform_id = 'sleekdrops' AND slug = 'timestamped'",
  );
  assert.equal(inserted.created_at.toISOString(), stamp);
  assert.equal(inserted.updated_at.toISOString(), stamp);

  await q("UPDATE posts SET title = 'y' WHERE platform_id = 'sleekdrops' AND slug = 'timestamped'");
  const [updated] = await q<{ updated_at: Date }>(
    "SELECT updated_at FROM posts WHERE platform_id = 'sleekdrops' AND slug = 'timestamped'",
  );
  assert.ok(updated.updated_at.getTime() > Date.parse(stamp));
});

/** Rows as the Data API reads them with the site's publishable key. */
async function asAnon<T extends pg.QueryResultRow>(sql: string): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE anon');
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

test("the site's publishable key still reads only published posts, and can filter them by platform", { skip }, async () => {
  const sleekdrops = await asAnon<{ slug: string }>(
    "SELECT slug FROM posts WHERE platform_id = 'sleekdrops' ORDER BY slug",
  );
  assert.ok(sleekdrops.some((row) => row.slug === LEGACY_POST));
  assert.ok(!sleekdrops.some((row) => row.slug === 'quiet-commutes-draft'), 'a draft stays hidden');

  const links = await asAnon<{ slug: string }>("SELECT slug FROM affiliate_links WHERE platform_id = 'sleekdrops'");
  assert.ok(links.some((row) => row.slug === LEGACY_LINK));

  await assert.rejects(
    asAnon("UPDATE posts SET title = 'x'"),
    (err: unknown) => err instanceof pg.DatabaseError && err.code === '42501',
  );
});

/** Every constraint, trigger, column and comment of the two tables, and their rows. */
async function contentSchemaSnapshot(): Promise<unknown> {
  return {
    constraints: await q(
      `SELECT conrelid::regclass::text t, conname, pg_get_constraintdef(oid) def FROM pg_constraint
        WHERE conrelid IN ('posts'::regclass, 'affiliate_links'::regclass) ORDER BY 1, 2`,
    ),
    triggers: await q(
      `SELECT tgrelid::regclass::text t, tgname, pg_get_triggerdef(oid) def FROM pg_trigger
        WHERE tgrelid IN ('posts'::regclass, 'affiliate_links'::regclass) AND NOT tgisinternal ORDER BY 1, 2`,
    ),
    columns: await q(
      `SELECT table_name, column_name, is_nullable, column_default,
              col_description((table_schema || '.' || table_name)::regclass, ordinal_position::int) comment
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ('posts', 'affiliate_links') ORDER BY 1, 2`,
    ),
    tableComments: await q(
      "SELECT obj_description('posts'::regclass) posts, obj_description('affiliate_links'::regclass) links",
    ),
    posts: await q('SELECT platform_id, slug, edition_id, category FROM posts ORDER BY 1, 2'),
    links: await q('SELECT platform_id, slug, edition_id FROM affiliate_links ORDER BY 1, 2'),
  };
}

test('applying 022 again to a database that already has it changes nothing', { skip }, async () => {
  const before = await contentSchemaSnapshot();
  const sql = readFileSync(new URL(`./migrations/${SHARED_CONTENT_MIGRATION}`, import.meta.url), 'utf8');
  await pool.query(sql);
  assert.deepEqual(await contentSchemaSnapshot(), before);
});
