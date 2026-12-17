// Where a visit to / goes: the edition the reader picked, remembered in the
// edition cookie, or else the edition for the country Cloudflare places them
// in. functions/index.js answers / with this redirect.
import { editionHref, type EditionId } from '../data/editions.ts';
import { editionFromCookieHeader } from './edition-choice.ts';
import {
  createFunctionTelemetry,
  type FunctionAnalyticsSettings,
  type FunctionTelemetryDeps,
} from './function-telemetry.ts';

/** Countries with an edition of their own, by ISO 3166-1 alpha-2 code. Everyone else reads Global. */
const EDITION_BY_COUNTRY: Readonly<Record<string, EditionId>> = { AU: 'au' };

/** What decided a visitor's edition: their cookie, their country, or neither. */
export type EditionSource = 'cookie' | 'country' | 'default';

export interface VisitorEditionChoice {
  readonly edition: EditionId;
  readonly source: EditionSource;
}

/** The edition for a visitor and what decided it: the cookie first, then the country, else Global. */
export function visitorEditionChoice(cookieHeader: string | null, country: string | undefined): VisitorEditionChoice {
  const chosen = editionFromCookieHeader(cookieHeader);
  if (chosen) return { edition: chosen, source: 'cookie' };
  const local = EDITION_BY_COUNTRY[country?.toUpperCase() ?? ''];
  if (local) return { edition: local, source: 'country' };
  return { edition: 'global', source: 'default' };
}

/** The edition for a visitor: the one their cookie remembers, else the one for their country. */
export function visitorEdition(cookieHeader: string | null, country: string | undefined): EditionId {
  return visitorEditionChoice(cookieHeader, country).edition;
}

/**
 * A temporary redirect from / to the visitor's edition home, keeping the query
 * string. It depends on the cookie and on where the visitor is, so no cache may
 * keep it, and Vary names the cookie for any that would.
 */
export function editionRedirect(request: Request, country: string | undefined): Response {
  return editionResponse(request, visitorEdition(request.headers.get('Cookie'), country));
}

function editionResponse(request: Request, edition: EditionId): Response {
  const url = new URL(request.url);
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${editionHref(edition)}${url.search}`,
      Vary: 'Cookie',
      'Cache-Control': 'private, no-store',
    },
  });
}

/** The service name the / Function's log lines report under. */
export const EDITION_REDIRECT_SERVICE = 'puntergang-web-edition';

/** What functions/index.js hands the handler for a GET or HEAD of /. */
export interface EditionVisit {
  readonly request: Request;
  readonly country: string | undefined;
  readonly analytics: FunctionAnalyticsSettings;
  /** Milliseconds since the epoch. */
  readonly clock: () => number;
  readonly waitUntil: (delivery: Promise<void>) => void;
}

/**
 * Answers / with the edition redirect and logs one line saying which edition
 * and what chose it. The line names no country, cookie, query string or URL.
 */
export function serveEditionRedirect(visit: EditionVisit, deps: FunctionTelemetryDeps = {}): Response {
  const startedAt = visit.clock();
  const telemetry = createFunctionTelemetry(visit.analytics, { serviceName: EDITION_REDIRECT_SERVICE }, { now: visit.clock, ...deps });
  const { edition, source } = visitorEditionChoice(visit.request.headers.get('Cookie'), visit.country);
  const response = editionResponse(visit.request, edition);
  telemetry.log('info', `edition redirect answered 302 to ${edition}`, {
    operation: 'edition_redirect',
    outcome: 'ok',
    status: 302,
    duration_ms: visit.clock() - startedAt,
    edition,
    edition_source: source,
  });
  visit.waitUntil(telemetry.deliver());
  return response;
}
