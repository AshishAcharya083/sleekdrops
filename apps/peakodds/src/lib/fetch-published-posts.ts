// Reads PeakOdds' published posts from the shared Supabase project every site
// reads. scripts/fetch-content.mjs runs it before every build. The posts table
// holds every platform's rows, so each read keeps only PeakOdds' own through
// postsFilter().
import { postsFilter } from './content-source.ts';
import { selectAllRows, type ContentSource, type DataApiDeps } from './data-api.ts';
import { POST_ROW_COLUMNS } from './posts.ts';

/** Every published PeakOdds `posts` row the publishable key can read, ordered by slug. */
export function fetchPublishedPosts(source: ContentSource, deps: DataApiDeps = {}): Promise<unknown[]> {
  return selectAllRows(source, { table: 'posts', columns: POST_ROW_COLUMNS, filter: postsFilter() }, deps);
}
