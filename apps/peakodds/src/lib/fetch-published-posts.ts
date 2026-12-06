// Reads PeakOdds' published posts from the shared Supabase project every site
// reads, through the Data API, a page at a time. scripts/fetch-content.mjs runs
// it before every build. The posts table holds every platform's rows, so each
// read keeps only PeakOdds' own through postsFilter().
//
// The publishable key is public by design: row-level security lets it read
// published posts and nothing else, so the build needs no secret.
import { postsFilter } from './content-source.ts';
import { httpError } from './http-error.ts';
import { POST_ROW_COLUMNS } from './posts.ts';

/** How long one page request may take before the build gives up on Supabase. */
export const FETCH_TIMEOUT_MS = 30_000;

/** Rows per request. Supabase caps a Data API response at 1,000 rows by default. */
export const PAGE_SIZE = 1000;

export interface ContentSource {
  readonly supabaseUrl: string;
  readonly publishableKey: string;
}

export interface FetchPublishedPostsDeps {
  readonly fetch?: typeof fetch;
  readonly pageSize?: number;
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
      `Missing ${missing.join(' and ')}. The PeakOdds build reads its posts from the shared Supabase ` +
        'project and needs both SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY: locally, copy ' +
        'apps/peakodds/.env.example to apps/peakodds/.env and fill them in; in CI, set them as ' +
        'repository variables.',
    );
  }
  return { supabaseUrl, publishableKey };
}

/** Every published PeakOdds `posts` row the publishable key can read, ordered by slug. */
export async function fetchPublishedPosts(
  source: ContentSource,
  deps: FetchPublishedPostsDeps = {},
): Promise<unknown[]> {
  const fetchPage = deps.fetch ?? fetch;
  const pageSize = deps.pageSize ?? PAGE_SIZE;
  const rows: unknown[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await readPage(source, fetchPage, pageSize, offset);
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

async function readPage(
  source: ContentSource,
  fetchPage: typeof fetch,
  pageSize: number,
  offset: number,
): Promise<unknown[]> {
  const query = new URLSearchParams(postsFilter());
  query.set('select', POST_ROW_COLUMNS);
  query.set('order', 'slug.asc');
  query.set('limit', String(pageSize));
  query.set('offset', String(offset));
  const response = await reachSupabase(() =>
    fetchPage(`${source.supabaseUrl}/rest/v1/posts?${query}`, {
      headers: { apikey: source.publishableKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }),
  );
  if (!response.ok) throw await httpError('Supabase', 'posts query', response);
  const page: unknown = JSON.parse(await reachSupabase(() => response.text()));
  if (!Array.isArray(page)) throw new Error('Supabase posts query did not return a JSON array');
  return page;
}

/** Runs one step of a posts request, naming a timeout or a network failure. */
async function reachSupabase<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error(`Supabase did not answer the posts query within ${FETCH_TIMEOUT_MS} ms`, { cause: error });
    }
    throw new Error(`Supabase is unreachable reading posts: ${String(error)}`, { cause: error });
  }
}
