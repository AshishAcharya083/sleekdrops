// PeakOdds used to publish into a content database of its own. Its posts are
// copied once into the shared posts table, tagged with PeakOdds' platform id,
// so they stay in the store every site now builds from. Run at boot and safe
// to run on every boot: a post already in the shared table, copied earlier or
// published since, is never overwritten.
import pg from 'pg';
import { z } from 'zod';
import { config } from '../../config.js';
import { q } from '../../db/pool.js';
import { createLogger, type Logger } from '../../lib/log.js';
import { PEAKODDS_PLATFORM_ID } from './index.js';

export const LEGACY_CONTENT_DATABASE_ENV = 'PEAKODDS_CONTENT_DATABASE_URL';

/** Columns every legacy posts table has, copied as they are. */
const COPIED_COLUMNS = [
  'slug',
  'status',
  'title',
  'category',
  'post_type',
  'author',
  'pub_date',
  'frontmatter_json',
  'body_md',
  'created_at',
  'updated_at',
] as const;

/** Copied only when the legacy table and the shared table both have them. */
const OPTIONAL_COLUMNS = ['updated_date', 'event_starts_at', 'odds_as_at'] as const;

/** Frontmatter keys a legacy post may record its edition under, for a table with no edition_id column. */
const FRONTMATTER_EDITION_KEYS = ['edition', 'editionId'] as const;

/** Bounds how long an unreachable legacy host can hold up boot. */
const CONNECT_TIMEOUT_MS = 10_000;

export interface LegacyClient {
  connect(): Promise<unknown>;
  query<T extends pg.QueryResultRow>(sql: string, params?: unknown[]): Promise<pg.QueryResult<T>>;
  end(): Promise<void>;
}

export interface LegacyPostImportDeps {
  sourceUrl?: string;
  createClient?: (connectionString: string) => LegacyClient;
  query?: typeof q;
  log?: Logger;
}

export interface LegacyImportCounts {
  read: number;
  inserted: number;
  already_present: number;
  skipped: number;
}

export type LegacyImportResult =
  | { outcome: 'not_configured' }
  | { outcome: 'invalid_url' }
  | { outcome: 'unavailable' }
  | ({ outcome: 'imported' } & LegacyImportCounts);

type LegacyRow = Record<(typeof COPIED_COLUMNS)[number], string> &
  Partial<Record<(typeof OPTIONAL_COLUMNS)[number] | 'edition_id', string | null>>;

/**
 * Copy every post in PeakOdds' old content database into the shared posts
 * table. Never rejects for a legacy database that is down, missing its table
 * or misconfigured: it logs and the next boot tries again.
 */
export async function importLegacyPeakoddsPosts(deps: LegacyPostImportDeps = {}): Promise<LegacyImportResult> {
  const sourceUrl = (deps.sourceUrl ?? config.peakoddsLegacyContentDatabaseUrl).trim();
  const log = deps.log ?? createLogger('legacy-post-import');
  const fields = { platform_id: PEAKODDS_PLATFORM_ID, variable: LEGACY_CONTENT_DATABASE_ENV };

  if (sourceUrl === '') {
    log.debug('no legacy content database to import from', fields);
    return { outcome: 'not_configured' };
  }
  if (!/^postgres(ql)?:\/\//i.test(sourceUrl)) {
    log.error(`${LEGACY_CONTENT_DATABASE_ENV} must be a postgres:// connection string; nothing imported`, fields);
    return { outcome: 'invalid_url' };
  }

  const createClient = deps.createClient ?? defaultClient;
  let source: LegacySource;
  try {
    source = await readLegacySource(createClient(sourceUrl), log);
  } catch (err) {
    log.warn(`could not read posts from ${LEGACY_CONTENT_DATABASE_ENV}; the next boot retries`, {
      ...fields,
      error_code: connectionErrorCode(err),
    });
    return { outcome: 'unavailable' };
  }
  if ('problem' in source) {
    log.warn(`${LEGACY_CONTENT_DATABASE_ENV} ${source.problem}; nothing imported`, fields);
    return { outcome: 'unavailable' };
  }

  const counts = await insertRows(source.rows, source.columns, deps.query ?? q, log);
  log.info('legacy posts imported', { platform_id: PEAKODDS_PLATFORM_ID, ...counts });
  return { outcome: 'imported', ...counts };
}

function defaultClient(connectionString: string): LegacyClient {
  return new pg.Client({ connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
}

/**
 * What went wrong reaching the legacy database, as its error code alone
 * (ECONNREFUSED, ENOTFOUND, a SQLSTATE such as 28P01). The error's message is
 * never logged: pg's connect errors quote the host and port, and some quote the
 * user, of the URL the variable holds.
 */
function connectionErrorCode(err: unknown): string {
  const code = err instanceof Error && 'code' in err ? err.code : undefined;
  return typeof code === 'string' && code !== '' ? code : 'unknown';
}

type LegacySource = { rows: LegacyRow[]; columns: Set<string> } | { problem: string };

/** The legacy posts and the columns they came with, over one connection that is always closed. */
async function readLegacySource(client: LegacyClient, log: Logger): Promise<LegacySource> {
  try {
    await client.connect();
    const columns = await postsColumns(client);
    const problem = await sourceProblem(client, columns);
    if (problem) return { problem };
    return { rows: await readLegacyRows(client, columns), columns };
  } finally {
    await client.end().catch((err: unknown) => {
      log.debug('legacy content database connection did not close cleanly', {
        platform_id: PEAKODDS_PLATFORM_ID,
        error_code: connectionErrorCode(err),
      });
    });
  }
}

async function postsColumns(client: LegacyClient): Promise<Set<string>> {
  const { rows } = await client.query<{ column_name: string }>(POSTS_COLUMNS_SQL);
  return new Set(rows.map((row) => row.column_name));
}

const POSTS_COLUMNS_SQL = `SELECT column_name FROM information_schema.columns
                            WHERE table_schema = current_schema() AND table_name = 'posts'`;

/** Why this database is not one to import from, or null when it is. */
async function sourceProblem(client: LegacyClient, columns: ReadonlySet<string>): Promise<string | null> {
  // The agent's own database already is the shared store, and holds every
  // other platform's posts too: reading it would copy those as PeakOdds'.
  const { rows } = await client.query<{ own: boolean }>(
    "SELECT to_regclass('schema_migrations') IS NOT NULL AS own",
  );
  if (rows[0]?.own) return "names the agent's own database, not PeakOdds' old content database";
  if (columns.size === 0) return 'names a database with no posts table';
  return null;
}

async function readLegacyRows(client: LegacyClient, columns: ReadonlySet<string>): Promise<LegacyRow[]> {
  const selected = [
    ...COPIED_COLUMNS,
    ...OPTIONAL_COLUMNS.filter((column) => columns.has(column)),
    ...(columns.has('edition_id') ? ['edition_id'] : []),
  ];
  // As text, so dates and timestamps reach the shared table exactly as stored,
  // never through a JavaScript Date in this process's time zone.
  const { rows } = await client.query<LegacyRow>(
    `SELECT ${selected.map((column) => `${column}::text AS ${column}`).join(', ')} FROM posts ORDER BY slug`,
  );
  return rows;
}

async function insertRows(
  rows: readonly LegacyRow[],
  legacyColumns: ReadonlySet<string>,
  query: typeof q,
  log: Logger,
): Promise<LegacyImportCounts> {
  const counts: LegacyImportCounts = { read: rows.length, inserted: 0, already_present: 0, skipped: 0 };
  if (rows.length === 0) return counts;

  const [sharedColumnRows, editionRows] = await Promise.all([
    query<{ column_name: string }>(POSTS_COLUMNS_SQL),
    query<{ id: string }>('SELECT id FROM editions WHERE platform_id = $1', [PEAKODDS_PLATFORM_ID]),
  ]);
  const sharedColumns = new Set(sharedColumnRows.map((row) => row.column_name));
  const editions = new Set(editionRows.map((row) => row.id));
  const columns = [
    ...COPIED_COLUMNS,
    ...OPTIONAL_COLUMNS.filter((column) => legacyColumns.has(column) && sharedColumns.has(column)),
  ];
  const insertSql = `INSERT INTO posts (platform_id, edition_id, ${columns.join(', ')})
                     VALUES (${Array.from({ length: columns.length + 2 }, (_, i) => `$${i + 1}`).join(', ')})
                     ON CONFLICT (platform_id, slug) DO NOTHING
                     RETURNING slug`;

  for (const row of rows) {
    const rowFields = { platform_id: PEAKODDS_PLATFORM_ID, slug: row.slug };
    const editionId = legacyEdition(row);
    if (editionId === null || !editions.has(editionId)) {
      log.warn('legacy post skipped: no PeakOdds edition to file it under', { ...rowFields, edition_id: editionId });
      counts.skipped += 1;
      continue;
    }
    try {
      const inserted = await query(insertSql, [PEAKODDS_PLATFORM_ID, editionId, ...columns.map((column) => row[column])]);
      if (inserted.length > 0) counts.inserted += 1;
      else counts.already_present += 1;
    } catch (err) {
      log.warn('legacy post could not be copied', { ...rowFields, error: err });
      counts.skipped += 1;
    }
  }
  return counts;
}

/** The row's edition_id column, else the edition its frontmatter records; null when neither says. */
function legacyEdition(row: LegacyRow): string | null {
  if (row.edition_id) return row.edition_id;
  const frontmatter = parseObject(row.frontmatter_json);
  for (const key of FRONTMATTER_EDITION_KEYS) {
    const value = frontmatter?.[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

const frontmatterObjectSchema = z.record(z.unknown());

function parseObject(json: string): Record<string, unknown> | null {
  try {
    const parsed = frontmatterObjectSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    // Unparseable frontmatter records no edition, so the row is skipped as one with none.
    return null;
  }
}
