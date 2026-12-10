// The build's guard against shipping a broken /go/ link: every /go/<slug> a
// published post links must have a PeakOdds affiliate_links row, or the reader
// who clicks it gets a 404 and the site earns nothing.
import { findGoLink, type GoLinkRow } from './go-redirect.ts';
import type { PeakOddsPost } from './posts.ts';

// Mirrors apps/agent/src/content/contract.ts (GO_LINK), so the build and the
// admin's remove-in-use check find the same slugs in the same body.
const GO_LINK = /\/go\/([a-z0-9]+(?:-[a-z0-9]+)*)/g;

/**
 * One message per post and /go/ slug it links that has none of `links`,
 * PeakOdds' own rows, naming both.
 */
export function unresolvedGoLinks(
  posts: readonly Pick<PeakOddsPost, 'slug' | 'body'>[],
  links: readonly GoLinkRow[],
): string[] {
  return posts.flatMap((post) => {
    const slugs = new Set([...post.body.matchAll(GO_LINK)].map((match) => match[1]));
    return [...slugs]
      .filter((slug) => !findGoLink(links, slug))
      .map((slug) => `PeakOdds post '${post.slug}' links /go/${slug}, which has no PeakOdds affiliate_links row`);
  });
}
