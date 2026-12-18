// Reads rows of the shared Supabase project every site reads, through the Data
// API, a page at a time. Each of the build's fetchers goes through
// selectAllRows with its own table, columns and content-source.ts filter.
//
// The publishable key is public by design: row-level security lets it read
// published posts and affiliate links and nothing else, so the build needs no
// secret.
import { httpError } from './http-error.ts';

/** How long one page request may take before the build gives up on Supabase. */
export const FETCH_TIMEOUT_MS = 30_000;

/** Rows per request. Supabase caps a Data API response at 1,000 rows by default. */
export const PAGE_SIZE = 1000;

export interface ContentSource {
  readonly supabaseUrl: string;
  readonly publishableKey: string;
}

export interface DataApiDeps {
  readonly fetch?: typeof fetch;
  readonly pageSize?: number;
}

export interface RowQuery {
  readonly table: string;
  /** The Data API `select` list. */
  readonly columns: string;
  /** Data API filters in query-string form, from content-source.ts. */
  readonly filter: string;
  /** The unique column the pages are ordered by, so paging is stable; slug unless given. */
  readonly orderBy?: string;
}

/**
 * The shared Supabase project to read, from SUPABASE_URL and
 * SUPABASE_PUBLISHABLE_KEY, the same settings the SleekDrops build uses. An
 * empty value counts as missing: CI passes an unset repository variable as ''.
 */
export function contentSourceFromEnv(env: Readonly<Record<string, string | undefined>>): ContentSource {
  const supabaseUrl = (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const publishableKey = (env.SUPABASE_PUBLISHABLE_KEY ?? '').trim();
  const missing = [
    ...(supabaseUrl ? [] : ['SUPABASE_URL']),
    ...(publishableKey ? [] : ['SUPABASE_PUBLISHABLE_KEY']),
  ];
  if (missing.length > 0) {
    throw new Error(
      `Missing ${missing.join(' and ')}. The PeakOdds build reads its content from the shared Supabase ` +
        'project and needs both SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY: locally, copy ' +
        'apps/peakodds/.env.example to apps/peakodds/.env and fill them in; in CI, set them as ' +
        'repository variables.',
    );
  }
  return { supabaseUrl, publishableKey };
}

/** Every row of `query.table` the filter keeps and the publishable key can read, ordered by `query.orderBy`. */
export async function selectAllRows(
  source: ContentSource,
  query: RowQuery,
  deps: DataApiDeps = {},
): Promise<unknown[]> {
  const fetchPage = deps.fetch ?? fetch;
  const pageSize = deps.pageSize ?? PAGE_SIZE;
  const rows: unknown[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await readPage(source, query, fetchPage, pageSize, offset);
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

async function readPage(
  source: ContentSource,
  { table, columns, filter, orderBy = 'slug' }: RowQuery,
  fetchPage: typeof fetch,
  pageSize: number,
  offset: number,
): Promise<unknown[]> {
  const params = new URLSearchParams(filter);
  params.set('select', columns);
  params.set('order', `${orderBy}.asc`);
  params.set('limit', String(pageSize));
  params.set('offset', String(offset));
  const reach = <T>(step: () => Promise<T>) => reachSupabase(table, step);
  const response = await reach(() =>
    fetchPage(`${source.supabaseUrl}/rest/v1/${table}?${params}`, {
      headers: { apikey: source.publishableKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }),
  );
  if (!response.ok) throw await httpError('Supabase', `${table} query`, response);
  const page: unknown = JSON.parse(await reach(() => response.text()));
  if (!Array.isArray(page)) throw new Error(`Supabase ${table} query did not return a JSON array`);
  return page;
}

/** Runs one step of a request, naming a timeout or a network failure. */
async function reachSupabase<T>(table: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error(`Supabase did not answer the ${table} query within ${FETCH_TIMEOUT_MS} ms`, { cause: error });
    }
    throw new Error(`Supabase is unreachable reading ${table}: ${String(error)}`, { cause: error });
  }
}
