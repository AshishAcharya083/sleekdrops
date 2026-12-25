// The exotics flexi calculator in the browser: runner picks per position, box
// or leg, then combinations, flexi and an estimated return from
// lib/flexi-calc.ts, with the bet kept in the page address. The page passes in
// the calculator shell's showResults and syncUrl, so this module stays free of
// the shell and its view can be tested on its own.
import { EMPTY_EXOTICS, decodeExotics, encodeExotics, type ExoticsLeg, type ExoticsState } from '../lib/bet-state.ts';
import { calculatorUseReporter, flexiCalculatorUse } from '../lib/calculator-events.ts';
import { NO_FIGURE, type ResultValue } from '../lib/calculator-view.ts';
import {
  EXOTIC_ENTRIES,
  MAX_RUNNERS,
  MIN_LEG_RUNNERS,
  QUADDIE_LEGS,
  calculateFlexi,
  isExoticType,
  outlayText,
  placesIn,
  type CombinationCount,
  type ExoticEntry,
  type FlexiResult,
  type FlexiSelection,
} from '../lib/flexi-calc.ts';
import { formatCount, formatMoney, formatPercent, plural } from '../lib/format.ts';

/** The ResultsBar figures, in the order the page shows them. */
export const EXOTICS_FIGURES = [
  { key: 'combinations', label: 'Combinations' },
  { key: 'estimated-return', label: 'Estimated return', lead: true },
  { key: 'flexi', label: 'Flexi' },
] as const;
export type ExoticsFigure = (typeof EXOTICS_FIGURES)[number]['key'];

const POSITION_LABELS = ['1st', '2nd', '3rd', '4th'] as const;

/** Every runner card the page draws, by its data-exotics-card hook, with the name it is headed by. */
export const EXOTICS_CARDS = [
  ...POSITION_LABELS.map((label, index) => ({ id: `p${index + 1}`, label })),
  { id: 'box', label: 'Box' },
  ...Array.from({ length: QUADDIE_LEGS }, (_, index) => ({ id: `l${index + 1}`, label: `Leg ${index + 1}` })),
] as const;

const RAIL_NOTES = {
  trifecta: '3 positions in order',
  'first-four': '4 positions in order',
  quaddie: '4 legs, one winner in each',
} as const;

const EDITION = 'au';

const ASK_FOR_DIVIDEND: ResultValue = { text: 'Enter the dividend', tone: 'ask' };

export interface CardView {
  /** The card's data-exotics-card hook: 'p1' to 'p4', 'box' or 'l1' to 'l4'. */
  readonly id: string;
  readonly label: string;
  /** '2 picked', or '5 picked · any order' for a box. */
  readonly picked: string;
  /** Why no combination can be made from this card, or null. */
  readonly error: string | null;
}

export interface WorkingRow {
  readonly step: string;
  readonly why: readonly string[];
  readonly result: string;
}

export interface ExoticsView {
  readonly railNote: string;
  /** The cards shown for the bet type and entry, in order. */
  readonly cards: readonly CardView[];
  /** The count under the cards, such as '18 combinations · no runner counted twice'. */
  readonly countLine: string | null;
  /** The flexi sum under the outlay; waiting when it asks for something instead. Null while the outlay is refused. */
  readonly flexiLine: { readonly text: string; readonly waiting: boolean } | null;
  readonly outlayRefusal: string | null;
  /** The offer of the lowest valid stake while the flexi is under the TAB minimum. */
  readonly belowMinimum: { readonly sentence: string; readonly useLabel: string; readonly outlay: string } | null;
  readonly dividendRefusal: string | null;
  /** Every figure always shows: a dash until it can be worked out, and the return asks for the dividend once there is a flexi. */
  readonly figures: Readonly<Record<ExoticsFigure, ResultValue>>;
  readonly breakdown: string | null;
  /** What to do next while there is no flexi. */
  readonly message: string | null;
  /** How the figures were worked out, or null with nothing to work out yet. */
  readonly working: {
    readonly note: string;
    readonly rows: readonly WorkingRow[];
    readonly total: WorkingRow | null;
  } | null;
}

/** What the calculator shows for `state`. */
export function exoticsView(state: ExoticsState): ExoticsView {
  const result = calculateFlexi({ selection: selectionOf(state), outlay: state.outlay, dividend: state.dividend });
  const { count, flexi } = result;
  const money = (amount: number): string => formatMoney(amount, EDITION);
  const combinations = count.status === 'counted' ? count.combinations : 0;
  const flexiText = flexi ? formatPercent(flexi.percent, { fixedDecimals: flexi.belowMinimum }) : null;
  const outlay = result.outlay.ok ? money(result.outlay.amount) : null;
  const sum = flexiText && outlay ? `${outlay} ÷ ${combinationsText(combinations)} = ${flexiText} flexi` : null;
  const returned = result.estimatedReturn === null ? null : money(result.estimatedReturn);
  const outlayRefusal = !result.outlay.ok && result.outlay.refusal.code === 'invalid' ? result.outlay.refusal.reason : null;
  const lowest = flexi?.belowMinimum ? money(flexi.lowestValidStake) : null;

  return {
    railNote: RAIL_NOTES[state.type],
    cards: cardsFor(state, count),
    countLine: countLine(state, count),
    flexiLine: outlayRefusal ? null : flexiLine(sum, combinations, result.outlay.ok),
    outlayRefusal,
    belowMinimum:
      flexi && lowest
        ? {
            sentence: `Below the 1% TAB minimum. Lowest valid stake for this bet: ${lowest}.`,
            useLabel: `Use ${lowest}`,
            outlay: outlayText(flexi.lowestValidStake),
          }
        : null,
    dividendRefusal: !result.dividend.ok && result.dividend.refusal.code === 'invalid' ? result.dividend.refusal.reason : null,
    figures: {
      combinations: count.status === 'counted' || count.status === 'blocked' ? formatCount(combinations) : NO_FIGURE,
      'estimated-return': returned ?? (flexi ? ASK_FOR_DIVIDEND : NO_FIGURE),
      flexi: flexiText ?? NO_FIGURE,
    },
    breakdown: sum,
    message: flexi ? null : nextStep(state, count, outlayRefusal !== null),
    working: count.status === 'counted' ? working(state, count, result, { flexiText, outlay, returned }) : null,
  };
}

/** The runners the bet type and entry use, as lib/flexi-calc.ts counts them. */
export function selectionOf(state: ExoticsState): FlexiSelection {
  if (state.type === 'quaddie') return { kind: 'legs', legs: state.legs.map((leg) => leg.picks) };
  const places = placesIn(state.type);
  if (state.entry === 'boxed') return { kind: 'boxed', places, box: state.box };
  return { kind: 'standout', positions: state.positions.slice(0, places) };
}

/** The cards the bet type and entry use, by index into EXOTICS_CARDS. */
function cardIndexes(state: ExoticsState): number[] {
  if (state.type === 'quaddie') return [5, 6, 7, 8];
  if (state.entry === 'boxed') return [4];
  return Array.from({ length: placesIn(state.type) }, (_, index) => index);
}

function picksOf(state: ExoticsState, cardIndex: number): readonly number[] {
  if (cardIndex < 4) return state.positions[cardIndex];
  if (cardIndex === 4) return state.box;
  return state.legs[cardIndex - 5].picks;
}

function cardsFor(state: ExoticsState, count: CombinationCount): CardView[] {
  return cardIndexes(state).map((cardIndex, position) => {
    const { id, label } = EXOTICS_CARDS[cardIndex];
    const picked = `${picksOf(state, cardIndex).length} picked${id === 'box' ? ' · any order' : ''}`;
    return { id, label, picked, error: count.status === 'blocked' && count.position === position ? blockedReason(count) : null };
  });
}

function blockedReason(count: Extract<CombinationCount, { status: 'blocked' }>): string {
  const here = POSITION_LABELS[count.position];
  if (count.sharedOnlyPick) {
    const { runner, position } = count.sharedOnlyPick;
    return `Runner ${runner} is already your only pick for ${POSITION_LABELS[position]}. Pick another runner for ${here}.`;
  }
  return `Your picks above already need every runner picked for ${here}. Pick another runner for ${here}.`;
}

function countLine(state: ExoticsState, count: CombinationCount): string | null {
  if (count.status === 'too-few-boxed') return `${plural(count.picked, 'runner')} boxed · pick at least ${count.needed}`;
  if (count.status !== 'counted') return null;
  const total = combinationsText(count.combinations);
  if (state.type === 'quaddie') return `${productText(count.factors)} = ${total}`;
  if (state.entry === 'boxed') return `${plural(state.box.length, 'runner')} boxed: ${productText(count.factors)} = ${total}`;
  return `${total} · no runner counted twice`;
}

function flexiLine(sum: string | null, combinations: number, outlayReads: boolean): ExoticsView['flexiLine'] {
  if (sum) return { text: sum, waiting: false };
  const counted = combinationsText(combinations);
  return { text: outlayReads ? `${counted} · pick runners` : `${counted} · enter an outlay`, waiting: true };
}

function nextStep(state: ExoticsState, count: CombinationCount, outlayRefused: boolean): string {
  switch (count.status) {
    case 'unpicked': {
      const cards = cardIndexes(state);
      const names = count.positions.map((position) => EXOTICS_CARDS[cards[position]].label);
      return state.entry === 'boxed' && state.type !== 'quaddie'
        ? 'Pick runners for the box to count combinations'
        : `Pick runners for ${listText(names)} to count combinations`;
    }
    case 'too-few-boxed':
      return `Box at least ${count.needed} runners to count combinations`;
    case 'blocked':
      return `Fix ${POSITION_LABELS[count.position]}${outlayRefused ? ' and the outlay' : ''} to see your flexi`;
    case 'counted':
      return outlayRefused ? 'Fix the outlay to see your flexi' : 'Enter an outlay to see your flexi';
  }
}

function working(
  state: ExoticsState,
  count: Extract<CombinationCount, { status: 'counted' }>,
  result: FlexiResult,
  shown: { readonly flexiText: string | null; readonly outlay: string | null; readonly returned: string | null },
): NonNullable<ExoticsView['working']> {
  const rows: WorkingRow[] = [{ step: 'Combinations', why: combinationsWorking(state, count), result: formatCount(count.combinations) }];
  if (shown.flexiText && shown.outlay) {
    rows.push({ step: 'Flexi', why: [`${shown.outlay} ÷ ${combinationsText(count.combinations)} × 100`], result: shown.flexiText });
  }
  const dividend = result.dividend.ok ? formatMoney(result.dividend.amount, EDITION) : null;
  const total =
    shown.returned && shown.flexiText && dividend
      ? { step: 'Estimated return', why: [`${dividend} dividend × ${shown.flexiText} ÷ 100`], result: shown.returned }
      : null;
  return { note: total ? 'An estimate from the dividend you entered' : 'No dividend yet, so no return', rows, total };
}

function combinationsWorking(state: ExoticsState, count: Extract<CombinationCount, { status: 'counted' }>): string[] {
  if (state.type === 'quaddie') {
    return [picksText(state.legs.map((leg, index) => ({ label: `Leg ${index + 1}`, picks: leg.picks }))), productText(count.factors)];
  }
  if (state.entry === 'boxed') return [`${plural(state.box.length, 'runner')} boxed, any order`, productText(count.factors)];
  const places = placesIn(state.type);
  const lines = [
    picksText(state.positions.slice(0, places).map((picks, index) => ({ label: POSITION_LABELS[index], picks }))),
    count.byFirstRunner
      .map(({ runner, combinations, factors }) =>
        factors ? `${runner} first: ${productText(factors)} = ${combinations}` : `${runner} first: ${combinations}`,
      )
      .join(' · '),
  ];
  if (count.byFirstRunner.length > 1) {
    lines.push(`${count.byFirstRunner.map(({ combinations }) => combinations).join(' + ')} = ${formatCount(count.combinations)}`);
  }
  return lines;
}

function picksText(groups: readonly { readonly label: string; readonly picks: readonly number[] }[]): string {
  return groups.map(({ label, picks }) => `${label}: ${picks.join(', ')}`).join(' · ');
}

function productText(factors: readonly number[] | null): string {
  return (factors ?? []).join(' × ');
}

function combinationsText(combinations: number): string {
  return plural(combinations, 'combination');
}

/** 'Leg 2', 'Leg 2 and Leg 3', '1st, 2nd and 3rd'. */
function listText(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// ---- State changes, one per control ----

/** The bet type changed; a first four's race grows to the 4 runners it needs. */
export function withType(state: ExoticsState, type: string): ExoticsState {
  if (!isExoticType(type)) return state;
  return { ...state, type, runners: type === 'quaddie' ? state.runners : Math.max(state.runners, placesIn(type)) };
}

export function withEntry(state: ExoticsState, entry: string): ExoticsState {
  const known = EXOTIC_ENTRIES.find((candidate): candidate is ExoticEntry => candidate === entry);
  return known ? { ...state, entry: known } : state;
}

/** The race's runners moved by `step`, kept to what the bet type allows; picks the race no longer has are dropped. */
export function withRunners(state: ExoticsState, step: number): ExoticsState {
  if (state.type === 'quaddie') return state;
  const runners = clamp(state.runners + step, placesIn(state.type), MAX_RUNNERS);
  const within = (picks: readonly number[]): number[] => picks.filter((runner) => runner <= runners);
  return { ...state, runners, positions: state.positions.map(within), box: within(state.box) };
}

export function withLegRunners(state: ExoticsState, leg: number, step: number): ExoticsState {
  return withLeg(state, leg, (current) => {
    const runners = clamp(current.runners + step, MIN_LEG_RUNNERS, MAX_RUNNERS);
    return { runners, picks: current.picks.filter((runner) => runner <= runners) };
  });
}

/** The card's picks set to `picks`, ascending and within its race. */
export function withPicks(state: ExoticsState, cardId: string, picks: readonly number[]): ExoticsState {
  const cardIndex = EXOTICS_CARDS.findIndex((card) => card.id === cardId);
  if (cardIndex === -1) return state;
  const runners = cardIndex > 4 ? state.legs[cardIndex - 5].runners : state.runners;
  const tidy = [...new Set(picks)].filter((runner) => Number.isInteger(runner) && runner >= 1 && runner <= runners).sort((a, b) => a - b);
  if (cardIndex < 4) return { ...state, positions: state.positions.map((current, index) => (index === cardIndex ? tidy : current)) };
  if (cardIndex === 4) return { ...state, box: tidy };
  return withLeg(state, cardIndex - 5, (current) => ({ ...current, picks: tidy }));
}

/** Every runner in the card's race. */
export function everyRunner(state: ExoticsState, cardId: string): number[] {
  const leg = /^l(\d)$/.exec(cardId);
  const runners = leg ? (state.legs[Number(leg[1]) - 1]?.runners ?? 0) : state.runners;
  return Array.from({ length: runners }, (_, index) => index + 1);
}

function withLeg(state: ExoticsState, leg: number, change: (current: ExoticsLeg) => ExoticsLeg): ExoticsState {
  if (!state.legs[leg]) return state;
  return { ...state, legs: state.legs.map((current, index) => (index === leg ? change(current) : current)) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ---- The page ----

/** What the calculator shell gives the page script. */
export interface ShellOutput {
  showResults(root: ParentNode, values: Readonly<Record<string, ResultValue>>): void;
  syncUrl(params: URLSearchParams): void;
}

/** Wires the calculator marked [data-exotics-calculator]: restores the address's bet, then follows every change. */
export function wireExoticsCalculator(document: Document, shell: ShellOutput): void {
  const calculator = document.querySelector<HTMLElement>('[data-exotics-calculator]');
  if (!calculator) return;
  const slug = document.querySelector<HTMLElement>('[data-calculator]')?.dataset.calculator;
  let state = decodeExotics(new URLSearchParams(location.search));
  const reportUse = calculatorUseReporter();

  const render = (): void => {
    const view = exoticsView(state);
    showState(calculator, state);
    showView(document, calculator, view);
    shell.showResults(document, view.figures);
    reportUse(slug && view.figures.flexi !== NO_FIGURE ? flexiCalculatorUse(slug, state.type, selectionOf(state)) : null);
    shell.syncUrl(encodeExotics(state));
  };
  const update = (next: ExoticsState): void => {
    state = next;
    render();
  };

  calculator.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.matches('[data-exotics-type]')) update(withType(state, target.value));
    else if (target.matches('[data-exotics-entry]')) update(withEntry(state, target.value));
    else if (target.matches('[data-exotics-runner]')) {
      const card = target.closest<HTMLElement>('[data-exotics-card]');
      if (card?.dataset.exoticsCard) update(withPicks(state, card.dataset.exoticsCard, checkedRunners(card)));
    }
  });
  calculator.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.matches('[data-exotics-outlay]')) update({ ...state, outlay: target.value });
    else if (target.matches('[data-exotics-dividend]')) update({ ...state, dividend: target.value });
  });
  calculator.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!button) return;
    const card = button.closest<HTMLElement>('[data-exotics-card]')?.dataset.exoticsCard;
    const step = Number(button.dataset.exoticsStep);
    if (button.matches('[data-exotics-step]') && card) update(withLegRunners(state, Number(card.slice(1)) - 1, step));
    else if (button.matches('[data-exotics-step]')) update(withRunners(state, step));
    else if (button.matches('[data-exotics-all]') && card) update(withPicks(state, card, everyRunner(state, card)));
    else if (button.matches('[data-exotics-clear]') && card) update(withPicks(state, card, []));
    else if (button.matches('[data-exotics-use-stake]')) useLowestStake(calculator, button, update, state);
  });
  document.querySelector('[data-exotics-reset]')?.addEventListener('click', () => {
    update(EMPTY_EXOTICS);
    writeTypedFields(calculator, EMPTY_EXOTICS);
  });

  writeTypedFields(calculator, state);
  render();
}

function useLowestStake(
  calculator: HTMLElement,
  button: HTMLButtonElement,
  update: (next: ExoticsState) => void,
  state: ExoticsState,
): void {
  const outlay = button.dataset.exoticsUseStake;
  if (!outlay) return;
  const next = { ...state, outlay };
  writeTypedFields(calculator, next);
  update(next);
  // The button goes with the warning, so focus moves to the field it changed.
  calculator.querySelector<HTMLInputElement>('[data-exotics-outlay]')?.focus();
}

function checkedRunners(card: HTMLElement): number[] {
  return [...card.querySelectorAll<HTMLInputElement>('[data-exotics-runner]:checked')].map((input) => Number(input.value));
}

/** The typed fields, written only when the bet changes them from outside the field. */
function writeTypedFields(calculator: HTMLElement, state: ExoticsState): void {
  const outlay = calculator.querySelector<HTMLInputElement>('[data-exotics-outlay]');
  const dividend = calculator.querySelector<HTMLInputElement>('[data-exotics-dividend]');
  if (outlay) outlay.value = state.outlay;
  if (dividend) dividend.value = state.dividend;
}

/** The controls set to the bet: chosen type and entry, cards and runners in play, and each tile's pick. */
function showState(calculator: HTMLElement, state: ExoticsState): void {
  for (const input of calculator.querySelectorAll<HTMLInputElement>('[data-exotics-type]')) input.checked = input.value === state.type;
  for (const input of calculator.querySelectorAll<HTMLInputElement>('[data-exotics-entry]')) input.checked = input.value === state.entry;
  for (const part of calculator.querySelectorAll<HTMLElement>('[data-exotics-placed-only]')) part.hidden = state.type === 'quaddie';
  for (const part of calculator.querySelectorAll<HTMLElement>('[data-exotics-quaddie-only]')) part.hidden = state.type !== 'quaddie';
  const raceStepper = calculator.querySelector<HTMLElement>('[data-exotics-stepper="race"]');
  if (raceStepper) showStepper(raceStepper, state.runners, state.type === 'quaddie' ? MIN_LEG_RUNNERS : placesIn(state.type));

  const shown = new Set(cardIndexes(state));
  EXOTICS_CARDS.forEach(({ id }, cardIndex) => {
    const card = calculator.querySelector<HTMLElement>(`[data-exotics-card="${id}"]`);
    if (!card) return;
    card.hidden = !shown.has(cardIndex);
    const runners = cardIndex > 4 ? state.legs[cardIndex - 5].runners : state.runners;
    const picks = new Set(picksOf(state, cardIndex));
    for (const input of card.querySelectorAll<HTMLInputElement>('[data-exotics-runner]')) {
      const runner = Number(input.value);
      input.checked = picks.has(runner);
      const tile = input.closest<HTMLElement>('[data-exotics-tile]');
      if (tile) tile.hidden = runner > runners;
    }
    const legStepper = card.querySelector<HTMLElement>('[data-exotics-stepper="leg"]');
    if (legStepper) showStepper(legStepper, runners, MIN_LEG_RUNNERS);
  });
}

function showStepper(stepper: HTMLElement, runners: number, min: number): void {
  const output = stepper.querySelector('output');
  if (output && output.textContent !== String(runners)) output.textContent = String(runners);
  for (const button of stepper.querySelectorAll<HTMLButtonElement>('[data-exotics-step]')) {
    button.disabled = Number(button.dataset.exoticsStep) < 0 ? runners <= min : runners >= MAX_RUNNERS;
  }
}

function showView(document: Document, calculator: HTMLElement, view: ExoticsView): void {
  setText(calculator, '[data-exotics-rail-note]', view.railNote);
  for (const card of view.cards) {
    const element = calculator.querySelector<HTMLElement>(`[data-exotics-card="${card.id}"]`);
    if (!element) continue;
    setText(element, '[data-exotics-picked]', card.picked);
    showError(element, '[data-exotics-card-error]', card.error);
    element.toggleAttribute('data-invalid', card.error !== null);
  }
  setText(calculator, '[data-exotics-count]', view.countLine);

  const flexiLine = calculator.querySelector<HTMLElement>('[data-exotics-flexi-line]');
  setText(calculator, '[data-exotics-flexi-line]', view.flexiLine?.text ?? null);
  flexiLine?.toggleAttribute('data-waiting', view.flexiLine?.waiting ?? false);
  showBelowMinimum(calculator, view.belowMinimum);
  describeOutlay(calculator, view);
  showDividendRefusal(calculator, view.dividendRefusal);

  setText(document, '[data-exotics-breakdown]', view.breakdown);
  setText(document, '[data-exotics-message]', view.message);
  showWorking(document, view.working);
}

function showBelowMinimum(calculator: HTMLElement, offer: ExoticsView['belowMinimum']): void {
  const warning = calculator.querySelector<HTMLElement>('[data-exotics-minimum]');
  if (!warning) return;
  warning.hidden = offer === null;
  setText(warning, '[data-field-error-text]', offer?.sentence ?? '');
  const use = warning.querySelector<HTMLButtonElement>('[data-exotics-use-stake]');
  if (use) {
    use.textContent = offer?.useLabel ?? '';
    use.dataset.exoticsUseStake = offer?.outlay ?? '';
  }
}

/** The outlay names the lines that explain it: the flexi sum, a refusal or the minimum warning. */
function describeOutlay(calculator: HTMLElement, view: ExoticsView): void {
  const input = calculator.querySelector<HTMLInputElement>('[data-exotics-outlay]');
  if (!input) return;
  const refusal = showFieldError(input, view.outlayRefusal);
  const describedBy = [
    view.flexiLine ? calculator.querySelector('[data-exotics-flexi-line]')?.id : undefined,
    view.outlayRefusal ? refusal?.id : undefined,
    view.belowMinimum ? calculator.querySelector('[data-exotics-minimum]')?.id : undefined,
  ].filter((id): id is string => Boolean(id));
  input.setAttribute('aria-describedby', describedBy.join(' '));
  setInvalid(input, view.outlayRefusal !== null || view.belowMinimum !== null);
}

function showDividendRefusal(calculator: HTMLElement, reason: string | null): void {
  const input = calculator.querySelector<HTMLInputElement>('[data-exotics-dividend]');
  if (!input) return;
  const refusal = showFieldError(input, reason);
  if (reason !== null && refusal) input.setAttribute('aria-describedby', refusal.id);
  else input.removeAttribute('aria-describedby');
  setInvalid(input, reason !== null);
}

/** The refusal under a NumberField's input, filled with `reason`; null hides it. */
function showFieldError(input: HTMLInputElement, reason: string | null): HTMLElement | null {
  const error = input.closest('[data-number-field]')?.querySelector<HTMLElement>('[data-field-error]') ?? null;
  if (error) fillError(error, reason);
  return error;
}

/** InputBox draws the field dashed and flare-soft while its input is aria-invalid. */
function setInvalid(input: HTMLInputElement, invalid: boolean): void {
  if (invalid) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

function showWorking(document: Document, working: ExoticsView['working']): void {
  const panel = document.querySelector<HTMLElement>('[data-exotics-working]');
  if (!panel) return;
  const toggle = panel.querySelector<HTMLButtonElement>('[data-exotics-working-toggle]');
  const lineCount = working ? working.rows.length + (working.total ? 1 : 0) : 0;
  if (toggle) {
    toggle.disabled = working === null;
    if (working === null) toggle.setAttribute('aria-expanded', 'false');
  }
  setText(panel, '[data-exotics-working-count]', working ? ` · ${plural(lineCount, 'line')}` : '');
  setText(panel, '[data-exotics-working-note]', working?.note ?? null);
  setText(panel, '[data-exotics-working-empty]', working ? null : 'Nothing to work out yet.');
  const table = panel.querySelector<HTMLTableElement>('[data-exotics-working-table]');
  if (!table) return;
  table.hidden = working === null;
  const template = panel.querySelector<HTMLTemplateElement>('[data-exotics-working-row]');
  if (!template) return;
  const row = (line: WorkingRow): Node => workingRow(template, line);
  table.tBodies[0]?.replaceChildren(...(working?.rows ?? []).map(row));
  table.tFoot?.replaceChildren(...(working?.total ? [row(working.total)] : []));
}

/** One line of working, from the panel's row template. */
function workingRow(template: HTMLTemplateElement, line: WorkingRow): Node {
  const row = template.ownerDocument.importNode(template.content, true);
  setText(row, '[data-working-step]', line.step);
  setText(row, '[data-working-result]', line.result);
  const why = row.querySelector('[data-working-why]');
  line.why.forEach((text, index) => {
    if (index > 0) why?.append(template.ownerDocument.createElement('br'));
    why?.append(text);
  });
  return row;
}

/** The FieldError `selector` finds in `root`, filled with `text`; null hides it. */
function showError(root: ParentNode, selector: string, text: string | null): void {
  const error = root.querySelector<HTMLElement>(selector);
  if (error) fillError(error, text);
}

function fillError(error: HTMLElement, text: string | null): void {
  error.hidden = text === null;
  setText(error, '[data-field-error-text]', text ?? '');
}

/** The text of the first match of `selector` in `root`; null hides it. */
function setText(root: ParentNode, selector: string, text: string | null): void {
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) return;
  if (element.textContent !== (text ?? '')) element.textContent = text ?? '';
  element.hidden = text === null;
}
