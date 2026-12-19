// Where a /go/<slug> link in a PeakOdds article goes: the betting app staff
// attached to that PeakOdds slug in the shared affiliate_links table.
// functions/go/[slug].js answers /go/<slug> with this redirect, over the rows
// scripts/fetch-content.mjs wrote into functions/_data/ at build time.
import { SERVER_EVENTS, type ServerEventProperties } from './analytics-events.ts';
import {
  createFunctionTelemetry,
  type FunctionAnalyticsSettings,
  type FunctionTelemetryDeps,
  type LogSeverity,
} from './function-telemetry.ts';

/** One PeakOdds affiliate_links row, as the build hands it to the edge. */
export interface GoLinkRow {
  readonly slug: string;
  readonly default_url: string;
  /**
   * When the link stops resolving, as ISO 8601 text; null when it never does.
   * The column is a DATE, so a 'YYYY-MM-DD' expiry ends at 00:00 UTC that day.
   * On a betting link with an offer, the offer's last day is the day before.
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

/** The site path that redirects to the link with `slug`. */
export function goPath(slug: string): string {
  return `/go/${slug}`;
}

/** The row for `slug`. The build reads only PeakOdds rows, so another site's link never matches. */
export function findGoLink(links: readonly GoLinkRow[], slug: string): GoLinkRow | undefined {
  return links.find((link) => link.slug === slug);
}

/** Why a /go/<slug> request found nothing to redirect to. */
export type GoNotFoundReason = 'malformed_slug' | 'unknown_slug' | 'expired' | 'not_https';

/** What the redirect decided for one request. */
export type GoOutcome =
  | { readonly status: 302; readonly location: string }
  | { readonly status: 404; readonly reason: GoNotFoundReason }
  | { readonly status: 405 };

/**
 * The decision for a `method` request for /go/<slug> at `now`: a redirect to
 * the row's default_url, exactly as stored, when the slug is well-formed,
 * PeakOdds has an unexpired row for it and its destination is https.
 */
export function goOutcome(method: string, slug: string, links: readonly GoLinkRow[], now: Date): GoOutcome {
  if (method !== 'GET' && method !== 'HEAD') return { status: 405 };
  if (!isGoSlug(slug)) return { status: 404, reason: 'malformed_slug' };
  const link = findGoLink(links, slug);
  if (!link) return { status: 404, reason: 'unknown_slug' };
  if (isExpired(link, now)) return { status: 404, reason: 'expired' };
  if (!isHttps(link.default_url)) return { status: 404, reason: 'not_https' };
  return { status: 302, location: link.default_url };
}

/**
 * The answer to a `method` request for /go/<slug> at `now`. A redirect sets
 * no cookie and adds nothing to the destination, and no cache or crawler may
 * keep it.
 */
export function goRedirect(method: string, slug: string, links: readonly GoLinkRow[], now: Date): Response {
  return goResponse(goOutcome(method, slug, links, now));
}

function goResponse(outcome: GoOutcome): Response {
  switch (outcome.status) {
    case 405:
      return new Response('Method not allowed', { status: 405, headers: { ...PLAIN_TEXT, Allow: 'GET, HEAD' } });
    case 404:
      return new Response('Not found', { status: 404, headers: PLAIN_TEXT });
    case 302:
      return new Response(null, {
        status: 302,
        headers: {
          Location: outcome.location,
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      });
  }
}

/** The service name the /go/<slug> Function's log lines report under. */
export const GO_REDIRECT_SERVICE = 'puntergang-web-go';

/** What functions/go/[slug].js hands the handler: the request, the generated data and the platform's hooks. */
export interface GoRequest {
  readonly method: string;
  readonly slug: string;
  readonly links: readonly GoLinkRow[];
  readonly analytics: FunctionAnalyticsSettings;
  /** Milliseconds since the epoch. */
  readonly clock: () => number;
  readonly waitUntil: (delivery: Promise<void>) => void;
}

const LOG_OUTCOME = {
  302: { outcome: 'ok', severity: 'info' },
  404: { outcome: 'failed', severity: 'error' },
  405: { outcome: 'refused', severity: 'warn' },
} as const satisfies Record<GoOutcome['status'], { outcome: string; severity: LogSeverity }>;

/**
 * Answers /go/<slug> and reports it: one outcome log line per request and,
 * for a GET answered 302, one go_link_followed event. The Response is built
 * first and delivery handed to waitUntil, so telemetry never delays or changes
 * it. A malformed slug is never echoed into telemetry.
 */
export function serveGoLink(request: GoRequest, deps: FunctionTelemetryDeps = {}): Response {
  const startedAt = request.clock();
  const telemetry = createFunctionTelemetry(request.analytics, { serviceName: GO_REDIRECT_SERVICE }, { now: request.clock, ...deps });
  const slug = isGoSlug(request.slug) ? request.slug : undefined;
  let response: Response;
  try {
    const outcome = goOutcome(request.method, request.slug, request.links, new Date(startedAt));
    response = goResponse(outcome);
    const { outcome: result, severity } = LOG_OUTCOME[outcome.status];
    telemetry.log(severity, `go redirect answered ${outcome.status}`, {
      operation: 'go_redirect',
      outcome: result,
      status: outcome.status,
      duration_ms: request.clock() - startedAt,
      reason: outcome.status === 404 ? outcome.reason : undefined,
      slug,
    });
    if (outcome.status === 302 && request.method === 'GET' && slug !== undefined) {
      telemetry.event(SERVER_EVENTS.goLinkFollowed, { slug } satisfies ServerEventProperties[typeof SERVER_EVENTS.goLinkFollowed]);
    }
  } catch (error) {
    const thrown = error instanceof Error ? error : new Error(String(error));
    telemetry.log('error', 'go redirect failed', {
      operation: 'go_redirect',
      outcome: 'failed',
      status: 500,
      duration_ms: request.clock() - startedAt,
      slug,
      error_name: thrown.name,
      error_message: thrown.message,
      stack: thrown.stack,
    });
    response = new Response('Internal error', { status: 500, headers: PLAIN_TEXT });
  }
  request.waitUntil(telemetry.deliver());
  return response;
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
