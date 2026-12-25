// What an indexable PunterGang page's head tells crawlers and link previews
// beyond its title: the copies of the page on each edition for its hreflang
// links, with the Global edition as the x-default for readers neither edition
// targets, and the Open Graph locale of its edition.
import { EDITIONS, editionHref, type Edition, type EditionId } from '../data/editions.ts';
import type { EditionListing } from './listing.ts';
import type { PeakOddsPost } from './posts.ts';

/** The edition crawlers send readers to when no edition's language and region match theirs. */
export const X_DEFAULT_EDITION: EditionId = 'global';

/** Every edition: for the pages each edition builds, such as its home and its trust pages. */
export const ALL_EDITIONS: readonly EditionId[] = EDITIONS.map((edition) => edition.id);

export interface EditionAlternate {
  /** An edition's locale, such as 'en-AU', or 'x-default'. */
  readonly hreflang: string;
  /** Site-relative, such as '/au/afl'. */
  readonly href: string;
}

/**
 * The hreflang links of a page at /<edition>/<segments> that the editions in
 * `editionIds` all have: one per edition, in edition order, then x-default
 * on the Global copy. None when only one edition has the page.
 */
export function editionAlternates(editionIds: readonly EditionId[], ...segments: string[]): readonly EditionAlternate[] {
  const editions = EDITIONS.filter((edition) => editionIds.includes(edition.id));
  if (editions.length < 2) return [];
  return [
    ...editions.map((edition) => ({ hreflang: edition.locale, href: editionHref(edition.id, ...segments) })),
    ...(editionIds.includes(X_DEFAULT_EDITION) ? [{ hreflang: 'x-default', href: editionHref(X_DEFAULT_EDITION, ...segments) }] : []),
  ];
}

/** The editions with a post at this slug. */
export function postEditions(posts: readonly Pick<PeakOddsPost, 'editionId' | 'slug'>[], slug: string): EditionId[] {
  return ALL_EDITIONS.filter((id) => posts.some((post) => post.editionId === id && post.slug === slug));
}

/** The editions whose listing has this sport's page, or this round's page within it. */
export function listingEditions(
  listings: ReadonlyMap<EditionId, Pick<EditionListing, 'sports'>>,
  sportSlug: string,
  roundSlug?: string,
): EditionId[] {
  return ALL_EDITIONS.filter((id) => {
    const sport = listings.get(id)?.sports.find((candidate) => candidate.slug === sportSlug);
    if (sport === undefined) return false;
    return roundSlug === undefined || sport.rounds.some((round) => round.slug === roundSlug);
  });
}

/** og:locale, which writes a locale with an underscore: 'en-AU' -> 'en_AU'. */
export function openGraphLocale(edition: Pick<Edition, 'locale'>): string {
  return edition.locale.replace('-', '_');
}
