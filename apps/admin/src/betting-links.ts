/**
 * The Betting links tab's rules. The agent is the authority on what a link may
 * be (db/bettingLinks.ts); these are what the operator sees while typing, so
 * they agree with it field for field.
 *
 * Pure and dependency-free on purpose: it is unit-tested in isolation (see
 * betting-links.test.ts).
 */
import type { BettingLink, BettingLinkPayload } from './api';
import type { EditionInfo } from './platform';

/** The form as typed: every field a string, nothing trimmed yet. */
export type BettingLinkForm = BettingLinkPayload;

export type BettingLinkField = keyof BettingLinkForm;

export type BettingLinkErrors = Partial<Record<BettingLinkField, string>>;

/** Adding a link sets its slug; editing one never changes it. */
export type BettingLinkFormMode = 'add' | 'edit';

// Mirrors apps/agent/src/db/bettingLinks.ts (linkFieldsSchema and slugSchema),
// pinned by the same examples in betting-links.test.ts and bettingLinks.db.test.ts.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MIN = 2;
const MAX_CHARS = 80;

export function emptyBettingLinkForm(editions: readonly EditionInfo[]): BettingLinkForm {
  return { slug: '', partner_name: '', default_url: '', edition_id: editions[0]?.id ?? '' };
}

export function bettingLinkForm(link: BettingLink): BettingLinkForm {
  return {
    slug: link.slug,
    partner_name: link.partner_name,
    default_url: link.default_url,
    edition_id: link.edition_id ?? '',
  };
}

function destinationError(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'Paste the full https:// address of the betting app’s page.';
  }
  if (url.protocol !== 'https:') return 'The address must start with https://.';
  if (url.pathname.startsWith('/go/')) return 'Paste the betting app’s own address, not another /go/ link.';
  if (url.searchParams.has('tag')) return 'Remove the tag= parameter from the address.';
  return undefined;
}

/** What is wrong with the form, by field; an empty object when it can be saved. */
export function bettingLinkErrors(
  form: BettingLinkForm,
  editions: readonly EditionInfo[],
  mode: BettingLinkFormMode,
): BettingLinkErrors {
  const errors: BettingLinkErrors = {};
  const slug = form.slug.trim();
  if (mode === 'add') {
    if (slug.length < SLUG_MIN || slug.length > MAX_CHARS) {
      errors.slug = `Use ${SLUG_MIN} to ${MAX_CHARS} characters.`;
    } else if (!SLUG.test(slug)) {
      errors.slug = 'Use lowercase letters and digits joined by single hyphens.';
    }
  }
  const partner = form.partner_name.trim();
  if (partner === '') errors.partner_name = 'Name the betting app.';
  else if (partner.length > MAX_CHARS) errors.partner_name = `Keep it to ${MAX_CHARS} characters.`;
  const url = form.default_url.trim();
  if (url === '') errors.default_url = 'Paste where the link should send readers.';
  else {
    const problem = destinationError(url);
    if (problem) errors.default_url = problem;
  }
  if (!editions.some((edition) => edition.id === form.edition_id)) errors.edition_id = 'Choose an edition.';
  return errors;
}

/** The POST body for a new link. */
export function bettingLinkCreateBody(form: BettingLinkForm): BettingLinkPayload {
  return { ...bettingLinkUpdateBody(form), slug: form.slug.trim() };
}

/** The PUT body for an edit: the slug is in the path and is never sent. */
export function bettingLinkUpdateBody(form: BettingLinkForm): Omit<BettingLinkPayload, 'slug'> {
  return {
    partner_name: form.partner_name.trim(),
    default_url: form.default_url.trim(),
    edition_id: form.edition_id,
  };
}

/** The path readers follow, as the site serves it. */
export const goPath = (slug: string): string => `/go/${slug}`;

/** The destination's host without a leading www, or the stored value when it is not a URL. */
export function destinationHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** The edition the link is for, by name; a row with none serves every edition. */
export function editionLabel(editions: readonly EditionInfo[], editionId: string | null): string {
  if (editionId === null) return 'All editions';
  return editions.find((edition) => edition.id === editionId)?.name ?? editionId;
}
