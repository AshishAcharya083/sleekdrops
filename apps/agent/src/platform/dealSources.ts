// Where a deals site's deals may come from: its closed list of retailers, the
// domains it refuses outright and the categories a deal may be filed under.
// Each brand keeps its own in platform/<brand>/ ([agent.platform-modules]);
// feature code reaches them only through dealSourcesFor.
import { SLEEKDROPS_DEAL_SOURCES } from './sleekdrops/deals.js';
import { SLEEKDROPS_PLATFORM_ID } from './sleekdrops/index.js';

/** A retailer whose product pages the agent may read and offer deals from. */
export interface DealRetailer {
  /** Lowercase words joined by hyphens, such as jb-hi-fi: the id its reads are paced and its events are counted by. */
  id: string;
  /** As the price-checked stamp names it. */
  name: string;
  /** Bare hostnames; a subdomain of one is the retailer's too. */
  domains: readonly string[];
  /** Whether a path on its site is one of its product pages. */
  productPath: RegExp;
}

/** A retailer whose pages are never read, and why. */
export interface RefusedRetailer {
  name: string;
  /** Bare hostnames; a subdomain of one is refused too. */
  domains: readonly string[];
  why: string;
}

export interface DealSources {
  retailers: readonly DealRetailer[];
  refused: readonly RefusedRetailer[];
  /** The slugs of the site's categories, one of which every deal is filed under. */
  categorySlugs: readonly string[];
  /** What the scout searches each retailer's site for. */
  searchTerms: readonly string[];
}

const DEAL_SOURCES: Readonly<Record<string, DealSources>> = {
  [SLEEKDROPS_PLATFORM_ID]: SLEEKDROPS_DEAL_SOURCES,
};

/** The platform's deal sources, or null for a platform with none. */
export function dealSourcesFor(platformId: string): DealSources | null {
  return DEAL_SOURCES[platformId] ?? null;
}
