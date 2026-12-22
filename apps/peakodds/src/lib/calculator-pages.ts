// Where the calculator pages in data/calculators.ts live on the site and how
// they point at each other ([peakodds.bet-calculator]): every page's route on
// each of its editions, the links between an edition's calculators, the
// other edition's copy of a page for hreflang and the edition switch, and
// each page's FAQPage and WebApplication structured data.
import { calculatorPagesFor, type CalculatorKind, type CalculatorPage } from '../data/calculators.ts';
import { EDITIONS, editionHref, getEdition, type Edition, type EditionId } from '../data/editions.ts';
import { SITE_NAME } from '../data/site.ts';
import type { SectionCurrent } from './sections-nav.ts';

/** The edition's main bet calculator, which the Sections nav links and every other calculator page sits under. */
export const MAIN_CALCULATOR_SLUG = 'bet-calculator';

export interface CalculatorRoute {
  readonly edition: Edition;
  readonly page: CalculatorPage;
}

/** Every calculator page on every edition it lists, in edition and list order: the pages the build must publish. */
export function calculatorRoutes(kind?: CalculatorKind): readonly CalculatorRoute[] {
  return EDITIONS.flatMap((edition) =>
    calculatorPagesFor(edition.id)
      .filter((page) => kind === undefined || page.kind === kind)
      .map((page) => ({ edition, page })),
  );
}

/** '/global/lucky-15-calculator'. */
export function calculatorHref(editionId: EditionId, page: Pick<CalculatorPage, 'slug'>): string {
  return editionHref(editionId, page.slug);
}

/**
 * Fails the build when a post would share a calculator page's address:
 * /<edition>/<calculator> and /<edition>/<slug> have the same shape.
 */
export function assertNoCalculatorSlugClash(editionId: EditionId, posts: readonly { readonly slug: string }[]): void {
  const slugs = new Set(calculatorPagesFor(editionId).map((page) => page.slug));
  const clash = posts.find((post) => slugs.has(post.slug));
  if (clash) {
    throw new Error(
      `The PunterGang calculator page and the post '${clash.slug}' would both be ${editionHref(editionId, clash.slug)}. Rename the post's slug.`,
    );
  }
}

/** What a page is called in links and crumbs: its title before the dash, such as 'Lucky 15 Calculator'. */
export function calculatorName(page: Pick<CalculatorPage, 'title'>): string {
  return page.title.split(' - ')[0].trim();
}

export interface CalculatorLink {
  readonly label: string;
  readonly href: string;
  readonly current: boolean;
}

export interface CalculatorLinks {
  readonly heading: string;
  readonly links: readonly CalculatorLink[];
}

/** Every calculator on the edition, for the list under the page whose slug is `currentSlug`. */
export function calculatorLinks(editionId: EditionId, currentSlug: string): CalculatorLinks {
  return {
    heading: currentSlug === MAIN_CALCULATOR_SLUG ? 'Calculators by bet type' : 'Other calculators',
    links: calculatorPagesFor(editionId).map((page) => ({
      label: calculatorName(page),
      href: calculatorHref(editionId, page),
      current: page.slug === currentSlug,
    })),
  };
}

export interface CalculatorAlternate {
  readonly hreflang: string;
  readonly href: string;
}

/**
 * The page's copy on each edition that has one, for its hreflang links, or
 * none when only one edition has the page.
 */
export function calculatorAlternates(slug: string): readonly CalculatorAlternate[] {
  const editions = EDITIONS.filter((edition) => calculatorPagesFor(edition.id).some((page) => page.slug === slug));
  if (editions.length < 2) return [];
  return editions.map((edition) => ({ hreflang: edition.locale, href: editionHref(edition.id, slug) }));
}

/**
 * Where the header's switch to `optionId` goes from the page at `path` (as
 * pagePath gives it): the same calculator on that edition, or null when `path`
 * is no calculator page the other edition also has.
 */
export function calculatorSwitchHref(editionId: EditionId, optionId: EditionId, path: string): string | null {
  const page = calculatorPagesFor(editionId).find((candidate) => calculatorHref(editionId, candidate) === path);
  if (!page) return null;
  return calculatorPagesFor(optionId).some((candidate) => candidate.slug === page.slug) ? calculatorHref(optionId, page) : null;
}

/** The Sections nav's Bet calculator state at `path`: the page itself, another calculator under it, or neither. */
export function calculatorSectionCurrent(editionId: EditionId, path: string): SectionCurrent | undefined {
  const page = calculatorPagesFor(editionId).find((candidate) => calculatorHref(editionId, candidate) === path);
  if (!page) return undefined;
  return page.slug === MAIN_CALCULATOR_SLUG ? 'page' : 'true';
}

/** The page's WebApplication and FAQPage JSON-LD, one graph, for jsonLdText. */
export function calculatorStructuredData(page: CalculatorPage, editionId: EditionId, canonicalUrl: string): Record<string, unknown> {
  const { locale } = getEdition(editionId);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebApplication',
        name: page.title,
        description: page.description,
        url: canonicalUrl,
        applicationCategory: 'UtilitiesApplication',
        operatingSystem: 'Any',
        browserRequirements: 'Requires JavaScript',
        isAccessibleForFree: true,
        inLanguage: locale,
        keywords: page.keywords.join(', '),
        publisher: { '@type': 'Organization', name: SITE_NAME },
      },
      {
        '@type': 'FAQPage',
        url: canonicalUrl,
        inLanguage: locale,
        mainEntity: page.faq.map((item) => ({
          '@type': 'Question',
          name: item.question,
          acceptedAnswer: { '@type': 'Answer', text: item.answer },
        })),
      },
    ],
  };
}
