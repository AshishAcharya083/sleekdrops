// Where a /go/<slug> link in a PeakOdds article goes: the betting app staff
// attached to that PeakOdds slug in the shared affiliate_links table.
// functions/go/[slug].js answers /go/<slug> with this redirect, over the rows
// scripts/fetch-content.mjs wrote into functions/_data/ at build time.
/** One PeakOdds affiliate_links row, as the build hands it to the edge. */
export interface GoLinkRow {
  readonly slug: string;
  readonly default_url: string;
  /**
   * When the link stops resolving, as ISO 8601 text; null when it never does.
   * The column is a DATE, so a 'YYYY-MM-DD' expiry ends at 00:00 UTC that day.
   */
  readonly expires_at: string | null;
}

// Mirrors apps/agent/src/db/bettingLinks.ts (the slug staff give a betting
// link). Each side's sibling test pins the same valid and invalid examples.
const GO_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GO_SLUG_MIN_LENGTH = 2;
const GO_SLUG_MAX_LENGTH = 80;

/** True when `slug` is lowercase kebab-case and 2-80 characters long. */
export function isGoSlug(slug: string): boolean {
  return slug.length >= GO_SLUG_MIN_LENGTH && slug.length <= GO_SLUG_MAX_LENGTH && GO_SLUG.test(slug);
}

/** The row for `slug`. The build reads only PeakOdds rows, so another site's link never matches. */
export function findGoLink(links: readonly GoLinkRow[], slug: string): GoLinkRow | undefined {
  return links.find((link) => link.slug === slug);
}

/**
 * The answer to a `method` request for /go/<slug> at `now`: a temporary
 * redirect to the row's default_url, exactly as stored, when the slug is
 * well-formed, PeakOdds has an unexpired row for it and its destination is
 * https. It sets no cookie and adds nothing to the destination, and no cache
 * or crawler may keep it.
 */
export function goRedirect(method: string, slug: string, links: readonly GoLinkRow[], now: Date): Response {
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { ...PLAIN_TEXT, Allow: 'GET, HEAD' } });
  }
  const link = isGoSlug(slug) ? findGoLink(links, slug) : undefined;
  if (!link || isExpired(link, now) || !isHttps(link.default_url)) {
    return new Response('Not found', { status: 404, headers: PLAIN_TEXT });
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: link.default_url,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

const PLAIN_TEXT = { 'Content-Type': 'text/plain; charset=utf-8' } as const;

/** Expired from expires_at on; an expiry that cannot be read counts as passed. */
function isExpired(link: GoLinkRow, now: Date): boolean {
  if (link.expires_at === null) return false;
  return !(Date.parse(link.expires_at) > now.getTime());
}

function isHttps(url: string): boolean {
  return URL.canParse(url) && new URL(url).protocol === 'https:';
}
