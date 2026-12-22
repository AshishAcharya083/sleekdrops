// The main bet calculator in the browser ([peakodds.bet-calculator]): it reads
// the bet from the form, settles it with lib/bet-calc.ts, writes the figures,
// the working and every field's note, and keeps the bet in the page address
// through lib/bet-state.ts. The form is the one copy of what was typed; the
// pure functions here (restoreBet, betView, selectionView, bonusExample) turn
// a Bet into what the page shows, so tests can read them without a browser.
import type { EditionId } from '../data/editions.ts';
import {
  EMPTY_SELECTION,
  MAX_DEAD_HEAT_RUNNERS,
  PLACE_FRACTIONS,
  SELECTION_OUTCOMES,
  calculateBet,
  isBetType,
  lineCount,
  selectionLimits,
  takesLuckyBonus,
  type Bet,
  type BetField,
  type BetIssue,
  type BetResult,
  type BetType,
  type LuckyBonus,
  type PlaceTerms,
  type Selection,
  type SelectionOutcome,
  type WorkingLine,
} from '../lib/bet-calc.ts';
import { decodeBet, encodeBet } from '../lib/bet-state.ts';
import { formatMoney, plural } from '../lib/format.ts';
import { oddsInAllFormats, parseOdds } from '../lib/odds-input.ts';
import {
  applyOddsPlaceholder,
  currentOddsFormat,
  defaultOddsFormat,
  refreshOddsFields,
  setOddsFormat,
  showResults,
  syncUrl,
  wireOddsFields,
  type ResultValue,
  type ShownOddsFormat,
} from './calculator-shell.ts';

// ---- What each edition offers ----

export interface BetTypeChip {
  readonly type: BetType;
  readonly label: string;
  /** The fixed number of selections, shown on the chip; null when the punter picks how many. */
  readonly legs: number | null;
}

const BET_TYPE_LABELS: Readonly<Record<BetType, string>> = {
  single: 'Single',
  multi: 'Multi',
  'same-game-multi': 'Same game multi',
  doubles: 'Doubles',
  trebles: 'Trebles',
  'round-robin': 'Round Robin',
  trixie: 'Trixie',
  patent: 'Patent',
  yankee: 'Yankee',
  'lucky-15': 'Lucky 15',
  'super-yankee': 'Super Yankee',
  'lucky-31': 'Lucky 31',
  heinz: 'Heinz',
  'lucky-63': 'Lucky 63',
  'super-heinz': 'Super Heinz',
  goliath: 'Goliath',
};

const FULL_COVER: readonly BetType[] = [
  'trixie',
  'patent',
  'yankee',
  'lucky-15',
  'super-yankee',
  'lucky-31',
  'heinz',
  'lucky-63',
  'super-heinz',
  'goliath',
];

/** Each edition's bet type chips, in order: AU has same game multis; Global doubles, trebles and round robins. */
const EDITION_BET_TYPES: Readonly<Record<EditionId, readonly BetType[]>> = {
  au: ['single', 'multi', 'same-game-multi', ...FULL_COVER],
  global: ['single', 'multi', 'doubles', 'trebles', 'round-robin', ...FULL_COVER],
};

/** A bet type's name on `edition`: a multi is an accumulator on Global. */
export function betTypeName(type: BetType, edition: EditionId): string {
  return type === 'multi' && edition === 'global' ? 'Accumulator' : BET_TYPE_LABELS[type];
}

/** The bet type chips `edition` shows, in order. */
export function betTypeChips(edition: EditionId): readonly BetTypeChip[] {
  return EDITION_BET_TYPES[edition].map((type) => {
    const { min, max } = selectionLimits(type);
    return { type, label: betTypeName(type, edition), legs: min === max && min > 1 ? min : null };
  });
}

export interface PlaceTermsOption {
  /** 'price', or a fraction such as '1/4'. */
  readonly value: string;
  readonly label: string;
}

const PLACE_PRICE_VALUE = 'price';

/** The place terms a punter can choose: AU leads with a place price, its bookmakers' usual terms. */
export function placeTermsOptions(edition: EditionId): readonly PlaceTermsOption[] {
  const fractions = PLACE_FRACTIONS.map((fraction) => ({ value: fraction, label: fraction }));
  const price = { value: PLACE_PRICE_VALUE, label: 'Place price' };
  return edition === 'au' ? [price, ...fractions] : [...fractions, price];
}

/** A place terms option's value as PlaceTerms, or null for none chosen. */
export function placeTermsFromValue(value: string | null): PlaceTerms | null {
  if (value === PLACE_PRICE_VALUE) return { kind: 'price' };
  const fraction = PLACE_FRACTIONS.find((candidate) => candidate === value);
  return fraction ? { kind: 'fraction', fraction } : null;
}

/** PlaceTerms as its option's value. */
export function placeTermsValue(terms: PlaceTerms): string {
  return terms.kind === 'price' ? PLACE_PRICE_VALUE : terms.fraction;
}

function placeTermsLabel(terms: PlaceTerms): string {
  return terms.kind === 'price' ? 'place price' : terms.fraction;
}

export interface DeductionCopy {
  /** The switch's title: 'Deductions' or 'Rule 4'. */
  readonly title: string;
  readonly note: string;
  readonly unit: { readonly symbol: string; readonly spoken: string };
}

/** AU takes separate win and place deductions in cents; Global one Rule 4 in pence, off both parts. */
export const DEDUCTION_COPY: Readonly<Record<EditionId, DeductionCopy>> = {
  au: { title: 'Deductions', note: 'Cents in the dollar, win and place', unit: { symbol: '¢', spoken: 'cents' } },
  global: { title: 'Rule 4', note: 'Pence in the pound', unit: { symbol: 'p', spoken: 'pence' } },
};

/** The odds boost a Lucky bonus starts on. */
export const DEFAULT_ONE_WINNER_MULTIPLIER = 2;

/** The all-winners bonus a Lucky type starts on: the percentages bookmakers most often offer. */
export const DEFAULT_ALL_WINNERS_PERCENT: Readonly<Partial<Record<BetType, number>>> = {
  'lucky-15': 10,
  'lucky-31': 20,
  'lucky-63': 25,
};

/** The bonus `type` starts on when the punter turns it on. */
export function defaultBonus(type: BetType): LuckyBonus {
  return {
    oneWinnerOddsMultiplier: DEFAULT_ONE_WINNER_MULTIPLIER,
    allWinnersPercent: DEFAULT_ALL_WINNERS_PERCENT[type] ?? 0,
    allWinnersOn: 'returns',
  };
}

/** The currency symbol `edition` writes money with: '$' or '£'. */
export function currencySymbol(edition: EditionId): string {
  return formatMoney(0, edition).replace(/[\d.,\s-]/g, '');
}

// ---- Restoring a bet from its link ----

const SAME_GAME_MULTI_OUTCOMES: readonly SelectionOutcome[] = ['won', 'lost', 'void'];

/**
 * The bet a link holds on this page: decoded by lib/bet-state.ts, on the
 * page's preset when the link names a type this edition does not offer, and
 * with every field the form cannot show set back to what it means.
 */
export function restoreBet(params: URLSearchParams, edition: EditionId, preset: BetType): Bet {
  const decoded = decodeBet(params, { edition, type: preset });
  const onEdition = EDITION_BET_TYPES[edition].includes(decoded.type)
    ? decoded
    : decodeBet(encodeBet({ ...decoded, type: preset }), { edition, type: preset });
  return normaliseBet(onEdition);
}

/** `bet` with only what its form can show: no each way on a same game multi, no placed result without each way. */
export function normaliseBet(bet: Bet): Bet {
  const sameGameMulti = bet.type === 'same-game-multi';
  const eachWay = bet.eachWay && !sameGameMulti;
  const selections = bet.selections.map((selection): Selection => {
    if (sameGameMulti) {
      return {
        ...EMPTY_SELECTION,
        odds: selection.odds,
        outcome: SAME_GAME_MULTI_OUTCOMES.includes(selection.outcome) ? selection.outcome : 'won',
      };
    }
    if (eachWay) return selection;
    return {
      ...selection,
      outcome: selection.outcome === 'placed' ? 'lost' : selection.outcome,
      deadHeatFor: 'win',
    };
  });
  return { ...bet, eachWay, selections, bonus: takesLuckyBonus(bet.type) ? bet.bonus : null };
}

/** `bet` ready for its link: a deduction or bonus that is not a number yet is left out rather than written as NaN. */
export function linkableBet(bet: Bet): Bet {
  const finite = (value: number, fallback: number): number => (Number.isFinite(value) ? value : fallback);
  return {
    ...bet,
    selections: bet.selections.map((selection) => ({
      ...selection,
      winDeduction: finite(selection.winDeduction, 0),
      placeDeduction: finite(selection.placeDeduction, 0),
    })),
    bonus: bet.bonus && {
      ...bet.bonus,
      oneWinnerOddsMultiplier: finite(bet.bonus.oneWinnerOddsMultiplier, DEFAULT_ONE_WINNER_MULTIPLIER),
      allWinnersPercent: finite(bet.bonus.allWinnersPercent, 0),
    },
  };
}

// ---- What the page shows for a bet ----

/** A note beside one field: the selection's index, or null for a field of the whole bet. */
export interface FieldNote {
  readonly field: BetField;
  readonly selection: number | null;
  readonly reason: string;
}

export interface WorkingRow {
  /** group: a heading for a kind of line; line: one bet; bonus: the Lucky bonus. */
  readonly kind: 'group' | 'line' | 'bonus';
  readonly label: string;
  /** How the line was worked out, one step per entry. */
  readonly why: readonly string[];
  /** Empty on a group heading. */
  readonly stake: string;
  readonly returned: string;
  /** Returned nothing: shown muted. */
  readonly nothing: boolean;
}

export interface Working {
  readonly rows: readonly WorkingRow[];
  readonly lines: number;
  readonly totalStake: string;
  readonly totalReturn: string;
}

export interface BetView {
  readonly railNote: string;
  /** '· 4 of 20' or '· 4 for a Lucky 15', after 'Selections'. */
  readonly count: string;
  readonly canRemove: boolean;
  /** Why a selection cannot be added, or null when one can. */
  readonly addBlocked: string | null;
  readonly stakeHelp: string;
  /** The stake help is waiting for a stake, not a worked-out breakdown. */
  readonly stakeWaiting: boolean;
  /** Each way is on and some selection has no place terms. */
  readonly placePrompt: boolean;
  readonly figures: Readonly<Record<'stake' | 'return' | 'profit', ResultValue>>;
  readonly breakdown: string | null;
  /** What to do before a return shows, or null once there is one. */
  readonly message: string | null;
  /** Notes for fields the odds readout does not already explain. */
  readonly notes: readonly FieldNote[];
  readonly working: Working | null;
}

const DASH: ResultValue = { text: '-', tone: 'muted' };

/** Everything the page shows for `bet` beyond the fields themselves. */
export function betView(bet: Bet): BetView {
  const result = calculateBet(bet);
  const count = bet.selections.length;
  const { min, max } = selectionLimits(bet.type);
  const lines = lineCount(bet.type, count);
  const name = betTypeName(bet.type, bet.edition);
  const money = (amount: number): string => formatMoney(amount, bet.edition);
  const eachWay = bet.eachWay && bet.type !== 'same-game-multi';
  const stakeShown = result.stake ? money(result.stake.total) : DASH;

  return {
    railNote: railNote(bet, lines, eachWay),
    count: min === max ? `· ${count} for a ${name}` : `· ${count} of ${max}`,
    canRemove: count > min,
    addBlocked:
      count < max
        ? null
        : min === max
          ? `A ${name} takes ${plural(min, 'selection')}`
          : `This bet takes up to ${plural(max, 'selection')}`,
    stakeHelp: result.stake?.text ?? `${plural(lines, 'bet')}${eachWay ? ' × 2 (each way)' : ''} · enter a stake`,
    stakeWaiting: result.stake === null,
    placePrompt: result.status === 'needs-place-terms',
    figures:
      result.status === 'settled'
        ? { stake: money(result.stake.total), return: money(result.totalReturn), profit: money(result.profit) }
        : result.status === 'needs-place-terms'
          ? { stake: stakeShown, return: { text: 'Choose place terms', tone: 'ask' }, profit: DASH }
          : { stake: stakeShown, return: DASH, profit: DASH },
    breakdown: result.stake?.text ?? null,
    message: result.status === 'incomplete' ? incompleteMessage(bet, result.issues) : null,
    notes: fieldNotes(bet, result),
    working: result.status === 'settled' ? working(bet, result) : null,
  };
}

function railNote(bet: Bet, lines: number, eachWay: boolean): string {
  const count = bet.selections.length;
  const withEachWay = eachWay ? ` · ${lines * 2} with each way` : '';
  if (bet.type === 'same-game-multi') return 'One quoted price for the whole multi';
  if (bet.type === 'multi') return `${multiName(count, bet.edition)} · 1 bet${withEachWay}`;
  return `${plural(count, 'selection')} · ${plural(lines, 'bet')}${withEachWay}`;
}

function multiName(legs: number, edition: EditionId): string {
  if (edition === 'au') return `${legs}-leg multi`;
  if (legs === 2) return 'Double';
  if (legs === 3) return 'Treble';
  return `${legs}-fold accumulator`;
}

const PRICE_FIELDS: ReadonlySet<BetField> = new Set(['odds', 'place-odds']);

/** 'selection 2', 'selections 2 and 3'. */
function selectionsPhrase(indexes: readonly number[]): string {
  const numbers = indexes.map((index) => String(index + 1));
  return `${numbers.length === 1 ? 'selection' : 'selections'} ${joinAnd(numbers)}`;
}

function joinAnd(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function uniqueSelections(issues: readonly BetIssue[]): number[] {
  return [...new Set(issues.flatMap((issue) => (issue.selection === null ? [] : [issue.selection])))].sort(
    (a, b) => a - b,
  );
}

function incompleteMessage(bet: Bet, issues: readonly BetIssue[]): string {
  const sameGameMulti = bet.type === 'same-game-multi';
  const invalid = issues.filter((issue) => issue.refusal.code === 'invalid');
  if (invalid.length > 0) {
    const count = invalid.find((issue) => issue.field === 'selections');
    if (count) return count.refusal.reason;
    const parts = [
      ...(invalid.some((issue) => issue.field === 'stake') ? ['the stake'] : []),
      ...(invalid.some((issue) => issue.field === 'one-winner-bonus' || issue.field === 'all-winners-bonus')
        ? ['the bonus']
        : []),
    ];
    const selections = uniqueSelections(invalid);
    if (selections.length > 0) parts.push(sameGameMulti ? 'the price' : selectionsPhrase(selections));
    return `Fix ${joinAnd(parts)} to see your return`;
  }

  const parts = issues.some((issue) => issue.field === 'stake') ? ['a stake'] : [];
  const missing = uniqueSelections(issues.filter((issue) => PRICE_FIELDS.has(issue.field)));
  if (missing.length > 0) {
    const count = bet.selections.length;
    if (sameGameMulti) parts.push('the quoted price');
    else if (missing.length === count) parts.push(count === 1 ? 'odds' : `odds for ${count} selections`);
    else parts.push(`odds for ${selectionsPhrase(missing)}`);
  }
  return parts.length > 0 ? `Enter ${joinAnd(parts)} to see your return` : 'Check the bet to see your return';
}

function fieldNotes(bet: Bet, result: BetResult): FieldNote[] {
  if (result.status === 'settled') return [];
  // An odds field explains its own refusal in its readout; a tote dividend field has no readout.
  const readoutShows = (issue: BetIssue): boolean =>
    PRICE_FIELDS.has(issue.field) && !(issue.selection !== null && bet.selections[issue.selection]?.tote);
  return result.issues
    .filter((issue) => issue.refusal.code === 'invalid' && issue.field !== 'selections' && !readoutShows(issue))
    .map((issue) => ({ field: issue.field, selection: issue.selection, reason: issue.refusal.reason }));
}

function working(bet: Bet, result: Extract<BetResult, { status: 'settled' }>): Working {
  const money = (amount: number): string => formatMoney(amount, bet.edition);
  const groups = new Map<string, WorkingLine[]>();
  for (const line of result.lines) groups.set(line.group, [...(groups.get(line.group) ?? []), line]);
  const headed = groups.size > 1;

  const rows: WorkingRow[] = [...groups].flatMap(([group, lines]) => [
    ...(headed
      ? [
          {
            kind: 'group' as const,
            label: `${group} · ${plural(lines.length, 'line')}`,
            why: [],
            stake: '',
            returned: '',
            nothing: false,
          },
        ]
      : []),
    ...lines.map((line) => ({
      kind: 'line' as const,
      label: line.label,
      why: lineWorking(bet, line),
      stake: money(line.stake),
      returned: money(line.return),
      nothing: line.return === 0,
    })),
  ]);
  if (result.bonus) {
    rows.push({
      kind: 'bonus',
      label: 'Bonus',
      why: [result.bonus.text, bonusTerms(bet)],
      stake: '',
      returned: money(result.bonus.amount),
      nothing: result.bonus.amount === 0,
    });
  }
  return {
    rows,
    lines: result.lines.length,
    totalStake: money(result.stake.total),
    totalReturn: money(result.totalReturn),
  };
}

function lineWorking(bet: Bet, line: WorkingLine): string[] {
  const eachWay = line.parts.length === 2;
  const steps = line.parts.flatMap((part) => {
    const prefix = eachWay ? (part.part === 'win' ? 'Win: ' : 'Place: ') : '';
    return [`${prefix}${part.legs.map((leg) => leg.text).join('; ')}`, part.text];
  });
  if (!eachWay) return steps;
  // Name what each dead heat divides, so a tie for last place is not read as one for the win.
  const ties = line.selections.flatMap((number) => {
    const selection = bet.selections[number - 1];
    if (!selection || selection.outcome !== 'dead-heat' || selection.tote) return [];
    const runners = selection.deadHeatRunners;
    return [
      selection.deadHeatFor === 'place'
        ? `Selection ${number}: dead heat for last place, ${runners} runners: place part divided by ${runners}`
        : `Selection ${number}: dead heat for the win, ${runners} runners: win part divided by ${runners}`,
    ];
  });
  return [...steps, ...ties];
}

/** 'It pays on exactly 1 winner (win part at 2× the odds) or all 4 (+10%)'. */
function bonusTerms(bet: Bet): string {
  if (!bet.bonus) return '';
  const { oneWinnerOddsMultiplier, allWinnersPercent } = bet.bonus;
  const all = bet.selections.length;
  return `It pays on exactly 1 winner (win part at ${oneWinnerOddsMultiplier}× the odds) or all ${all} (+${allWinnersPercent}%)`;
}

/** The odds the bonus example starts from when the first selection has none yet. */
const SAMPLE_ODDS = '4/1';

/**
 * The bonus help line: 'Win part only · a 4/1 winner is paid at 8/1', with
 * the first selection's price, or a sample, in the format the page shows.
 * The boosted price is settled by lib/bet-calc.ts as a lone winner.
 */
export function bonusExample(bet: Bet, format: ShownOddsFormat): string {
  const lead = 'Win part only';
  if (!bet.bonus || !takesLuckyBonus(bet.type)) return lead;
  const typed = bet.selections[0]?.odds ?? '';
  const odds = parseOdds(typed).ok ? typed : SAMPLE_ODDS;
  const loneWinner: Bet = {
    ...bet,
    stake: '1',
    stakeIs: 'per-line',
    eachWay: false,
    placeTerms: null,
    selections: bet.selections.map((_, index) =>
      index === 0 ? { ...EMPTY_SELECTION, odds } : { ...EMPTY_SELECTION, odds: SAMPLE_ODDS, outcome: 'lost' },
    ),
    bonus: { ...bet.bonus, allWinnersPercent: 0 },
  };
  const settled = calculateBet(loneWinner);
  const parsed = parseOdds(odds);
  if (settled.status !== 'settled' || !parsed.ok) return lead;
  const shown = (decimal: number): string => oddsInAllFormats(decimal)[format];
  return `${lead} · a ${shown(parsed.decimal)} winner is paid at ${shown(settled.totalReturn)}`;
}

/** What one selection's card shows. */
export interface SelectionView {
  readonly placedChip: boolean;
  readonly deadHeat: boolean;
  readonly tiedFor: boolean;
  readonly winDeduction: boolean;
  readonly placeDeduction: boolean;
  readonly rule4: boolean;
  readonly winDividend: boolean;
  readonly placeDividend: boolean;
  readonly placePrice: boolean;
  /** The place terms row: shown with each way, for a selection not settled at tote dividends. */
  readonly terms: boolean;
  /** 'Place terms 1/4 · same as bet'. */
  readonly termsValue: string;
  readonly termsSource: 'same as bet' | 'own terms';
  /** The button that drops a selection's own terms, or null while it takes the bet's. */
  readonly useBetTerms: string | null;
}

export function selectionView(bet: Bet, selection: Selection, deductions: boolean): SelectionView {
  const eachWay = bet.eachWay && bet.type !== 'same-game-multi';
  const terms = selection.placeTerms ?? bet.placeTerms;
  const global = bet.edition === 'global';
  return {
    placedChip: eachWay,
    deadHeat: selection.outcome === 'dead-heat',
    tiedFor: eachWay && selection.outcome === 'dead-heat',
    winDeduction: deductions && !global && !selection.tote,
    placeDeduction: deductions && !global && eachWay && !selection.tote,
    rule4: deductions && global && !selection.tote,
    winDividend: selection.tote,
    placeDividend: selection.tote && eachWay,
    placePrice: eachWay && !selection.tote && terms?.kind === 'price',
    terms: eachWay && !selection.tote,
    termsValue: terms ? placeTermsLabel(terms) : 'not chosen',
    termsSource: selection.placeTerms ? 'own terms' : 'same as bet',
    useBetTerms: selection.placeTerms
      ? bet.placeTerms
        ? `Use the bet's ${placeTermsLabel(bet.placeTerms)}`
        : "Use the bet's terms"
      : null,
  };
}

// ---- The page ----

/** Stands for a row's key in the selection template's ids and names. */
export const ROW_TOKEN = '__ROW__';

interface Page {
  readonly root: HTMLElement;
  readonly document: Document;
  readonly edition: EditionId;
  readonly preset: BetType;
  readonly list: HTMLElement;
  readonly template: HTMLTemplateElement;
  /** Rows a smaller bet type set aside, put back when the type takes more selections again. */
  readonly stash: HTMLElement[];
  nextRow: number;
  /** Kept from the link: the form has no control for which part of the returns the all-winners bonus is on. */
  allWinnersOn: LuckyBonus['allWinnersOn'];
}

/** Wires the bet calculator on `document`: restores the bet from the address, then recalculates on every change. */
export function wireBetCalculator(document: Document): void {
  const root = document.querySelector<HTMLElement>('[data-bet-calculator]');
  const list = root?.querySelector<HTMLElement>('[data-selection-list]');
  const template = root?.querySelector<HTMLTemplateElement>('template[data-selection-template]');
  const edition = root?.dataset.edition;
  const preset = root?.dataset.preset ?? '';
  if (!root || !list || !template || (edition !== 'au' && edition !== 'global') || !isBetType(preset)) return;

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
  };
  // The page draws the preset's first rows; rows added later are numbered after them.
  page.nextRow = rows(page).length + 1;
  wireOddsFields(root);
  const linked = new URLSearchParams(document.location.search);
  applyBet(page, restoreBet(linked, edition, preset));
  render(page, document.location.search !== '');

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
    // An empty bet is the page itself, so its link is the bare page address.
    syncUrl(new URLSearchParams());
  });
  document.querySelector('[data-bet-working-toggle]')?.addEventListener('click', () => toggleWorking(document));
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
  const betType = type !== null && isBetType(type) ? type : page.preset;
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
    fitRows(page, selectionLimits(page.preset).min, false);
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
  if (sync) syncUrl(encodeBet(linkableBet(bet)));
}

function show(scope: ParentNode, selector: string, shown: boolean): void {
  for (const element of scope.querySelectorAll<HTMLElement>(selector)) element.hidden = !shown;
}

function setText(scope: ParentNode, selector: string, text: string): void {
  const element = q(scope, selector);
  if (element && element.textContent !== text) element.textContent = text;
}

function drawSelection(row: HTMLElement, number: number, view: SelectionView, canRemove: boolean): void {
  setText(row, '[data-sel-number]', String(number));
  setText(row, '[data-sel-name]', `Selection ${number}`);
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
  const body = q(document, '[data-bet-working-body]');
  if (body) body.replaceChildren(view.working ? workingTable(document, view.working) : emptyWorking(document));
}

function emptyWorking(document: Document): HTMLElement {
  const empty = document.createElement('p');
  empty.className = 'empty';
  empty.textContent = 'Nothing to work out yet.';
  return empty;
}

function cell(document: Document, tag: 'td' | 'th', text: string, className?: string): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function workingTable(document: Document, shown: Working): HTMLTableElement {
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const title of ['Line', 'Stake', 'Return']) {
    const th = cell(document, 'th', title);
    th.setAttribute('scope', 'col');
    head.append(th);
  }
  const body = table.createTBody();
  for (const row of shown.rows) {
    const tr = body.insertRow();
    tr.className = row.kind;
    const label = cell(document, 'td', row.label);
    for (const step of row.why) {
      if (step === '') continue;
      const why = document.createElement('span');
      why.className = 'why';
      why.textContent = step;
      label.append(why);
    }
    const returned = cell(document, 'td', row.returned, row.nothing ? 'nothing' : undefined);
    tr.append(label, cell(document, 'td', row.stake), returned);
  }
  const foot = table.createTFoot().insertRow();
  foot.append(
    cell(document, 'td', 'Total'),
    cell(document, 'td', shown.totalStake),
    cell(document, 'td', shown.totalReturn),
  );
  return table;
}

