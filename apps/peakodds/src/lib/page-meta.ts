// Every page's <title> and meta description ([peakodds.page-meta]): the page's
// own heading and summary, then the site and edition, worded one way.
import type { Edition } from '../data/editions.ts';
import { SITE_NAME } from '../data/site.ts';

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
