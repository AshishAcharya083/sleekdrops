// The header's Sections navigation: the edition home's games board and
// guides, then one link per sport the edition lists, in listing order.
import { editionHref, type EditionId } from '../data/editions.ts';
import { sportFill, type SportListing } from './listing.ts';

/** The edition home's anchor ids the Previews and Guides links land on. */
export const GAMES_ANCHOR = 'games';
export const GUIDES_ANCHOR = 'guides';

/** 'page' on the sport's own page, 'true' on a page within it, such as a round or a preview. */
export type SectionCurrent = 'page' | 'true';

export interface SectionLink {
  readonly label: string;
  readonly href: string;
}

export interface SportSectionLink extends SectionLink {
  /** The sport fill token, such as 'var(--sport-cricket)'. */
  readonly fill: string;
  readonly current?: SectionCurrent;
}

export interface SectionsNav {
  readonly main: readonly SectionLink[];
  readonly sports: readonly SportSectionLink[];
}

/** '/au/afl.html' or '/au/afl/' -> '/au/afl'. A built page's pathname ends in .html (build.format 'file'). */
export function pagePath(pathname: string): string {
  return pathname.replace(/(?:\.html|\/)$/, '');
}

/** The Sections links for an edition's page at `pathname`, with the current sport marked. */
export function sectionsNav(editionId: EditionId, pathname: string, sports: readonly SportListing[]): SectionsNav {
  const path = pagePath(pathname);
  const home = editionHref(editionId);
  return {
    main: [
      { label: 'Previews', href: `${home}#${GAMES_ANCHOR}` },
      { label: 'Guides', href: `${home}#${GUIDES_ANCHOR}` },
    ],
    sports: sports.map((sport) => {
      const href = editionHref(editionId, sport.slug);
      return { label: sport.name, href, fill: sportFill(sport.name), current: currentAt(editionId, path, href, sport) };
    }),
  };
}

function currentAt(editionId: EditionId, path: string, href: string, sport: SportListing): SectionCurrent | undefined {
  if (path === href) return 'page';
  if (path.startsWith(`${href}/`)) return 'true';
  const posts = [...sport.upcoming, ...sport.expired, ...sport.reading];
  if (posts.some((post) => editionHref(editionId, post.slug) === path)) return 'true';
  return undefined;
}
