/**
 * The words on the Overview's site card: its editions line and its Production
 * and Development links, and what opening one reports. Pure, so platform.test.ts-style unit tests pin them
 * (see site-links.test.ts).
 */
import type { LiveLinkTarget } from './analytics';
import type { EditionInfo, SiteLink, SiteLinks } from './platform';

/** The two copies of a site the card links to, in the order it shows them. */
export const SITE_ENVIRONMENTS = ['production', 'development'] as const;
export type SiteEnvironment = (typeof SITE_ENVIRONMENTS)[number];

export const SITE_ENVIRONMENT_LABEL: Record<SiteEnvironment, string> = {
  production: 'Production',
  development: 'Development',
};

/** A two-letter edition id is a region code ('AU'); any other edition goes by its name ('Global'). */
const editionLabel = (edition: Pick<EditionInfo, 'id' | 'name'>): string =>
  edition.id.length === 2 ? edition.id.toUpperCase() : edition.name;

/** 'Edition · AU', 'Editions · AU, Global', or null for a site with no editions. */
export function editionsLine(editions: readonly Pick<EditionInfo, 'id' | 'name'>[]): string | null {
  if (editions.length === 0) return null;
  const heading = editions.length === 1 ? 'Edition' : 'Editions';
  return `${heading} · ${editions.map(editionLabel).join(', ')}`;
}

/** 'https://puntergang.com/' reads as 'puntergang.com'. */
export function bareHost(url: string): string {
  return url.replace(/^[a-z][a-z\d+.-]*:\/\//i, '').replace(/\/+$/, '');
}

/** The accessible name of a link that opens one copy of the site in a new tab. */
export function siteLinkLabel(siteName: string, environment: SiteEnvironment, url: string): string {
  return `Open the ${siteName} ${environment} site, ${bareHost(url)}, in a new tab`;
}

/** The site's copies in card order, each with its environment. */
export const siteLinkList = (links: SiteLinks): Array<SiteLink & { environment: SiteEnvironment }> =>
  SITE_ENVIRONMENTS.map((environment) => ({ environment, ...links[environment] }));

/** The Live Link Opened `target` for each copy of the site, as LIVE_LINK_TARGETS in analytics.ts names it. */
export const SITE_LINK_TARGET = {
  production: 'site_production',
  development: 'site_development',
} as const satisfies Record<SiteEnvironment, LiveLinkTarget>;

/** What opening one copy of the site reports, as Live Link Opened properties. */
export const siteLinkOpenedProps = (platformId: string, environment: SiteEnvironment) => ({
  target: SITE_LINK_TARGET[environment],
  platform_id: platformId,
});
