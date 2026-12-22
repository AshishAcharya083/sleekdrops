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

export interface BetDefaults {
  /** The page's edition: a link never moves a bet between editions. */
  readonly edition: EditionId;
  /** The page's preset bet type, used when the link names none or one it does not know. */
  readonly type: BetType;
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

/** The bet a link holds, with anything missing or unreadable left empty or at its default. */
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
    eachWay: readTextParam(params, KEY.eachWay) === ON,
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
