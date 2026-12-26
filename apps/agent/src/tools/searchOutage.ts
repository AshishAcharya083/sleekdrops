// When it is the web search that is down, and not a topic that is thin.
// webSearchMany reports a failed search as one with no results, which is right
// for one query among many. When most of them fail, what they brought back says
// nothing about the topic, and the evidence check would turn it down unread.
import type { MissingConfigError } from '../lib/missingConfigError.js';
import type { SerpRead } from './webSearch.js';

/** pipeline/failures.ts recognises it by name: the search comes back, so the article is worth another run. */
export class SearchOutageError extends Error {
  override readonly name = 'SearchOutageError';

  constructor(searches: readonly SerpRead[]) {
    const { length: without } = searches.filter(({ results }) => results.length === 0);
    super(`${without} of ${searches.length} web searches brought nothing back, so the search service is down or its engines are refusing it`);
  }
}

/** What to stop with when these searches say nothing about the topic. A missing setting is for a person: no retry supplies it. */
export function searchFailure(searches: readonly SerpRead[]): MissingConfigError | SearchOutageError {
  return searches.find(({ missing }) => missing)?.missing ?? new SearchOutageError(searches);
}

/** Throws when not one of these searches found anything. */
export function assertSearchWorked(searches: readonly SerpRead[]): void {
  if (searches.length > 0 && searches.every(({ results }) => results.length === 0)) throw searchFailure(searches);
}

/** Whether most of these searches failed. One that answers with nothing did not: a narrow query can honestly find nothing. */
export function mostlyFailed(searches: readonly SerpRead[]): boolean {
  return searches.filter(({ failed }) => failed).length * 2 > searches.length;
}
