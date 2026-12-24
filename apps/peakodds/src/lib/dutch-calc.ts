// Dutching ([peakodds.bet-calculator]): one total stake split across two or
// more selections in the same race or market, each stake in proportion to
// 1/odds so any one winner returns about the same amount. Each stake and
// return is settled to the cent with roundToCents, so the returns can differ
// by a cent or two; the result says when they do. Odds are read only by
// parseOdds and the stake by the bet calculator's parseStake.
import { parseStake } from './bet-calc.ts';
import { roundToCents } from './format.ts';
import { parseOdds, type OddsRefusal } from './odds-input.ts';

export const MIN_DUTCH_SELECTIONS = 2;
export const MAX_DUTCH_SELECTIONS = 20;

/** The bet as typed: the total stake and each selection row's odds, '' for a row left empty. */
export interface DutchBet {
  readonly stake: string;
  readonly odds: readonly string[];
}

/** Why the bet has no figures, and which field says so. An 'empty' refusal is a field still to fill, not a mistake. */
export type DutchIssue =
  | { readonly field: 'stake'; readonly refusal: OddsRefusal }
  | { readonly field: 'odds'; readonly row: number; readonly refusal: OddsRefusal }
  | { readonly field: 'selections'; readonly refusal: OddsRefusal };

export interface DutchSelection {
  /** The selection's row in the bet, from 0; rows left empty are skipped. */
  readonly row: number;
  readonly odds: number;
  readonly stake: number;
  /** Stake times odds, to the cent. */
  readonly return: number;
  /** The return less everything staked across the selections. */
  readonly profit: number;
}

export interface DutchResult {
  /** The total stake as typed, which the stakes are split from. */
  readonly total: number;
  readonly selections: readonly DutchSelection[];
  /** The sum of the selections' stakes to the cent, which can be a cent or two off the total typed. */
  readonly staked: number;
  /** Everything staked: what is lost when none of the selections win. */
  readonly lossIfNoneWin: number;
  /** The selections' implied chances added up, in percent, unrounded. */
  readonly combinedChance: number;
  readonly lowestReturn: number;
  readonly highestReturn: number;
  /** The profit when the selection with the lowest return wins. */
  readonly lowestProfit: number;
  /** Rounding each stake to the cent left the selections paying different returns. */
  readonly returnsDiffer: boolean;
  /** The combined chance is 100% or more, so no winner returns more than the total staked. */
  readonly noProfit: boolean;
}

export type DutchOutcome =
  | { readonly ok: true; readonly result: DutchResult }
  | { readonly ok: false; readonly issues: readonly DutchIssue[] };

/** Float error only: a combined chance this close to 100% is 100%. */
const SAME_PERCENT = 1e-9;

/** The stake on each selection and what the bet pays, or every reason it cannot be worked out. Never throws. */
export function calculateDutch(bet: DutchBet): DutchOutcome {
  const stake = parseStake(bet.stake);
  const priced: { row: number; odds: number }[] = [];
  const issues: DutchIssue[] = stake.ok ? [] : [{ field: 'stake', refusal: stake.refusal }];
  bet.odds.forEach((text, row) => {
    const odds = parseOdds(text);
    if (odds.ok) priced.push({ row, odds: odds.decimal });
    else if (odds.refusal.code === 'invalid') issues.push({ field: 'odds', row, refusal: odds.refusal });
  });
  const typedRows = priced.length + issues.filter((issue) => issue.field === 'odds').length;
  if (typedRows < MIN_DUTCH_SELECTIONS) issues.push({ field: 'selections', refusal: selectionsRefusal(typedRows) });
  if (!stake.ok || issues.length > 0) return { ok: false, issues };
  return splitStake(stake.amount, priced);
}

function selectionsRefusal(typedRows: number): OddsRefusal {
  return {
    code: typedRows === 0 ? 'empty' : 'invalid',
    reason: `Enter odds for at least ${MIN_DUTCH_SELECTIONS} selections`,
  };
}

function splitStake(total: number, priced: readonly { row: number; odds: number }[]): DutchOutcome {
  const combined = priced.reduce((sum, { odds }) => sum + 1 / odds, 0);
  const stakes = priced.map(({ row, odds }) => ({ row, odds, stake: roundToCents(total / odds / combined) }));
  if (stakes.some(({ stake }) => stake === 0)) {
    return {
      ok: false,
      issues: [{ field: 'stake', refusal: { code: 'invalid', reason: 'The stake is too small to give every selection at least 0.01' } }],
    };
  }
  const staked = roundToCents(stakes.reduce((sum, { stake }) => sum + stake, 0));
  const selections = stakes.map((selection): DutchSelection => {
    const paid = roundToCents(selection.stake * selection.odds);
    return { ...selection, return: paid, profit: roundToCents(paid - staked) };
  });
  const returns = selections.map((selection) => selection.return);
  const combinedChance = combined * 100;
  return {
    ok: true,
    result: {
      total,
      selections,
      staked,
      lossIfNoneWin: staked,
      combinedChance,
      lowestReturn: Math.min(...returns),
      highestReturn: Math.max(...returns),
      lowestProfit: Math.min(...selections.map((selection) => selection.profit)),
      returnsDiffer: new Set(returns).size > 1,
      noProfit: combinedChance >= 100 - SAME_PERCENT,
    },
  };
}
