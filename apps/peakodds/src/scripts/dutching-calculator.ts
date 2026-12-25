// The dutching calculator in the browser: restores the bet from the page
// address, keeps the selection rows (adding, removing, renumbering), draws
// lib/dutch-view.ts for the fields as typed - each row's stake, the figures,
// the notes and the working - and keeps the bet in the address.
import { isEditionId, type EditionId } from '../data/editions.ts';
import { decodeDutching, encodeDutching, type DutchingState } from '../lib/bet-state.ts';
import { dutchingUseReporter } from '../lib/calculator-events.ts';
import { isShownOddsFormat, ODDS_PLACEHOLDER, type ShownOddsFormat } from '../lib/calculator-view.ts';
import { MAX_DUTCH_SELECTIONS, MIN_DUTCH_SELECTIONS } from '../lib/dutch-calc.ts';
import { DUTCH_ROW_TOKEN, dutchView, type DutchView } from '../lib/dutch-view.ts';
import { applyOddsPlaceholder, refreshOddsFields, showFieldError, showResults, syncUrl, wireOddsFields } from './calculator-shell.ts';

interface Page {
  readonly document: Document;
  readonly root: HTMLElement;
  readonly edition: EditionId;
  readonly calculator: string;
  readonly list: HTMLElement;
  readonly template: HTMLTemplateElement;
  readonly stake: HTMLInputElement;
  readonly stakeError: HTMLElement;
  readonly selectionsError: HTMLElement;
  /** The odds input the too-few-selections note was last pinned to. */
  selectionsErrorInput: HTMLInputElement | null;
  /** Numbers rows apart in ids, so a removed row's ids are never reused. */
  nextRowKey: number;
}

/** Wires the calculator marked [data-dutch-calculator]: restores the address's bet, then follows every edit. */
export function wireDutchingCalculator(document: Document): void {
  const page = findPage(document);
  if (!page) return;
  const report = dutchingUseReporter();
  const render = (): void => {
    const view = dutchView(readState(page), page.edition, page.calculator);
    draw(page, view);
    report(view.use);
    syncUrl(encodeDutching(view.state));
  };

  startOnPresetFormat(page);
  restore(page, decodeDutching(new URLSearchParams(location.search)));
  wireOddsFields(page.root);
  page.root.addEventListener('input', render);
  page.root.addEventListener('change', render);
  page.root.querySelector('[data-dutch-add]')?.addEventListener('click', () => {
    if (rows(page).length >= MAX_DUTCH_SELECTIONS) return;
    oddsInput(addRow(page))?.focus();
    render();
  });
  page.list.addEventListener('click', (event) => {
    const remove = (event.target as Element | null)?.closest('[data-dutch-remove]');
    const row = remove?.closest<HTMLElement>('[data-dutch-row]');
    if (!row || rows(page).length <= MIN_DUTCH_SELECTIONS) return;
    row.remove();
    page.root.querySelector<HTMLElement>('[data-dutch-add]')?.focus();
    render();
  });
  document.querySelector('[data-dutch-reset]')?.addEventListener('click', () => {
    startOnPresetFormat(page);
    restore(page, decodeDutching(new URLSearchParams()));
    render();
  });
  render();
}

function findPage(document: Document): Page | null {
  const root = document.querySelector<HTMLElement>('[data-dutch-calculator]');
  const edition = root?.dataset.edition;
  const calculator = root?.dataset.calculatorSlug;
  const list = root?.querySelector<HTMLElement>('[data-dutch-list]');
  const template = root?.querySelector<HTMLTemplateElement>('template[data-dutch-template]');
  const stake = root?.querySelector<HTMLInputElement>('input[data-dutch-field="stake"]');
  const stakeError = stake?.closest('[data-number-field]')?.querySelector<HTMLElement>('[data-field-error]');
  const selectionsError = root?.querySelector<HTMLElement>('[data-dutch-selections-error]');
  if (!root || !edition || !isEditionId(edition) || !calculator || !list || !template || !stake || !stakeError || !selectionsError) {
    return null;
  }
  const keys = { selectionsErrorInput: null, nextRowKey: rows({ list }).length + 1 };
  return { document, root, edition, calculator, list, template, stake, stakeError, selectionsError, ...keys };
}

/** Puts the odds toggle and placeholders on the page's preset format, before any odds are restored. */
function startOnPresetFormat(page: Page): void {
  const format = presetFormat(page);
  if (format === null) return;
  for (const radio of page.root.querySelectorAll<HTMLInputElement>('[data-odds-format]')) radio.checked = radio.value === format;
  applyOddsPlaceholder(page.root, format);
}

function presetFormat(page: Page): ShownOddsFormat | null {
  const format = page.root.dataset.oddsFormatPreset;
  return format !== undefined && isShownOddsFormat(format) ? format : null;
}

function rows(page: Pick<Page, 'list'>): HTMLElement[] {
  return [...page.list.querySelectorAll<HTMLElement>('[data-dutch-row]')];
}

function oddsInput(row: HTMLElement): HTMLInputElement | null {
  return row.querySelector<HTMLInputElement>('[data-odds-input]');
}

function restore(page: Page, state: DutchingState): void {
  while (rows(page).length > state.odds.length) rows(page).at(-1)?.remove();
  while (rows(page).length < state.odds.length) addRow(page);
  rows(page).forEach((row, index) => {
    const input = oddsInput(row);
    if (input) input.value = state.odds[index] ?? '';
  });
  page.stake.value = state.stake;
  refreshOddsFields(page.root);
}

/** Adds an empty row from the template, wired and in the toggle's odds format. */
function addRow(page: Page): HTMLElement {
  const holder = page.document.createElement('template');
  holder.innerHTML = page.template.innerHTML.replaceAll(DUTCH_ROW_TOKEN, String(page.nextRowKey));
  page.nextRowKey += 1;
  const row = holder.content.firstElementChild as HTMLElement;
  page.list.append(row);
  wireOddsFields(row);
  const shown = [...page.root.querySelectorAll<HTMLInputElement>('[data-odds-format]')].find((radio) => radio.checked)?.value;
  const format = shown !== undefined && isShownOddsFormat(shown) ? shown : presetFormat(page);
  if (format) for (const input of row.querySelectorAll<HTMLInputElement>('[data-odds-input]')) input.placeholder = ODDS_PLACEHOLDER[format];
  return row;
}

function readState(page: Page): DutchingState {
  return { stake: page.stake.value, odds: rows(page).map((row) => oddsInput(row)?.value ?? '') };
}

function draw(page: Page, view: DutchView): void {
  showResults(page.document, view.figures);
  drawRows(page, view);
  drawMessage(page, view);
  drawWorking(page, view);
  showFieldError(page.stake, page.stakeError, view.stakeRefusal);
  drawSelectionsError(page, view);
}

function drawRows(page: Page, view: DutchView): void {
  const all = rows(page);
  all.forEach((row, index) => {
    const number = String(index + 1);
    for (const element of row.querySelectorAll('[data-dutch-number], [data-dutch-name-number]')) element.textContent = number;
    const remove = row.querySelector<HTMLButtonElement>('[data-dutch-remove]');
    if (remove) {
      remove.hidden = all.length <= MIN_DUTCH_SELECTIONS;
      remove.setAttribute('aria-label', `Remove selection ${number}`);
    }
    const stake = view.rowStakes[index] ?? null;
    const box = row.querySelector<HTMLElement>('[data-dutch-stake-box]');
    const output = row.querySelector('[data-dutch-stake]');
    if (box) box.toggleAttribute('data-empty', stake === null);
    if (output) output.textContent = stake ?? '-';
  });
  const full = all.length >= MAX_DUTCH_SELECTIONS;
  const add = page.root.querySelector<HTMLButtonElement>('[data-dutch-add]');
  const reason = page.root.querySelector<HTMLElement>('[data-dutch-add-reason]');
  if (add) add.disabled = full;
  if (reason) {
    reason.hidden = !full;
    reason.textContent = full ? `Up to ${MAX_DUTCH_SELECTIONS} selections` : '';
  }
}

function drawMessage(page: Page, view: DutchView): void {
  const message = page.document.querySelector<HTMLElement>('[data-dutch-message]');
  if (message) {
    message.hidden = view.message === null;
    message.textContent = view.message ?? '';
  }
  const notes = page.document.querySelector<HTMLElement>('[data-dutch-notes]');
  if (!notes) return;
  notes.hidden = view.notes.length === 0;
  notes.replaceChildren(
    ...view.notes.map((note) => {
      const item = page.document.createElement('li');
      item.textContent = note;
      return item;
    }),
  );
}

function drawWorking(page: Page, view: DutchView): void {
  const panel = page.root.querySelector<HTMLElement>('[data-dutch-working]');
  if (!panel) return;
  panel.hidden = Object.keys(view.working).length === 0;
  for (const line of panel.querySelectorAll<HTMLElement>('[data-working-line]')) {
    const text = view.working[line.dataset.workingLine ?? ''];
    line.hidden = text === undefined;
    const detail = line.querySelector('[data-working-detail]');
    const amount = line.querySelector('[data-working-amount]');
    if (detail) detail.textContent = text?.detail ?? '';
    if (amount) amount.textContent = text?.amount ?? '';
  }
}

function drawSelectionsError(page: Page, view: DutchView): void {
  const pinned = view.selectionsRefusal;
  const input = pinned === null ? null : oddsInput(rows(page)[pinned.row]);
  pinSelectionsError(page.selectionsError, page.selectionsErrorInput, input && pinned ? { input, reason: pinned.reason } : null);
  page.selectionsErrorInput = input;
}

/**
 * Moves the too-few-selections `note` from the odds input it was on to
 * `pin.input`, or clears it with null. The input it leaves gets its own odds
 * readout or refusal back, so a refusal typed there stays named to assistive tech.
 */
export function pinSelectionsError(
  note: HTMLElement,
  from: HTMLInputElement | null,
  pin: { readonly input: HTMLInputElement; readonly reason: string } | null,
): void {
  if (from && from !== pin?.input) {
    showFieldError(from, note, null);
    const row = from.closest<HTMLElement>('[data-dutch-row]');
    if (row) refreshOddsFields(row);
  }
  if (pin) showFieldError(pin.input, note, pin.reason);
}
