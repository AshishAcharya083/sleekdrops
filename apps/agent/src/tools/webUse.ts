// What one run got from the web, for its session's summary. A search web access
// cannot take is answered by SearXNG without a word to the stage, and a page
// that does not load leaves only its snippet. A thin dossier looks the same
// whichever of them made it thin, so the run has to say.
//
// Nothing between a stage and its searches knows which run they belong to, so
// the count travels the way the model call in flight does (llm/callTrace.ts).
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Answered, SearchService, WebAccessTrouble } from './webSearch.js';

export interface WebUse {
  answered: Record<SearchService, number>;
  /** What kept web access from the searches it did not answer, each reason once. */
  webAccessWas: Set<WebAccessTrouble>;
  failedSearches: number;
  /** Answered, but without a result. */
  emptySearches: number;
  pagesRead: number;
  pagesUnread: number;
  /** Queries searched within the recent period they name. */
  periodSearches: number;
  /** Of those, the ones asked again without the period because it found nothing or failed. */
  periodFallbacks: number;
}

const currentRun = new AsyncLocalStorage<WebUse>();

export function newWebUse(): WebUse {
  return {
    answered: { web_access: 0, searxng: 0 },
    webAccessWas: new Set(),
    failedSearches: 0,
    emptySearches: 0,
    pagesRead: 0,
    pagesUnread: 0,
    periodSearches: 0,
    periodFallbacks: 0,
  };
}

/** Run `fn` with every search and page read inside it counted in `use`. */
export function withWebUse<T>(use: WebUse, fn: () => T): T {
  return currentRun.run(use, fn);
}

/** Count one search by its answer, null when it failed. No-op outside a run. */
export function noteSearch(answer: Answered<unknown> | null): void {
  const use = currentRun.getStore();
  if (!use) return;
  if (!answer) {
    use.failedSearches += 1;
    return;
  }
  use.answered[answer.answeredBy] += 1;
  if (answer.hits.length === 0) use.emptySearches += 1;
}

/** Keep why web access does not answer a search, whether or not another service then does. No-op outside a run. */
export function noteWebAccessTrouble(trouble: WebAccessTrouble): void {
  currentRun.getStore()?.webAccessWas.add(trouble);
}

/** Count one page a run asked for. No-op outside a run. */
export function notePage(read: boolean): void {
  const use = currentRun.getStore();
  if (!use) return;
  if (read) use.pagesRead += 1;
  else use.pagesUnread += 1;
}

/** Count one query searched within its period, and whether it was asked again without it. No-op outside a run. */
export function notePeriodSearch(askedAgain: boolean): void {
  const use = currentRun.getStore();
  if (!use) return;
  use.periodSearches += 1;
  if (askedAgain) use.periodFallbacks += 1;
}

/** `summary` and, for a run that used the web, who answered its searches and how many of its pages could be read. */
export function summaryWithWebUse(summary: string, use: WebUse): string {
  const searches = [
    [use.answered.web_access, 'by web access'],
    [use.answered.searxng, 'by SearXNG'],
    [use.failedSearches, 'failed'],
  ].flatMap(([count, what]) => (count === 0 ? [] : [`${count} ${what}`]));
  const missed = use.answered.searxng + use.failedSearches > 0 && use.webAccessWas.size > 0;
  const reasons = missed ? ` (web access ${[...use.webAccessWas].join(', ')})` : '';
  const pages = use.pagesRead + use.pagesUnread;
  const used = [
    ...(searches.length > 0 ? [`searches: ${searches.join(', ')}${reasons}`] : []),
    ...(use.emptySearches > 0 ? [`without results: ${use.emptySearches}`] : []),
    ...(pages > 0 ? [`pages: ${use.pagesRead} of ${pages} read`] : []),
  ];
  return [summary, ...used].join('; ');
}
