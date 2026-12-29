// Rows db tests build on, with every column the schema requires filled in.
// insertArticle records what it created so a suite can remove it again; a
// suite removes the posts it inserted by their slugs.
import { randomUUID } from 'node:crypto';
import pg, { type QueryResultRow } from 'pg';
import type { ArticleRow } from '../pipeline/types.js';
import { SOCIAL_POSTING_SETTING, type SocialPosting } from '../distribution/socialPosting.js';
import { clearPlatformCache } from '../platform/registry.js';
import { insertDealRow, type DealRow } from './deals.js';
import { mergeSetting, pool, q } from './pool.js';

const insertedArticleIds: string[] = [];

/**
 * An articles row: a finished SleekDrops Australian article unless `fields`
 * says otherwise - finished, so no other db test file's worker claims it - with
 * a unique title and slug and a live lease, because a running row with no
 * lease is lapsed to any other db test file's reaper and re-queued mid-test.
 */
export async function insertArticle(fields: Partial<Record<keyof ArticleRow, unknown>> = {}): Promise<ArticleRow> {
  const tag = randomUUID().slice(0, 8);
  const row: Record<string, unknown> = {
    platform_id: 'sleekdrops',
    edition_id: 'au',
    title: `Fixture article ${tag}`,
    slug: `fixture-article-${tag}`,
    category: 'Tech',
    post_type: 'guide',
    stage: 'done',
    status: 'done',
    lease_expires_at: new Date(Date.now() + 10 * 60_000),
    ...fields,
  };
  const columns = Object.keys(row);
  const [inserted] = await q<ArticleRow>(
    `INSERT INTO articles (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
    Object.values(row),
  );
  insertedArticleIds.push(inserted.id);
  return inserted;
}

/** Remove every article this process inserted through insertArticle. */
export async function deleteInsertedArticles(): Promise<void> {
  if (insertedArticleIds.length === 0) return;
  await q('DELETE FROM articles WHERE id = ANY($1::uuid[])', [insertedArticleIds.splice(0)]);
}

/**
 * A deals row for `platformId`: a live deal checked now, with no end date and
 * no was-price, unless `fields` says otherwise, with a unique slug and go
 * slug. A backed was-price gets the dates it held, and a deal taken down the
 * operator reason, so every row passes the table's checks.
 */
export async function insertDeal(
  platformId: string,
  fields: Partial<
    Pick<DealRow, 'slug' | 'price_now_cents' | 'was_price_cents' | 'price_checked_at' | 'expires_at' | 'status'>
  > = {},
): Promise<DealRow> {
  const tag = randomUUID().slice(0, 8);
  const slug = fields.slug ?? `fixture-deal-${tag}`;
  const wasPriceCents = fields.was_price_cents ?? null;
  const status = fields.status ?? 'live';
  return insertDealRow(platformId, {
    slug,
    title: `Fixture deal ${tag}`,
    description: 'A fixture deal.',
    brand: 'Dyson',
    brand_mark: 'D',
    retailer: 'JB Hi-Fi',
    category_slug: 'home',
    product_url: `https://www.jbhifi.com.au/products/${slug}`,
    go_slug: `${slug}-${tag}`,
    price_now_cents: fields.price_now_cents ?? 49_900,
    was_price_cents: wasPriceCents,
    was_price_from: wasPriceCents === null ? null : new Date('2026-11-01T00:00:00Z'),
    was_price_to: wasPriceCents === null ? null : new Date('2026-12-01T00:00:00Z'),
    checked_url: `https://www.jbhifi.com.au/products/${slug}`,
    expires_at: fields.expires_at ?? null,
    featured: false,
    price_checked_at: fields.price_checked_at,
    status,
    taken_down_reason: status === 'taken_down' ? 'operator' : null,
  });
}

/** The SQLSTATE `sql` fails with, or null when it succeeds. */
export async function sqlState(sql: string, params: unknown[] = []): Promise<string | null> {
  try {
    await q(sql, params);
    return null;
  } catch (err) {
    if (err instanceof pg.DatabaseError && err.code) return err.code;
    throw err;
  }
}

/**
 * The values a `CHECK (col IN (...))` constraint allows, in the order Postgres
 * holds them. Throws when the constraint is missing or lists no quoted values,
 * so a parity test can never pass by comparing an empty list.
 */
export async function checkConstraintValues(table: string, constraint: string): Promise<string[]> {
  const [row] = await q<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) def FROM pg_constraint
      WHERE conrelid = $1::regclass AND conname = $2 AND contype = 'c'`,
    [table, constraint],
  );
  if (!row) throw new Error(`${table} has no CHECK constraint named ${constraint}`);
  const values = [...row.def.matchAll(/'([^']*)'::text/g)].map(([, value]) => value);
  if (values.length === 0) throw new Error(`${constraint} lists no quoted values: ${row.def}`);
  return values;
}

/**
 * Create the Supabase Data API roles (anon, authenticated) when missing, so a
 * migration's publishable-key grants and policies run here as on Supabase.
 * The roles are cluster-wide and left in place.
 */
export async function ensureDataApiRoles(): Promise<void> {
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

/** Run `sql` as the publishable key (role anon) in a transaction that is rolled back. */
export async function asAnon<T extends QueryResultRow>(sql: string): Promise<T[]> {
  return asRoleRolledBack<T>('anon', sql);
}

/**
 * Run `sql` as any signed-in Supabase user (role authenticated) in a
 * transaction that is rolled back: every Supabase account that signs in - one
 * created before the admin sign-up hook, or in a project where it is off -
 * reaches the Data API as this role.
 */
export async function asAuthenticated<T extends QueryResultRow>(sql: string): Promise<T[]> {
  return asRoleRolledBack<T>('authenticated', sql);
}

/**
 * Create Supabase Auth's own role (supabase_auth_admin) when missing, so a
 * migration's grants for an auth hook run here as on Supabase. Cluster-wide
 * and left in place, like the Data API roles.
 */
export async function ensureSupabaseAuthRole(): Promise<void> {
  await q(
    `DO $$
     BEGIN
       CREATE ROLE supabase_auth_admin NOLOGIN;
     EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
     END $$`,
  );
}

/** Run `sql` as Supabase Auth calls an auth hook (role supabase_auth_admin) in a transaction that is rolled back. */
export async function asSupabaseAuth<T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  return asRoleRolledBack<T>('supabase_auth_admin', sql, params);
}

async function asRoleRolledBack<T extends QueryResultRow>(
  role: 'anon' | 'authenticated' | 'supabase_auth_admin',
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${role}`);
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/** Runs one statement and returns its rows: `q`, or a scratch database's own equivalent. */
export type FixtureQuery = <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) => Promise<T[]>;

/** The columns of a row in the shared posts table that a fixture fills in. */
export interface PostFixture {
  platform_id: string;
  edition_id: string;
  slug: string;
  status: string;
  title: string;
  category: string;
  post_type: string;
  author: string;
  pub_date: string;
  frontmatter_json: Record<string, unknown>;
  body_md: string;
  /** ISO 8601 kick-off of the fixture the post is about; left out for a post that is not event-bound. */
  event_starts_at?: string;
}

/**
 * A posts row for `platform_id`'s `edition_id`: published and filed under the
 * platform's first category unless `fields` says otherwise, so the category
 * trigger accepts it. Runs through `query`, so a test that built a database of
 * its own seeds that one.
 */
export async function insertPost(
  query: FixtureQuery,
  fields: Pick<PostFixture, 'platform_id' | 'edition_id' | 'slug'> & Partial<PostFixture>,
): Promise<PostFixture> {
  const [platform] = await query<{ first_category: string | null }>(
    'SELECT categories ->> 0 first_category FROM platforms WHERE id = $1',
    [fields.platform_id],
  );
  const row: PostFixture = {
    status: 'published',
    title: `Fixture post ${fields.slug}`,
    category: platform?.first_category ?? '',
    post_type: 'article',
    author: 'desk',
    pub_date: '2026-09-14',
    frontmatter_json: { title: `Fixture post ${fields.slug}` },
    body_md: 'Fixture body.',
    ...fields,
  };
  const columns = Object.keys(row);
  await query(
    `INSERT INTO posts (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row).map((value) => (typeof value === 'object' ? JSON.stringify(value) : value)),
  );
  return row;
}

/**
 * PeakOdds' platform row as its seed wrote it before migration 025 made it
 * 'betting', for an upgrade test whose schema predates 025 and so refuses the
 * current seed: SleekDrops' row under PeakOdds' id, name, categories and
 * publish target, with monetisation 'none'.
 */
export async function insertPeakOddsBeforeBetting(): Promise<void> {
  await q(
    `INSERT INTO platforms
       (id, name, byline_name, brand_text, audience, categories, post_types, article_shapes,
        editorial_rules, monetisation, blocked_link_domains, blocked_topics, scout_queries,
        agent_goals, publish_target)
     SELECT 'peakodds', 'PeakOdds', byline_name, brand_text, audience, '["AFL"]', post_types,
            article_shapes, editorial_rules, 'none', blocked_link_domains, blocked_topics,
            scout_queries, agent_goals, publish_target || $1::jsonb
       FROM platforms WHERE id = 'sleekdrops'`,
    [
      JSON.stringify({
        githubRepoEnv: 'PEAKODDS_GITHUB_REPO',
        siteUrlEnv: 'PEAKODDS_SITE_URL',
        dispatchEventType: 'peakodds-content-updated',
      }),
    ],
  );
}

/**
 * An active channel_connections row for `provider` on `platformId`, with a
 * unique account id and a token reference no secret answers to.
 */
export async function insertChannelConnection(
  platformId: string,
  provider: string,
  tokenRef = `${provider}-token`,
): Promise<string> {
  const [row] = await q<{ id: string }>(
    `INSERT INTO channel_connections (platform_id, provider, external_account_id, token_ref)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [platformId, provider, `account-${randomUUID().slice(0, 8)}`, tokenRef],
  );
  return row.id;
}

/** A posting window open at every hour, with room for every post a suite makes. */
export const OPEN_POSTING_WINDOW: Readonly<
  Pick<SocialPosting, 'time_zone' | 'start_hour' | 'end_hour' | 'daily_limit' | 'min_gap_minutes'>
> = { time_zone: 'UTC', start_hour: 0, end_hour: 24, daily_limit: 24, min_gap_minutes: 0 };

/**
 * Let `platformId` post at any hour, so a suite's claims do not depend on the
 * time it runs at. Every suite that posts writes this same value, so suites
 * running at once against one database agree on it.
 */
export async function openPostingWindow(platformId: string): Promise<void> {
  await mergeSetting(platformId, SOCIAL_POSTING_SETTING, { ...OPEN_POSTING_WINDOW }, []);
}

/**
 * A platform of a suite's own, copied from `from` with its 'au' edition, for a
 * test whose settings would otherwise change what concurrent suites see. Its
 * site variable is one nobody sets. Returns what removes it again.
 */
export async function insertPlatformCopy(id: string, from = 'sleekdrops'): Promise<() => Promise<void>> {
  await q(
    `INSERT INTO platforms
     SELECT (jsonb_populate_record(NULL::platforms,
               to_jsonb(p) || jsonb_build_object(
                 'id', $1::text,
                 'name', $1::text,
                 'publish_target', p.publish_target || jsonb_build_object('siteUrlEnv', 'TEST_PLATFORM_SITE_URL')))).*
     FROM platforms p WHERE p.id = $2`,
    [id, from],
  );
  await q(
    `INSERT INTO editions
     SELECT (jsonb_populate_record(NULL::editions, to_jsonb(e) || jsonb_build_object('platform_id', $1::text))).*
     FROM editions e WHERE e.platform_id = $2 AND e.id = 'au'`,
    [id, from],
  );
  clearPlatformCache();
  return async () => {
    await q('DELETE FROM settings WHERE platform_id = $1', [id]);
    await q('DELETE FROM editions WHERE platform_id = $1', [id]);
    await q('DELETE FROM platforms WHERE id = $1', [id]);
    clearPlatformCache();
  };
}
