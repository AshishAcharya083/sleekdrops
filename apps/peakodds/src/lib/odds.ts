// The one place a decimal price is formatted and turned into the chance it
// implies ([peakodds.odds-display]). Odds at or below 1 are not a price.

/** True when `odds` is a decimal price: a finite number above 1. */
export function isDecimalOdds(odds: number): boolean {
  return Number.isFinite(odds) && odds > 1;
}

function assertDecimalOdds(odds: number): void {
  if (!isDecimalOdds(odds)) throw new RangeError(`${odds} is not a decimal price above 1`);
}

/** '1.85'. Throws RangeError for a non-finite value or odds <= 1. */
export function formatDecimalOdds(odds: number): string {
  assertDecimalOdds(odds);
  return odds.toFixed(2);
}

/** Math.round(100 / odds), a whole percent. Throws RangeError for a non-finite value or odds <= 1. */
export function impliedChance(odds: number): number {
  assertDecimalOdds(odds);
  return Math.round(100 / odds);
}
