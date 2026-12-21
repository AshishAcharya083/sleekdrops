/**
 * The Betting links tab's rules. The agent is the authority on what a link may
 * be (db/bettingLinks.ts); these are what the operator sees while typing, so
 * they agree with it field for field.
 *
 * Pure and dependency-free on purpose: it is unit-tested in isolation (see
 * betting-links.test.ts).
 */
import type { BettingLink, BettingLinkPayload, OfferPlacement } from './api';
import type { ToneBadgeValue } from './components';
import { editionToday, type EditionInfo } from './platform.ts';

// Mirrors apps/agent/src/db/bettingLinks.ts (OFFER_PLACEMENTS): the order the
// agent counts the spaces in. Both sides' tests pin the same literals.
/** The offer spaces of a betting site, in the order the panel lists them. */
export const OFFER_PLACEMENTS = ['home', 'preview_rail', 'guide_end'] as const satisfies readonly OfferPlacement[];

export const OFFER_PLACEMENT_LABELS: Readonly<Record<OfferPlacement, string>> = {
  home: 'Home offers board',
  preview_rail: 'Match preview rail',
  guide_end: 'End of guides',
};

/** The form as typed: every text field a string, nothing trimmed yet. */
export interface BettingLinkForm {
  slug: string;
  partner_name: string;
  default_url: string;
  edition_id: string;
  offer_title: string;
  promo_code: string;
  terms: string;
  /** 'YYYY-MM-DD' from the date picker, or '' for an offer that never ends. */
  ends_on: string;
  placements: readonly OfferPlacement[];
}

export type BettingLinkField = keyof BettingLinkForm;

/** The fields typed into a text box, which count as touched once left filled. */
export type BettingLinkTextField = Exclude<BettingLinkField, 'placements'>;

export type BettingLinkErrors = Partial<Record<BettingLinkField, string>>;

/** Adding a link sets its slug; editing one never changes it. */
export type BettingLinkFormMode = 'add' | 'edit';

// Mirrors apps/agent/src/db/bettingLinks.ts (linkFieldsSchema and slugSchema).
// Each side's sibling test pins the same valid and invalid slug examples.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MIN = 2;
const MAX_CHARS = 80;
// Mirrors apps/agent/src/db/bettingLinks.ts (offerFieldsSchema).
const OFFER_MAX_CHARS = 90;
const TERMS_MAX_CHARS = 200;
const PROMO_CODE = /^[A-Z0-9-]{1,24}$/;

/** The latest last day the agent stores (its LATEST_ENDS_ON), as the date picker's max. */
export const LATEST_ENDS_ON = '9999-12-30';

const NO_OFFER = { offer_title: '', promo_code: '', terms: '', ends_on: '', placements: [] } as const;

export function emptyBettingLinkForm(editions: readonly EditionInfo[]): BettingLinkForm {
  return { slug: '', partner_name: '', default_url: '', edition_id: editions[0]?.id ?? '', ...NO_OFFER };
}

export function bettingLinkForm(link: BettingLink): BettingLinkForm {
  return {
    slug: link.slug,
    partner_name: link.partner_name,
    default_url: link.default_url,
    edition_id: link.edition_id ?? '',
    offer_title: link.offer_title ?? '',
    promo_code: link.promo_code ?? '',
    terms: link.terms ?? '',
    ends_on: link.ends_on ?? '',
    placements: link.placements,
  };
}

/** A promo code as the agent stores it: trimmed and uppercased. */
export const normalisePromoCode = (value: string): string => value.trim().toUpperCase();

/** `placements` in OFFER_PLACEMENTS order, each once. */
export const inPlacementOrder = (placements: readonly OfferPlacement[]): OfferPlacement[] =>
  OFFER_PLACEMENTS.filter((placement) => placements.includes(placement));

/** `placements` with `placement` switched on or off, in OFFER_PLACEMENTS order. */
export function togglePlacement(
  placements: readonly OfferPlacement[],
  placement: OfferPlacement,
  on: boolean,
): OfferPlacement[] {
  return OFFER_PLACEMENTS.filter((candidate) => (candidate === placement ? on : placements.includes(candidate)));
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

/** What the checks need beyond the form: the clock, and on an edit the last day already stored. */
export interface BettingLinkCheck {
  mode: BettingLinkFormMode;
  now: Date;
  /** The stored last day as the form shows it; an unchanged one is never re-checked, as the agent does. */
  storedEndsOn?: string;
}

/** What is wrong with the form, by field; an empty object when it can be saved. */
export function bettingLinkErrors(
  form: BettingLinkForm,
  editions: readonly EditionInfo[],
  check: BettingLinkCheck,
): BettingLinkErrors {
  const errors: BettingLinkErrors = {};
  const slug = form.slug.trim();
  if (check.mode === 'add') {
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
  const edition = editions.find((candidate) => candidate.id === form.edition_id);
  if (!edition) errors.edition_id = 'Choose an edition.';
  Object.assign(errors, offerErrors(form, edition ?? null, check));
  return errors;
}

/** The offer fields' errors, as the agent's offerFieldsSchema and checkOffer refuse them. */
function offerErrors(form: BettingLinkForm, edition: EditionInfo | null, check: BettingLinkCheck): BettingLinkErrors {
  const errors: BettingLinkErrors = {};
  const offer = form.offer_title.trim();
  const terms = form.terms.trim();
  const promo = normalisePromoCode(form.promo_code);
  const needsOffer = promo !== '' || form.placements.length > 0;
  if (offer.length > OFFER_MAX_CHARS) errors.offer_title = `Keep it to ${OFFER_MAX_CHARS} characters.`;
  else if (offer === '' && needsOffer) errors.offer_title = 'Add an offer line - a promo code and offer spaces need one.';
  if (terms.length > TERMS_MAX_CHARS) errors.terms = `Keep it to ${TERMS_MAX_CHARS} characters.`;
  else if (terms === '' && (offer !== '' || needsOffer)) errors.terms = 'Add a T&Cs line - an offer needs one.';
  if (promo !== '' && !PROMO_CODE.test(promo)) errors.promo_code = 'Use 1 to 24 letters, digits and hyphens.';
  const endsOn = form.ends_on;
  const changed = check.mode === 'add' || endsOn !== (check.storedEndsOn ?? '');
  if (endsOn !== '' && changed && edition && endsOn < editionToday(edition, check.now)) {
    errors.ends_on = 'Pick today or a later day.';
  }
  return errors;
}

/** The POST body for a new link. */
export function bettingLinkCreateBody(form: BettingLinkForm): BettingLinkPayload {
  return { ...bettingLinkUpdateBody(form), slug: form.slug.trim() };
}

const orNull = (value: string): string | null => (value === '' ? null : value);

/**
 * The PUT body for an edit: the slug is in the path and is never sent. Every
 * offer field is sent, so a field the operator emptied is cleared.
 */
export function bettingLinkUpdateBody(form: BettingLinkForm): Omit<BettingLinkPayload, 'slug'> {
  return {
    partner_name: form.partner_name.trim(),
    default_url: form.default_url.trim(),
    edition_id: form.edition_id,
    offer_title: orNull(form.offer_title.trim()),
    promo_code: orNull(normalisePromoCode(form.promo_code)),
    terms: orNull(form.terms.trim()),
    ends_on: orNull(form.ends_on),
    placements: inPlacementOrder(form.placements),
  };
}

/** The offer fields the agent names when it refuses one. */
const OFFER_FIELDS = ['offer_title', 'promo_code', 'terms', 'ends_on', 'placements'] as const satisfies readonly BettingLinkField[];

// '<field>: <what is wrong>', or '<field>.<index>: ...' for one placement.
const REFUSED_FIELD = /^([a-z_]+)(?:\.\d+)?: (.+)$/s;

/**
 * The offer field the agent refused and its sentence as a field error, from
 * the refusal text agentRefusalText() gives; null for any other refusal.
 */
export function offerFieldRefusal(refusal: string): { field: BettingLinkField; message: string } | null {
  const match = REFUSED_FIELD.exec(refusal.trim());
  const field = OFFER_FIELDS.find((candidate) => candidate === match?.[1]);
  if (!match || !field) return null;
  const said = match[2].trim();
  const sentence = said.charAt(0).toUpperCase() + said.slice(1);
  return { field, message: /[.!?]$/.test(sentence) ? sentence : `${sentence}.` };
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

/** The host split after each dot, so a narrow cell breaks it only there. */
export const hostParts = (host: string): string[] => host.split(/(?<=\.)/);

/** The edition the link is for, by name; a row with none serves every edition. */
export function editionLabel(editions: readonly EditionInfo[], editionId: string | null): string {
  if (editionId === null) return 'All editions';
  return editions.find((edition) => edition.id === editionId)?.name ?? editionId;
}

/** The edition a link's last day is read in: its own, or the first for a link that serves every edition. */
export function linkDayEdition(editions: readonly EditionInfo[], editionId: string | null): EditionInfo | null {
  return editions.find((edition) => edition.id === editionId) ?? editions[0] ?? null;
}

/** Whether the offer's last day is before today in its edition: the site no longer shows it. */
export function isOfferEnded(
  link: Pick<BettingLink, 'ends_on' | 'edition_id'>,
  editions: readonly EditionInfo[],
  now: Date,
): boolean {
  const edition = linkDayEdition(editions, link.edition_id);
  return link.ends_on !== null && edition !== null && link.ends_on < editionToday(edition, now);
}

/** The mark beside an ended offer's last day. */
export const ENDED_BADGE: ToneBadgeValue = {
  tone: 'red',
  glyph: '⌛',
  label: 'Ended',
  title: 'Its last day has passed - the site no longer shows this offer',
};
