/** Types for the plain-ESM content-source filters in ./content-source.mjs. */

export const SLEEKDROPS_PLATFORM_ID: 'sleekdrops';
export function postsFilter(): string;
export function affiliateLinksFilter(): string;
export function dealsFilter(): string;
export function listableDeals<T extends { go_slug: string }>(
  deals: readonly T[],
  linkSlugs: ReadonlySet<string>,
): { listed: T[]; unlinked: T[] };
export function isTableNotCreatedYet(table: string, status: number, body: string): boolean;
export function filtersBeforeSharedTables(status: number, body: string, filters: string): string | null;
