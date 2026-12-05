// The PeakOdds legacy post import against real databases: a scratch shared
// store migrated and seeded as boot leaves it, and per test a scratch legacy
// content database holding the README's hand-made posts table.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { reachable, scratchDatabase, skip, type ScratchDatabase } from '../../db/scratchDatabase.js';

const shared = scratchDatabase('agent_legacy_import_shared');
if (reachable) {
  await shared.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = shared.url;
}

const { pool, q } = await import('../../db/pool.js');
const { migrate } = await import('../../db/migrate.js');
const { seedPlatforms } = await import('../profiles.js');
const { insertPost } = await import('../../db/testFixtures.js');
const { recordingLogger } = await import('../../lib/recordingLogger.js');
const { importLegacyPeakoddsPosts } = await import('./legacyPostImport.js');

const legacyDatabases: ScratchDatabase[] = [];

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

after(async () => {
  await pool.end();
  if (!reachable) return;
  for (const database of legacyDatabases) await database.drop();
  await shared.drop();
});

async function onLegacy(url: string, sql: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

interface LegacyPost {
  slug: string;
  category?: string;
  edition_id?: string | null;
  frontmatter?: Record<string, unknown>;
}

/**
 * A legacy content database holding `posts` in the README's hand-made shape,
 * or with `laterColumns` the edition_id and updated_date the agent added to it since.
 */
async function legacyDatabase(posts: LegacyPost[], { laterColumns = false } = {}): Promise<string> {
  const database = scratchDatabase('agent_legacy_import_source');
  legacyDatabases.push(database);
  await database.create();
  await onLegacy(
    database.url,
    `CREATE TABLE posts (
       slug             TEXT PRIMARY KEY,
       status           TEXT NOT NULL,
       title            TEXT NOT NULL,
       category         TEXT NOT NULL,
       post_type        TEXT NOT NULL,
       author           TEXT NOT NULL,
       pub_date         DATE NOT NULL,
       frontmatter_json JSONB NOT NULL,
       body_md          TEXT NOT NULL,
       event_starts_at  TIMESTAMPTZ,
       odds_as_at       TIMESTAMPTZ,
       created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
       updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
     )${laterColumns ? '; ALTER TABLE posts ADD COLUMN edition_id TEXT, ADD COLUMN updated_date DATE' : ''}`,
  );
  for (const post of posts) {
    await onLegacy(
      database.url,
      `INSERT INTO posts (slug, status, title, category, post_type, author, pub_date, frontmatter_json, body_md,
                          event_starts_at, odds_as_at, created_at, updated_at${laterColumns ? ', edition_id, updated_date' : ''})
       VALUES ($1, 'published', $2, $3, 'article', 'desk', '2026-08-02', $4, $5,
               '2026-08-09T09:30:00Z', '2026-08-02T01:00:00Z',
               '2026-08-01T22:15:30.123456Z', '2026-08-02T03:45:00.654321Z'${laterColumns ? ", $6, '2026-08-03'" : ''})`,
      [
        post.slug,
        `Legacy ${post.slug}`,
        post.category ?? 'AFL',
        JSON.stringify(post.frontmatter ?? { title: `Legacy ${post.slug}` }),
        `Body of ${post.slug}.`,
        ...(laterColumns ? [post.edition_id ?? null] : []),
      ],
    );
  }
  return database.url;
}

interface SharedPost {
  platform_id: string;
  edition_id: string;
  slug: string;
  status: string;
  title: string;
  category: string;
  pub_date: string;
  updated_date: string | null;
  frontmatter_json: Record<string, unknown>;
  body_md: string;
  event_starts_at: string | null;
  odds_as_at: string | null;
  created_at: string;
  updated_at: string;
}

async function sharedPosts(slugs: string[]): Promise<SharedPost[]> {
  return q<SharedPost>(
    `SELECT platform_id, edition_id, slug, status, title, category, pub_date::text AS pub_date,
            updated_date::text AS updated_date,
            frontmatter_json, body_md,
            to_char(event_starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS event_starts_at,
            to_char(odds_as_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS odds_as_at,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS updated_at
       FROM posts WHERE slug = ANY($1::text[]) ORDER BY slug, platform_id`,
    [slugs],
  );
}

function uniqueSlug(name: string): string {
  return `${name}-${randomUUID().slice(0, 8)}`;
}

test('legacy posts land as PeakOdds posts under the edition their row or frontmatter records, dates kept', { skip }, async () => {
  const fromColumn = uniqueSlug('swans-v-giants-preview');
  const fromFrontmatter = uniqueSlug('arsenal-v-chelsea-preview');
  const sourceUrl = await legacyDatabase(
    [
      { slug: fromColumn, edition_id: 'au' },
      { slug: fromFrontmatter, category: 'Football', edition_id: null, frontmatter: { title: 'x', edition: 'global' } },
    ],
    { laterColumns: true },
  );
  const { log } = recordingLogger();

  const result = await importLegacyPeakoddsPosts({ sourceUrl, log });

  assert.deepEqual(result, { outcome: 'imported', read: 2, inserted: 2, already_present: 0, skipped: 0 });
  const [arsenal, swans] = await sharedPosts([fromColumn, fromFrontmatter]);
  assert.deepEqual(swans, {
    platform_id: 'peakodds',
    edition_id: 'au',
    slug: fromColumn,
    status: 'published',
    title: `Legacy ${fromColumn}`,
    category: 'AFL',
    pub_date: '2026-08-02',
    updated_date: '2026-08-03',
    frontmatter_json: { title: `Legacy ${fromColumn}` },
    body_md: `Body of ${fromColumn}.`,
    event_starts_at: '2026-08-09T09:30:00',
    odds_as_at: '2026-08-02T01:00:00',
    created_at: '2026-08-01T22:15:30.123456',
    updated_at: '2026-08-02T03:45:00.654321',
  });
  assert.equal(arsenal.platform_id, 'peakodds');
  assert.equal(arsenal.edition_id, 'global');
});

test('booting again copies nothing more and leaves the copied posts as they were', { skip }, async () => {
  const slugs = [uniqueSlug('nrl-round-preview'), uniqueSlug('brownlow-explainer')];
  const sourceUrl = await legacyDatabase(slugs.map((slug) => ({ slug, frontmatter: { edition: 'au' } })));
  const { log } = recordingLogger();
  await importLegacyPeakoddsPosts({ sourceUrl, log });
  const afterFirst = await sharedPosts(slugs);

  const again = await importLegacyPeakoddsPosts({ sourceUrl, log });

  assert.deepEqual(again, { outcome: 'imported', read: 2, inserted: 0, already_present: 2, skipped: 0 });
  assert.deepEqual(await sharedPosts(slugs), afterFirst);
});

test('a PeakOdds post already in the shared table is never overwritten, and a SleekDrops post of the same slug is untouched', { skip }, async () => {
  const publishedSince = uniqueSlug('ashes-preview');
  const sleekdropsSlug = uniqueSlug('best-anc-headphones');
  await insertPost(q, { platform_id: 'peakodds', edition_id: 'global', slug: publishedSince, title: 'Published since' });
  await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: sleekdropsSlug, title: 'SleekDrops own' });
  const before = await sharedPosts([publishedSince, sleekdropsSlug]);
  const sourceUrl = await legacyDatabase([
    { slug: publishedSince, frontmatter: { edition: 'au' } },
    { slug: sleekdropsSlug, frontmatter: { edition: 'au' } },
  ]);
  const { log } = recordingLogger();

  const result = await importLegacyPeakoddsPosts({ sourceUrl, log });

  assert.deepEqual(result, { outcome: 'imported', read: 2, inserted: 1, already_present: 1, skipped: 0 });
  const rows = await sharedPosts([publishedSince, sleekdropsSlug]);
  assert.deepEqual(
    rows.filter((row) => row.slug === publishedSince),
    before.filter((row) => row.slug === publishedSince),
  );
  assert.deepEqual(
    rows.filter((row) => row.platform_id === 'sleekdrops'),
    before.filter((row) => row.platform_id === 'sleekdrops'),
  );
  assert.deepEqual(
    rows.filter((row) => row.slug === sleekdropsSlug).map((row) => row.platform_id),
    ['peakodds', 'sleekdrops'],
  );
});

test('a post with no PeakOdds edition is skipped and named while the others land', { skip }, async () => {
  const noEdition = uniqueSlug('no-edition');
  const foreignEdition = uniqueSlug('uk-edition');
  const filed = uniqueSlug('filed');
  const sourceUrl = await legacyDatabase([
    { slug: noEdition },
    { slug: foreignEdition, frontmatter: { edition: 'uk' } },
    { slug: filed, frontmatter: { editionId: 'au' } },
  ]);
  const { log, lines } = recordingLogger();

  const result = await importLegacyPeakoddsPosts({ sourceUrl, log });

  assert.deepEqual(result, { outcome: 'imported', read: 3, inserted: 1, already_present: 0, skipped: 2 });
  assert.deepEqual(
    (await sharedPosts([noEdition, foreignEdition, filed])).map((row) => row.slug),
    [filed],
  );
  const skippedSlugs = lines.filter((line) => line.level === 'warn').map((line) => line.fields?.slug);
  assert.deepEqual(skippedSlugs.sort(), [noEdition, foreignEdition].sort());
});

test('a post the shared table refuses is logged with its slug and the rest still land', { skip }, async () => {
  const offBrand = uniqueSlug('robot-vacuum-review');
  const filed = uniqueSlug('ufc-card-preview');
  const sourceUrl = await legacyDatabase([
    { slug: offBrand, category: 'Tech', frontmatter: { edition: 'au' } },
    { slug: filed, category: 'Combat Sports', frontmatter: { edition: 'au' } },
  ]);
  const { log, lines } = recordingLogger();

  const result = await importLegacyPeakoddsPosts({ sourceUrl, log });

  assert.deepEqual(result, { outcome: 'imported', read: 2, inserted: 1, already_present: 0, skipped: 1 });
  assert.deepEqual((await sharedPosts([offBrand, filed])).map((row) => row.slug), [filed]);
  const refused = lines.find((line) => line.level === 'warn');
  assert.equal(refused?.fields?.slug, offBrand);
  assert.equal(refused?.fields?.platform_id, 'peakodds');
  const summary = lines.find((line) => line.level === 'info');
  assert.deepEqual(summary?.fields, { platform_id: 'peakodds', read: 2, inserted: 1, already_present: 0, skipped: 1 });
});

test('an unreachable legacy database is a warning that names the variable, never the URL', { skip }, async () => {
  const { log, lines } = recordingLogger();

  const result = await importLegacyPeakoddsPosts({
    sourceUrl: 'postgres://peakodds:pw-not-for-logs@127.0.0.1:1/peakodds',
    log,
  });

  assert.deepEqual(result, { outcome: 'unavailable' });
  assert.deepEqual(lines.map((line) => line.level), ['warn']);
  assert.match(lines[0].message, /PEAKODDS_CONTENT_DATABASE_URL/);
  assert.equal(lines[0].fields.error_code, 'ECONNREFUSED');
  assert.doesNotMatch(JSON.stringify(lines), /pw-not-for-logs|127\.0\.0\.1/);
});

test('a legacy database with no posts table is a warning, and nothing is copied', { skip }, async () => {
  const database = scratchDatabase('agent_legacy_import_empty');
  legacyDatabases.push(database);
  await database.create();
  const { log, lines } = recordingLogger();

  const result = await importLegacyPeakoddsPosts({ sourceUrl: database.url, log });

  assert.deepEqual(result, { outcome: 'unavailable' });
  assert.deepEqual(lines.map((line) => line.level), ['warn']);
  assert.match(lines[0].message, /PEAKODDS_CONTENT_DATABASE_URL names a database with no posts table/);
});

test("the agent's own database is never read as a legacy source", { skip }, async () => {
  const sleekdropsSlug = uniqueSlug('summer-cooling-guide');
  await insertPost(q, { platform_id: 'sleekdrops', edition_id: 'au', slug: sleekdropsSlug });
  const { log, lines } = recordingLogger();

  const result = await importLegacyPeakoddsPosts({ sourceUrl: shared.url, log });

  assert.deepEqual(result, { outcome: 'unavailable' });
  assert.match(lines[0].message, /the agent's own database/);
  assert.deepEqual((await sharedPosts([sleekdropsSlug])).map((row) => row.platform_id), ['sleekdrops']);
});
