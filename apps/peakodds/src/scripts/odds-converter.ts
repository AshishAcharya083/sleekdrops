// The odds converter in the browser: the price in every format, the chance it
// implies on the ChanceBar, and the potential return per 1 staked, which is
// the decimal price itself. The price lives in the page address, so a
// reload or a shared link opens the same conversion.
import { isEditionId, type EditionId } from '../data/editions.ts';
import { encodeOddsConverter, decodeOddsConverter, type OddsConverterState } from '../lib/bet-state.ts';
import { formatMoney, formatPercent } from '../lib/format.ts';
import { oddsInAllFormats, parseOdds } from '../lib/odds-input.ts';
import { drawChance } from './chance-bar.ts';
import { showResults, syncUrl, wireOddsFields } from './calculator-shell.ts';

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
  if (!parsed.ok) {
    const figures = Object.fromEntries(CONVERTER_FIGURES.map((key) => [key, null])) as Record<ConverterFigure, null>;
    return { state, figures, chance: null };
  }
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

/** Wires the converter marked [data-odds-converter]: restores the address's price, then follows every edit. */
export function wireOddsConverter(document: Document): void {
  const converter = document.querySelector<HTMLElement>('[data-odds-converter]');
  const input = converter?.querySelector<HTMLInputElement>('[data-converter-odds] input');
  const chanceRow = converter?.querySelector<HTMLElement>('[data-converter-chance]');
  const bar = chanceRow?.querySelector('[data-chance-bar]');
  const edition = converter?.dataset.edition;
  if (!converter || !input || !chanceRow || !bar || !edition || !isEditionId(edition)) return;

  input.value = decodeOddsConverter(new URLSearchParams(location.search)).odds;
  const render = (): void => {
    const view = converterView(input.value, edition);
    showResults(document, view.figures);
    chanceRow.hidden = view.chance === null;
    if (view.chance !== null) drawChance(bar, view.chance);
    syncUrl(encodeOddsConverter(view.state));
  };
  wireOddsFields(converter);
  converter.addEventListener('input', render);
  converter.addEventListener('change', render);
  render();
}
