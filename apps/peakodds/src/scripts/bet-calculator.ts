// The main bet calculator in the browser ([peakodds.bet-calculator]): it reads
// the bet from the form, settles and describes it through lib/bet-view.ts,
// draws the figures, the working and every field's note, and keeps the bet in
// the page address through lib/bet-state.ts. The form is the one copy of what
// was typed.
import type { EditionId } from '../data/editions.ts';
import {
  EMPTY_SELECTION,
  MAX_DEAD_HEAT_RUNNERS,
  SELECTION_OUTCOMES,
  isBetType,
  selectionLimits,
  takesLuckyBonus,
  type Bet,
  type BetField,
  type LuckyBonus,
  type Selection,
  type SelectionOutcome,
} from '../lib/bet-calc.ts';
import { encodeBet, type BetTypePreset } from '../lib/bet-state.ts';
import { betCalculatorUse, calculatorUseReporter, type CalculatorUse } from '../lib/calculator-events.ts';
import {
  ROW_TOKEN,
  betView,
  bonusExample,
  defaultBonus,
  linkableBet,
  placeTermsFromValue,
  placeTermsValue,
  restoreBet,
  selectionView,
  type BetView,
  type FieldNote,
  type SelectionView,
  type Working,
  type WorkingRow,
} from '../lib/bet-view.ts';
import { defaultOddsFormat } from '../lib/calculator-view.ts';
import { plural } from '../lib/format.ts';
import {
  applyOddsPlaceholder,
  currentOddsFormat,
  refreshOddsFields,
  revealCheckedChip,
  setOddsFormat,
  setText,
  showResults,
  syncUrl,
  wireOddsFields,
} from './calculator-shell.ts';

// ---- The page ----

interface Page {
  readonly root: HTMLElement;
  readonly document: Document;
  readonly edition: EditionId;
  readonly preset: BetTypePreset;
  readonly list: HTMLElement;
  readonly template: HTMLTemplateElement;
  /** Rows a smaller bet type set aside, put back when the type takes more selections again. */
  readonly stash: HTMLElement[];
  nextRow: number;
  /** Kept from the link: the form has no control for which part of the returns the all-winners bonus is on. */
  allWinnersOn: LuckyBonus['allWinnersOn'];
  /** The calculator page's slug, which the calculator_used event names; without one the page reports nothing. */
  readonly calculator: string | null;
  readonly reportUse: (use: CalculatorUse | null) => void;
}

/** Wires the bet calculator on `document`: restores the bet from the address, then recalculates on every change. */
export function wireBetCalculator(document: Document): void {
  const root = document.querySelector<HTMLElement>('[data-bet-calculator]');
  const list = root?.querySelector<HTMLElement>('[data-selection-list]');
  const template = root?.querySelector<HTMLTemplateElement>('template[data-selection-template]');
  const edition = root?.dataset.edition;
  const presetType = root?.dataset.preset ?? '';
  if (!root || !list || !template || (edition !== 'au' && edition !== 'global') || !isBetType(presetType)) return;
  const preset: BetTypePreset = { type: presetType, eachWay: root.dataset.presetEachWay !== undefined };

  const page: Page = {
    root,
    document,
    edition,
    preset,
    list,
    template,
    stash: [],
    nextRow: 1,
    allWinnersOn: 'returns',
    calculator: document.querySelector<HTMLElement>('[data-calculator]')?.dataset.calculator ?? null,
    reportUse: calculatorUseReporter(),
  };
  // The page draws the preset's first rows; rows added later are numbered after them.
  page.nextRow = rows(page).length + 1;
  wireOddsFields(root);
  const linked = new URLSearchParams(document.location.search);
  applyBet(page, restoreBet(linked, edition, preset));
  render(page, document.location.search !== '');
  revealBetType(root);

  root.addEventListener('input', () => render(page, true));
  root.addEventListener('change', (event) => {
    const target = event.target as HTMLElement;
    if (target.matches('[data-bet-type]')) changeType(page);
    if (target.matches('[data-bet-switch="bonus"]') && (target as HTMLInputElement).checked) fillBonusDefaults(page);
    render(page, true);
  });
  root.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-bet-add], [data-sel-remove], [data-sel-runners-step], [data-sel-terms-reset]',
    );
    if (!target) return;
    const row = target.closest<HTMLElement>('[data-selection]');
    if (target.matches('[data-bet-add]')) addRow(page, true);
    else if (row && target.matches('[data-sel-remove]')) removeRow(page, row);
    else if (row && target.matches('[data-sel-runners-step]')) stepRunners(row, Number(target.dataset.selRunnersStep));
    else if (row && target.matches('[data-sel-terms-reset]')) useBetTerms(row);
    render(page, true);
  });
  document.querySelector('[data-reset-bet]')?.addEventListener('click', () => {
    page.stash.length = 0;
    setOddsFormat(document, defaultOddsFormat(edition));
    applyBet(page, restoreBet(new URLSearchParams(), edition, preset));
    render(page, false);
    revealBetType(root);
    // An empty bet is the page itself, so its link is the bare page address.
    syncUrl(new URLSearchParams());
  });
  document.querySelector('[data-bet-working-toggle]')?.addEventListener('click', () => toggleWorking(document));
}

/** Brings the chosen bet type into view, which a phone's one-row rail can scroll past. */
function revealBetType(root: ParentNode): void {
  const rail = q(root, '[data-bet-type-rail]');
  if (rail) revealCheckedChip(rail);
}

// -- Reading the form --

function q<T extends Element = HTMLElement>(scope: ParentNode, selector: string): T | null {
  return scope.querySelector<T>(selector);
}

function inputOf(scope: ParentNode, selector: string): HTMLInputElement | null {
  return q<HTMLInputElement>(scope, selector);
}

function checkedValue(scope: ParentNode, hook: string): string | null {
  return inputOf(scope, `[${hook}]:checked`)?.value ?? null;
}

function setChecked(scope: ParentNode, hook: string, value: string | null): void {
  for (const radio of scope.querySelectorAll<HTMLInputElement>(`[${hook}]`)) radio.checked = radio.value === value;
}

function rows(page: Page): HTMLElement[] {
  return [...page.list.querySelectorAll<HTMLElement>(':scope > [data-selection]')];
}

/** A typed number, as the lib checks it: blank is `blank`, anything else that is not a number stays NaN. */
function typedNumber(text: string, blank: number): number {
  const trimmed = text.trim();
  return trimmed === '' ? blank : Number(trimmed);
}

function readBet(page: Page): Bet {
  const { root, edition } = page;
  const type = checkedValue(root, 'data-bet-type');
  const betType = type !== null && isBetType(type) ? type : page.preset.type;
  const sameGameMulti = betType === 'same-game-multi';
  const eachWay = !sameGameMulti && Boolean(inputOf(root, '[data-bet-switch="each-way"]')?.checked);
  const deductions = !sameGameMulti && Boolean(inputOf(root, '[data-bet-switch="deductions"]')?.checked);
  const bonusOn = takesLuckyBonus(betType) && Boolean(inputOf(root, '[data-bet-switch="bonus"]')?.checked);

  const selections = sameGameMulti
    ? [readSameGameMulti(root)]
    : rows(page).map((row) => readSelection(row, edition, eachWay, deductions));
  return {
    edition,
    type: betType,
    stake: inputOf(root, '[data-bet-field="stake"]')?.value ?? '',
    stakeIs: checkedValue(root, 'data-bet-stake-is') === 'total' ? 'total' : 'per-line',
    eachWay,
    placeTerms: placeTermsFromValue(checkedValue(root, 'data-bet-place-terms')),
    selections,
    bonus: bonusOn
      ? {
          oneWinnerOddsMultiplier: typedNumber(inputOf(root, '[data-bet-field="one-winner-bonus"]')?.value ?? '', NaN),
          allWinnersPercent: typedNumber(inputOf(root, '[data-bet-field="all-winners-bonus"]')?.value ?? '', NaN),
          allWinnersOn: page.allWinnersOn,
        }
      : null,
  };
}

function readSameGameMulti(root: ParentNode): Selection {
  const outcome = checkedValue(root, 'data-sgm-outcome');
  return {
    ...EMPTY_SELECTION,
    odds: inputOf(root, '[data-sgm-price] [data-odds-input]')?.value ?? '',
    outcome: outcome !== null && isOutcome(outcome) ? outcome : 'won',
  };
}

function isOutcome(value: string): value is SelectionOutcome {
  return (SELECTION_OUTCOMES as readonly string[]).includes(value);
}

function readSelection(row: HTMLElement, edition: EditionId, eachWay: boolean, deductions: boolean): Selection {
  const tote = Boolean(inputOf(row, '[data-sel-field="tote"]')?.checked);
  const value = (selector: string): string => inputOf(row, selector)?.value ?? '';
  const outcome = checkedValue(row, 'data-sel-outcome');
  const deduction = (field: string): number =>
    deductions && !tote ? typedNumber(value(`[data-sel-field="${field}"]`), 0) : 0;
  const rule4 = edition === 'global' ? deduction('rule-4') : 0;
  return {
    odds: tote ? value('[data-sel-field="win-dividend"]') : value('[data-sel-price="odds"] [data-odds-input]'),
    outcome: outcome !== null && isOutcome(outcome) ? outcome : 'won',
    deadHeatRunners: Number(row.dataset.runners ?? EMPTY_SELECTION.deadHeatRunners),
    deadHeatFor: eachWay && checkedValue(row, 'data-sel-tied-for') === 'place' ? 'place' : 'win',
    winDeduction: edition === 'global' ? rule4 : deduction('win-deduction'),
    placeDeduction: edition === 'global' ? rule4 : eachWay ? deduction('place-deduction') : 0,
    tote,
    placeTerms: placeTermsFromValue(checkedValue(row, 'data-sel-place-terms')),
    placeOdds: tote
      ? value('[data-sel-field="place-dividend"]')
      : value('[data-sel-price="place-odds"] [data-odds-input]'),
  };
}

// -- Writing a bet into the form --

function applyBet(page: Page, bet: Bet): void {
  const { root } = page;
  setChecked(root, 'data-bet-type', bet.type);
  setValue(root, '[data-bet-field="stake"]', bet.stake);
  setChecked(root, 'data-bet-stake-is', bet.stakeIs);
  setSwitch(root, 'each-way', bet.eachWay);
  setChecked(root, 'data-bet-place-terms', bet.placeTerms && placeTermsValue(bet.placeTerms));
  setSwitch(
    root,
    'deductions',
    bet.selections.some((selection) => selection.winDeduction > 0 || selection.placeDeduction > 0),
  );
  setSwitch(root, 'bonus', bet.bonus !== null);
  const bonus = bet.bonus ?? defaultBonus(bet.type);
  setValue(root, '[data-bet-field="one-winner-bonus"]', String(bonus.oneWinnerOddsMultiplier));
  setValue(root, '[data-bet-field="all-winners-bonus"]', String(bonus.allWinnersPercent));
  page.allWinnersOn = bonus.allWinnersOn;

  if (bet.type === 'same-game-multi') {
    const [selection = EMPTY_SELECTION] = bet.selections;
    setValue(root, '[data-sgm-price] [data-odds-input]', selection.odds);
    setChecked(root, 'data-sgm-outcome', selection.outcome);
    fitRows(page, selectionLimits(page.preset.type).min, false);
    for (const row of rows(page)) applySelection(row, EMPTY_SELECTION, page.edition);
  } else {
    setValue(root, '[data-sgm-price] [data-odds-input]', '');
    setChecked(root, 'data-sgm-outcome', 'won');
    fitRows(page, bet.selections.length, false);
    rows(page).forEach((row, index) => applySelection(row, bet.selections[index] ?? EMPTY_SELECTION, page.edition));
  }
  refreshOddsFields(root);
}

function setValue(scope: ParentNode, selector: string, value: string): void {
  const input = inputOf(scope, selector);
  if (input) input.value = value;
}

function setSwitch(root: ParentNode, name: string, on: boolean): void {
  const input = inputOf(root, `[data-bet-switch="${name}"]`);
  if (input) input.checked = on;
}

function applySelection(row: HTMLElement, selection: Selection, edition: EditionId): void {
  const shown = (deduction: number): string => (deduction > 0 ? String(deduction) : '');
  const tote = inputOf(row, '[data-sel-field="tote"]');
  if (tote) tote.checked = selection.tote;
  setValue(row, '[data-sel-price="odds"] [data-odds-input]', selection.tote ? '' : selection.odds);
  setValue(row, '[data-sel-field="win-dividend"]', selection.tote ? selection.odds : '');
  setValue(row, '[data-sel-price="place-odds"] [data-odds-input]', selection.tote ? '' : selection.placeOdds);
  setValue(row, '[data-sel-field="place-dividend"]', selection.tote ? selection.placeOdds : '');
  setChecked(row, 'data-sel-outcome', selection.outcome);
  row.dataset.runners = String(selection.deadHeatRunners);
  setChecked(row, 'data-sel-tied-for', selection.deadHeatFor);
  setValue(row, '[data-sel-field="win-deduction"]', shown(selection.winDeduction));
  setValue(row, '[data-sel-field="place-deduction"]', shown(selection.placeDeduction));
  const rule4 = edition === 'global' ? shown(selection.winDeduction || selection.placeDeduction) : '';
  setValue(row, '[data-sel-field="rule-4"]', rule4);
  setChecked(row, 'data-sel-place-terms', selection.placeTerms && placeTermsValue(selection.placeTerms));
  const terms = q<HTMLDetailsElement>(row, '[data-sel-terms]');
  if (terms) terms.open = selection.placeTerms !== null;
}

// -- Rows --

function newRow(page: Page): HTMLElement {
  const key = `s${page.nextRow}`;
  page.nextRow += 1;
  const holder = page.document.createElement('template');
  // The template is the page's own markup; only its ids and names are made unique.
  holder.innerHTML = page.template.innerHTML.replaceAll(ROW_TOKEN, key);
  const row = holder.content.firstElementChild as HTMLElement;
  return row;
}

/** Adds a row, a set-aside one first when `fromStash`, wired and in the page's odds format. */
function addRow(page: Page, fromStash: boolean): HTMLElement {
  const stashed = fromStash ? page.stash.pop() : undefined;
  const row = stashed ?? newRow(page);
  page.list.append(row);
  if (!stashed) {
    applySelection(row, EMPTY_SELECTION, page.edition);
    wireOddsFields(row);
    applyOddsPlaceholder(row, currentOddsFormat(page.document, defaultOddsFormat(page.edition)));
  }
  return row;
}

function removeRow(page: Page, row: HTMLElement): void {
  row.remove();
  // The list is one shorter, so Add selection is always there to land on.
  q(page.root, '[data-bet-add]')?.focus();
}

/**
 * Makes the list `count` rows long. With `keep`, extra rows are set aside and
 * added rows taken back from them; without, set-aside rows are dropped.
 */
function fitRows(page: Page, count: number, keep: boolean): void {
  if (!keep) page.stash.length = 0;
  let current = rows(page);
  while (current.length > count) {
    const last = current[current.length - 1];
    last.remove();
    if (keep) page.stash.push(last);
    current = rows(page);
  }
  while (rows(page).length < count) addRow(page, keep);
}

function changeType(page: Page): void {
  const type = checkedValue(page.root, 'data-bet-type');
  if (type === null || !isBetType(type)) return;
  const { min, max } = selectionLimits(type);
  if (type !== 'same-game-multi') {
    const count = rows(page).length;
    fitRows(page, Math.min(max, Math.max(min, count)), true);
  }
  if (takesLuckyBonus(type)) {
    setValue(page.root, '[data-bet-field="all-winners-bonus"]', String(defaultBonus(type).allWinnersPercent));
  }
}

function fillBonusDefaults(page: Page): void {
  const type = checkedValue(page.root, 'data-bet-type');
  if (type === null || !isBetType(type)) return;
  const defaults = defaultBonus(type);
  const multiplier = inputOf(page.root, '[data-bet-field="one-winner-bonus"]');
  const percent = inputOf(page.root, '[data-bet-field="all-winners-bonus"]');
  if (multiplier && multiplier.value.trim() === '') multiplier.value = String(defaults.oneWinnerOddsMultiplier);
  if (percent && percent.value.trim() === '') percent.value = String(defaults.allWinnersPercent);
}

function stepRunners(row: HTMLElement, by: number): void {
  const runners = Number(row.dataset.runners ?? EMPTY_SELECTION.deadHeatRunners) + by;
  row.dataset.runners = String(Math.min(MAX_DEAD_HEAT_RUNNERS, Math.max(2, runners)));
}

function useBetTerms(row: HTMLElement): void {
  setChecked(row, 'data-sel-place-terms', null);
  const terms = q<HTMLDetailsElement>(row, '[data-sel-terms]');
  if (terms) terms.open = false;
  q(row, '[data-sel-terms] summary')?.focus();
}

function toggleWorking(document: Document): void {
  const toggle = q<HTMLButtonElement>(document, '[data-bet-working-toggle]');
  const panel = q(document, '[data-bet-working]');
  if (!toggle || !panel) return;
  const open = toggle.getAttribute('aria-expanded') !== 'true';
  toggle.setAttribute('aria-expanded', String(open));
  panel.toggleAttribute('data-open', open);
}

// -- Drawing --

function render(page: Page, sync: boolean): void {
  const { root, document, edition } = page;
  // A result the form no longer offers falls back to one it does.
  const type = checkedValue(root, 'data-bet-type');
  const sameGameMulti = type === 'same-game-multi';
  const eachWayOn = !sameGameMulti && Boolean(inputOf(root, '[data-bet-switch="each-way"]')?.checked);
  if (!eachWayOn) {
    for (const row of rows(page)) {
      if (checkedValue(row, 'data-sel-outcome') === 'placed') setChecked(row, 'data-sel-outcome', 'lost');
    }
  }

  const bet = readBet(page);
  const view = betView(bet);
  const deductions = Boolean(inputOf(root, '[data-bet-switch="deductions"]')?.checked);

  show(root, '[data-bet-step="selections"]', !sameGameMulti);
  show(root, '[data-bet-step="sgm"]', sameGameMulti);
  show(root, '[data-bet-step="options"]', !sameGameMulti);
  show(root, '[data-bet-option="bonus"]', takesLuckyBonus(bet.type));
  show(root, '[data-bet-place-terms-panel]', bet.eachWay);
  show(root, '[data-bet-place-prompt]', view.placePrompt);
  show(root, '[data-bet-bonus-panel]', bet.bonus !== null);
  setText(root, '[data-bet-rail-note]', view.railNote);
  setText(root, '[data-bet-count]', view.count);
  setText(root, '[data-bet-stake-help]', view.stakeHelp);
  q(root, '[data-bet-stake-help]')?.toggleAttribute('data-waiting', view.stakeWaiting);
  setText(root, '[data-bet-bonus-help]', bonusExample(bet, currentOddsFormat(document, defaultOddsFormat(edition))));

  const add = q<HTMLButtonElement>(root, '[data-bet-add]');
  if (add) add.disabled = view.addBlocked !== null;
  setText(root, '[data-bet-add-reason]', view.addBlocked ?? '');
  show(root, '[data-bet-add-reason]', view.addBlocked !== null);

  rows(page).forEach((row, index) => {
    const selection = bet.selections[index] ?? EMPTY_SELECTION;
    drawSelection(row, index + 1, selectionView(bet, selection, deductions), view.canRemove);
  });

  drawNotes(page, bet, view.notes);
  drawResults(document, view);
  const worked = view.message === null && page.calculator !== null;
  page.reportUse(worked ? betCalculatorUse(page.calculator, bet) : null);
  if (sync) syncUrl(encodeBet(linkableBet(bet)));
}

function show(scope: ParentNode, selector: string, shown: boolean): void {
  for (const element of scope.querySelectorAll<HTMLElement>(selector)) element.hidden = !shown;
}

function drawSelection(row: HTMLElement, number: number, view: SelectionView, canRemove: boolean): void {
  setText(row, '[data-sel-number]', String(number));
  setText(row, '[data-sel-name-number]', String(number));
  q(row, '[data-sel-remove]')?.setAttribute('aria-label', `Remove selection ${number}`);
  show(row, '[data-sel-remove]', canRemove);
  q(row, '[data-sel-field="tote"]')?.setAttribute('aria-label', `Selection ${number} is a tote bet`);
  q(row, '[data-sel-terms-rail]')?.setAttribute('aria-label', `Selection ${number} place terms`);

  show(row, '[data-sel-price="odds"]', !view.winDividend);
  show(row, '[data-sel-price="win-dividend"]', view.winDividend);
  show(row, '[data-sel-price="place-dividend"]', view.placeDividend);
  show(row, '[data-sel-price="place-odds"]', view.placePrice);
  show(row, '[data-outcome-chip="placed"]', view.placedChip);
  q(row, '[data-outcome-chips]')?.setAttribute('data-count', view.placedChip ? '5' : '4');

  const runners = Number(row.dataset.runners ?? EMPTY_SELECTION.deadHeatRunners);
  show(row, '[data-sel-dead-heat]', view.deadHeat);
  setText(row, '[data-sel-runners]', String(runners));
  const fewer = q<HTMLButtonElement>(row, '[data-sel-runners-step="-1"]');
  const more = q<HTMLButtonElement>(row, '[data-sel-runners-step="1"]');
  if (fewer) fewer.disabled = runners <= 2;
  if (more) more.disabled = runners >= MAX_DEAD_HEAT_RUNNERS;
  show(row, '[data-sel-tied]', view.tiedFor);
  show(row, '[data-sel-deduction="win"]', view.winDeduction);
  show(row, '[data-sel-deduction="place"]', view.placeDeduction);
  show(row, '[data-sel-deduction="rule-4"]', view.rule4);
  show(row, '[data-sel-extra]', view.deadHeat || view.winDeduction || view.placeDeduction || view.rule4);

  show(row, '[data-sel-terms]', view.terms);
  setText(row, '[data-sel-terms-value]', view.termsValue);
  setText(row, '[data-sel-terms-source]', view.termsSource);
  q(row, '[data-sel-terms]')?.toggleAttribute('data-own', view.termsSource === 'own terms');
  show(row, '[data-sel-terms-reset]', view.useBetTerms !== null);
  setText(row, '[data-sel-terms-reset]', view.useBetTerms ?? '');
}

/** Where each field's note goes: the input's hook inside the row (or the page) that owns it. */
const NOTE_INPUTS: Readonly<Partial<Record<BetField, string>>> = {
  stake: '[data-bet-field="stake"]',
  'one-winner-bonus': '[data-bet-field="one-winner-bonus"]',
  'all-winners-bonus': '[data-bet-field="all-winners-bonus"]',
  odds: '[data-sel-field="win-dividend"]',
  'place-odds': '[data-sel-field="place-dividend"]',
  'win-deduction': '[data-sel-field="win-deduction"]',
  'place-deduction': '[data-sel-field="place-deduction"]',
};

function drawNotes(page: Page, bet: Bet, notes: readonly FieldNote[]): void {
  const noted = new Map<HTMLInputElement, string>();
  for (const note of notes) {
    const scope = note.selection === null ? page.root : rows(page)[note.selection];
    const deduction = note.field === 'win-deduction' || note.field === 'place-deduction';
    const selector = bet.edition === 'global' && deduction ? '[data-sel-field="rule-4"]' : NOTE_INPUTS[note.field];
    const input = scope && selector ? inputOf(scope, selector) : null;
    if (input && !noted.has(input)) noted.set(input, note.reason);
  }
  for (const field of page.root.querySelectorAll<HTMLElement>('[data-number-field]')) {
    const input = inputOf(field, 'input');
    const error = q(field, '[data-field-error]');
    if (!input || !error) continue;
    const reason = noted.get(input);
    error.hidden = reason === undefined;
    setText(error, '[data-field-error-text]', reason ?? '');
    input.setAttribute('aria-invalid', String(reason !== undefined));
    const describedBy = [input.dataset.describedBy, reason === undefined ? '' : error.id].filter(Boolean).join(' ');
    if (describedBy === '') input.removeAttribute('aria-describedby');
    else input.setAttribute('aria-describedby', describedBy);
  }
}

function drawResults(document: Document, view: BetView): void {
  showResults(document, view.figures);
  setText(document, '[data-bet-breakdown]', view.breakdown ?? '');
  show(document, '[data-bet-breakdown]', view.breakdown !== null);
  setText(document, '[data-bet-message]', view.message ?? '');
  show(document, '[data-bet-message]', view.message !== null);

  const toggle = q<HTMLButtonElement>(document, '[data-bet-working-toggle]');
  if (toggle) toggle.disabled = view.working === null;
  setText(
    document,
    '[data-bet-working-label]',
    view.working ? `How this was worked out · ${plural(view.working.lines, 'line')}` : 'How this was worked out',
  );
  drawWorking(document, view.working);
}

/** Fills the working table BetResults draws, or shows its empty note when there is nothing to work out. */
function drawWorking(document: Document, working: Working | null): void {
  show(document, '[data-bet-working-empty]', working === null);
  show(document, '[data-bet-working-table]', working !== null);
  const rows = (working?.rows ?? []).map((row) => workingRow(document, row));
  q(document, '[data-bet-working-rows]')?.replaceChildren(...rows);
  setText(document, '[data-bet-working-total="stake"]', working?.totalStake ?? '');
  setText(document, '[data-bet-working-total="return"]', working?.totalReturn ?? '');
}

function workingRow(document: Document, row: WorkingRow): HTMLTableRowElement {
  const tr = document.createElement('tr');
  tr.className = row.kind;
  const label = cell(document, row.label);
  for (const step of row.why) {
    if (step === '') continue;
    const why = document.createElement('span');
    why.className = 'why';
    why.textContent = step;
    label.append(why);
  }
  tr.append(label, cell(document, row.stake), cell(document, row.returned, row.nothing ? 'nothing' : undefined));
  return tr;
}

function cell(document: Document, text: string, className?: string): HTMLTableCellElement {
  const element = document.createElement('td');
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

