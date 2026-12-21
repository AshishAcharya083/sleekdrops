// The one parser for odds a punter types ([peakodds.bet-calculator]): decimal,
// fractional, American and evens, each turned into a decimal price, plus that
// price written in every format. Formatting and implied chance come from
// lib/odds.ts.
import { formatDecimalOdds, impliedChance, isDecimalOdds } from './odds.ts';

export type OddsFormat = 'decimal' | 'fractional' | 'american';

export interface OddsRefusal {
  /** 'empty': nothing typed, so a field shows no error, just no figure. */
  readonly code: 'empty' | 'invalid';
  /** Short text a field shows beside the input. */
  readonly reason: string;
}

export type ParsedOdds =
  | { readonly ok: true; readonly decimal: number; readonly format: OddsFormat }
  | { readonly ok: false; readonly refusal: OddsRefusal };

export interface OddsInAllFormats {
  readonly decimal: string;
  readonly fractional: string;
  readonly american: string;
  /** A whole percent, 0-100. */
  readonly impliedChance: number;
}

/** The longest price accepted: 1000/1. */
const MAX_DECIMAL_ODDS = 1001;

const EVENS = new Set(['evens', 'evs', 'even', 'evn']);
const DECIMAL = /^(\d+(?:[.,]\d+)?|[.,]\d+)$/;
const FRACTIONAL = /^(\d+(?:\.\d+)?)\s*(?:\/|-|to)\s*(\d+(?:\.\d+)?)$/;
const AMERICAN = /^([+-])\s*(\d+(?:\.\d+)?)$/;
const DIVIDEND = /^\$?\s*(\d+(?:\.\d+)?|\.\d+)$/;
const SHOWN_INPUT_LENGTH = 12;
/** Bookmakers' fractions use small denominators: 10/11, 8/13, 1/16. */
const LADDER_DENOMINATOR = 16;
/** Half a hundredth, with room for float error: 13/8 (2.625) still writes 2.62 and 2.63. */
const SAME_TWO_PLACE_PRICE = 0.0051;
/** The prices bookmakers write unreduced. */
const BOOKMAKER_FORM: Readonly<Record<string, string>> = { '3/2': '6/4', '2/3': '4/6' };

const EMPTY: OddsRefusal = { code: 'empty', reason: 'Enter odds' };

/** The decimal price `text` means, or why it cannot be read. Never throws. */
export function parseOdds(text: string): ParsedOdds {
  const typed = text.trim().toLowerCase();
  if (typed === '') return { ok: false, refusal: EMPTY };
  if (EVENS.has(typed)) return { ok: true, decimal: 2, format: 'fractional' };

  const fractional = FRACTIONAL.exec(typed);
  if (fractional) {
    const [numerator, denominator] = [Number(fractional[1]), Number(fractional[2])];
    if (denominator === 0) return unreadable(text);
    return price(1 + numerator / denominator, 'fractional');
  }

  const american = AMERICAN.exec(typed);
  if (american) {
    const line = Number(american[2]);
    if (line < 100) return unreadable(text);
    return price(american[1] === '+' ? 1 + line / 100 : 1 + 100 / line, 'american');
  }

  if (DECIMAL.test(typed)) return price(Number(typed.replace(',', '.')), 'decimal');
  return unreadable(text);
}

/** A tote dividend per $1 unit, '4.60' or '$4.60', read as the decimal price it pays. Never throws. */
export function parseDividend(text: string): ParsedOdds {
  const typed = text.trim();
  if (typed === '') return { ok: false, refusal: { code: 'empty', reason: 'Enter the dividend' } };
  const match = DIVIDEND.exec(typed);
  const dividend = Number(match?.[1]);
  if (!match || !isDecimalOdds(dividend) || dividend > MAX_DECIMAL_ODDS) {
    return { ok: false, refusal: { code: 'invalid', reason: 'Enter the dividend for a $1 unit, like 4.60' } };
  }
  return { ok: true, decimal: dividend, format: 'decimal' };
}

/** A decimal price in every format. Throws RangeError for a value that is not a price, as lib/odds.ts does. */
export function oddsInAllFormats(decimal: number): OddsInAllFormats {
  return {
    decimal: formatDecimalOdds(decimal),
    fractional: fractionalOdds(decimal),
    american: americanOdds(decimal),
    impliedChance: impliedChance(decimal),
  };
}

function price(decimal: number, format: OddsFormat): ParsedOdds {
  if (!isDecimalOdds(decimal)) {
    return { ok: false, refusal: { code: 'invalid', reason: 'Odds must be above 1.00' } };
  }
  if (decimal > MAX_DECIMAL_ODDS) {
    return { ok: false, refusal: { code: 'invalid', reason: 'Odds must be 1000/1 or shorter' } };
  }
  return { ok: true, decimal, format };
}

function unreadable(text: string): ParsedOdds {
  const shown = text.trim();
  const quoted = shown.length > SHOWN_INPUT_LENGTH ? `${shown.slice(0, SHOWN_INPUT_LENGTH)}…` : shown;
  return { ok: false, refusal: { code: 'invalid', reason: `Can't read "${quoted}". Try 3.00, 2/1, +200 or evens.` } };
}

/**
 * The price as bookmakers write it: the simplest fraction with a denominator
 * up to 16 that shows as the same two-place decimal (2.10 is 11/10, 1.91 is
 * 10/11, 2.00 is 'Evens', 2.50 is 6/4 rather than 3/2), else the two-place
 * price as an exact fraction (1.01 is 1/100).
 */
function fractionalOdds(decimal: number): string {
  const winnings = decimal - 1;
  for (let denominator = 1; denominator <= LADDER_DENOMINATOR; denominator += 1) {
    const numerator = Math.round(winnings * denominator);
    if (numerator > 0 && Math.abs(numerator / denominator - winnings) < SAME_TWO_PLACE_PRICE) {
      return fraction(numerator, denominator);
    }
  }
  const hundredths = Math.round(winnings * 100);
  const divisor = greatestCommonDivisor(hundredths, 100);
  return fraction(hundredths / divisor, 100 / divisor);
}

function fraction(numerator: number, denominator: number): string {
  if (numerator === denominator) return 'Evens';
  const reduced = `${numerator}/${denominator}`;
  return BOOKMAKER_FORM[reduced] ?? reduced;
}

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b);
}

/** '+150' at 2.50 and above evens, '-200' below it. */
function americanOdds(decimal: number): string {
  const winnings = decimal - 1;
  return winnings >= 1 ? `+${Math.round(winnings * 100)}` : `-${Math.round(100 / winnings)}`;
}
