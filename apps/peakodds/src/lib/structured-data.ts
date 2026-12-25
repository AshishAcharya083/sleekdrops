// The JSON-LD every page kind shares, for jsonLdText: a BreadcrumbList from
// the page's trail of crumbs, and the WebSite and Organization an edition
// home names. Every address is absolute, on the site's origin.
import { editionHref, type Edition } from '../data/editions.ts';
import { SITE_LOGO_PATH, SITE_NAME } from '../data/site.ts';
import { siteUrl } from './site-url.ts';

export const SCHEMA_CONTEXT = 'https://schema.org';

/** One step of a page's trail: its name and site path. */
export interface Crumb {
  readonly name: string;
  /** Site-relative, such as '/au/afl'. */
  readonly path: string;
}

/** The first crumb of every trail: 'PunterGang Australia' at '/au'. */
export function editionCrumb(edition: Pick<Edition, 'id' | 'name'>): Crumb {
  return { name: `${SITE_NAME} ${edition.name}`, path: editionHref(edition.id) };
}

/** A sport page's trail, and a round page's when given its round: Edition > Sport > Round. */
export function listingCrumbs(
  edition: Pick<Edition, 'id' | 'name'>,
  sport: { readonly name: string; readonly slug: string },
  round?: { readonly name: string; readonly slug: string },
): Crumb[] {
  return [
    editionCrumb(edition),
    { name: sport.name, path: editionHref(edition.id, sport.slug) },
    ...(round === undefined ? [] : [{ name: round.name, path: editionHref(edition.id, sport.slug, round.slug) }]),
  ];
}

/** The trail as a BreadcrumbList node, for a page's own @graph. */
export function breadcrumbList(crumbs: readonly Crumb[], site: URL | undefined): Record<string, unknown> {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: crumb.name,
      item: siteUrl(crumb.path, site),
    })),
  };
}

/** The trail as a page's own BreadcrumbList script. */
export function breadcrumbStructuredData(crumbs: readonly Crumb[], site: URL | undefined): Record<string, unknown> {
  return { '@context': SCHEMA_CONTEXT, ...breadcrumbList(crumbs, site) };
}

/** An edition home's WebSite, published by the PunterGang Organization with its logo. */
export function editionHomeStructuredData(
  edition: Pick<Edition, 'id' | 'name' | 'locale'>,
  description: string,
  site: URL | undefined,
): Record<string, unknown> {
  const homeUrl = siteUrl(editionHref(edition.id), site);
  const organizationId = `${siteUrl('/', site)}#organization`;
  return {
    '@context': SCHEMA_CONTEXT,
    '@graph': [
      {
        '@type': 'Organization',
        '@id': organizationId,
        name: SITE_NAME,
        url: homeUrl,
        logo: siteUrl(SITE_LOGO_PATH, site),
      },
      {
        '@type': 'WebSite',
        '@id': `${homeUrl}#website`,
        name: `${SITE_NAME} ${edition.name}`,
        url: homeUrl,
        description,
        inLanguage: edition.locale,
        publisher: { '@id': organizationId },
      },
    ],
  };
}
