// The odds converter's and the lay calculator's state in the page address
// (SLE-612). Typed odds stay as the punter typed them and are parsed at use;
// a missing, blank or out-of-range value comes back as an empty field.
import { COMMISSION_PERCENT_RANGE, STAKE_RANGE } from './lay-calc.ts';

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
