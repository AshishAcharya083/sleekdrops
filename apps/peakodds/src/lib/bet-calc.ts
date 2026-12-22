// The one place a bet is expanded into its lines and settled
// ([peakodds.bet-calculator]): every bet type, each way, win and place
// deductions, dead heat, void, tote and the Lucky 15/31/63 bonus, with the
// working for every line. A deduction comes off a leg's winnings before any
// dead heat divides its stake. Each part of a line is settled to the cent, as
// a bookmaker pays it, before any figure is added up, so the working and the
// totals agree to the penny.
import type { EditionId } from '../data/editions.ts';
import { formatCount, formatMoney, formatPercent, plural, roundToCents } from './format.ts';
import { parseDividend, parseOdds, type OddsRefusal, type ParsedOdds } from './odds-input.ts';

export const BET_TYPES = [
  'single',
  'multi',
  'same-game-multi',
  'doubles',
  'trebles',
  'round-robin',
  'trixie',
  'patent',
  'yankee',
  'lucky-15',
  'super-yankee',
  'lucky-31',
  'heinz',
  'lucky-63',
  'super-heinz',
  'goliath',
] as const;

export type BetType = (typeof BET_TYPES)[number];

export const SELECTION_OUTCOMES = ['won', 'placed', 'lost', 'void', 'dead-heat'] as const;
export type SelectionOutcome = (typeof SELECTION_OUTCOMES)[number];

export const PLACE_FRACTIONS = ['1/1', '1/2', '1/3', '1/4', '1/5', '1/6', '1/8', '1/10'] as const;
export type PlaceFraction = (typeof PLACE_FRACTIONS)[number];

/** A fraction of the win odds, or a place price entered for each selection. */
export type PlaceTerms = { readonly kind: 'fraction'; readonly fraction: PlaceFraction } | { readonly kind: 'price' };

export const MAX_SELECTIONS = 20;
export const MAX_STAKE = 1_000_000;
/** Deductions are cents in the dollar (AU) or pence in the pound (Rule 4), below a whole dollar or pound. */
export const MAX_DEDUCTION = 99;
export const MAX_DEAD_HEAT_RUNNERS = 20;
export const MAX_ONE_WINNER_ODDS_MULTIPLIER = 10;
export const MAX_ALL_WINNERS_BONUS_PERCENT = 100;

export interface Selection {
  /** The price as typed, or the tote win dividend when `tote`. */
  readonly odds: string;
  readonly outcome: SelectionOutcome;
  /** Runners sharing the position, read when the outcome is a dead heat. */
  readonly deadHeatRunners: number;
  /** A dead heat for first, or for the last place paid (each way only). */
  readonly deadHeatFor: 'win' | 'place';
  /** Cents in the dollar off the win part's winnings; on Global, the Rule 4 pence. */
  readonly winDeduction: number;
  /** Cents in the dollar off the place part's winnings; on Global, the Rule 4 pence. */
  readonly placeDeduction: number;
  /** Settled at its tote dividends, which already allow for deductions and dead heats. */
  readonly tote: boolean;
  /** This selection's own place terms; null takes the bet's. */
  readonly placeTerms: PlaceTerms | null;
  /** The place price as typed, or the tote place dividend when `tote`. */
  readonly placeOdds: string;
}

export interface LuckyBonus {
  /** A lone winner's single pays this many times its odds; 1 is no boost. */
  readonly oneWinnerOddsMultiplier: number;
  /** Added to the win part when every selection wins; 0 is none. */
  readonly allWinnersPercent: number;
  /** Bookmakers differ: most pay the percentage on the win part's returns, some on its winnings only. */
  readonly allWinnersOn: 'returns' | 'winnings';
}

export interface Bet {
  readonly edition: EditionId;
  readonly type: BetType;
  /** The stake as typed. */
  readonly stake: string;
  /** Whether the stake is for each line or for the whole bet. */
  readonly stakeIs: 'per-line' | 'total';
  readonly eachWay: boolean;
  /** Set once for the bet; null until the punter chooses. */
  readonly placeTerms: PlaceTerms | null;
  readonly selections: readonly Selection[];
  /** Read for a Lucky 15, 31 or 63 only. */
  readonly bonus: LuckyBonus | null;
}

export const EMPTY_SELECTION: Selection = {
  odds: '',
  outcome: 'won',
  deadHeatRunners: 2,
  deadHeatFor: 'win',
  winDeduction: 0,
  placeDeduction: 0,
  tote: false,
  placeTerms: null,
  placeOdds: '',
};

export type BetField =
  | 'stake'
  | 'selections'
  | 'odds'
  | 'place-odds'
  | 'win-deduction'
  | 'place-deduction'
  | 'dead-heat-runners'
  | 'one-winner-bonus'
  | 'all-winners-bonus';

export interface BetIssue {
  readonly field: BetField;
  /** The selection's index in `bet.selections`, or null for a field of the whole bet. */
  readonly selection: number | null;
  readonly refusal: OddsRefusal;
}

export interface StakeBreakdown {
  readonly lines: number;
  readonly unitStake: number;
  /** 2 when each way doubles every line into a win part and a place part. */
  readonly eachWayFactor: 1 | 2;
  readonly total: number;
  /** '15 bets × $1.00 × 2 (each way) = $30.00 total stake'. */
  readonly text: string;
}

export interface SettledLeg {
  /** The selection's number, from 1. */
  readonly selection: number;
  /** The price this leg settles at: 0 when it lost, 1.00 when void. */
  readonly price: number;
  /** '3 won at 2.50, dead heat of 2 runners: 2.50 ÷ 2 = 1.25'. */
  readonly text: string;
}

export interface WorkingPart {
  readonly part: 'win' | 'place';
  readonly stake: number;
  readonly legs: readonly SettledLeg[];
  readonly return: number;
  /** '$10.00 × 2.10 × 3.50 = $73.50'. */
  readonly text: string;
}

export type LineKind = 'single' | 'multiple' | 'single-stakes-about';

export interface WorkingLine {
  readonly kind: LineKind;
  /** The selection numbers, from 1, in the order the line takes them. */
  readonly selections: readonly number[];
  /** '1 + 2 + 3', or '1 then 2' for a single stakes about. */
  readonly label: string;
  /** 'Singles', 'Doubles', '4-folds', 'Single stakes about' or 'Same game multi'. */
  readonly group: string;
  readonly stake: number;
  readonly return: number;
  readonly parts: readonly WorkingPart[];
}

export interface BonusWorking {
  readonly amount: number;
  /** '1 winner: its single pays 2 × the odds, adding $4.00'. */
  readonly text: string;
}

export type BetResult =
  | {
      readonly status: 'settled';
      readonly stake: StakeBreakdown;
      readonly totalReturn: number;
      readonly profit: number;
      readonly lines: readonly WorkingLine[];
      /** Null unless the bet is a Lucky 15, 31 or 63 with a bonus set. */
      readonly bonus: BonusWorking | null;
    }
  /** Each way is on and a selection has no place terms: no figure until they are chosen. */
  | { readonly status: 'needs-place-terms'; readonly stake: StakeBreakdown | null; readonly issues: readonly BetIssue[] }
  | { readonly status: 'incomplete'; readonly stake: StakeBreakdown | null; readonly issues: readonly BetIssue[] };

interface BetTypeRule {
  readonly selections: { readonly min: number; readonly max: number };
  /** Every line on n selections, each a list of selection indexes. */
  readonly folds: (count: number) => readonly number[];
  readonly singleStakesAbout?: boolean;
}

function fullCover(withSingles: boolean, count: number): BetTypeRule {
  return {
    selections: { min: count, max: count },
    folds: (n) => range(withSingles ? 1 : 2, n),
  };
}

const BET_TYPE_RULES: Readonly<Record<BetType, BetTypeRule>> = {
  single: { selections: { min: 1, max: MAX_SELECTIONS }, folds: () => [1] },
  multi: { selections: { min: 2, max: MAX_SELECTIONS }, folds: (n) => [n] },
  'same-game-multi': { selections: { min: 1, max: 1 }, folds: () => [1] },
  doubles: { selections: { min: 2, max: MAX_SELECTIONS }, folds: () => [2] },
  trebles: { selections: { min: 3, max: MAX_SELECTIONS }, folds: () => [3] },
  'round-robin': { selections: { min: 3, max: 3 }, folds: () => [2, 3], singleStakesAbout: true },
  trixie: fullCover(false, 3),
  patent: fullCover(true, 3),
  yankee: fullCover(false, 4),
  'lucky-15': fullCover(true, 4),
  'super-yankee': fullCover(false, 5),
  'lucky-31': fullCover(true, 5),
  heinz: fullCover(false, 6),
  'lucky-63': fullCover(true, 6),
  'super-heinz': fullCover(false, 7),
  goliath: fullCover(false, 8),
};

const LUCKY_BONUS_TYPES: ReadonlySet<BetType> = new Set(['lucky-15', 'lucky-31', 'lucky-63']);

export function isBetType(value: string): value is BetType {
  return (BET_TYPES as readonly string[]).includes(value);
}

/** How many selections a bet type takes: a Lucky 15 exactly 4, a multi 2 to 20. */
export function selectionLimits(type: BetType): { readonly min: number; readonly max: number } {
  return BET_TYPE_RULES[type].selections;
}

/** True for a bet type the optional one-winner and all-winners bonus applies to. */
export function takesLuckyBonus(type: BetType): boolean {
  return LUCKY_BONUS_TYPES.has(type);
}

/** The lines a bet type makes on `count` selections: a Lucky 15 is 15, a Goliath 247, a round robin 10. */
export function lineCount(type: BetType, count: number): number {
  return expandLines(type, count).length;
}

/** Settles `bet`: its stake, return, profit and one working line per bet, or why there is no figure yet. */
export function calculateBet(bet: Bet): BetResult {
  const stakeAndCountIssues = [...stakeIssues(bet), ...countIssues(bet)];
  const stake = stakeAndCountIssues.length === 0 ? stakeBreakdown(bet) : null;
  const betIssues = [...stakeAndCountIssues, ...bonusIssues(bet)];
  if (needsPlaceTerms(bet)) return { status: 'needs-place-terms', stake, issues: betIssues };

  const legs = bet.selections.map((selection, index) => settleSelection(bet, selection, index));
  const issues = [...betIssues, ...legs.flatMap((leg) => leg.issues)];
  if (!stake || issues.length > 0) return { status: 'incomplete', stake, issues };

  const lines = expandLines(bet.type, bet.selections.length).map((line) =>
    settleLine(bet, line, legs, stake.unitStake),
  );
  const bonus = takesLuckyBonus(bet.type) && bet.bonus ? luckyBonus(bet, bet.bonus, lines, stake.unitStake) : null;
  const totalReturn = roundToCents(sum(lines.map((line) => line.return)) + (bonus?.amount ?? 0));
  return { status: 'settled', stake, totalReturn, profit: roundToCents(totalReturn - stake.total), lines, bonus };
}

type ExpandedLine = { readonly kind: LineKind; readonly selections: readonly number[] };

function expandLines(type: BetType, count: number): readonly ExpandedLine[] {
  const rule = BET_TYPE_RULES[type];
  const indexes = range(0, count - 1);
  const multiples = rule
    .folds(count)
    .flatMap((size) => combinations(indexes, size))
    .map((selections): ExpandedLine => ({ kind: selections.length === 1 ? 'single' : 'multiple', selections }));
  if (!rule.singleStakesAbout) return multiples;
  const stakesAbout = combinations(indexes, 2).flatMap(([first, second]): ExpandedLine[] => [
    { kind: 'single-stakes-about', selections: [first, second] },
    { kind: 'single-stakes-about', selections: [second, first] },
  ]);
  return [...multiples, ...stakesAbout];
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, offset) => from + offset);
}

function combinations(items: readonly number[], size: number): number[][] {
  if (size === 0) return [[]];
  return items.flatMap((item, index) =>
    combinations(items.slice(index + 1), size - 1).map((rest) => [item, ...rest]),
  );
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

// ---- Validation ----

type StakeParse = { readonly ok: true; readonly amount: number } | { readonly ok: false; readonly refusal: OddsRefusal };

const STAKE = /^[$£€]?\s*(\d+(?:\.\d{1,2})?|\.\d{1,2})$/;

/** What a money field holds, which words its refusals. */
export type StakeNoun = 'stake' | 'outlay';

const STAKE_PROMPTS: Readonly<Record<StakeNoun, { readonly empty: string; readonly format: string }>> = {
  stake: { empty: 'Enter a stake', format: 'Enter an amount like 10 or 2.50' },
  outlay: { empty: 'Enter an outlay', format: 'Use numbers only, like 10 or 2.50.' },
};

/** A typed stake, '10', '$2.50' or '£1', or why it cannot be used, worded for `noun`. Never throws. */
export function parseStake(text: string, noun: StakeNoun = 'stake'): StakeParse {
  const prompts = STAKE_PROMPTS[noun];
  const typed = text.trim().replaceAll(',', '');
  if (typed === '') return { ok: false, refusal: { code: 'empty', reason: prompts.empty } };
  const match = STAKE.exec(typed);
  const amount = Number(match?.[1]);
  if (!match) return { ok: false, refusal: { code: 'invalid', reason: prompts.format } };
  if (amount <= 0) return { ok: false, refusal: { code: 'invalid', reason: `The ${noun} must be more than 0` } };
  if (amount > MAX_STAKE) {
    return { ok: false, refusal: { code: 'invalid', reason: `The ${noun} must be ${formatCount(MAX_STAKE)} or less` } };
  }
  return { ok: true, amount };
}

function stakeIssues(bet: Bet): BetIssue[] {
  const parsed = parseStake(bet.stake);
  if (!parsed.ok) return [{ field: 'stake', selection: null, refusal: parsed.refusal }];
  if (bet.stakeIs !== 'total' || countIssues(bet).length > 0) return [];
  return totalStakeSplitIssues(bet, parsed.amount);
}

// A bookmaker takes each bet in whole pence or cents, so a total that does not split into them has no real payout.
function totalStakeSplitIssues(bet: Bet, total: number): BetIssue[] {
  const lines = lineCount(bet.type, bet.selections.length);
  const stakes = lines * eachWayFactor(bet);
  const totalCents = Math.round(total * 100);
  const lowerCents = totalCents - (totalCents % stakes);
  if (lowerCents === totalCents) return [];
  const money = (cents: number): string => formatMoney(cents / 100, bet.edition);
  const nearest = [lowerCents, lowerCents + stakes].filter((cents) => cents > 0 && cents <= MAX_STAKE * 100);
  const eachWay = eachWayFactor(bet) === 2 ? ' each way' : '';
  const reason = `${money(totalCents)} doesn't split evenly over ${plural(lines, 'bet')}${eachWay}. Try ${nearest.map(money).join(' or ')}`;
  return [invalid('stake', null, reason)];
}

function countIssues(bet: Bet): BetIssue[] {
  const { min, max } = selectionLimits(bet.type);
  const count = bet.selections.length;
  if (count >= min && count <= max) return [];
  const reason =
    min === max ? `This bet takes ${plural(min, 'selection')}` : `This bet takes ${min} to ${max} selections`;
  return [{ field: 'selections', selection: null, refusal: { code: 'invalid', reason } }];
}

function bonusIssues(bet: Bet): BetIssue[] {
  if (!takesLuckyBonus(bet.type) || !bet.bonus) return [];
  const { oneWinnerOddsMultiplier, allWinnersPercent } = bet.bonus;
  return [
    ...(inRange(oneWinnerOddsMultiplier, 1, MAX_ONE_WINNER_ODDS_MULTIPLIER)
      ? []
      : [invalid('one-winner-bonus', null, `Enter 1 to ${MAX_ONE_WINNER_ODDS_MULTIPLIER} times the odds`)]),
    ...(inRange(allWinnersPercent, 0, MAX_ALL_WINNERS_BONUS_PERCENT)
      ? []
      : [invalid('all-winners-bonus', null, `Enter 0 to ${MAX_ALL_WINNERS_BONUS_PERCENT}%`)]),
  ];
}

function inRange(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

function invalid(field: BetField, selection: number | null, reason: string): BetIssue {
  return { field, selection, refusal: { code: 'invalid', reason } };
}

function eachWayFactor(bet: Bet): 1 | 2 {
  return bet.eachWay && bet.type !== 'same-game-multi' ? 2 : 1;
}

function needsPlaceTerms(bet: Bet): boolean {
  if (eachWayFactor(bet) === 1) return false;
  return bet.selections.some((selection) => !selection.tote && (selection.placeTerms ?? bet.placeTerms) === null);
}

function stakeBreakdown(bet: Bet): StakeBreakdown {
  const parsed = parseStake(bet.stake);
  if (!parsed.ok) throw new Error('stakeBreakdown needs a valid stake');
  const lines = lineCount(bet.type, bet.selections.length);
  const factor = eachWayFactor(bet);
  const unitStake = bet.stakeIs === 'total' ? roundToCents(parsed.amount / (lines * factor)) : parsed.amount;
  const total = roundToCents(unitStake * lines * factor);
  const money = (amount: number): string => formatMoney(amount, bet.edition);
  const eachWay = factor === 2 ? ' × 2 (each way)' : '';
  return {
    lines,
    unitStake,
    eachWayFactor: factor,
    total,
    text: `${plural(lines, 'bet')} × ${money(unitStake)}${eachWay} = ${money(total)} total stake`,
  };
}

// ---- Settling one selection ----

interface SettledSelection {
  readonly win: SettledLeg;
  /** Null when the bet is not each way. */
  readonly place: SettledLeg | null;
  readonly issues: readonly BetIssue[];
}

function settleSelection(bet: Bet, selection: Selection, index: number): SettledSelection {
  const number = index + 1;
  const issues = selectionIssues(bet, selection, index);
  const unsettled: SettledLeg = { selection: number, price: 0, text: '' };
  if (issues.length > 0) return { win: unsettled, place: eachWayFactor(bet) === 2 ? unsettled : null, issues };
  const units = DEDUCTION_UNITS[bet.edition];
  return {
    win: settleWinPart(selection, number, units),
    place: eachWayFactor(bet) === 2 ? settlePlacePart(bet, selection, number, units) : null,
    issues,
  };
}

/** The fields a selection's settlement reads that are missing or invalid. */
function selectionIssues(bet: Bet, selection: Selection, index: number): BetIssue[] {
  const issues: BetIssue[] = [];
  const priceIssue = (field: BetField, parsed: ParsedOdds): void => {
    if (!parsed.ok) issues.push({ field, selection: index, refusal: parsed.refusal });
  };
  if (needsWinPrice(bet, selection)) priceIssue('odds', winPrice(selection));
  if (needsPlacePrice(bet, selection)) priceIssue('place-odds', placePrice(selection));
  if (!selection.tote) {
    if (!inRange(selection.winDeduction, 0, MAX_DEDUCTION)) {
      issues.push(invalid('win-deduction', index, `Enter 0 to ${MAX_DEDUCTION}`));
    }
    if (!inRange(selection.placeDeduction, 0, MAX_DEDUCTION)) {
      issues.push(invalid('place-deduction', index, `Enter 0 to ${MAX_DEDUCTION}`));
    }
  }
  if (
    selection.outcome === 'dead-heat' &&
    !(Number.isInteger(selection.deadHeatRunners) && inRange(selection.deadHeatRunners, 2, MAX_DEAD_HEAT_RUNNERS))
  ) {
    issues.push(invalid('dead-heat-runners', index, `Enter 2 to ${MAX_DEAD_HEAT_RUNNERS} runners`));
  }
  return issues;
}

function effectivePlaceTerms(bet: Bet, selection: Selection): PlaceTerms | null {
  return selection.placeTerms ?? bet.placeTerms;
}

function paysWinPart(selection: Selection): boolean {
  return selection.outcome === 'won' || (selection.outcome === 'dead-heat' && selection.deadHeatFor === 'win');
}

function paysPlacePart(selection: Selection): boolean {
  return selection.outcome === 'won' || selection.outcome === 'placed' || selection.outcome === 'dead-heat';
}

function needsWinPrice(bet: Bet, selection: Selection): boolean {
  if (paysWinPart(selection)) return true;
  const terms = effectivePlaceTerms(bet, selection);
  return eachWayFactor(bet) === 2 && paysPlacePart(selection) && !selection.tote && terms?.kind === 'fraction';
}

function needsPlacePrice(bet: Bet, selection: Selection): boolean {
  if (eachWayFactor(bet) === 1 || !paysPlacePart(selection)) return false;
  return selection.tote || effectivePlaceTerms(bet, selection)?.kind === 'price';
}

function winPrice(selection: Selection): ParsedOdds {
  return selection.tote ? parseDividend(selection.odds) : parseOdds(selection.odds);
}

function placePrice(selection: Selection): ParsedOdds {
  return selection.tote ? parseDividend(selection.placeOdds) : parseOdds(selection.placeOdds);
}

/** A price already checked by selectionIssues. */
function checkedPrice(parsed: ParsedOdds): number {
  if (!parsed.ok) throw new Error(`An unchecked price reached settlement: ${parsed.refusal.reason}`);
  return parsed.decimal;
}

interface DeductionUnits {
  /** 'c' or 'p', written after the amount. */
  readonly unit: string;
  readonly win: string;
  readonly place: string;
}

const DEDUCTION_UNITS: Readonly<Record<EditionId, DeductionUnits>> = {
  au: { unit: 'c', win: 'win deduction', place: 'place deduction' },
  global: { unit: 'p', win: 'Rule 4', place: 'Rule 4' },
};

/** The price once `deduction` cents or pence come off each dollar or pound of its winnings. */
function deducted(price: number, deduction: number): number {
  return 1 + ((price - 1) * (100 - deduction)) / 100;
}

function settleWinPart(selection: Selection, number: number, units: DeductionUnits): SettledLeg {
  switch (selection.outcome) {
    case 'void':
      return { selection: number, price: 1, text: `${number} void: counts as 1.00` };
    case 'lost':
      return { selection: number, price: 0, text: `${number} lost: 0.00` };
    case 'placed':
      return { selection: number, price: 0, text: `${number} placed only: win part 0.00` };
    case 'won':
    case 'dead-heat': {
      if (selection.outcome === 'dead-heat' && selection.deadHeatFor === 'place') {
        return { selection: number, price: 0, text: `${number} dead heat for a place: win part 0.00` };
      }
      const price = checkedPrice(winPrice(selection));
      if (selection.tote) return toteLeg(number, 'won', price);
      return settledPrice(selection, number, {
        description: `won at ${formatFactor(price)}`,
        price,
        deduction: selection.winDeduction,
        deductionName: units.win,
        unit: units.unit,
        dividedByTie: true,
      });
    }
    default:
      return unreachable(selection.outcome);
  }
}

function settlePlacePart(bet: Bet, selection: Selection, number: number, units: DeductionUnits): SettledLeg {
  if (selection.outcome === 'void') return { selection: number, price: 1, text: `${number} void: counts as 1.00` };
  if (selection.outcome === 'lost') return { selection: number, price: 0, text: `${number} lost: 0.00` };
  if (selection.tote) return toteLeg(number, 'placed', checkedPrice(placePrice(selection)));
  const terms = effectivePlaceTerms(bet, selection);
  if (!terms) throw new Error('A selection without place terms reached settlement');
  const { price, description } =
    terms.kind === 'price'
      ? { price: checkedPrice(placePrice(selection)), description: 'place price' }
      : placeFromFraction(checkedPrice(winPrice(selection)), terms.fraction);
  return settledPrice(selection, number, {
    description: `place part, ${description} ${formatFactor(price)}`,
    price,
    deduction: selection.placeDeduction,
    deductionName: units.place,
    unit: units.unit,
    // A dead heat for first leaves the place part whole; one for the last place divides it.
    dividedByTie: selection.deadHeatFor === 'place',
  });
}

function placeFromFraction(winPriceDecimal: number, fraction: PlaceFraction): { price: number; description: string } {
  const [numerator, denominator] = fraction.split('/').map(Number);
  return {
    price: 1 + ((winPriceDecimal - 1) * numerator) / denominator,
    description: `${fraction} of ${formatFactor(winPriceDecimal)} =`,
  };
}

function toteLeg(number: number, result: 'won' | 'placed', dividend: number): SettledLeg {
  return { selection: number, price: dividend, text: `${number} ${result}, tote dividend ${formatFactor(dividend)}` };
}

interface PayingPart {
  readonly description: string;
  readonly price: number;
  readonly deduction: number;
  readonly deductionName: string;
  readonly unit: string;
  /** Whether a dead heat on this selection divides this part. */
  readonly dividedByTie: boolean;
}

/** A paying leg's price: the deduction off its winnings first, then a dead heat dividing it by the runners in the tie. */
function settledPrice(selection: Selection, number: number, paying: PayingPart): SettledLeg {
  const { description, price, deduction, deductionName, unit, dividedByTie } = paying;
  const steps = [`${number} ${description}`];
  let settled = price;
  if (deduction > 0) {
    settled = deducted(price, deduction);
    steps.push(`less ${deduction}${unit} ${deductionName} = ${formatFactor(settled)}`);
  }
  if (selection.outcome === 'dead-heat' && dividedByTie) {
    const runners = selection.deadHeatRunners;
    const shared = settled / runners;
    steps.push(`dead heat of ${runners} runners: ${formatFactor(settled)} ÷ ${runners} = ${formatFactor(shared)}`);
    settled = shared;
  }
  return { selection: number, price: settled, text: steps.join(', ') };
}

function unreachable(value: never): never {
  throw new Error(`Unhandled selection outcome ${String(value)}`);
}

// ---- Settling lines ----

const FOLD_GROUPS: Readonly<Record<number, string>> = { 1: 'Singles', 2: 'Doubles', 3: 'Trebles' };

function lineGroup(bet: Bet, line: ExpandedLine): string {
  if (bet.type === 'same-game-multi') return 'Same game multi';
  if (line.kind === 'single-stakes-about') return 'Single stakes about';
  return FOLD_GROUPS[line.selections.length] ?? `${line.selections.length}-folds`;
}

function settleLine(bet: Bet, line: ExpandedLine, legs: readonly SettledSelection[], unitStake: number): WorkingLine {
  const money = (amount: number): string => formatMoney(amount, bet.edition);
  const partsOf = (part: 'win' | 'place'): readonly SettledLeg[] =>
    line.selections.map((index) => {
      const leg = part === 'win' ? legs[index].win : legs[index].place;
      if (!leg) throw new Error('A place part was read on a bet that is not each way');
      return leg;
    });
  const settlePart = (part: 'win' | 'place'): WorkingPart =>
    line.kind === 'single-stakes-about'
      ? stakesAboutPart(part, partsOf(part), unitStake, money)
      : multiplePart(part, partsOf(part), unitStake, money);
  const parts = eachWayFactor(bet) === 2 ? [settlePart('win'), settlePart('place')] : [settlePart('win')];
  const numbers = line.selections.map((index) => index + 1);
  return {
    kind: line.kind,
    selections: numbers,
    label: bet.type === 'same-game-multi' ? 'Same game multi' : numbers.join(line.kind === 'single-stakes-about' ? ' then ' : ' + '),
    group: lineGroup(bet, line),
    stake: unitStake * parts.length,
    return: roundToCents(sum(parts.map((part) => part.return))),
    parts,
  };
}

function multiplePart(
  part: 'win' | 'place',
  legs: readonly SettledLeg[],
  stake: number,
  money: (amount: number) => string,
): WorkingPart {
  const price = legs.reduce((product, leg) => product * leg.price, 1);
  const returned = roundToCents(stake * price);
  const prices = legs.map((leg) => formatFactor(leg.price));
  const product = legs.length > 1 ? `${prices.join(' × ')} = ${formatFactor(price)}, ` : '';
  return {
    part,
    stake,
    legs,
    return: returned,
    text: `${product}${money(stake)} × ${formatFactor(price)} = ${money(returned)}`,
  };
}

/**
 * Single stakes about: a single on the first selection, and when it returns,
 * up to the same stake again on a single on the second.
 */
function stakesAboutPart(
  part: 'win' | 'place',
  legs: readonly SettledLeg[],
  stake: number,
  money: (amount: number) => string,
): WorkingPart {
  const [first, second] = legs;
  const firstReturn = roundToCents(stake * first.price);
  const rolled = Math.min(stake, firstReturn);
  const secondReturn = roundToCents(rolled * second.price);
  const returned = roundToCents(firstReturn - rolled + secondReturn);
  const firstText = `${money(stake)} × ${formatFactor(first.price)} = ${money(firstReturn)}`;
  const text =
    rolled > 0
      ? `${firstText}, ${money(rolled)} on to ${second.selection} × ${formatFactor(second.price)} = ${money(secondReturn)}, return ${money(returned)}`
      : `${firstText}, nothing goes on to ${second.selection}`;
  return { part, stake, legs, return: returned, text };
}

// ---- Lucky 15, 31 and 63 bonus ----

function luckyBonus(bet: Bet, bonus: LuckyBonus, lines: readonly WorkingLine[], unitStake: number): BonusWorking {
  const money = (amount: number): string => formatMoney(amount, bet.edition);
  const count = bet.selections.length;
  const winners = bet.selections.filter(paysWinPart).length;

  // Bookmakers' bonus terms need every selection to run.
  if (bet.selections.some((selection) => selection.outcome === 'void')) {
    return { amount: 0, text: 'A selection was void: no bonus applies' };
  }

  if (winners === 1 && bonus.oneWinnerOddsMultiplier > 1) {
    const winner = bet.selections.findIndex(paysWinPart) + 1;
    const single = lines.find((line) => line.kind === 'single' && line.selections[0] === winner);
    const winnings = Math.max(0, roundToCents((single?.parts[0].return ?? 0) - unitStake));
    const amount = roundToCents(winnings * (bonus.oneWinnerOddsMultiplier - 1));
    return {
      amount,
      text: `1 winner: its single pays ${bonus.oneWinnerOddsMultiplier} × the odds, adding ${money(amount)}`,
    };
  }

  if (winners === count && bonus.allWinnersPercent > 0) {
    const winParts = lines.map((line) => line.parts[0]);
    const winReturns = sum(winParts.map((part) => part.return));
    const winStakes = sum(winParts.map((part) => part.stake));
    // Short-priced dead heats can return less than their stake; a bonus is never negative.
    const base = roundToCents(bonus.allWinnersOn === 'returns' ? winReturns : Math.max(0, winReturns - winStakes));
    const amount = roundToCents((base * bonus.allWinnersPercent) / 100);
    return {
      amount,
      text: `All ${count} won: ${formatPercent(bonus.allWinnersPercent)} of the win-part ${bonus.allWinnersOn} ${money(base)} adds ${money(amount)}`,
    };
  }

  return { amount: 0, text: `${plural(winners, 'winner')}: no bonus applies` };
}

/**
 * A price or a product of prices as the working shows it: two places, or up
 * to four when the figure has them, so 32.8125 is not shown rounded. A
 * product too large for fixed places, from a long multi, is written 1.2346e+21.
 */
function formatFactor(value: number): string {
  if (value >= LARGEST_FIXED_FACTOR) return value.toExponential(4);
  return value.toFixed(4).replace(/0{1,2}$/, '');
}

/** toFixed switches to exponent notation from 1e21. */
const LARGEST_FIXED_FACTOR = 1e21;
