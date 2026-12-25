// Every page's <title> and meta description ([peakodds.page-meta]): the page's
// own heading and summary, then the site and edition, worded one way.
import { BETTING_COUNTRIES, type BettingCountry } from '../data/betting-apps.ts';
import { getEdition, type Edition } from '../data/editions.ts';
import { SITE_NAME } from '../data/site.ts';
import type { PeakOddsPost } from './posts.ts';
import {
  BETTING_APPS_TITLE,
  bettingAppsPageEdition,
  bettingAppsPageHref,
  countryHeading,
  countryInSentence,
  type BettingAppsPage,
} from './betting-app-pages.ts';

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

/** A post's title from pageMeta, and its own dek as the description, or pageMeta's when it has none. */
export function postMeta(edition: Pick<Edition, 'name'>, post: Pick<PeakOddsPost, 'title' | 'description'>): PageMeta {
  const meta = pageMeta(edition, { heading: post.title, summary: post.title });
  return { title: meta.title, description: post.description || meta.description };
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
