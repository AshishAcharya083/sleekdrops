// Where a visit to / goes: the edition the reader picked, remembered in the
// edition cookie, or else the edition for the country Cloudflare places them
// in. functions/index.js answers / with this redirect.
import { editionHref, type EditionId } from '../data/editions.ts';
import { editionFromCookieHeader } from './edition-choice.ts';

/** Countries with an edition of their own, by ISO 3166-1 alpha-2 code. Everyone else reads Global. */
const EDITION_BY_COUNTRY: Readonly<Record<string, EditionId>> = { AU: 'au' };

/** The edition for a visitor: the one their cookie remembers, else the one for their country. */
export function visitorEdition(cookieHeader: string | null, country: string | undefined): EditionId {
  return editionFromCookieHeader(cookieHeader) ?? EDITION_BY_COUNTRY[country?.toUpperCase() ?? ''] ?? 'global';
}

/**
 * A temporary redirect from / to the visitor's edition home, keeping the query
 * string. It depends on the cookie and on where the visitor is, so no cache may
 * keep it, and Vary names the cookie for any that would.
 */
export function editionRedirect(request: Request, country: string | undefined): Response {
  const url = new URL(request.url);
  const edition = visitorEdition(request.headers.get('Cookie'), country);
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${editionHref(edition)}${url.search}`,
      Vary: 'Cookie',
      'Cache-Control': 'private, no-store',
    },
  });
}
