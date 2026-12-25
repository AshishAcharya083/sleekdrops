// The one place calculator state goes into and comes out of the page's URL
// ([peakodds.bet-calculator]), so a copied link holds the whole bet and
// nothing is stored on the device. Every decoder ignores a value it does not
// know and falls back to an empty field; typed odds and stakes stay as the
// punter's text and are parsed where they are used.
import type { EditionId } from '../data/editions.ts';
import {
  EMPTY_SELECTION,
  MAX_ALL_WINNERS_BONUS_PERCENT,
  MAX_DEAD_HEAT_RUNNERS,
  MAX_DEDUCTION,
  MAX_ONE_WINNER_ODDS_MULTIPLIER,
  PLACE_FRACTIONS,
  SELECTION_OUTCOMES,
  isBetType,
  selectionLimits,
  type Bet,
  type BetType,
  type LuckyBonus,
  type PlaceTerms,
  type Selection,
  type SelectionOutcome,
} from './bet-calc.ts';
import {
  MAX_RUNNERS,
  MIN_LEG_RUNNERS,
  QUADDIE_LEGS,
  isExoticType,
  placesIn,
  type ExoticEntry,
  type ExoticType,
} from './flexi-calc.ts';
import type { ShownOddsFormat } from './calculator-view.ts';
import { MAX_DUTCH_SELECTIONS, MIN_DUTCH_SELECTIONS } from './dutch-calc.ts';
import { COMMISSION_PERCENT_RANGE, STAKE_RANGE } from './lay-calc.ts';

/** Longer than any price, stake or dividend a punter types. */
const MAX_TEXT_PARAM_LENGTH = 64;

/** The trimmed value of `key`, or null when it is missing, blank or too long to be a typed field. */
export function readTextParam(params: URLSearchParams, key: string): string | null {
  const value = params.get(key)?.trim() ?? '';
  return value === '' || value.length > MAX_TEXT_PARAM_LENGTH ? null : value;
}

/** The number in `key`, or null when it is missing, not a finite number or outside `range`. */
export function readNumberParam(
  params: URLSearchParams,
  key: string,
  range: { readonly min: number; readonly max: number },
): number | null {
  const text = readTextParam(params, key);
  if (text === null) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= range.min && value <= range.max ? value : null;
}

/** How a calculator page's bet starts before the punter changes anything. */
export type BetPreset = BetTypePreset | DutchingPreset;

/** How a bet calculator page's bet starts. */
export interface BetTypePreset {
  /** The bet type, also used when a link names one this page does not know. */
  readonly type: BetType;
  /** Each way on from the start, as on the each way calculator. */
  readonly eachWay: boolean;
}

export interface BetDefaults extends BetTypePreset {
  /** The page's edition: a link never moves a bet between editions. */
  readonly edition: EditionId;
}

const KEY = {
  type: 't',
  stake: 's',
  stakeIs: 'st',
  eachWay: 'ew',
  placeTerms: 'pt',
  selections: 'n',
  oneWinnerBonus: 'b1',
  allWinnersBonus: 'b2',
  allWinnersOnWinnings: 'b3',
} as const;

/** The per-selection keys, numbered from 1: 'o1', 'r2'. */
const SELECTION_KEY = {
  odds: 'o',
  outcome: 'r',
  deadHeatRunners: 'dh',
  deadHeatForPlace: 'dp',
  winDeduction: 'wd',
  placeDeduction: 'pd',
  tote: 'tt',
  placeTerms: 'pt',
  placeOdds: 'po',
} as const;

const ON = '1';
const PLACE_PRICE = 'price';

/** The bet as URL search params, leaving out every field still at its default. */
export function encodeBet(bet: Bet): URLSearchParams {
  const params = new URLSearchParams();
  params.set(KEY.type, bet.type);
  if (bet.stake.trim() !== '') params.set(KEY.stake, bet.stake.trim());
  if (bet.stakeIs === 'total') params.set(KEY.stakeIs, 'total');
  if (bet.eachWay) params.set(KEY.eachWay, ON);
  if (bet.placeTerms) params.set(KEY.placeTerms, placeTermsText(bet.placeTerms));
  params.set(KEY.selections, String(bet.selections.length));
  bet.selections.forEach((selection, index) => encodeSelection(params, selection, index + 1));
  if (bet.bonus) {
    params.set(KEY.oneWinnerBonus, String(bet.bonus.oneWinnerOddsMultiplier));
    params.set(KEY.allWinnersBonus, String(bet.bonus.allWinnersPercent));
    if (bet.bonus.allWinnersOn === 'winnings') params.set(KEY.allWinnersOnWinnings, ON);
  }
  return params;
}

/**
 * The bet a link holds, with anything missing or unreadable left empty or at
 * its default. A link without a bet type holds no bet, so it starts on the
 * preset's each way; every link the calculator writes names its type and
 * keeps its own each way.
 */
export function decodeBet(params: URLSearchParams, defaults: BetDefaults): Bet {
  const typeText = readTextParam(params, KEY.type);
  const type = typeText !== null && isBetType(typeText) ? typeText : defaults.type;
  const limits = selectionLimits(type);
  const requested = readNumberParam(params, KEY.selections, limits);
  const count = requested !== null && Number.isInteger(requested) ? requested : limits.min;
  return {
    edition: defaults.edition,
    type,
    stake: readTextParam(params, KEY.stake) ?? '',
    stakeIs: readTextParam(params, KEY.stakeIs) === 'total' ? 'total' : 'per-line',
    eachWay: typeText === null ? defaults.eachWay : readTextParam(params, KEY.eachWay) === ON,
    placeTerms: readPlaceTerms(params, KEY.placeTerms),
    selections: Array.from({ length: count }, (_, index) => decodeSelection(params, index + 1)),
    bonus: decodeBonus(params),
  };
}

function encodeSelection(params: URLSearchParams, selection: Selection, number: number): void {
  const set = (key: string, value: string): void => params.set(`${key}${number}`, value);
  if (selection.odds.trim() !== '') set(SELECTION_KEY.odds, selection.odds.trim());
  if (selection.outcome !== EMPTY_SELECTION.outcome) set(SELECTION_KEY.outcome, selection.outcome);
  if (selection.deadHeatRunners !== EMPTY_SELECTION.deadHeatRunners) {
    set(SELECTION_KEY.deadHeatRunners, String(selection.deadHeatRunners));
  }
  if (selection.deadHeatFor === 'place') set(SELECTION_KEY.deadHeatForPlace, ON);
  if (selection.winDeduction !== 0) set(SELECTION_KEY.winDeduction, String(selection.winDeduction));
  if (selection.placeDeduction !== 0) set(SELECTION_KEY.placeDeduction, String(selection.placeDeduction));
  if (selection.tote) set(SELECTION_KEY.tote, ON);
  if (selection.placeTerms) set(SELECTION_KEY.placeTerms, placeTermsText(selection.placeTerms));
  if (selection.placeOdds.trim() !== '') set(SELECTION_KEY.placeOdds, selection.placeOdds.trim());
}

function decodeSelection(params: URLSearchParams, number: number): Selection {
  const key = (name: string): string => `${name}${number}`;
  const outcome = readTextParam(params, key(SELECTION_KEY.outcome));
  const deadHeatRunners = readNumberParam(params, key(SELECTION_KEY.deadHeatRunners), {
    min: 2,
    max: MAX_DEAD_HEAT_RUNNERS,
  });
  const deduction = (name: string): number =>
    readNumberParam(params, key(name), { min: 0, max: MAX_DEDUCTION }) ?? 0;
  return {
    odds: readTextParam(params, key(SELECTION_KEY.odds)) ?? '',
    outcome: outcome !== null && isSelectionOutcome(outcome) ? outcome : EMPTY_SELECTION.outcome,
    deadHeatRunners:
      deadHeatRunners !== null && Number.isInteger(deadHeatRunners) ? deadHeatRunners : EMPTY_SELECTION.deadHeatRunners,
    deadHeatFor: readTextParam(params, key(SELECTION_KEY.deadHeatForPlace)) === ON ? 'place' : 'win',
    winDeduction: deduction(SELECTION_KEY.winDeduction),
    placeDeduction: deduction(SELECTION_KEY.placeDeduction),
    tote: readTextParam(params, key(SELECTION_KEY.tote)) === ON,
    placeTerms: readPlaceTerms(params, key(SELECTION_KEY.placeTerms)),
    placeOdds: readTextParam(params, key(SELECTION_KEY.placeOdds)) ?? '',
  };
}

function decodeBonus(params: URLSearchParams): LuckyBonus | null {
  const multiplier = readNumberParam(params, KEY.oneWinnerBonus, { min: 1, max: MAX_ONE_WINNER_ODDS_MULTIPLIER });
  const percent = readNumberParam(params, KEY.allWinnersBonus, { min: 0, max: MAX_ALL_WINNERS_BONUS_PERCENT });
  if (multiplier === null && percent === null) return null;
  return {
    oneWinnerOddsMultiplier: multiplier ?? 1,
    allWinnersPercent: percent ?? 0,
    allWinnersOn: readTextParam(params, KEY.allWinnersOnWinnings) === ON ? 'winnings' : 'returns',
  };
}

function placeTermsText(terms: PlaceTerms): string {
  return terms.kind === 'price' ? PLACE_PRICE : terms.fraction;
}

function readPlaceTerms(params: URLSearchParams, key: string): PlaceTerms | null {
  const text = readTextParam(params, key);
  if (text === PLACE_PRICE) return { kind: 'price' };
  const fraction = PLACE_FRACTIONS.find((candidate) => candidate === text);
  return fraction ? { kind: 'fraction', fraction } : null;
}

function isSelectionOutcome(value: string): value is SelectionOutcome {
  return (SELECTION_OUTCOMES as readonly string[]).includes(value);
}

// The odds converter's and the lay calculator's state.
export interface OddsConverterState {
  /** The price as typed, '' when empty. */
  readonly odds: string;
}

const CONVERTER_ODDS_KEY = 'odds';

export function encodeOddsConverter(state: OddsConverterState): URLSearchParams {
  const params = new URLSearchParams();
  setOptionalText(params, CONVERTER_ODDS_KEY, state.odds);
  return params;
}

export function decodeOddsConverter(params: URLSearchParams): OddsConverterState {
  return { odds: readTextParam(params, CONVERTER_ODDS_KEY) ?? '' };
}

export interface LayState {
  readonly backStake: number | null;
  /** The back price as typed, '' when empty. */
  readonly backOdds: string;
  /** The lay price as typed, '' when empty. */
  readonly layOdds: string;
  readonly commissionPercent: number | null;
}

const LAY_KEYS = { backStake: 'stake', backOdds: 'back', layOdds: 'lay', commissionPercent: 'commission' } as const;

export function encodeLay(state: LayState): URLSearchParams {
  const params = new URLSearchParams();
  setOptionalNumber(params, LAY_KEYS.backStake, state.backStake);
  setOptionalText(params, LAY_KEYS.backOdds, state.backOdds);
  setOptionalText(params, LAY_KEYS.layOdds, state.layOdds);
  setOptionalNumber(params, LAY_KEYS.commissionPercent, state.commissionPercent);
  return params;
}

export function decodeLay(params: URLSearchParams): LayState {
  return {
    backStake: readNumberParam(params, LAY_KEYS.backStake, STAKE_RANGE),
    backOdds: readTextParam(params, LAY_KEYS.backOdds) ?? '',
    layOdds: readTextParam(params, LAY_KEYS.layOdds) ?? '',
    commissionPercent: readNumberParam(params, LAY_KEYS.commissionPercent, COMMISSION_PERCENT_RANGE),
  };
}

function setOptionalText(params: URLSearchParams, key: string, text: string): void {
  const typed = text.trim();
  if (typed !== '') params.set(key, typed);
}

function setOptionalNumber(params: URLSearchParams, key: string, value: number | null): void {
  if (value !== null) params.set(key, String(value));
}

// ---- Exotics flexi calculator (SLE-613) ----

export interface ExoticsLeg {
  /** Runners in the leg's race. */
  readonly runners: number;
  /** Runner numbers picked, ascending. */
  readonly picks: readonly number[];
}

/**
 * The flexi calculator's bet. Picks for every position, the box and every
 * leg are kept while the punter moves between bet types; a link holds only
 * those the bet type and entry use.
 */
export interface ExoticsState {
  readonly type: ExoticType;
  readonly entry: ExoticEntry;
  /** Runners in the race, for a trifecta or first four. */
  readonly runners: number;
  /** Standout picks for 1st to 4th, ascending; a trifecta uses the first three. */
  readonly positions: readonly (readonly number[])[];
  /** Boxed picks, ascending. */
  readonly box: readonly number[];
  /** The quaddie's legs. */
  readonly legs: readonly ExoticsLeg[];
  /** The outlay as typed. */
  readonly outlay: string;
  /** The dividend as typed, '' before the race. */
  readonly dividend: string;
}

/** Runners in a race until the punter changes it. */
export const DEFAULT_EXOTICS_RUNNERS = 12;
const STANDOUT_POSITIONS = placesIn('first-four');

/** A fresh flexi calculator: a standout trifecta in a 12-runner race with nothing picked. */
export const EMPTY_EXOTICS: ExoticsState = {
  type: 'trifecta',
  entry: 'standout',
  runners: DEFAULT_EXOTICS_RUNNERS,
  positions: Array.from({ length: STANDOUT_POSITIONS }, () => []),
  box: [],
  legs: Array.from({ length: QUADDIE_LEGS }, () => ({ runners: DEFAULT_EXOTICS_RUNNERS, picks: [] })),
  outlay: '',
  dividend: '',
};

const EXOTICS_KEY = {
  type: 't',
  boxed: 'box',
  runners: 'r',
  box: 'b',
  outlay: 'o',
  dividend: 'd',
} as const;

/** Numbered from 1: 'p1' is 1st's picks, 'l2' leg 2's picks and 'lr2' its runners. */
const EXOTICS_NUMBERED_KEY = { position: 'p', leg: 'l', legRunners: 'lr' } as const;

/** Runner numbers in a link: '3-5-11'. */
const RUNNER_SEPARATOR = '-';

/** The flexi bet as URL search params, holding only what its bet type and entry use. */
export function encodeExotics(state: ExoticsState): URLSearchParams {
  const params = new URLSearchParams();
  params.set(EXOTICS_KEY.type, state.type);
  if (state.type === 'quaddie') {
    state.legs.forEach((leg, index) => {
      params.set(`${EXOTICS_NUMBERED_KEY.legRunners}${index + 1}`, String(leg.runners));
      setRunnerList(params, `${EXOTICS_NUMBERED_KEY.leg}${index + 1}`, leg.picks);
    });
  } else {
    params.set(EXOTICS_KEY.runners, String(state.runners));
    if (state.entry === 'boxed') {
      params.set(EXOTICS_KEY.boxed, ON);
      setRunnerList(params, EXOTICS_KEY.box, state.box);
    } else {
      state.positions.slice(0, placesIn(state.type)).forEach((picks, index) => {
        setRunnerList(params, `${EXOTICS_NUMBERED_KEY.position}${index + 1}`, picks);
      });
    }
  }
  if (state.outlay.trim() !== '') params.set(EXOTICS_KEY.outlay, state.outlay.trim());
  if (state.dividend.trim() !== '') params.set(EXOTICS_KEY.dividend, state.dividend.trim());
  return params;
}

/** The flexi bet a link holds, with anything missing or unreadable left empty or at its default. */
export function decodeExotics(params: URLSearchParams): ExoticsState {
  const typeText = readTextParam(params, EXOTICS_KEY.type);
  const type = typeText !== null && isExoticType(typeText) ? typeText : EMPTY_EXOTICS.type;
  const runners = readRunnerCount(params, EXOTICS_KEY.runners, type === 'quaddie' ? MIN_LEG_RUNNERS : placesIn(type));
  return {
    type,
    entry: readTextParam(params, EXOTICS_KEY.boxed) === ON ? 'boxed' : 'standout',
    runners,
    positions: Array.from({ length: STANDOUT_POSITIONS }, (_, index) =>
      readRunnerList(params, `${EXOTICS_NUMBERED_KEY.position}${index + 1}`, runners),
    ),
    box: readRunnerList(params, EXOTICS_KEY.box, runners),
    legs: Array.from({ length: QUADDIE_LEGS }, (_, index): ExoticsLeg => {
      const legRunners = readRunnerCount(params, `${EXOTICS_NUMBERED_KEY.legRunners}${index + 1}`, MIN_LEG_RUNNERS);
      return { runners: legRunners, picks: readRunnerList(params, `${EXOTICS_NUMBERED_KEY.leg}${index + 1}`, legRunners) };
    }),
    outlay: readTextParam(params, EXOTICS_KEY.outlay) ?? '',
    dividend: readTextParam(params, EXOTICS_KEY.dividend) ?? '',
  };
}

function setRunnerList(params: URLSearchParams, key: string, picks: readonly number[]): void {
  if (picks.length > 0) params.set(key, picks.join(RUNNER_SEPARATOR));
}

function readRunnerCount(params: URLSearchParams, key: string, min: number): number {
  const count = readNumberParam(params, key, { min, max: MAX_RUNNERS });
  return count !== null && Number.isInteger(count) ? count : DEFAULT_EXOTICS_RUNNERS;
}

/** The runner numbers in `key` that a race of `runners` has, once each and ascending. */
function readRunnerList(params: URLSearchParams, key: string, runners: number): number[] {
  const text = readTextParam(params, key);
  if (text === null) return [];
  const numbers = text.split(RUNNER_SEPARATOR).map(Number);
  const valid = numbers.filter((runner) => Number.isInteger(runner) && runner >= 1 && runner <= runners);
  return [...new Set(valid)].sort((a, b) => a - b);
}

// ---- Dutching calculator ----

/** How a dutching page starts: the odds format its toggle and placeholders lead with. */
export interface DutchingPreset {
  readonly type: 'dutching';
  readonly oddsFormat: ShownOddsFormat;
}

/** Tells a bet calculator page's preset from a dutching page's. */
export function isBetTypePreset(preset: BetPreset): preset is BetTypePreset {
  return preset.type !== 'dutching';
}

/** The dutching calculator's fields as typed. */
export interface DutchingState {
  readonly stake: string;
  /** One price per selection row, '' for a row left empty. */
  readonly odds: readonly string[];
}

const DUTCHING_KEY = { stake: 's', selections: 'n', odds: 'o' } as const;

/** The dutching bet as URL search params: the stake, the row count and each row's odds as typed ('o1', 'o2'). */
export function encodeDutching(state: DutchingState): URLSearchParams {
  const params = new URLSearchParams();
  setOptionalText(params, DUTCHING_KEY.stake, state.stake);
  params.set(DUTCHING_KEY.selections, String(state.odds.length));
  state.odds.forEach((odds, index) => setOptionalText(params, `${DUTCHING_KEY.odds}${index + 1}`, odds));
  return params;
}

/** The dutching bet a link holds: two rows unless it names between 2 and 20, and empty fields for anything unreadable. */
export function decodeDutching(params: URLSearchParams): DutchingState {
  const requested = readNumberParam(params, DUTCHING_KEY.selections, { min: MIN_DUTCH_SELECTIONS, max: MAX_DUTCH_SELECTIONS });
  const rows = requested !== null && Number.isInteger(requested) ? requested : MIN_DUTCH_SELECTIONS;
  return {
    stake: readTextParam(params, DUTCHING_KEY.stake) ?? '',
    odds: Array.from({ length: rows }, (_, index) => readTextParam(params, `${DUTCHING_KEY.odds}${index + 1}`) ?? ''),
  };
}
