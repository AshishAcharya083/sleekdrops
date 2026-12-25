// What the dutching calculator shows for its fields as typed, worked out
// without a browser ([peakodds.bet-calculator]): the figures, each row's
// stake, the notes on rounding and on a combined chance of 100% or more, the
// 'How this was worked out' lines and why a field cannot be read - all from
// lib/dutch-calc.ts. scripts/dutching-calculator.ts reads the form and draws these.
import type { EditionId } from '../data/editions.ts';
import type { DutchingState } from './bet-state.ts';
import type { DutchingUse } from './calculator-events.ts';
import { NO_FIGURE, type ResultValue } from './calculator-view.ts';
import { MAX_DUTCH_SELECTIONS, calculateDutch, type DutchIssue, type DutchResult } from './dutch-calc.ts';
import { formatMoney, formatPercent, formatSignedMoney } from './format.ts';
import { oddsInAllFormats } from './odds-input.ts';

/** Stands for a row's key in the selection template's ids and names. */
export const DUTCH_ROW_TOKEN = '__ROW__';

/** What the results ask for while there are no figures. */
export const DUTCH_ENTER_PROMPT = 'Enter your total stake and the odds of at least 2 selections';

/** The ResultsBar figures, in the order the bar shows them; when rounding moves the returns apart, the lowest. */
export const DUTCH_FIGURES = [
  { key: 'return', label: 'Return if one wins', lead: true },
  { key: 'profit', label: 'Profit if one wins' },
  { key: 'lost', label: 'Lost if none win' },
  { key: 'chance', label: 'Combined chance' },
] as const;
export type DutchFigure = (typeof DUTCH_FIGURES)[number]['key'];

/** Every 'How this was worked out' line the panel can show, in order; a line with no text stays hidden. */
export const DUTCH_WORKING_LINES: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'chance', label: 'Combined chance' },
  ...Array.from({ length: MAX_DUTCH_SELECTIONS }, (_, index) => ({
    key: selectionLineKey(index),
    label: `Selection ${index + 1} stake`,
  })),
  { key: 'staked', label: 'Total staked' },
  { key: 'profit', label: 'Profit if one wins' },
];

/** The working line for the selection in `row`, from 0. */
export function selectionLineKey(row: number): string {
  return `selection-${row + 1}`;
}

export interface WorkingLineText {
  readonly detail: string;
  readonly amount: string;
}

export interface DutchView {
  readonly state: DutchingState;
  readonly figures: Readonly<Record<DutchFigure, ResultValue>>;
  /** Each row's stake, such as '$40.00', or null for a row with no stake. */
  readonly rowStakes: readonly (string | null)[];
  /** What to enter next while there are no figures, else null. */
  readonly message: string | null;
  /** Plain notes on the figures: a combined chance of 100% or more, stakes that rounding made add up to other than the total typed, and returns that rounding moved apart. */
  readonly notes: readonly string[];
  /** Each working line's text by its key; lines not named stay hidden. */
  readonly working: Readonly<Record<string, WorkingLineText>>;
  /** Why the typed stake cannot be used, or null. */
  readonly stakeRefusal: string | null;
  /** Why there are too few selections, against the first empty row's odds, or null. */
  readonly selectionsRefusal: { readonly row: number; readonly reason: string } | null;
  readonly use: DutchingUse | null;
}

const NO_FIGURES: Readonly<Record<DutchFigure, ResultValue>> = {
  return: NO_FIGURE,
  profit: NO_FIGURE,
  lost: NO_FIGURE,
  chance: NO_FIGURE,
};

/** What the dutching calculator on the page `calculator` shows for the fields as typed. */
export function dutchView(state: DutchingState, edition: EditionId, calculator: string): DutchView {
  const outcome = calculateDutch(state);
  if (!outcome.ok) {
    return {
      state,
      figures: NO_FIGURES,
      rowStakes: state.odds.map(() => null),
      message: DUTCH_ENTER_PROMPT,
      notes: [],
      working: {},
      stakeRefusal: shownReason(outcome.issues, 'stake'),
      selectionsRefusal: selectionsRefusal(outcome.issues, state),
      use: null,
    };
  }
  const { result } = outcome;
  const money = (amount: number): string => formatMoney(amount, edition);
  const stakes = new Map(result.selections.map((selection) => [selection.row, money(selection.stake)]));
  return {
    state,
    figures: figures(result, edition),
    rowStakes: state.odds.map((_, row) => stakes.get(row) ?? null),
    message: null,
    notes: notes(result, edition),
    working: working(result, edition),
    stakeRefusal: null,
    selectionsRefusal: null,
    use: { calculator, selections: result.selections.length },
  };
}

function shownReason(issues: readonly DutchIssue[], field: 'stake' | 'selections'): string | null {
  const issue = issues.find((candidate) => candidate.field === field);
  return issue && issue.refusal.code === 'invalid' ? issue.refusal.reason : null;
}

function selectionsRefusal(issues: readonly DutchIssue[], state: DutchingState): DutchView['selectionsRefusal'] {
  const reason = shownReason(issues, 'selections');
  const row = state.odds.findIndex((odds) => odds.trim() === '');
  return reason === null || row === -1 ? null : { row, reason };
}

function figures(result: DutchResult, edition: EditionId): Record<DutchFigure, ResultValue> {
  return {
    return: formatMoney(result.lowestReturn, edition),
    profit: formatSignedMoney(result.lowestProfit, edition),
    lost: formatMoney(result.lossIfNoneWin, edition),
    chance: formatPercent(result.combinedChance),
  };
}

function notes(result: DutchResult, edition: EditionId): string[] {
  const money = (amount: number): string => formatMoney(amount, edition);
  const roundedSumDiffers = result.staked !== result.total;
  const shown: string[] = [];
  if (result.noProfit) {
    const chance = formatPercent(result.combinedChance);
    const below = result.selections.some((selection) => selection.return < result.staked);
    const comparison = below ? 'less than' : 'no more than';
    const staked = roundedSumDiffers ? `the ${money(result.staked)} staked` : `your total stake of ${money(result.staked)}`;
    shown.push(`At ${chance} combined chance, a winning selection returns ${comparison} ${staked}.`);
  }
  if (roundedSumDiffers) {
    shown.push(
      `Rounding each stake to the cent makes your stakes add up to ${money(result.staked)}, not the ${money(result.total)} total stake, so Lost if none win is the ${money(result.staked)} actually staked.`,
    );
  }
  if (result.returnsDiffer) {
    const returns = result.selections.map((selection) => `selection ${selection.row + 1} ${money(selection.return)}`);
    shown.push(`Rounding each stake to the cent leaves the returns slightly apart, so the figures show the lowest: ${returns.join(', ')}.`);
  }
  return shown;
}

function working(result: DutchResult, edition: EditionId): Record<string, WorkingLineText> {
  const money = (amount: number): string => formatMoney(amount, edition);
  const odds = (decimal: number): string => oddsInAllFormats(decimal).decimal;
  const chance = formatPercent(result.combinedChance);
  const lines: Record<string, WorkingLineText> = {
    chance: {
      detail: result.selections.map((selection) => `1 ÷ ${odds(selection.odds)}`).join(' + '),
      amount: chance,
    },
    staked: { detail: result.selections.map((selection) => money(selection.stake)).join(' + '), amount: money(result.staked) },
    profit: {
      detail: `${result.returnsDiffer ? 'Lowest return ' : 'Return '}${money(result.lowestReturn)} − ${money(result.staked)} staked`,
      amount: formatSignedMoney(result.lowestProfit, edition),
    },
  };
  for (const selection of result.selections) {
    const share = formatPercent(100 / selection.odds);
    lines[selectionLineKey(selection.row)] = {
      detail: `${money(result.total)} × ${share} ÷ ${chance} at ${odds(selection.odds)}, returns ${money(selection.return)}`,
      amount: money(selection.stake),
    };
  }
  return lines;
}
