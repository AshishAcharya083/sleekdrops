// What the odds converter shows for a typed price, worked out without a
// browser: the price in every format, the chance it implies and the potential
// return per 1 staked, which is the decimal price itself.
// scripts/odds-converter.ts reads the field and draws these.
import type { EditionId } from '../data/editions.ts';
import type { OddsConverterState } from './bet-state.ts';
import { formatMoney, formatPercent } from './format.ts';
import { oddsInAllFormats, parseOdds } from './odds-input.ts';

/** The ResultsBar figures, in the order the page shows them. */
export const CONVERTER_FIGURES = ['decimal', 'fractional', 'american', 'chance', 'return'] as const;
export type ConverterFigure = (typeof CONVERTER_FIGURES)[number];

export interface ConverterView {
  readonly state: OddsConverterState;
  /** Each figure's text, or null for all of them until the price parses. */
  readonly figures: Readonly<Record<ConverterFigure, string | null>>;
  /** The implied chance, a whole percent, or null until the price parses. */
  readonly chance: number | null;
}

/** What the converter shows for a typed price. */
export function converterView(odds: string, edition: EditionId): ConverterView {
  const state = { odds };
  const parsed = parseOdds(odds);
  if (!parsed.ok) return { state, figures: NO_FIGURES, chance: null };
  const formats = oddsInAllFormats(parsed.decimal);
  return {
    state,
    figures: {
      decimal: formats.decimal,
      fractional: formats.fractional,
      american: formats.american,
      chance: formatPercent(formats.impliedChance),
      return: formatMoney(parsed.decimal, edition),
    },
    chance: formats.impliedChance,
  };
}

const NO_FIGURES: Readonly<Record<ConverterFigure, null>> = {
  decimal: null,
  fractional: null,
  american: null,
  chance: null,
  return: null,
};
