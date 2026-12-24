// What the bet calculator page shows for a bet, worked out without a browser
// ([peakodds.bet-calculator]): the chips each edition offers, a bet restored
// from its link, the figures, notes and working lib/bet-calc.ts settles it
// to, the Lucky bonus example and what each selection's card shows.
// scripts/bet-calculator.ts reads the form and draws these.
import {
  BET_TYPE_LABELS,
  DEFAULT_ALL_WINNERS_PERCENT,
  DEFAULT_ONE_WINNER_MULTIPLIER,
  EDITION_BET_TYPES,
} from '../data/bet-options.ts';
import type { EditionId } from '../data/editions.ts';
import {
  EMPTY_SELECTION,
  PLACE_FRACTIONS,
  calculateBet,
  lineCount,
  selectionLimits,
  takesLuckyBonus,
  type Bet,
  type BetField,
  type BetIssue,
  type BetResult,
  type BetType,
  type LuckyBonus,
  type PlaceTerms,
  type Selection,
  type SelectionOutcome,
  type WorkingLine,
} from './bet-calc.ts';
import { decodeBet, encodeBet, type BetTypePreset } from './bet-state.ts';
import { NO_FIGURE, type ResultValue, type ShownOddsFormat } from './calculator-view.ts';
import { formatMoney, formatPercent, plural } from './format.ts';
import { oddsInAllFormats, parseOdds } from './odds-input.ts';

/** Stands for a row's key in the selection template's ids and names. */
export const ROW_TOKEN = '__ROW__';

// ---- What each edition offers ----

export interface BetTypeChip {
  readonly type: BetType;
  readonly label: string;
  /** The fixed number of selections, shown on the chip; null when the punter picks how many. */
  readonly legs: number | null;
}

/** A bet type's name on `edition`: a multi is an accumulator on Global. */
export function betTypeName(type: BetType, edition: EditionId): string {
  return type === 'multi' && edition === 'global' ? 'Accumulator' : BET_TYPE_LABELS[type];
}

/** The bet type chips `edition` shows, in order. */
export function betTypeChips(edition: EditionId): readonly BetTypeChip[] {
  return EDITION_BET_TYPES[edition].map((type) => {
    const { min, max } = selectionLimits(type);
    return { type, label: betTypeName(type, edition), legs: min === max && min > 1 ? min : null };
  });
}

export interface PlaceTermsOption {
  /** 'price', or a fraction such as '1/4'. */
  readonly value: string;
  readonly label: string;
}

const PLACE_PRICE_VALUE = 'price';

/** The place terms a punter can choose: AU leads with a place price, its bookmakers' usual terms. */
export function placeTermsOptions(edition: EditionId): readonly PlaceTermsOption[] {
  const fractions = PLACE_FRACTIONS.map((fraction) => ({ value: fraction, label: fraction }));
  const price = { value: PLACE_PRICE_VALUE, label: 'Place price' };
  return edition === 'au' ? [price, ...fractions] : [...fractions, price];
}

/** A place terms option's value as PlaceTerms, or null for none chosen. */
export function placeTermsFromValue(value: string | null): PlaceTerms | null {
  if (value === PLACE_PRICE_VALUE) return { kind: 'price' };
  const fraction = PLACE_FRACTIONS.find((candidate) => candidate === value);
  return fraction ? { kind: 'fraction', fraction } : null;
}

/** PlaceTerms as its option's value. */
export function placeTermsValue(terms: PlaceTerms): string {
  return terms.kind === 'price' ? PLACE_PRICE_VALUE : terms.fraction;
}

function placeTermsLabel(terms: PlaceTerms): string {
  return terms.kind === 'price' ? 'place price' : terms.fraction;
}

/** The bonus `type` starts on when the punter turns it on. */
export function defaultBonus(type: BetType): LuckyBonus {
  return {
    oneWinnerOddsMultiplier: DEFAULT_ONE_WINNER_MULTIPLIER,
    allWinnersPercent: DEFAULT_ALL_WINNERS_PERCENT[type] ?? 0,
    allWinnersOn: 'returns',
  };
}

/** The currency symbol `edition` writes money with: '$' or '£'. */
export function currencySymbol(edition: EditionId): string {
  return formatMoney(0, edition).replace(/[\d.,\s-]/g, '');
}

// ---- Restoring a bet from its link ----

const SAME_GAME_MULTI_OUTCOMES: readonly SelectionOutcome[] = ['won', 'lost', 'void'];

/**
 * The bet a link holds on this page: decoded by lib/bet-state.ts, on the
 * page's preset when the link names a type this edition does not offer, and
 * with every field the form cannot show set back to what it means.
 */
export function restoreBet(params: URLSearchParams, edition: EditionId, preset: BetTypePreset): Bet {
  const defaults = { edition, ...preset };
  const decoded = decodeBet(params, defaults);
  const onEdition = EDITION_BET_TYPES[edition].includes(decoded.type)
    ? decoded
    : decodeBet(encodeBet({ ...decoded, type: preset.type }), defaults);
  return normaliseBet(onEdition);
}

/** `bet` with only what its form can show: no each way on a same game multi, no placed result without each way. */
export function normaliseBet(bet: Bet): Bet {
  const sameGameMulti = bet.type === 'same-game-multi';
  const eachWay = bet.eachWay && !sameGameMulti;
  const selections = bet.selections.map((selection): Selection => {
    if (sameGameMulti) {
      return {
        ...EMPTY_SELECTION,
        odds: selection.odds,
        outcome: SAME_GAME_MULTI_OUTCOMES.includes(selection.outcome) ? selection.outcome : 'won',
      };
    }
    if (eachWay) return selection;
    return {
      ...selection,
      outcome: selection.outcome === 'placed' ? 'lost' : selection.outcome,
      deadHeatFor: 'win',
    };
  });
  return { ...bet, eachWay, selections, bonus: takesLuckyBonus(bet.type) ? bet.bonus : null };
}

/**
 * `bet` ready for its link: a deduction or bonus that is not a number yet is
 * left out rather than written as NaN, and a same game multi carries no place terms.
 */
export function linkableBet(bet: Bet): Bet {
  const finite = (value: number, fallback: number): number => (Number.isFinite(value) ? value : fallback);
  return {
    ...bet,
    placeTerms: bet.type === 'same-game-multi' ? null : bet.placeTerms,
    selections: bet.selections.map((selection) => ({
      ...selection,
      winDeduction: finite(selection.winDeduction, 0),
      placeDeduction: finite(selection.placeDeduction, 0),
    })),
    bonus: bet.bonus && {
      ...bet.bonus,
      oneWinnerOddsMultiplier: finite(bet.bonus.oneWinnerOddsMultiplier, DEFAULT_ONE_WINNER_MULTIPLIER),
      allWinnersPercent: finite(bet.bonus.allWinnersPercent, 0),
    },
  };
}

// ---- What the page shows for a bet ----

/** A note beside one field: the selection's index, or null for a field of the whole bet. */
export interface FieldNote {
  readonly field: BetField;
  readonly selection: number | null;
  readonly reason: string;
}

export interface WorkingRow {
  /** group: a heading for a kind of line; line: one bet; bonus: the Lucky bonus. */
  readonly kind: 'group' | 'line' | 'bonus';
  readonly label: string;
  /** How the line was worked out, one step per entry. */
  readonly why: readonly string[];
  /** Empty on a group heading. */
  readonly stake: string;
  readonly returned: string;
  /** Returned nothing: shown muted. */
  readonly nothing: boolean;
}

export interface Working {
  readonly rows: readonly WorkingRow[];
  readonly lines: number;
  readonly totalStake: string;
  readonly totalReturn: string;
}

export interface BetView {
  readonly railNote: string;
  /** '· 4 of 20' or '· 4 for a Lucky 15', after 'Selections'. */
  readonly count: string;
  readonly canRemove: boolean;
  /** Why a selection cannot be added, or null when one can. */
  readonly addBlocked: string | null;
  readonly stakeHelp: string;
  /** The stake help is waiting for a stake, not a worked-out breakdown. */
  readonly stakeWaiting: boolean;
  /** Each way is on and some selection has no place terms. */
  readonly placePrompt: boolean;
  readonly figures: Readonly<Record<'stake' | 'return' | 'profit', ResultValue>>;
  readonly breakdown: string | null;
  /** What to do before a return shows, or null once there is one. */
  readonly message: string | null;
  /** Notes for fields the odds readout does not already explain. */
  readonly notes: readonly FieldNote[];
  readonly working: Working | null;
}

/** Everything the page shows for `bet` beyond the fields themselves. */
export function betView(bet: Bet): BetView {
  const result = calculateBet(bet);
  const count = bet.selections.length;
  const { min, max } = selectionLimits(bet.type);
  const lines = lineCount(bet.type, count);
  const name = betTypeName(bet.type, bet.edition);
  const money = (amount: number): string => formatMoney(amount, bet.edition);
  const eachWay = bet.eachWay && bet.type !== 'same-game-multi';
  const stakeShown = result.stake ? money(result.stake.total) : NO_FIGURE;

  return {
    railNote: railNote(bet, lines, eachWay),
    count: min === max ? `· ${count} for a ${name}` : `· ${count} of ${max}`,
    canRemove: count > min,
    addBlocked:
      count < max
        ? null
        : min === max
          ? `A ${name} takes ${plural(min, 'selection')}`
          : `This bet takes up to ${plural(max, 'selection')}`,
    stakeHelp: result.stake?.text ?? stakeWaitingHelp(lines, eachWay, stakeRefused(result)),
    stakeWaiting: result.stake === null,
    placePrompt: result.status === 'needs-place-terms',
    figures:
      result.status === 'settled'
        ? { stake: money(result.stake.total), return: money(result.totalReturn), profit: money(result.profit) }
        : result.status === 'needs-place-terms'
          ? { stake: stakeShown, return: { text: 'Choose place terms', tone: 'ask' }, profit: NO_FIGURE }
          : { stake: stakeShown, return: NO_FIGURE, profit: NO_FIGURE },
    breakdown: result.stake?.text ?? null,
    message: result.status === 'incomplete' ? incompleteMessage(bet, result.issues) : null,
    notes: fieldNotes(bet, result),
    working: result.status === 'settled' ? working(bet, result) : null,
  };
}

/** The stake help before there is a breakdown; a refused stake's note already says what to fix. */
function stakeWaitingHelp(lines: number, eachWay: boolean, refused: boolean): string {
  const bets = `${plural(lines, 'bet')}${eachWay ? ' × 2 (each way)' : ''}`;
  return refused ? bets : `${bets} · enter a stake`;
}

function stakeRefused(result: BetResult): boolean {
  return (
    result.status !== 'settled' &&
    result.issues.some((issue) => issue.field === 'stake' && issue.refusal.code === 'invalid')
  );
}

function railNote(bet: Bet, lines: number, eachWay: boolean): string {
  const count = bet.selections.length;
  const withEachWay = eachWay ? ` · ${lines * 2} with each way` : '';
  if (bet.type === 'same-game-multi') return 'One quoted price for the whole multi';
  if (bet.type === 'multi') return `${multiName(count, bet.edition)} · 1 bet${withEachWay}`;
  return `${plural(count, 'selection')} · ${plural(lines, 'bet')}${withEachWay}`;
}

function multiName(legs: number, edition: EditionId): string {
  if (edition === 'au') return `${legs}-leg multi`;
  if (legs === 2) return 'Double';
  if (legs === 3) return 'Treble';
  return `${legs}-fold accumulator`;
}

const PRICE_FIELDS: ReadonlySet<BetField> = new Set(['odds', 'place-odds']);

/** 'selection 2', 'selections 2 and 3'. */
function selectionsPhrase(indexes: readonly number[]): string {
  const numbers = indexes.map((index) => String(index + 1));
  return `${numbers.length === 1 ? 'selection' : 'selections'} ${joinAnd(numbers)}`;
}

function joinAnd(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function uniqueSelections(issues: readonly BetIssue[]): number[] {
  return [...new Set(issues.flatMap((issue) => (issue.selection === null ? [] : [issue.selection])))].sort(
    (a, b) => a - b,
  );
}

function incompleteMessage(bet: Bet, issues: readonly BetIssue[]): string {
  const sameGameMulti = bet.type === 'same-game-multi';
  const invalid = issues.filter((issue) => issue.refusal.code === 'invalid');
  if (invalid.length > 0) {
    const count = invalid.find((issue) => issue.field === 'selections');
    if (count) return count.refusal.reason;
    const parts = [
      ...(invalid.some((issue) => issue.field === 'stake') ? ['the stake'] : []),
      ...(invalid.some((issue) => issue.field === 'one-winner-bonus' || issue.field === 'all-winners-bonus')
        ? ['the bonus']
        : []),
    ];
    const selections = uniqueSelections(invalid);
    if (selections.length > 0) parts.push(sameGameMulti ? 'the price' : selectionsPhrase(selections));
    return `Fix ${joinAnd(parts)} to see your return`;
  }

  const parts = issues.some((issue) => issue.field === 'stake') ? ['a stake'] : [];
  const missing = uniqueSelections(issues.filter((issue) => PRICE_FIELDS.has(issue.field)));
  if (missing.length > 0) {
    const count = bet.selections.length;
    if (sameGameMulti) parts.push('the quoted price');
    else if (missing.length === count) parts.push(count === 1 ? 'odds' : `odds for ${count} selections`);
    else parts.push(`odds for ${selectionsPhrase(missing)}`);
  }
  return parts.length > 0 ? `Enter ${joinAnd(parts)} to see your return` : 'Check the bet to see your return';
}

function fieldNotes(bet: Bet, result: BetResult): FieldNote[] {
  if (result.status === 'settled') return [];
  // An odds field explains its own refusal in its readout; a tote dividend field has no readout.
  const readoutShows = (issue: BetIssue): boolean =>
    PRICE_FIELDS.has(issue.field) && !(issue.selection !== null && bet.selections[issue.selection]?.tote);
  return result.issues
    .filter((issue) => issue.refusal.code === 'invalid' && issue.field !== 'selections' && !readoutShows(issue))
    .map((issue) => ({ field: issue.field, selection: issue.selection, reason: issue.refusal.reason }));
}

function working(bet: Bet, result: Extract<BetResult, { status: 'settled' }>): Working {
  const money = (amount: number): string => formatMoney(amount, bet.edition);
  const groups = new Map<string, WorkingLine[]>();
  for (const line of result.lines) groups.set(line.group, [...(groups.get(line.group) ?? []), line]);
  const headed = groups.size > 1;

  const rows: WorkingRow[] = [...groups].flatMap(([group, lines]) => [
    ...(headed
      ? [
          {
            kind: 'group' as const,
            label: `${group} · ${plural(lines.length, 'line')}`,
            why: [],
            stake: '',
            returned: '',
            nothing: false,
          },
        ]
      : []),
    ...lines.map((line) => ({
      kind: 'line' as const,
      label: line.label,
      why: lineWorking(bet, line),
      stake: money(line.stake),
      returned: money(line.return),
      nothing: line.return === 0,
    })),
  ]);
  if (result.bonus) {
    rows.push({
      kind: 'bonus',
      label: 'Bonus',
      why: [result.bonus.text, bonusTerms(bet)],
      stake: '',
      returned: money(result.bonus.amount),
      nothing: result.bonus.amount === 0,
    });
  }
  return {
    rows,
    lines: result.lines.length,
    totalStake: money(result.stake.total),
    totalReturn: money(result.totalReturn),
  };
}

function lineWorking(bet: Bet, line: WorkingLine): string[] {
  const eachWay = line.parts.length === 2;
  const steps = line.parts.flatMap((part) => {
    const prefix = eachWay ? (part.part === 'win' ? 'Win: ' : 'Place: ') : '';
    return [`${prefix}${part.legs.map((leg) => leg.text).join('; ')}`, part.text];
  });
  if (!eachWay) return steps;
  // Name what each dead heat divides, so a tie for last place is not read as one for the win.
  const ties = line.selections.flatMap((number) => {
    const selection = bet.selections[number - 1];
    if (!selection || selection.outcome !== 'dead-heat' || selection.tote) return [];
    const runners = selection.deadHeatRunners;
    return [
      selection.deadHeatFor === 'place'
        ? `Selection ${number}: dead heat for last place, ${runners} runners: place part divided by ${runners}`
        : `Selection ${number}: dead heat for the win, ${runners} runners: win part divided by ${runners}`,
    ];
  });
  return [...steps, ...ties];
}

/** 'It pays on exactly 1 winner (win part at 2× the odds) or all 4 (+10%)'. */
function bonusTerms(bet: Bet): string {
  if (!bet.bonus) return '';
  const { oneWinnerOddsMultiplier, allWinnersPercent } = bet.bonus;
  const all = bet.selections.length;
  return `It pays on exactly 1 winner (win part at ${oneWinnerOddsMultiplier}× the odds) or all ${all} (+${formatPercent(allWinnersPercent)})`;
}

/** The odds the bonus example starts from when the first selection has none yet. */
const SAMPLE_ODDS = '4/1';

// Large enough that settling to the cent cannot move the boosted price's two decimal places.
const BONUS_EXAMPLE_STAKE = 10_000;

/**
 * The bonus help line: 'Win part only · a 4/1 winner is paid at 8/1', with
 * the first selection's price, or a sample, in the format the page shows.
 * The boosted price is settled by lib/bet-calc.ts as a lone winner.
 */
export function bonusExample(bet: Bet, format: ShownOddsFormat): string {
  const lead = 'Win part only';
  if (!bet.bonus || !takesLuckyBonus(bet.type)) return lead;
  const typed = bet.selections[0]?.odds ?? '';
  const odds = parseOdds(typed).ok ? typed : SAMPLE_ODDS;
  const loneWinner: Bet = {
    ...bet,
    stake: String(BONUS_EXAMPLE_STAKE),
    stakeIs: 'per-line',
    eachWay: false,
    placeTerms: null,
    selections: bet.selections.map((_, index) =>
      index === 0 ? { ...EMPTY_SELECTION, odds } : { ...EMPTY_SELECTION, odds: SAMPLE_ODDS, outcome: 'lost' },
    ),
    bonus: { ...bet.bonus, allWinnersPercent: 0 },
  };
  const settled = calculateBet(loneWinner);
  const parsed = parseOdds(odds);
  if (settled.status !== 'settled' || !parsed.ok) return lead;
  const shown = (decimal: number): string => oddsInAllFormats(decimal)[format];
  return `${lead} · a ${shown(parsed.decimal)} winner is paid at ${shown(settled.totalReturn / BONUS_EXAMPLE_STAKE)}`;
}

/** What one selection's card shows. */
export interface SelectionView {
  readonly placedChip: boolean;
  readonly deadHeat: boolean;
  readonly tiedFor: boolean;
  readonly winDeduction: boolean;
  readonly placeDeduction: boolean;
  readonly rule4: boolean;
  readonly winDividend: boolean;
  readonly placeDividend: boolean;
  readonly placePrice: boolean;
  /** The place terms row: shown with each way, for a selection not settled at tote dividends. */
  readonly terms: boolean;
  /** 'Place terms 1/4 · same as bet'. */
  readonly termsValue: string;
  readonly termsSource: 'same as bet' | 'own terms';
  /** The button that drops a selection's own terms, or null while it takes the bet's. */
  readonly useBetTerms: string | null;
}

export function selectionView(bet: Bet, selection: Selection, deductions: boolean): SelectionView {
  const eachWay = bet.eachWay && bet.type !== 'same-game-multi';
  const terms = selection.placeTerms ?? bet.placeTerms;
  const global = bet.edition === 'global';
  return {
    placedChip: eachWay,
    deadHeat: selection.outcome === 'dead-heat',
    tiedFor: eachWay && selection.outcome === 'dead-heat',
    winDeduction: deductions && !global && !selection.tote,
    placeDeduction: deductions && !global && eachWay && !selection.tote,
    rule4: deductions && global && !selection.tote,
    winDividend: selection.tote,
    placeDividend: selection.tote && eachWay,
    placePrice: eachWay && !selection.tote && terms?.kind === 'price',
    terms: eachWay && !selection.tote,
    termsValue: terms ? placeTermsLabel(terms) : 'not chosen',
    termsSource: selection.placeTerms ? 'own terms' : 'same as bet',
    useBetTerms: selection.placeTerms
      ? bet.placeTerms
        ? `Use the bet's ${placeTermsLabel(bet.placeTerms)}`
        : "Use the bet's terms"
      : null,
  };
}
