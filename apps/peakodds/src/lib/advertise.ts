// The Advertise page: whether it is built, where it lives, how it is reached
// and what it lists. Pages and the footer read the Advertising settings from
// the offers module ([peakodds.offer-slots]) and decide here.
import { EDITION_SHORT_NAMES } from '../data/edition-labels.ts';
import { EDITIONS, editionHref, type EditionId } from '../data/editions.ts';
import { OFFER_PLACEMENTS, OFFER_PLACEMENT_CAPACITY, type Advertising, type OfferPlacement } from './offers.ts';
import { pagePath } from './sections-nav.ts';

/** The page's last path segment. */
export const ADVERTISE_SEGMENT = 'advertise';

/** The edition a link to the Advertise page goes to from a page with no edition. */
export const DEFAULT_ADVERTISE_EDITION: EditionId = 'au';

// Mirrors apps/admin/src/platform.ts (siteAdvertiseUrl): the admin links to
// the page this builds. Both sides' tests pin the same literals.
/** '/au/advertise', '/global/advertise'. */
export function advertiseHref(editionId: EditionId): string {
  return editionHref(editionId, ADVERTISE_SEGMENT);
}

/** The footer pill's link: the edition's Advertise page, or the default edition's on a page with none. */
export function footerAdvertiseHref(editionId: EditionId | null): string {
  return advertiseHref(editionId ?? DEFAULT_ADVERTISE_EDITION);
}

/** The settings' contact address, trimmed; null when there is none, so no Advertise page is built. */
export function advertiseContactEmail(advertising: Pick<Advertising, 'contact_email'>): string | null {
  const email = advertising.contact_email?.trim() ?? '';
  return email === '' ? null : email;
}

/** Whether the Advertise pages, and every link to them, are built. */
export function hasAdvertisePage(advertising: Pick<Advertising, 'contact_email'>): boolean {
  return advertiseContactEmail(advertising) !== null;
}

/** 'Email us': a mailto link to the contact address with the subject 'Advertising on <site>'. */
export function advertiseMailto(email: string, siteName: string): string {
  return `mailto:${email}?subject=${encodeURIComponent(`Advertising on ${siteName}`)}`;
}

/** 'AU and Global': every edition's short name, as the page's eyebrow names them. */
export function advertiseEditionsLine(): string {
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(EDITIONS.map((edition) => EDITION_SHORT_NAMES[edition.id]));
}

export interface AdvertiseSpace {
  readonly placement: OfferPlacement;
  readonly title: string;
  /** Where the space sits. */
  readonly line: string;
  /** How many offers it shows at once. */
  readonly capacity: number;
}

const SPACE_COPY: Readonly<Record<OfferPlacement, Pick<AdvertiseSpace, 'title' | 'line'>>> = {
  home: { title: 'Home offers board', line: "Straight after the week's games on the edition home." },
  preview_rail: { title: 'Match preview rail', line: 'Under The range on every live match preview.' },
  guide_end: { title: 'End of guides', line: 'Where a guide or article finishes.' },
};

/** The offer spaces an ad can run in, in the offers module's order, with the offers each shows. */
export function advertiseSpaces(): AdvertiseSpace[] {
  return OFFER_PLACEMENTS.map((placement) => ({ placement, ...SPACE_COPY[placement], capacity: OFFER_PLACEMENT_CAPACITY[placement] }));
}

/** '1 offer', 'Up to 3 offers'. */
export function offerCountLabel(count: number): string {
  return count === 1 ? '1 offer' : `Up to ${count} offers`;
}

export interface FooterAdvertiseLink {
  readonly href: string;
  /** True on the Advertise page the link goes to, built .html path included. */
  readonly current: boolean;
}

/** The footer's 'Advertise with us' pill on the page at `pathname`; null when no Advertise page is built. */
export function footerAdvertiseLink(
  advertising: Pick<Advertising, 'contact_email'>,
  editionId: EditionId | null,
  pathname: string,
): FooterAdvertiseLink | null {
  if (!hasAdvertisePage(advertising)) return null;
  const href = footerAdvertiseHref(editionId);
  return { href, current: pagePath(pathname) === href };
}

/**
 * Where the header's segment for `optionId` goes from the page at `pathname`
 * in `editionId`: the other edition's Advertise page from an Advertise page,
 * the edition's home from anywhere else.
 */
export function editionSwitchHref(editionId: EditionId, optionId: EditionId, pathname: string): string {
  return pagePath(pathname) === advertiseHref(editionId) ? advertiseHref(optionId) : editionHref(optionId);
}

/**
 * Fails the build when a post would share the Advertise page's address:
 * /<edition>/advertise and /<edition>/<slug> have the same shape.
 */
export function assertNoAdvertiseSlugClash(editionId: EditionId, posts: readonly { readonly slug: string }[]): void {
  if (posts.some((post) => post.slug === ADVERTISE_SEGMENT)) {
    throw new Error(
      `The PeakOdds Advertise page and the post '${ADVERTISE_SEGMENT}' would both be ${advertiseHref(editionId)}. Rename the post's slug.`,
    );
  }
}
