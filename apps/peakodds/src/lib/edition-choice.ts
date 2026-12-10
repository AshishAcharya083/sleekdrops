// The reader's edition choice, remembered in one cookie so a later visit to /
// can send them to the edition they picked. It is the only cookie the site
// sets without consent: it records a choice the reader made, and nothing else.
import { isEditionId, type EditionId } from '../data/editions.ts';

export const EDITION_COOKIE = 'peakodds_edition';
const EDITION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/** The document.cookie assignment that remembers `editionId` site-wide for a year. */
export function editionChoiceCookie(editionId: EditionId): string {
  return `${EDITION_COOKIE}=${editionId}; Path=/; Max-Age=${EDITION_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax; Secure`;
}

/** The edition a request's Cookie header remembers, or null when it names none or an unknown one. */
export function editionFromCookieHeader(cookieHeader: string | null): EditionId | null {
  for (const pair of (cookieHeader ?? '').split(';')) {
    const [name, value = ''] = pair.split('=', 2).map((part) => part.trim());
    if (name === EDITION_COOKIE) return isEditionId(value) ? value : null;
  }
  return null;
}
