// Every page's <title> and meta description ([peakodds.page-meta]): the page's
// own heading and summary, then the site and edition, worded one way. The
// edition home, sport and round pages lead with the sports they cover and
// what readers search for there: previews and tips. A post keeps its own
// heading, with its sport and format's betting term added once when the post
// names none.
import { BETTING_COUNTRIES, type BettingCountry } from '../data/betting-apps.ts';
import type { CalculatorPage } from '../data/calculators.ts';
import { getEdition, type Edition } from '../data/editions.ts';
import { SITE_NAME } from '../data/site.ts';
import { sportInSentence } from './listing.ts';
import type { PeakOddsPost, PeakOddsPostType } from './posts.ts';
import {
  BETTING_APPS_TITLE,
  bettingAppsPageEdition,
  bettingAppsPageHref,
  countryHeading,
  countryInSentence,
  type BettingAppsPage,
} from './betting-app-pages.ts';

const LIST_FORMAT = new Intl.ListFormat('en-GB', { type: 'conjunction' });

export interface PageMeta {
  readonly title: string;
  readonly description: string;
}

/** 'Football, Round 5 | PunterGang Australia' and 'Football Round 5 previews, from the PunterGang Australia edition.' */
export function pageMeta(edition: Pick<Edition, 'name'>, page: { heading: string; summary: string }): PageMeta {
  const site = `${SITE_NAME} ${edition.name}`;
  return {
    title: `${page.heading} | ${site}`,
    description: `${page.summary}, from the ${site} edition.`,
  };
}

/** 'AFL, NRL and Cricket betting previews and tips | PunterGang Australia', described by the same sports and the page's tools. */
export function editionHomeMeta(edition: Pick<Edition, 'name' | 'leadSports'>): PageMeta {
  const [first, ...rest] = edition.leadSports;
  return pageMeta(edition, {
    heading: `${LIST_FORMAT.format(edition.leadSports)} betting previews and tips`,
    summary: `${LIST_FORMAT.format([first, ...rest.map(sportInSentence)])} previews and tips with the chance every price implies, plus betting guides and calculators`,
  });
}

/** 'AFL betting previews and tips | PunterGang Australia'. */
export function sportMeta(edition: Pick<Edition, 'name'>, sport: { readonly name: string }): PageMeta {
  return pageMeta(edition, {
    heading: `${sport.name} betting previews and tips`,
    summary: `${sport.name} previews and tips with the chance every price implies, plus ${sportInSentence(sport.name)} betting guides`,
  });
}

/** 'AFL Round 5 previews and tips | PunterGang Australia'. */
export function roundMeta(edition: Pick<Edition, 'name'>, sport: { readonly name: string }, round: { readonly name: string }): PageMeta {
  const heading = `${sport.name} ${round.name} previews and tips`;
  return pageMeta(edition, { heading, summary: `${heading}, with the chance every price implies` });
}

/** A calculator page's title from pageMeta, and its own description from data/calculators.ts. */
export function calculatorMeta(edition: Pick<Edition, 'name'>, page: Pick<CalculatorPage, 'title' | 'description'>): PageMeta {
  return { title: pageMeta(edition, { heading: page.title, summary: page.description }).title, description: page.description };
}

/** Words that tell a search a page is about betting; a plural counts too. */
const BETTING_TERMS = ['bet', 'betting', 'tips', 'odds', 'preview', 'punt', 'market'] as const;
const BETTING_TERM = new RegExp(`\\b(?:${BETTING_TERMS.join('|')})s?\\b`, 'i');

/** What a search for each format looks for, most wanted first. */
const FORMAT_SEARCH_TERMS: Readonly<Record<PeakOddsPostType, readonly [string, ...string[]]>> = {
  preview: ['betting tips', 'betting preview', 'odds'],
  article: ['betting preview', 'betting', 'odds'],
  guide: ['betting guide', 'betting tips', 'odds'],
};

/** Where a search result stops showing a title. */
const SEARCH_TITLE_MAX_CHARS = 60;
/** Where a search result stops showing a description. */
const SEARCH_DESCRIPTION_MAX_CHARS = 160;

type SearchPost = Pick<PeakOddsPost, 'title' | 'description' | 'sport' | 'postType'>;

/**
 * A post's search title and description. Its own title and dek (or pageMeta's
 * description when it has none), each given a betting term once when it names
 * none. The title takes the first of its sport and format's terms that still
 * fits a search result, after the title unless the title is a question, else
 * before it; with nothing fitting, the first term leads so a cut result still
 * shows it. The dek always leads with the first term and is cut at a word to
 * fit. The page's visible heading stays as written.
 */
export function postMeta(edition: Pick<Edition, 'name'>, post: SearchPost): PageMeta {
  const terms = postSearchTerms(post);
  const titleFor = (heading: string): string => pageMeta(edition, { heading, summary: heading }).title;
  const heading = hasBettingTerm(post.title) ? post.title : withSearchTerm(post.title, terms, titleFor);
  const description = post.description || pageMeta(edition, { heading, summary: heading }).description;
  return {
    title: titleFor(heading),
    description: hasBettingTerm(description) ? description : withLeadingTerm(description, terms[0]),
  };
}

/** A post's search keywords for its structured data: 'AFL betting tips', 'AFL betting preview', 'AFL odds'. */
export function postKeywords(post: Pick<PeakOddsPost, 'sport' | 'postType'>): readonly string[] {
  return FORMAT_SEARCH_TERMS[post.postType].map((term) => `${post.sport} ${term}`);
}

function hasBettingTerm(text: string): boolean {
  return BETTING_TERM.test(text);
}

/**
 * The terms a post's title may gain, most wanted first: its format's terms with
 * its sport ('cricket betting preview'), then without it, or only without it
 * when the title already names the sport.
 */
function postSearchTerms(post: SearchPost): readonly [string, ...string[]] {
  const terms = FORMAT_SEARCH_TERMS[post.postType];
  if (wordsOf(post.title).includes(wordsOf(post.sport))) return terms;
  const sport = sportInSentence(post.sport);
  const [first, ...rest] = terms;
  return [`${sport} ${first}`, ...rest.map((term) => `${sport} ${term}`), ...terms];
}

/** ' rugby union ' for 'Rugby Union', so a sport is found only as whole words. */
function wordsOf(text: string): string {
  return ` ${text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;
}

function withSearchTerm(title: string, terms: readonly [string, ...string[]], titleFor: (heading: string) => string): string {
  const separator = title.includes(':') ? ' - ' : ': ';
  const isQuestion = /[?!.]$/.test(title);
  const trailing = isQuestion ? [] : terms.map((term) => `${title}${separator}${term}`);
  const [firstLeading, ...leading] = terms.map((term) => `${leadIn(term)}${separator}${title}`);
  return [...trailing, firstLeading, ...leading].find((heading) => titleFor(heading).length <= SEARCH_TITLE_MAX_CHARS) ?? firstLeading;
}

function withLeadingTerm(description: string, term: string): string {
  const lead = `${leadIn(term)}: `;
  if (lead.length + description.length <= SEARCH_DESCRIPTION_MAX_CHARS) return `${lead}${description}`;
  const room = SEARCH_DESCRIPTION_MAX_CHARS - lead.length - 1;
  const lastSpace = description.lastIndexOf(' ', room);
  const kept = description.slice(0, lastSpace > 0 ? lastSpace : room).replace(/[\s,;:.-]+$/, '');
  return `${lead}${kept}…`;
}

function leadIn(term: string): string {
  return term.charAt(0).toUpperCase() + term.slice(1);
}

export interface BettingAppsMeta extends PageMeta {
  /** Site-relative, such as '/global/best-betting-apps/canada'. */
  readonly canonicalPath: string;
}

/** A best-betting-apps page's title, description and canonical path, each its own. */
export function bettingAppsMeta(page: BettingAppsPage): BettingAppsMeta {
  const edition = getEdition(bettingAppsPageEdition(page));
  const canonicalPath = bettingAppsPageHref(page);
  if (page.kind === 'all') {
    return {
      ...pageMeta(edition, {
        heading: `${BETTING_APPS_TITLE} by country`,
        summary: `The licensed betting apps in ${BETTING_COUNTRIES.length} regulated countries, each from its regulator's public register, with the legal age and where to get help`,
      }),
      canonicalPath,
    };
  }
  const { country } = page;
  return {
    ...pageMeta(edition, { heading: countryHeading(country), summary: countrySummary(country) }),
    canonicalPath,
  };
}

function countrySummary(country: BettingCountry): string {
  const where = countryInSentence(country);
  const rules = `the ${country.regulatorShortName} register, the ${country.legalAge}+ minimum age and where to get help`;
  switch (country.market) {
    case 'licensed':
      return `The ${country.apps.length} betting apps licensed in ${where}, ranked, with ${rules}`;
    case 'monopoly':
      return `The one betting operator licensed in ${where}, with ${rules}`;
    case 'suspended':
    case 'relicensing':
      return `Why no betting app is listed in ${where} for now, with ${rules}`;
    default: {
      const unknown: never = country.market;
      throw new Error(`Unknown betting market '${String(unknown)}'`);
    }
  }
}
