// Exotics flexi maths for the AU flexi calculator ([peakodds.bet-calculator]):
// how many combinations a trifecta, first four or quaddie covers, the flexi
// percentage an outlay buys and the return a tote dividend would pay. The
// dividend is the pool's, so the return is only ever an estimate, and there is
// none until a dividend is entered.
import { MAX_STAKE, parseStake } from './bet-calc.ts';
import { formatCount } from './format.ts';
import type { OddsRefusal } from './odds-input.ts';

export const EXOTIC_TYPES = ['trifecta', 'first-four', 'quaddie'] as const;
export type ExoticType = (typeof EXOTIC_TYPES)[number];

/** A trifecta or first four: runners finishing in placed positions of one race. */
export type PlacedExotic = Exclude<ExoticType, 'quaddie'>;

export const EXOTIC_ENTRIES = ['standout', 'boxed'] as const;
export type ExoticEntry = (typeof EXOTIC_ENTRIES)[number];

const PLACES: Readonly<Record<PlacedExotic, number>> = { trifecta: 3, 'first-four': 4 };

export const QUADDIE_LEGS = 4;
/** The most runners a placed position or a quaddie leg can be picked from. */
export const MAX_RUNNERS = 24;
/** The fewest runners in a quaddie leg's race. */
export const MIN_LEG_RUNNERS = 2;

/** The TAB's lowest flexi percentage for an exotic. */
export const TAB_MINIMUM_FLEXI_PERCENT = 1;
/** A flexi outlay is placed in steps of 50c. */
const STAKE_STEP_CENTS = 50;

export function isExoticType(value: string): value is ExoticType {
  return (EXOTIC_TYPES as readonly string[]).includes(value);
}

/** The positions a trifecta (3) or first four (4) fills, and so the fewest runners its race can have. */
export function placesIn(type: PlacedExotic): number {
  return PLACES[type];
}

/**
 * The runners picked, by runner number. A standout has one list per placed
 * position, a box one list for every position, a quaddie one list per leg.
 */
export type FlexiSelection =
  | { readonly kind: 'standout'; readonly positions: readonly (readonly number[])[] }
  | { readonly kind: 'boxed'; readonly places: number; readonly box: readonly number[] }
  | { readonly kind: 'legs'; readonly legs: readonly (readonly number[])[] };

/** A standout's combinations with one runner in first place. */
export interface FirstRunnerCount {
  readonly runner: number;
  readonly combinations: number;
  /**
   * The runners left for each later position when every branch leaves the
   * same number, so the count reads as a product: [3, 3] is 3 × 3. Null when
   * the branches differ.
   */
  readonly factors: readonly number[] | null;
}

export type CombinationCount =
  | {
      readonly status: 'counted';
      readonly combinations: number;
      /** The product the count is, [7, 6, 5, 4] or [2, 3, 1, 4]; null for a standout, counted by first runner. */
      readonly factors: readonly number[] | null;
      /** A standout's count by its first-place runner; empty for a box or a quaddie. */
      readonly byFirstRunner: readonly FirstRunnerCount[];
    }
  /** Nothing picked yet for these positions or legs (a box is position 0). */
  | { readonly status: 'unpicked'; readonly positions: readonly number[] }
  /** A box with fewer runners than the positions it has to fill. */
  | { readonly status: 'too-few-boxed'; readonly picked: number; readonly needed: number }
  /**
   * A standout position none of whose runners can finish there, because the
   * positions before it already need every one of them.
   */
  | {
      readonly status: 'blocked';
      readonly position: number;
      /** Set when the position's one runner is also the one runner of an earlier position. */
      readonly sharedOnlyPick: { readonly runner: number; readonly position: number } | null;
    };

/** How many combinations the runners picked cover. A runner never fills two positions of one combination. */
export function countCombinations(selection: FlexiSelection): CombinationCount {
  switch (selection.kind) {
    case 'standout':
      return countStandout(selection.positions);
    case 'boxed':
      return countBoxed(selection.box.length, selection.places);
    case 'legs':
      return countLegs(selection.legs);
    default:
      return assertNever(selection);
  }
}

function countStandout(positions: readonly (readonly number[])[]): CombinationCount {
  const firstUnpicked = positions.findIndex((picks) => picks.length === 0);
  const picked = firstUnpicked === -1 ? positions : positions.slice(0, firstUnpicked);
  const blocked = firstBlockedPosition(picked);
  if (blocked !== null) return { status: 'blocked', position: blocked, sharedOnlyPick: sharedOnlyPick(positions, blocked) };
  if (firstUnpicked !== -1) {
    return { status: 'unpicked', positions: positions.flatMap((picks, index) => (picks.length === 0 ? [index] : [])) };
  }
  const used = new Set<number>();
  const byFirstRunner = unique(positions[0]).map((runner): FirstRunnerCount => {
    used.add(runner);
    const branch = countBranch(positions, 1, used);
    used.delete(runner);
    return { runner, combinations: branch.combinations, factors: branch.combinations > 0 ? branch.factors : null };
  });
  const combinations = byFirstRunner.reduce((total, first) => total + first.combinations, 0);
  return { status: 'counted', combinations, factors: null, byFirstRunner };
}

/** The first position that no combination of the positions before it can be finished from, or null. */
function firstBlockedPosition(positions: readonly (readonly number[])[]): number | null {
  for (let end = 1; end <= positions.length; end++) {
    if (countBranch(positions.slice(0, end), 0, new Set()).combinations === 0) return end - 1;
  }
  return null;
}

function sharedOnlyPick(positions: readonly (readonly number[])[], position: number): { runner: number; position: number } | null {
  const only = unique(positions[position]);
  if (only.length !== 1) return null;
  const earlier = positions.slice(0, position).findIndex((picks) => unique(picks).length === 1 && picks[0] === only[0]);
  return earlier === -1 ? null : { runner: only[0], position: earlier };
}

interface Branch {
  readonly combinations: number;
  readonly factors: readonly number[] | null;
}

/** The combinations from `level` on with the runners in `used` already placed. */
function countBranch(positions: readonly (readonly number[])[], level: number, used: Set<number>): Branch {
  if (level === positions.length) return { combinations: 1, factors: [] };
  const options = unique(positions[level]).filter((runner) => !used.has(runner));
  let combinations = 0;
  let shared: readonly number[] | null | undefined;
  for (const runner of options) {
    used.add(runner);
    const next = countBranch(positions, level + 1, used);
    used.delete(runner);
    combinations += next.combinations;
    shared = shared === undefined || sameFactors(shared, next.factors) ? next.factors : null;
  }
  return { combinations, factors: shared === undefined || shared === null ? null : [options.length, ...shared] };
}

function sameFactors(a: readonly number[] | null, b: readonly number[] | null): boolean {
  return a !== null && b !== null && a.length === b.length && a.every((factor, index) => factor === b[index]);
}

function countBoxed(picked: number, places: number): CombinationCount {
  if (picked === 0) return { status: 'unpicked', positions: [0] };
  if (picked < places) return { status: 'too-few-boxed', picked, needed: places };
  const factors = Array.from({ length: places }, (_, index) => picked - index);
  return { status: 'counted', combinations: product(factors), factors, byFirstRunner: [] };
}

function countLegs(legs: readonly (readonly number[])[]): CombinationCount {
  const unpicked = legs.flatMap((picks, index) => (picks.length === 0 ? [index] : []));
  if (unpicked.length > 0) return { status: 'unpicked', positions: unpicked };
  const factors = legs.map((picks) => unique(picks).length);
  return { status: 'counted', combinations: product(factors), factors, byFirstRunner: [] };
}

function product(factors: readonly number[]): number {
  return factors.reduce((total, factor) => total * factor, 1);
}

function unique(runners: readonly number[]): number[] {
  return [...new Set(runners)];
}

export type AmountReading = { readonly ok: true; readonly amount: number } | { readonly ok: false; readonly refusal: OddsRefusal };

/** A typed outlay, '9', '$9.00' or '1,000', or why it cannot be used. */
export function readOutlay(text: string): AmountReading {
  const parsed = parseStake(text);
  if (parsed.ok) return parsed;
  if (parsed.refusal.code === 'empty') return { ok: false, refusal: { code: 'empty', reason: 'Enter an outlay' } };
  return { ok: false, refusal: { code: 'invalid', reason: outlayRefusal(text) } };
}

/** parseStake's refusal in the outlay's words: an amount out of range, or text that is not an amount. */
function outlayRefusal(text: string): string {
  const typed = Number(text.trim().replace(/^\$/, '').replaceAll(',', ''));
  if (typed === 0) return 'The outlay must be more than 0';
  if (typed > MAX_STAKE) return `The outlay must be ${formatCount(MAX_STAKE)} or less`;
  return 'Use numbers only, like 10 or 2.50.';
}

/** A typed tote dividend for a $1 unit, '245.60' or '1,234.40', or why it cannot be used. */
export function readDividend(text: string): AmountReading {
  const parsed = parseStake(text);
  if (parsed.ok) return parsed;
  if (parsed.refusal.code === 'empty') return { ok: false, refusal: { code: 'empty', reason: 'Enter the dividend' } };
  return { ok: false, refusal: { code: 'invalid', reason: 'Enter the dividend for a $1 unit, like 245.60' } };
}

export interface Flexi {
  /** outlay ÷ combinations × 100. */
  readonly percent: number;
  /** Under the TAB's 1% minimum. Exactly 1% is not. */
  readonly belowMinimum: boolean;
  /** 1% of the cost of every combination at $1, rounded up to the next 50c. */
  readonly lowestValidStake: number;
}

/** The flexi percentage `outlay` buys on `combinations`. Throws RangeError without a combination. */
export function flexiFor(outlay: number, combinations: number): Flexi {
  if (!Number.isInteger(combinations) || combinations <= 0) throw new RangeError(`${combinations} is not a count of combinations`);
  // In whole cents, so the percent, the minimum check and the stake step never drift: 1% of $1 is 1c a
  // combination, and $40.80 over 4,080 combinations is exactly 1%, never 0.9999999999999999%.
  const outlayCents = Math.round(outlay * 100);
  const minimumCents = combinations * TAB_MINIMUM_FLEXI_PERCENT;
  return {
    percent: outlayCents / combinations,
    belowMinimum: outlayCents < minimumCents,
    lowestValidStake: (Math.ceil(minimumCents / STAKE_STEP_CENTS) * STAKE_STEP_CENTS) / 100,
  };
}

/** The return a $1 dividend pays at `flexiPercent`: dividend × flexi % ÷ 100. */
export function estimatedReturn(dividend: number, flexiPercent: number): number {
  return (dividend * flexiPercent) / 100;
}

export interface FlexiBet {
  readonly selection: FlexiSelection;
  /** The outlay as typed. */
  readonly outlay: string;
  /** The dividend as typed, '' before the race. */
  readonly dividend: string;
}

export interface FlexiResult {
  readonly count: CombinationCount;
  readonly outlay: AmountReading;
  readonly dividend: AmountReading;
  /** Null until there are combinations and an outlay that reads. */
  readonly flexi: Flexi | null;
  /** Null until there is a flexi and a dividend: the tool never shows a dividend it cannot know. */
  readonly estimatedReturn: number | null;
}

/** Combinations, flexi and the estimated return for `bet`, each only once what it needs is there. */
export function calculateFlexi(bet: FlexiBet): FlexiResult {
  const count = countCombinations(bet.selection);
  const outlay = readOutlay(bet.outlay);
  const dividend = readDividend(bet.dividend);
  const flexi = count.status === 'counted' && outlay.ok ? flexiFor(outlay.amount, count.combinations) : null;
  return {
    count,
    outlay,
    dividend,
    flexi,
    estimatedReturn: flexi && dividend.ok ? estimatedReturn(dividend.amount, flexi.percent) : null,
  };
}

/** An amount as an outlay field holds it, to the cent with no symbol: 8.5 is '8.50'. */
export function outlayText(amount: number): string {
  const cents = Math.round(amount * 100);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

function assertNever(value: never): never {
  throw new Error(`Unknown flexi selection: ${JSON.stringify(value)}`);
}
