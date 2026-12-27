// The one way the agent reads a retailer's product page for a deal: through
// the page reader and its public-address guard, only where the retailer's
// robots.txt lets SleekDropsBot read, and no more than once every
// RETAILER_READ_INTERVAL_SECONDS per retailer across every agent copy (a
// robots.txt read and a redirect each count as one). A redirect is followed
// only to the same product page, and only where robots.txt allows it: a page
// that sends the reader to another product is gone, so no deal is ever priced
// from a page other than its own.
import { isSameProductPage } from '../content/dealChecks.js';
import { claimRetailerRead } from '../db/deals.js';
import { HttpStatusError } from '../lib/httpStatusError.js';
import { createLogger } from '../lib/log.js';
import { sleep } from '../lib/sleep.js';
import { HOUR_MS } from '../lib/timeUnits.js';
import type { DealRetailer } from '../platform/dealSources.js';
import { NotPublicAddressError } from './publicAddress.js';
import { readRobotsFile, robotsAllows, type RobotsFile } from './robots.js';
import { fetchOfferPage, type OfferPage, type PageReadDeps } from './webpage.js';

/** The least time between two reads of one retailer's site. */
export const RETAILER_READ_INTERVAL_SECONDS = 10;

/** How long a retailer's robots.txt is trusted before it is read again. */
const ROBOTS_CACHE_HOURS = 6;

/** How many turns of a retailer's pace one read waits before it gives up for now. */
const MAX_PACE_WAITS = 12;

const GONE_STATUSES = new Set([404, 410]);
const REFUSING_STATUSES = new Set([401, 403, 451]);

/** Why a retailer's page was not read, for good. */
export const PAGE_REFUSALS = ['robots', 'address', 'status'] as const;
export type PageRefusal = (typeof PAGE_REFUSALS)[number];

export function isPageRefusal(value: unknown): value is PageRefusal {
  return PAGE_REFUSALS.some((refusal) => refusal === value);
}

/** What one read of a retailer's page came to. */
export type RetailerPageRead =
  | { kind: 'read'; page: OfferPage }
  /** The retailer will not have it read: its robots.txt, an address outside the public internet, or a 401, 403 or 451. */
  | { kind: 'refused'; why: PageRefusal }
  /** The page is not there any more: a 404 or a 410, or a redirect (its status) to another page. */
  | { kind: 'gone'; status: number }
  /** It could not be read this time, for a reason that may pass. */
  | { kind: 'failed'; error: unknown };

export interface RetailerPageDeps extends PageReadDeps {
  /** Takes the retailer's next read: 0 once taken, else how many milliseconds until it may be. */
  claimRead?: (retailerId: string) => Promise<number>;
  sleep?: (ms: number) => Promise<void>;
  readRobots?: (url: URL) => Promise<RobotsFile>;
}

export interface RetailerPageReader {
  read(retailer: Pick<DealRetailer, 'id'>, url: string): Promise<RetailerPageRead>;
}

/** Thrown when a retailer stays at its pace for longer than one read waits. */
export class RetailerPaceError extends Error {
  override readonly name = 'RetailerPaceError';

  constructor(readonly retailerId: string) {
    super(`${retailerId} was read by other work for longer than one read waits; it is tried again later`);
  }
}

/** Thrown into a failed read when a retailer's robots.txt could not be read: nothing on its site is read until it can be. */
export class RobotsUnreachableError extends Error {
  override readonly name = 'RobotsUnreachableError';

  constructor(
    readonly host: string,
    readonly why: string,
  ) {
    super(`the robots.txt of ${host} could not be read (${why}), so none of its pages are read for now`);
  }
}

/** Stops a read whose page redirects to another page. */
class PageMovedError extends Error {
  override readonly name = 'PageMovedError';

  constructor(readonly status: number) {
    super(`the page redirected (HTTP ${status}) to another page`);
  }
}

/** Stops a read of an address the retailer's robots.txt disallows. */
class RobotsDisallowedError extends Error {
  override readonly name = 'RobotsDisallowedError';

  constructor(readonly host: string) {
    super(`the robots.txt of ${host} disallows the page`);
  }
}

const log = createLogger('retailer-pages');

export function createRetailerPageReader(deps: RetailerPageDeps = {}): RetailerPageReader {
  const claimRead =
    deps.claimRead ?? ((retailerId: string) => claimRetailerRead(retailerId, RETAILER_READ_INTERVAL_SECONDS));
  const wait = deps.sleep ?? sleep;
  const readRobots = deps.readRobots ?? ((url: URL) => readRobotsFile(url, deps));
  const now = deps.now ?? Date.now;
  const robotsByOrigin = new Map<string, { robots: RobotsFile; readAtMs: number }>();

  async function paced(retailerId: string): Promise<void> {
    for (let waits = 0; waits <= MAX_PACE_WAITS; waits += 1) {
      const waitMs = await claimRead(retailerId);
      if (waitMs <= 0) return;
      await wait(waitMs);
    }
    throw new RetailerPaceError(retailerId);
  }

  /** The site's robots.txt, read again once it is ROBOTS_CACHE_HOURS old; one that could not be read is not kept. */
  async function robotsFor(retailerId: string, url: URL): Promise<RobotsFile> {
    const cached = robotsByOrigin.get(url.origin);
    if (cached && now() - cached.readAtMs < ROBOTS_CACHE_HOURS * HOUR_MS) return cached.robots;
    await paced(retailerId);
    const robots = await readRobots(url);
    if (robots.kind === 'unreachable') robotsByOrigin.delete(url.origin);
    else robotsByOrigin.set(url.origin, { robots, readAtMs: now() });
    return robots;
  }

  /** Throws unless the retailer's robots.txt lets the agent read `url`; then takes the paced read of it. */
  async function readableAt(retailerId: string, url: URL): Promise<void> {
    const robots = await robotsFor(retailerId, url);
    if (robots.kind === 'unreachable') throw new RobotsUnreachableError(url.hostname, robots.why);
    if (!robotsAllows(robots, `${url.pathname}${url.search}`)) throw new RobotsDisallowedError(url.hostname);
    await paced(retailerId);
  }

  return {
    async read(retailer, address) {
      try {
        await readableAt(retailer.id, new URL(address));
        const beforeRedirect = async (to: URL, status: number): Promise<void> => {
          if (!isSameProductPage(to.toString(), address)) throw new PageMovedError(status);
          await readableAt(retailer.id, to);
        };
        return { kind: 'read', page: await fetchOfferPage(address, { ...deps, beforeRedirect }) };
      } catch (err) {
        if (err instanceof RobotsDisallowedError) {
          log.info('retailer page refused by robots.txt', { retailer_id: retailer.id, host: err.host });
          return { kind: 'refused', why: 'robots' };
        }
        if (err instanceof PageMovedError) {
          log.info('retailer page redirects to another page', { retailer_id: retailer.id, status: err.status });
          return { kind: 'gone', status: err.status };
        }
        if (err instanceof NotPublicAddressError) return { kind: 'refused', why: 'address' };
        if (err instanceof HttpStatusError && GONE_STATUSES.has(err.status)) return { kind: 'gone', status: err.status };
        if (err instanceof HttpStatusError && REFUSING_STATUSES.has(err.status)) return { kind: 'refused', why: 'status' };
        return { kind: 'failed', error: err };
      }
    },
  };
}

/** The reader the deal loops share, so a retailer's robots.txt is read once for all of them. */
export const retailerPages = createRetailerPageReader();

