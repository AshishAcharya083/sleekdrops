/**
 * The brand-supplied figure the /about stats band prints, counted from the
 * published posts rather than typed into the page, so a reader could recount
 * it. The band's average score comes from scoreDistribution() in
 * methodology.ts, the same count /how-we-rate publishes.
 *
 * Explicit .ts extensions: loaded directly by the node --test runner.
 */

import { assessmentProvenance, type Provenance, type ReviewUnitAcquisition } from './trust.ts';

/** The slice of a post these figures read: anything with frontmatter, such as a getAllPosts() entry. */
export interface ProvenancedPost {
  data: {
    product?: { provenance?: Provenance };
    reviewUnit?: { acquisition: ReviewUnitAcquisition };
  };
}

/**
 * Posts whose product the brand supplied, by the provenance the review states:
 * a recorded brand sample, or a loaned review unit where none is recorded.
 */
export function brandSuppliedCount(posts: readonly ProvenancedPost[]): number {
  return posts.filter(
    ({ data }) => assessmentProvenance(data.product, data.reviewUnit) === 'brand-sample',
  ).length;
}
