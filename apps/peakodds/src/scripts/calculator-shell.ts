// The calculator shell in the browser, shared by every calculator page: the
// live readout under each OddsField, the one-tap odds format toggle, the
// ResultsBar figures and the page address that holds the calculation. Each
// page's own script restores its state from the address through its own
// decoder, then calls these as its fields change.
import type { EditionId } from '../data/editions.ts';
import { formatPercent } from '../lib/format.ts';
import { oddsInAllFormats, parseOdds, type OddsFormat } from '../lib/odds-input.ts';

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

/**
 * Wires every [data-odds-field] and odds format toggle under `root` not wired
 * yet: each field shows its readout now and on every edit, and choosing a
 * format rewrites every odds field on the page into it. Safe to call again for
 * fields a page adds later.
 */
export function wireOddsFields(root: ParentNode): void {
  for (const field of root.querySelectorAll<HTMLElement>('[data-odds-field]')) {
    const input = field.querySelector<HTMLInputElement>('[data-odds-input]');
    if (!input || field.dataset.oddsWired !== undefined) continue;
    field.dataset.oddsWired = '';
    input.addEventListener('input', () => showOddsReadout(field));
    showOddsReadout(field);
  }
  for (const radio of root.querySelectorAll<HTMLInputElement>('[data-odds-format]')) {
    if (radio.dataset.oddsWired !== undefined) continue;
    radio.dataset.oddsWired = '';
    radio.addEventListener('change', () => {
      if (radio.checked && isShownOddsFormat(radio.value)) setOddsFormat(radio.ownerDocument, radio.value);
    });
  }
}

/** Redraws every odds field's readout under `root`, after a page script sets their values itself. */
export function refreshOddsFields(root: ParentNode): void {
  for (const field of root.querySelectorAll<HTMLElement>('[data-odds-field]')) showOddsReadout(field);
}

/** The format the page's odds toggle is on, or `fallback` when it has none. */
export function currentOddsFormat(root: ParentNode, fallback: ShownOddsFormat): ShownOddsFormat {
  for (const radio of root.querySelectorAll<HTMLInputElement>('[data-odds-format]')) {
    if (radio.checked && isShownOddsFormat(radio.value)) return radio.value;
  }
  return fallback;
}

/** Gives every odds field under `root` the placeholder for `format`, such as a field a page adds after the toggle moved. */
export function applyOddsPlaceholder(root: ParentNode, format: ShownOddsFormat): void {
  for (const input of root.querySelectorAll<HTMLInputElement>('[data-odds-input]')) input.placeholder = ODDS_PLACEHOLDER[format];
}

/**
 * Puts every toggle under `root` on `format` and rewrites each odds field that
 * converts exactly, firing its input event so the page recalculates.
 */
export function setOddsFormat(root: ParentNode, format: ShownOddsFormat): void {
  for (const radio of root.querySelectorAll<HTMLInputElement>('[data-odds-format]')) radio.checked = radio.value === format;
  applyOddsPlaceholder(root, format);
  for (const input of root.querySelectorAll<HTMLInputElement>('[data-odds-input]')) {
    const rewritten = oddsInFormat(input.value, format);
    if (rewritten === null) continue;
    input.value = rewritten;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function isShownOddsFormat(value: string): value is ShownOddsFormat {
  return value === 'decimal' || value === 'fractional';
}

function showOddsReadout(field: HTMLElement): void {
  const input = field.querySelector<HTMLInputElement>('[data-odds-input]');
  const readout = field.querySelector<HTMLElement>('[data-odds-readout]');
  const refusal = field.querySelector<HTMLElement>('[data-odds-refusal]');
  if (!input || !readout || !refusal) return;
  const shown = oddsReadout(input.value);

  readout.hidden = shown.kind !== 'price';
  if (shown.kind === 'price') {
    field.querySelectorAll<HTMLElement>('[data-odds-other]').forEach((other, index) => {
      setText(other, '[data-odds-other-label]', shown.others[index]?.label ?? '');
      setText(other, '[data-odds-other-value]', shown.others[index]?.value ?? '');
    });
    setText(readout, '[data-odds-chance]', shown.chance);
  }

  refusal.hidden = shown.kind !== 'refusal';
  setText(refusal, '[data-field-error-text]', shown.kind === 'refusal' ? shown.reason : '');
  if (shown.kind === 'refusal') {
    field.dataset.invalid = '';
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', refusal.id);
  } else {
    delete field.dataset.invalid;
    input.setAttribute('aria-invalid', 'false');
    input.setAttribute('aria-describedby', readout.id);
  }
}

function setText(scope: ParentNode, hook: string, text: string): void {
  const element = scope.querySelector(hook);
  if (element) element.textContent = text;
}

/** A figure's text, with a tone for one that is not a worked-out amount: muted for a dash, ask for a prompt. */
export type ResultValue = string | null | { readonly text: string; readonly tone: 'muted' | 'ask' };

/**
 * Writes each [data-result] figure under `root` that `values` names. Null hides
 * the figure entirely, so the bar never shows an amount that was not worked out.
 */
export function showResults(root: ParentNode, values: Readonly<Record<string, ResultValue>>): void {
  for (const figure of root.querySelectorAll<HTMLElement>('[data-result]')) {
    const key = figure.dataset.result;
    if (key === undefined || !(key in values)) continue;
    const value = values[key];
    figure.hidden = value === null;
    if (value === null) continue;
    const text = typeof value === 'string' ? value : value.text;
    setText(figure, '[data-result-value]', text);
    if (typeof value === 'string') delete figure.dataset.tone;
    else figure.dataset.tone = value.tone;
  }
}

/** The browser objects syncUrl writes to; tests pass fakes. */
export interface UrlDeps {
  readonly history: Pick<History, 'replaceState' | 'state'>;
  readonly location: Pick<Location, 'origin' | 'pathname' | 'hash'>;
  readonly document: ParentNode;
}

/**
 * Puts `params` in the page address without adding a history entry, and points
 * every copy-link control at the new address. Nothing is written to storage
 * or cookies: the address is the only place a calculation is kept.
 */
export function syncUrl(params: URLSearchParams, deps: UrlDeps = { history, location, document }): void {
  const query = params.toString();
  const path = `${deps.location.pathname}${query === '' ? '' : `?${query}`}${deps.location.hash}`;
  deps.history.replaceState(deps.history.state, '', path);
  const href = `${deps.location.origin}${path}`;
  for (const button of deps.document.querySelectorAll<HTMLElement>('[data-copy-link]')) button.dataset.copyText = href;
  for (const source of deps.document.querySelectorAll<HTMLElement>('[data-copy-link-source]')) source.textContent = href;
}
