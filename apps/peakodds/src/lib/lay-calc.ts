// The lay calculator's maths ([peakodds.bet-calculator]): the lay stake that
// leaves the same result whichever way a back bet settles, the liability it
// carries, and that result either way. Exchanges take stakes in whole cents
// or pence, so the lay stake is rounded to the cent first and every other
// figure is worked from that rounded stake, as the exchange would settle it.

export interface LayBet {
  readonly backStake: number;
  /** Decimal odds, above 1. */
  readonly backOdds: number;
  /** Decimal odds, above 1. */
  readonly layOdds: number;
  /** The exchange's commission on a winning lay, in percent: 5 for 5%. */
  readonly commissionPercent: number;
}

export interface LayResult {
  readonly layStake: number;
  /** What the lay bet pays out if the selection wins. */
  readonly liability: number;
  /** The back bet's profit if it wins. */
  readonly backProfit: number;
  /** The commission taken from the lay stake when the back bet loses. */
  readonly commission: number;
  /** The net result when the back bet wins: back profit less liability. Negative is a loss. */
  readonly ifBackWins: number;
  /** The net result when the back bet loses: lay stake less commission and the back stake. Negative is a loss. */
  readonly ifBackLoses: number;
}

export interface AmountRange {
  readonly min: number;
  readonly max: number;
}

export const STAKE_RANGE: AmountRange = { min: 0.01, max: 1_000_000 };
export const COMMISSION_PERCENT_RANGE: AmountRange = { min: 0, max: 99 };

/** Throws RangeError for a stake outside STAKE_RANGE, odds not above 1 or commission outside COMMISSION_PERCENT_RANGE. */
export function calculateLay(bet: LayBet): LayResult {
  assertLayBet(bet);
  const commissionRate = bet.commissionPercent / 100;
  const layStake = toCents((bet.backStake * bet.backOdds) / (bet.layOdds - commissionRate));
  const liability = toCents(layStake * (bet.layOdds - 1));
  const backProfit = toCents(bet.backStake * (bet.backOdds - 1));
  const commission = toCents(layStake * commissionRate);
  return {
    layStake,
    liability,
    backProfit,
    commission,
    ifBackWins: toCents(backProfit - liability),
    ifBackLoses: toCents(layStake - commission - bet.backStake),
  };
}

function assertLayBet(bet: LayBet): void {
  if (!inRange(bet.backStake, STAKE_RANGE)) throw new RangeError(`${bet.backStake} is not a back stake`);
  if (!isPrice(bet.backOdds)) throw new RangeError(`${bet.backOdds} is not decimal back odds above 1`);
  if (!isPrice(bet.layOdds)) throw new RangeError(`${bet.layOdds} is not decimal lay odds above 1`);
  if (!inRange(bet.commissionPercent, COMMISSION_PERCENT_RANGE)) {
    throw new RangeError(`${bet.commissionPercent} is not a commission percent`);
  }
}

const isPrice = (odds: number): boolean => Number.isFinite(odds) && odds > 1;
const inRange = (value: number, range: AmountRange): boolean => Number.isFinite(value) && value >= range.min && value <= range.max;
const toCents = (amount: number): number => Math.round((amount + Number.EPSILON * Math.sign(amount)) * 100) / 100 || 0;

export interface AmountRefusal {
  /** 'empty' means nothing was typed: callers show no error, just no figure. */
  readonly code: 'empty' | 'invalid';
  /** Short text a field shows beside the input. */
  readonly reason: string;
}

export type ReadAmount = { readonly ok: true; readonly value: number } | { readonly ok: false; readonly refusal: AmountRefusal };

const PLAIN_NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/** A typed back stake: a plain number from STAKE_RANGE, such as '20' or '12.50'. Never throws. */
export function readStake(text: string): ReadAmount {
  const typed = text.trim();
  if (typed === '') return refuse('empty', 'Enter a stake');
  return readAmount(typed, STAKE_RANGE, {
    notNumber: 'Enter the stake as a number, like 20 or 12.50',
    outOfRange: `Enter a stake from ${STAKE_RANGE.min} to ${STAKE_RANGE.max.toLocaleString('en')}`,
  });
}

/**
 * A typed commission percent from COMMISSION_PERCENT_RANGE, such as '5' or
 * '2.5'; a trailing '%' is allowed and an empty field is no commission. Never throws.
 */
export function readCommissionPercent(text: string): ReadAmount {
  const typed = text.trim().replace(/\s*%$/, '');
  if (typed === '') return { ok: true, value: 0 };
  return readAmount(typed, COMMISSION_PERCENT_RANGE, {
    notNumber: 'Enter the commission as a number, like 2 or 5',
    outOfRange: `Enter a commission from ${COMMISSION_PERCENT_RANGE.min} to ${COMMISSION_PERCENT_RANGE.max}%`,
  });
}

interface AmountReasons {
  readonly notNumber: string;
  readonly outOfRange: string;
}

function readAmount(typed: string, range: AmountRange, reasons: AmountReasons): ReadAmount {
  if (!PLAIN_NUMBER.test(typed)) return refuse('invalid', reasons.notNumber);
  const value = Number(typed);
  if (!inRange(value, range)) return refuse('invalid', reasons.outOfRange);
  return { ok: true, value };
}

const refuse = (code: AmountRefusal['code'], reason: string): ReadAmount => ({ ok: false, refusal: { code, reason } });
