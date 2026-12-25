// Where the calculator pages in data/calculators.ts live on the site and how
// they point at each other ([peakodds.bet-calculator]): every page's route on
// each of its editions, the hub's bet-type table and each page's related
// calculators, the other edition's copy of a page for hreflang and the
// edition switch, and each page's FAQPage and WebApplication structured data.
import {
  CALCULATOR_PAGES,
  MAIN_CALCULATOR_SLUG,
  calculatorPagesFor,
  type BetTypePage,
  type CalculatorKind,
  type CalculatorPage,
  type CalculatorReference,
} from '../data/calculators.ts';
import { EDITIONS, editionHref, getEdition, type Edition, type EditionId } from '../data/editions.ts';
import { SITE_NAME } from '../data/site.ts';
import type { SectionCurrent } from './sections-nav.ts';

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
 * Fails the build when a post takes any calculator page's slug, on any
 * edition: /<edition>/<calculator> and /<edition>/<slug> have the same shape,
 * and the built-site check counts a page at a calculator's address on an
 * edition without that calculator as one built on the wrong edition.
 */
export function assertNoCalculatorSlugClash(editionId: EditionId, posts: readonly { readonly slug: string }[]): void {
  const clash = posts.find((post) => CALCULATOR_SLUGS.has(post.slug));
  if (clash) {
    throw new Error(
      `The post ${editionHref(editionId, clash.slug)} takes the slug of a PunterGang calculator page. Rename the post's slug.`,
    );
  }
}

const CALCULATOR_SLUGS: ReadonlySet<string> = new Set(CALCULATOR_PAGES.map((page) => page.slug));

/** What a page is called in links and crumbs: its title before the dash, such as 'Lucky 15 Calculator'. */
export function calculatorName(page: Pick<CalculatorPage, 'title'>): string {
  return page.title.split(' - ')[0].trim();
}

/** A bet-type page as a link: its name, address and summary. */
export interface CalculatorLink {
  readonly name: string;
  readonly href: string;
  readonly summary: string;
}

/** A row of the hub's bet-type table: the page as a link, with the selections it takes, the bets they make and what it covers. */
export interface CalculatorReferenceRow extends CalculatorLink, CalculatorReference {}

/** Every bet-type page on the edition, in list order, as its hub's reference table shows them. */
export function calculatorReference(editionId: EditionId): readonly CalculatorReferenceRow[] {
  return betTypePagesFor(editionId).map((page) => ({ ...calculatorLink(editionId, page), ...page.reference }));
}

/**
 * The calculators `page` links to on `editionId`, in its own order. Throws
 * when one is not a bet-type page on that edition.
 */
export function relatedCalculators(editionId: EditionId, page: Pick<CalculatorPage, 'slug' | 'related'>): readonly CalculatorLink[] {
  const pages = betTypePagesFor(editionId);
  return page.related.map((slug) => {
    const related = pages.find((candidate) => candidate.slug === slug);
    if (!related) throw new Error(`The ${editionId} ${page.slug} page links '${slug}', which is no bet-type calculator on that edition`);
    return calculatorLink(editionId, related);
  });
}

function betTypePagesFor(editionId: EditionId): readonly BetTypePage[] {
  return calculatorPagesFor(editionId).filter((page): page is BetTypePage => page.layout === 'bet-type');
}

function calculatorLink(editionId: EditionId, page: BetTypePage): CalculatorLink {
  return { name: calculatorName(page), href: calculatorHref(editionId, page), summary: page.summary };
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
