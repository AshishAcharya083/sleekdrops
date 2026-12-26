// A sweep in which no search found anything. webSearchMany reports a failed
// search as one with no results, which is right for one query among many. When
// all of them are empty the search is down, and a dossier written from nothing
// would have the evidence check turn down a topic nobody has looked into.
import type { SerpRead } from './webSearch.js';

/** pipeline/failures.ts recognises it by name: the search comes back, so the stage is worth another run. */
export class SearchOutageError extends Error {
  override readonly name = 'SearchOutageError';

  constructor(searches: number) {
    super(`none of the ${searches} web searches found anything, so the search service is down or its engines are refusing it`);
  }
}

/** Throws when not one of these searches found anything. */
export function assertSearchWorked(searches: readonly SerpRead[]): void {
  if (searches.length > 0 && searches.every(({ results }) => results.length === 0)) {
    throw new SearchOutageError(searches.length);
  }
}
