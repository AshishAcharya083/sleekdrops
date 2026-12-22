// What the calculator shell shows, worked out without a browser: an odds
// field's readout, the toggle's rewrite of a price into another format, and
// a result figure's value. scripts/calculator-shell.ts draws them.
import type { EditionId } from '../data/editions.ts';
import { formatPercent } from './format.ts';
import { oddsInAllFormats, parseOdds, type OddsFormat } from './odds-input.ts';

/** The formats the toggle offers; a field still reads American odds typed into it. */
export type ShownOddsFormat = Extract<OddsFormat, 'decimal' | 'fractional'>;

/** The format odds fields start in: decimal on the AU edition, fractional on Global. */
export function defaultOddsFormat(edition: EditionId): ShownOddsFormat {
  return edition === 'au' ? 'decimal' : 'fractional';
}

/** An odds field's placeholder, leading with the format the toggle shows. */
export const ODDS_PLACEHOLDER: Readonly<Record<ShownOddsFormat, string>> = {
  decimal: '2.50 · 6/4 · +150',
  fractional: '6/4 · 2.50 · +150',
};

const FORMAT_LABELS: readonly { readonly format: OddsFormat; readonly label: string }[] = [
  { format: 'decimal', label: 'Decimal' },
  { format: 'fractional', label: 'Fractional' },
  { format: 'american', label: 'American' },
];

/** What an odds field shows beneath its input. */
export type OddsReadout =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'price';
      /** The two formats the price was not typed in, as label and value. */
      readonly others: readonly { readonly label: string; readonly value: string }[];
      readonly chance: string;
    }
  | { readonly kind: 'refusal'; readonly reason: string };

/** The readout for `text` as typed: its other formats and implied chance, why it cannot be read, or nothing while empty. */
export function oddsReadout(text: string): OddsReadout {
  const parsed = parseOdds(text);
  if (!parsed.ok) return parsed.refusal.code === 'empty' ? { kind: 'none' } : { kind: 'refusal', reason: parsed.refusal.reason };
  const formats = oddsInAllFormats(parsed.decimal);
  return {
    kind: 'price',
    others: FORMAT_LABELS.filter(({ format }) => format !== parsed.format).map(({ format, label }) => ({
      label,
      value: formats[format],
    })),
    chance: formatPercent(formats.impliedChance),
  };
}

/**
 * `text` rewritten in `format`, or null when it is empty, unreadable, already
 * in that format, or would not read back as exactly the same price: the
 * toggle never moves a bet's odds, so 11/8 stays 11/8 rather than turning into
 * 2.38.
 */
export function oddsInFormat(text: string, format: ShownOddsFormat): string | null {
  const parsed = parseOdds(text);
  if (!parsed.ok || parsed.format === format) return null;
  const written = oddsInAllFormats(parsed.decimal)[format];
  const readBack = parseOdds(written);
  return readBack.ok && Math.abs(readBack.decimal - parsed.decimal) < SAME_PRICE ? written : null;
}

/** Float error only: two prices this close are the same price. */
const SAME_PRICE = 1e-9;

export function isShownOddsFormat(value: string): value is ShownOddsFormat {
  return value === 'decimal' || value === 'fractional';
}

/** A figure's text, with a tone for one that is not a worked-out amount: muted for a dash, ask for a prompt. */
export type ResultValue = string | null | { readonly text: string; readonly tone: 'muted' | 'ask' };

/** A figure with nothing to work it out from yet: a muted dash, so the bar keeps its shape. */
export const NO_FIGURE: ResultValue = { text: '-', tone: 'muted' };

/** A box's left and right edges, as getBoundingClientRect gives them. */
export interface HorizontalSpan {
  readonly left: number;
  readonly right: number;
}

/**
 * The scrollLeft that centres `item` in a sideways-scrolling `rail` when the
 * rail cuts it off, or null when it is already in full view.
 */
export function scrollLeftToReveal(rail: HorizontalSpan & { readonly scrollLeft: number }, item: HorizontalSpan): number | null {
  if (item.left >= rail.left && item.right <= rail.right) return null;
  const offCentre = (item.left + item.right) / 2 - (rail.left + rail.right) / 2;
  return rail.scrollLeft + offCentre;
}
