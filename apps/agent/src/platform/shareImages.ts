// The og:image a platform's post page names, when it is not the post's hero.
// SleekDrops' pages share the hero itself; PunterGang's share a picture the
// site build makes for every post, at an address of its own.
import { PEAKODDS_PLATFORM_ID } from './peakodds/index.js';
import { puntergangShareImage } from './peakodds/shareImage.js';

/** The site a post page is on: its origin and, on a site with editions, the post's edition. */
export interface PostSite {
  siteUrl: string;
  edition?: string;
}

/** The absolute address a post page's og:image names, or null when it cannot be told. */
export type PageShareImage = (site: PostSite, slug: string) => string | null;

/** By platform id. A site with no entry shares the post's hero. */
const SHARE_IMAGES: Readonly<Record<string, PageShareImage>> = {
  [PEAKODDS_PLATFORM_ID]: puntergangShareImage,
};

/** Whether a platform's post pages share a picture of their own rather than the hero. */
export const sharesOwnImage = (platformId: string): boolean => SHARE_IMAGES[platformId] !== undefined;

/**
 * The og:image a post page of `platformId` names on `site`, for a platform
 * whose pages share a picture of their own; null for one that shares the
 * hero, or when the address cannot be told.
 */
export function pageShareImage(platformId: string, site: PostSite, slug: string): string | null {
  return SHARE_IMAGES[platformId]?.(site, slug) ?? null;
}
