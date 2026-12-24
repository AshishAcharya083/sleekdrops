// The calculator shell in the browser, shared by every calculator page: the
// live readout under each OddsField, the one-tap odds format toggle, the
// ResultsBar figures and the page address that holds the calculation. Each
// page's own script restores its state from the address through its own
// decoder, then calls these as its fields change.
import {
  ODDS_PLACEHOLDER,
  isShownOddsFormat,
  oddsInFormat,
  oddsReadout,
  scrollLeftToReveal,
  type ResultValue,
  type ShownOddsFormat,
} from '../lib/calculator-view.ts';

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

  showFieldError(input, refusal, shown.kind === 'refusal' ? shown.reason : null, readout.id);
  if (shown.kind === 'refusal') field.dataset.invalid = '';
  else delete field.dataset.invalid;
}

/**
 * Shows `reason` in the FieldError `error` and marks `input` invalid, naming
 * the note in its aria-describedby; with null, hides the note, marks the input
 * valid and points aria-describedby back at `describedByWhenValid` (or drops
 * it). The one writer of a calculator field's error ([peakodds.calculator-field-errors]).
 */
export function showFieldError(input: HTMLInputElement, error: HTMLElement, reason: string | null, describedByWhenValid: string | null = null): void {
  error.hidden = reason === null;
  setText(error, '[data-field-error-text]', reason ?? '');
  input.setAttribute('aria-invalid', String(reason !== null));
  const describedBy = reason === null ? describedByWhenValid : error.id;
  if (describedBy === null) input.removeAttribute('aria-describedby');
  else input.setAttribute('aria-describedby', describedBy);
}

/** Writes `text` into the element `selector` finds under `scope`, leaving it untouched when it already reads so. */
export function setText(scope: ParentNode, selector: string, text: string): void {
  const element = scope.querySelector(selector);
  if (element && element.textContent !== text) element.textContent = text;
}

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

/**
 * Scrolls a sideways-scrolling chip rail so its checked chip shows, as on a
 * phone, where a landing page's preset can sit past the rail's edge. The
 * page itself never scrolls.
 */
export function revealCheckedChip(rail: HTMLElement): void {
  const chip = rail.querySelector('input:checked')?.parentElement;
  if (!chip) return;
  const box = rail.getBoundingClientRect();
  const scrollLeft = scrollLeftToReveal({ left: box.left, right: box.right, scrollLeft: rail.scrollLeft }, chip.getBoundingClientRect());
  if (scrollLeft !== null) rail.scrollLeft = scrollLeft;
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
