/**
 * The Betting links tab's link to the site's live Advertise page, and what
 * opening it reports. Pure, so advertise-link.test.ts pins it, as
 * site-links.ts is for the Overview's site card.
 */
import type { LIVE_LINK_TARGETS, SURFACES } from './analytics';
import { siteAdvertiseUrl, type PlatformInfo } from './platform.ts';

/** The Live Link Opened target and surface, as the page passes them from LIVE_LINK_TARGETS and SURFACES. */
export type AdvertiseLinkReport = {
  target: typeof LIVE_LINK_TARGETS.siteAdvertise;
  surface: typeof SURFACES.bettingLinks;
};

export interface AdvertiseLink {
  url: string;
  /** Live Link Opened properties: the target, the surface and the site, never the page's address. */
  openedProps: AdvertiseLinkReport & { platform_id: string };
}

/** The link and its report, or null when the site has no live Advertise page, so nothing shows or reports. */
export function advertiseLink(
  platform: Pick<PlatformInfo, 'id' | 'site_url' | 'editions'>,
  report: AdvertiseLinkReport,
): AdvertiseLink | null {
  const url = siteAdvertiseUrl(platform);
  if (url === null) return null;
  return { url, openedProps: { ...report, platform_id: platform.id } };
}
