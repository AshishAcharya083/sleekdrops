// The published corpus - every article already on the site, as the scanner
// sees it.
//
// content/slop.ts can only judge the draft in front of it. That is how a site
// converges on one voice: each article passes its own review, and nobody ever
// compares two. This module is the other half - it hands the scanner the last
// N published bodies so the n-gram and opening-line metrics have something to
// measure against.
//
// The corpus is the article's own platform's published posts in the shared
// posts table. Published content already lives there (each website builds from
// its platform's rows), which means no mirror to keep in sync and, more
// usefully, that every article published before the scanner existed - the ones
// the AdSense reviewer actually flagged - is in the corpus from day one. Every
// query is filtered on the platform: a PeakOdds preview measured against
// SleekDrops' product reviews would be scored against another site's voice.
//
// All the I/O lives here on purpose: detectSlop stays synchronous, pure and
// offline so it can run on every review round.
import { createLogger } from '../lib/log.js';
import { fetchPublishedBodies } from '../tools/contentStore.js';
import type { CorpusArticle } from './slop.js';

const log = createLogger('corpus');

/**
 * A published article. `title` and `publishedAt` always come back from the
 * store; the scanner itself only needs `slug` and `body`.
 */
export interface CorpusDocument extends CorpusArticle {
  title: string;
  publishedAt: string | null;
}

/** Articles compared against by default. */
export const DEFAULT_CORPUS_LIMIT = 30;

/** Hard ceiling, so a bad caller cannot pull the whole site into a prompt-time scan. */
const MAX_CORPUS_LIMIT = 100;

export interface LoadCorpusOptions {
  limit?: number;
  /**
   * The article being scanned. Republishes and post-publish feedback rounds
   * re-scan a body that is already in the corpus; without this every edit of a
   * live article reads as a near-duplicate of itself.
   */
  excludeSlug?: string | null;
}

/**
 * The platform's most recently published bodies, newest first.
 *
 * Never throws. An unreachable store, a failed query or a platform with no
 * published posts all come back as `[]` with one warning naming the platform,
 * and the scan simply skips its cross-corpus metrics - a review round must not
 * fail because the corpus was unreachable.
 */
export async function loadPublishedCorpus(
  platformId: string,
  options?: number | LoadCorpusOptions,
): Promise<CorpusDocument[]> {
  const { limit = DEFAULT_CORPUS_LIMIT, excludeSlug = null } =
    typeof options === 'number' ? { limit: options } : options ?? {};
  const capped = Math.max(1, Math.min(Math.floor(limit) || DEFAULT_CORPUS_LIMIT, MAX_CORPUS_LIMIT));

  try {
    const rows = await fetchPublishedBodies(platformId, capped, excludeSlug);
    const corpus = rows
      .filter((row) => typeof row.body_md === 'string' && row.body_md.trim() !== '')
      .map((row) => ({
        slug: row.slug,
        title: row.title ?? row.slug,
        body: row.body_md,
        publishedAt: row.pub_date ?? null,
      }));
    if (corpus.length === 0) warnIsolated(platformId, 'no published posts to compare against');
    return corpus;
  } catch (err) {
    warnIsolated(platformId, err);
    return [];
  }
}

function warnIsolated(platformId: string, reason: unknown): void {
  log.warn('published corpus unavailable, scanning this draft in isolation', {
    platform_id: platformId,
    reason,
  });
}
