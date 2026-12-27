// When a deal stops being offered: the moment it expires, or 24 hours after its
// price was last checked, whichever comes first. A deal with no end date only
// goes stale. The build leaves out a deal
// already past either (data/deals.ts, on the build clock); a page built before
// then is brought up to date in the browser by scripts/deal-expiry.ts.
import { HOUR_MS } from './time-units.ts';

// Mirrors apps/agent/src/db/deals.ts (DEAL_STALE_AFTER_HOURS / isDealLive):
// the agent decides the same rule in SQL and over its rows. Both sides' tests
// pin the same literal examples.
/** A live deal not price-checked within this many hours is stale and not offered. */
export const DEAL_STALE_AFTER_HOURS = 24;

/** The two moments after which a built deal must no longer be offered. */
export interface DealEnds {
  /** Null when the deal has no end date. */
  expiresAt: Date | null;
  staleAfter: Date;
}

/** When a deal checked at `priceCheckedAt` goes stale. */
export function dealStaleAfter(priceCheckedAt: Date): Date {
  return new Date(priceCheckedAt.getTime() + DEAL_STALE_AFTER_HOURS * HOUR_MS);
}

/** True once `now` has reached either end. An unreadable end counts as passed, so a deal is never offered on a guess. */
export function hasDealEnded(ends: DealEnds, now: Date): boolean {
  const expiresAt = ends.expiresAt?.getTime() ?? Infinity;
  const staleAfter = ends.staleAfter.getTime();
  if (Number.isNaN(expiresAt) || Number.isNaN(staleAfter)) return true;
  return now.getTime() >= expiresAt || now.getTime() >= staleAfter;
}

/** Whether a deal row is offered at `now`: live, not expired and checked within DEAL_STALE_AFTER_HOURS. */
export function isDealLive(deal: { status: string; expiresAt: Date | null; priceCheckedAt: Date }, now: Date): boolean {
  return (
    deal.status === 'live' &&
    !hasDealEnded({ expiresAt: deal.expiresAt, staleAfter: dealStaleAfter(deal.priceCheckedAt) }, now)
  );
}
