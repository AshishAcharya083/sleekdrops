// The best-betting-apps pages ([peakodds.betting-app-pages]): where each one lives,
// the country picker, which page the Sections link marks, the words each page
// derives from its country's data, the build guard against a post or sport
// taking the pages' address, and their structured data. The All page lists
// every country in the Global edition; a country of another edition, such as
// Australia, has its page at that edition's best-betting-apps address.
import type { BettingCountry, BettingCountrySlug, BettingMarket } from '../data/betting-apps.ts';
import { BETTING_COUNTRIES } from '../data/betting-apps.ts';
import { editionHref, getEdition, type EditionId } from '../data/editions.ts';
import { plural } from './format.ts';
import { ALL_EDITIONS, editionAlternates, type EditionAlternate } from './page-head.ts';
import { siteUrl } from './site-url.ts';
import { SCHEMA_CONTEXT, breadcrumbList, editionCrumb } from './structured-data.ts';

/** The pages' path segment under an edition. */
export const BETTING_APPS_SEGMENT = 'best-betting-apps';

/** The edition the All page, and every country page but other editions' own, lives in. */
export const BETTING_APPS_HOME_EDITION: EditionId = 'global';

/** '/global/best-betting-apps', the All page. */
export const BETTING_APPS_HREF = editionHref(BETTING_APPS_HOME_EDITION, BETTING_APPS_SEGMENT);

export const BETTING_APPS_TITLE = 'Best betting apps';

/** The Sections link to the All page, short enough to keep the row on one line on desktop. */
export const BETTING_APPS_NAV_LABEL = 'Betting apps';

/** One page: the All overview, or one country's list. */
export type BettingAppsPage = { readonly kind: 'all' } | { readonly kind: 'country'; readonly country: BettingCountry };

/** '/global/best-betting-apps/canada', or '/au/best-betting-apps' for the AU edition's own country. */
export function bettingCountryHref(country: Pick<BettingCountry, 'slug' | 'edition'>): string {
  return country.edition === BETTING_APPS_HOME_EDITION
    ? editionHref(BETTING_APPS_HOME_EDITION, BETTING_APPS_SEGMENT, country.slug)
    : editionHref(country.edition, BETTING_APPS_SEGMENT);
}

export function bettingAppsPageHref(page: BettingAppsPage): string {
  return page.kind === 'all' ? BETTING_APPS_HREF : bettingCountryHref(page.country);
}

/** The edition a page is shown in. */
export function bettingAppsPageEdition(page: BettingAppsPage): EditionId {
  return page.kind === 'all' ? BETTING_APPS_HOME_EDITION : page.country.edition;
}

/**
 * The page at /<edition>/best-betting-apps: the All page in the Global
 * edition, the edition's one country anywhere else, and null for an edition
 * with no country. An edition with two countries would give both the same
 * address, so it fails the build.
 */
export function bettingAppsIndexPage(
  editionId: EditionId,
  countries: readonly BettingCountry[] = BETTING_COUNTRIES,
): BettingAppsPage | null {
  if (editionId === BETTING_APPS_HOME_EDITION) return { kind: 'all' };
  const own = countries.filter((country) => country.edition === editionId);
  if (own.length > 1) {
    throw new Error(
      `The ${editionId} edition has ${own.length} betting countries (${own.map((country) => country.slug).join(', ')}), but its best-betting-apps page can show only one.`,
    );
  }
  return own.length === 1 ? { kind: 'country', country: own[0] } : null;
}

/**
 * A page's hreflang links: each edition's own best-betting-apps page (the All
 * page on Global, Australia's on AU) names the others; a page under the All
 * page, such as Canada's, has no copy on another edition and names none.
 */
export function bettingAppsAlternates(
  page: BettingAppsPage,
  countries: readonly BettingCountry[] = BETTING_COUNTRIES,
): readonly EditionAlternate[] {
  if (bettingAppsPageHref(page) !== editionHref(bettingAppsPageEdition(page), BETTING_APPS_SEGMENT)) return [];
  const editions = ALL_EDITIONS.filter((id) => bettingAppsIndexPage(id, countries) !== null);
  return editionAlternates(editions, BETTING_APPS_SEGMENT);
}

/** The countries with a page under /global/best-betting-apps/<slug>. */
export function homeEditionCountries(countries: readonly BettingCountry[] = BETTING_COUNTRIES): BettingCountry[] {
  return countries.filter((country) => country.edition === BETTING_APPS_HOME_EDITION);
}

/** Every best-betting-apps page: the All page, then each country in data order. */
export function bettingAppsPages(countries: readonly BettingCountry[] = BETTING_COUNTRIES): BettingAppsPage[] {
  return [{ kind: 'all' }, ...countries.map((country): BettingAppsPage => ({ kind: 'country', country }))];
}

export interface PickerLink {
  readonly label: string;
  readonly href: string;
  /** Whether the link is the page at the path it was built for. */
  readonly current: boolean;
}

/** The country picker on the page at `path`, already normalised by pagePath: All, then every country. */
export function countryPickerLinks(path: string, countries: readonly BettingCountry[] = BETTING_COUNTRIES): PickerLink[] {
  return [
    { label: 'All', href: BETTING_APPS_HREF },
    ...countries.map((country) => ({ label: country.name, href: bettingCountryHref(country) })),
  ].map((link) => ({ ...link, current: link.href === path }));
}

/** The Sections link's aria-current at `path` (normalised by pagePath): 'page' on the All page, 'true' on a country's. */
export function bettingAppsCurrent(path: string, countries: readonly BettingCountry[] = BETTING_COUNTRIES): 'page' | 'true' | undefined {
  if (path === BETTING_APPS_HREF) return 'page';
  return countries.some((country) => bettingCountryHref(country) === path) ? 'true' : undefined;
}

/**
 * Fails the build when a post or a sport would take the pages' address:
 * /<edition>/best-betting-apps has the shape of a post or sport page, and
 * /global/best-betting-apps/<country> that of a round page. The pages would
 * win, silently hiding the other.
 */
export function assertNoBettingAppsSlugClash(
  editionId: EditionId,
  posts: readonly { readonly slug: string }[],
  sports: readonly { readonly slug: string; readonly name: string }[],
): void {
  const where = editionHref(editionId, BETTING_APPS_SEGMENT);
  if (posts.some((post) => post.slug === BETTING_APPS_SEGMENT)) {
    throw new Error(`The best betting apps page and the post '${BETTING_APPS_SEGMENT}' would both be ${where}. Rename the post's slug.`);
  }
  const sport = sports.find((candidate) => candidate.slug === BETTING_APPS_SEGMENT);
  if (sport) {
    throw new Error(`The best betting apps pages and the sport '${sport.name}' would both be under ${where}. Rename the sport.`);
  }
}

/** The countries whose name takes 'the' in a sentence. */
const NAMES_WITH_THE: ReadonlySet<BettingCountrySlug> = new Set(['united-kingdom', 'united-states', 'netherlands']);

/** The country as it reads mid-sentence: 'the United Kingdom', 'Canada'. */
export function countryInSentence(country: Pick<BettingCountry, 'slug' | 'name'>): string {
  return NAMES_WITH_THE.has(country.slug) ? `the ${country.name}` : country.name;
}

/** The countries whose regulator's own name is used bare, as a proper noun: 'licensed by Spelinspektionen'. */
const REGULATORS_WITHOUT_THE: ReadonlySet<BettingCountrySlug> = new Set(['netherlands', 'sweden', 'denmark', 'colombia']);

/** The regulator as it reads mid-sentence: 'the Gambling Commission', 'Coljuegos'. */
export function regulatorInSentence(country: Pick<BettingCountry, 'slug' | 'regulator'>): string {
  return REGULATORS_WITHOUT_THE.has(country.slug) ? country.regulator : `the ${country.regulator}`;
}

/** 'Best betting apps in the United Kingdom', each country page's heading and title. */
export function countryHeading(country: Pick<BettingCountry, 'slug' | 'name'>): string {
  return `${BETTING_APPS_TITLE} in ${countryInSentence(country)}`;
}

/** '8 betting apps licensed by the Gambling Commission.' and the like, under the country page's title. */
export function countryLede(country: BettingCountry): string {
  const where = countryInSentence(country);
  const lede: Record<BettingMarket, () => string> = {
    licensed: () => `${plural(country.apps.length, 'betting app')} licensed by ${regulatorInSentence(country)}, ranked.`,
    monopoly: () => `${country.apps[0]?.name ?? 'One operator'} is the only betting operator licensed in ${where}.`,
    suspended: () => `Betting apps are banned in ${where} for now, so none is listed.`,
    relicensing: () => `Every betting licence in ${where} is being reissued, so none is listed for now.`,
  };
  return lede[country.market]();
}

/** The note beside a list of a country's apps: 'Ranked 1 to 8', 'The one licensed operator', or null for none. */
export function rankNote(country: BettingCountry): string | null {
  if (country.apps.length === 0) return null;
  return country.market === 'monopoly' ? 'The one licensed operator' : `Ranked 1 to ${country.apps.length}`;
}

/** What decides the order of a country's apps: the same for every ranked list, and offers never count. */
export const RANKING_BASIS =
  'We rank the apps on their range of sports and markets, app quality and safer-gambling tools. Bonuses and offers count for nothing.';

/** The ranking basis where a page has an order to explain: every page but a one-operator or empty list. */
export function rankingBasisLine(country?: BettingCountry): string | null {
  if (country && (country.market !== 'licensed' || country.apps.length < 2)) return null;
  return RANKING_BASIS;
}

/** Why a market with no apps lists none, for its card and its empty list. */
export function emptyListLine(country: BettingCountry): string | null {
  if (country.apps.length > 0) return null;
  return country.market === 'suspended' ? 'Betting apps are banned for now.' : 'Every licence is being reissued.';
}

/** 'Is online betting legal in <country>?', answered from the country's market and regulator. */
export function legalityAnswer(country: BettingCountry): string {
  const answers: Record<BettingMarket, string> = {
    licensed: `Yes, with an app licensed by ${regulatorInSentence(country)}. ${country.localNotes[0]}`,
    monopoly: `Yes, but only with ${country.apps[0]?.name ?? 'the one licensed operator'}, the one operator the law allows.`,
    suspended: `Not for now. ${country.localNotes[0]}`,
    relicensing: `Only with a licensed operator, and every licence is being reissued. ${country.localNotes[0]}`,
  };
  return answers[country.market];
}

/** 'Gambling Regulatory Authority of Ireland (GRAI). It keeps …', naming a short name only when it differs. */
export function regulatorAnswer(country: Pick<BettingCountry, 'regulator' | 'regulatorShortName'>): string {
  const name =
    country.regulatorShortName === country.regulator ? country.regulator : `${country.regulator} (${country.regulatorShortName})`;
  return `${name}. It keeps the public register we check this list against.`;
}

/** The first and last day the countries' lists were checked, 'YYYY-MM-DD'. */
export function lastCheckedSpan(countries: readonly Pick<BettingCountry, 'lastChecked'>[] = BETTING_COUNTRIES): {
  readonly first: string;
  readonly last: string;
} {
  if (countries.length === 0) throw new Error('No betting countries to date');
  const days = countries.map((country) => country.lastChecked).sort();
  return { first: days[0], last: days[days.length - 1] };
}

/** A page's ItemList and BreadcrumbList, for jsonLdText. Apps are named only: no address, rating or review. */
export function bettingAppsStructuredData(page: BettingAppsPage, site: URL | undefined): Record<string, unknown> {
  const url = (path: string): string => siteUrl(path, site);
  const edition = getEdition(bettingAppsPageEdition(page));
  const list =
    page.kind === 'all'
      ? {
          name: `${BETTING_APPS_TITLE} by country`,
          items: BETTING_COUNTRIES.map((country) => ({ name: country.name, url: url(bettingCountryHref(country)) })),
        }
      : { name: countryHeading(page.country), items: page.country.apps.map((app) => ({ name: app.name })) };
  const crumbs = [
    editionCrumb(edition),
    { name: BETTING_APPS_TITLE, path: BETTING_APPS_HREF },
    ...(page.kind === 'country' ? [{ name: page.country.name, path: bettingCountryHref(page.country) }] : []),
  ];
  return {
    '@context': SCHEMA_CONTEXT,
    '@graph': [
      {
        '@type': 'ItemList',
        name: list.name,
        url: url(bettingAppsPageHref(page)),
        numberOfItems: list.items.length,
        itemListOrder: 'https://schema.org/ItemListOrderAscending',
        itemListElement: list.items.map((item, index) => ({ '@type': 'ListItem', position: index + 1, ...item })),
      },
      breadcrumbList(crumbs, site),
    ],
  };
}
