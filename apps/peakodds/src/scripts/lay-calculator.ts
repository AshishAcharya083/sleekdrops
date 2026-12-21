// The lay calculator in the browser: lay stake, liability and the result
// either way from lib/lay-calc.ts, each line of working beside its figure,
// and the bet kept in the page address so a reload or a shared link opens it.
import { isEditionId, type EditionId } from '../data/editions.ts';
import { decodeLay, encodeLay, type LayState } from '../lib/bet-state.ts';
import { formatMoney, formatPercent } from '../lib/format.ts';
import { calculateLay, readCommissionPercent, readStake } from '../lib/lay-calc.ts';
import { oddsInAllFormats, parseOdds } from '../lib/odds-input.ts';
import { showResults, syncUrl, wireOddsFields } from './calculator-shell.ts';

/** The ResultsBar figures and the working lines, one per figure, in the order the page shows them. */
export const LAY_FIGURES = [
  { key: 'layStake', label: 'Lay stake' },
  { key: 'liability', label: 'Liability' },
  { key: 'ifBackWins', label: 'If the back bet wins' },
  { key: 'ifBackLoses', label: 'If the back bet loses' },
] as const;
export type LayFigure = (typeof LAY_FIGURES)[number]['key'];

/** The fields as typed. */
export interface LayFields {
  readonly backStake: string;
  readonly backOdds: string;
  readonly layOdds: string;
  readonly commission: string;
}

export const AMOUNT_FIELDS = ['backStake', 'commission'] as const;
export type AmountFieldName = (typeof AMOUNT_FIELDS)[number];

export interface LayView {
  readonly state: LayState;
  /** Each figure's text, or null for all of them until every field reads. */
  readonly figures: Readonly<Record<LayFigure, string | null>>;
  /** How each figure was worked out, or null for all of them until every field reads. */
  readonly working: Readonly<Record<LayFigure, string | null>>;
  /** Why a typed amount cannot be read, or null when it reads or is empty. */
  readonly refusals: Readonly<Record<AmountFieldName, string | null>>;
}

/** What the lay calculator shows for the fields as typed. */
export function layView(fields: LayFields, edition: EditionId): LayView {
  const stake = readStake(fields.backStake);
  const commission = readCommissionPercent(fields.commission);
  const backOdds = parseOdds(fields.backOdds);
  const layOdds = parseOdds(fields.layOdds);
  const state: LayState = {
    backStake: stake.ok ? stake.value : null,
    backOdds: fields.backOdds,
    layOdds: fields.layOdds,
    commissionPercent: commission.ok && fields.commission.trim() !== '' ? commission.value : null,
  };
  const refusals = {
    backStake: stake.ok || stake.refusal.code === 'empty' ? null : stake.refusal.reason,
    commission: commission.ok ? null : commission.refusal.reason,
  };
  if (!stake.ok || !commission.ok || !backOdds.ok || !layOdds.ok) {
    return { state, figures: NO_FIGURES, working: NO_FIGURES, refusals };
  }
  const bet = { backStake: stake.value, backOdds: backOdds.decimal, layOdds: layOdds.decimal, commissionPercent: commission.value };
  const result = calculateLay(bet);
  const money = (amount: number): string => formatMoney(amount, edition);
  const signed = (amount: number): string => signedMoney(amount, edition);
  const odds = (decimal: number): string => oddsInAllFormats(decimal).decimal;
  const commissionRate = formatPercent(bet.commissionPercent);
  return {
    state,
    figures: {
      layStake: money(result.layStake),
      liability: money(result.liability),
      ifBackWins: signed(result.ifBackWins),
      ifBackLoses: signed(result.ifBackLoses),
    },
    working: {
      layStake: `${money(bet.backStake)} × ${odds(bet.backOdds)} ÷ (${odds(bet.layOdds)} less ${commissionRate} commission)`,
      liability: `${money(result.layStake)} × (${odds(bet.layOdds)} − 1)`,
      ifBackWins: `Back profit ${money(result.backProfit)} − liability ${money(result.liability)}`,
      ifBackLoses: `Lay stake ${money(result.layStake)} − ${commissionRate} commission ${money(result.commission)} − back stake ${money(bet.backStake)}`,
    },
    refusals,
  };
}

const NO_FIGURES: Readonly<Record<LayFigure, null>> = { layStake: null, liability: null, ifBackWins: null, ifBackLoses: null };

/** '+$1.90', '-$0.34' or '$0.00': a result either way, its sign written out. */
function signedMoney(amount: number, edition: EditionId): string {
  const text = formatMoney(Math.abs(amount), edition);
  if (amount > 0) return `+${text}`;
  if (amount < 0) return `-${text}`;
  return text;
}

interface LayInputs {
  readonly backStake: HTMLInputElement;
  readonly backOdds: HTMLInputElement;
  readonly layOdds: HTMLInputElement;
  readonly commission: HTMLInputElement;
}

/** Wires the calculator marked [data-lay-calculator]: restores the address's bet, then follows every edit. */
export function wireLayCalculator(document: Document): void {
  const calculator = document.querySelector<HTMLElement>('[data-lay-calculator]');
  const edition = calculator?.dataset.edition;
  const inputs = calculator && layInputs(calculator);
  if (!calculator || !inputs || !edition || !isEditionId(edition)) return;

  restore(inputs, decodeLay(new URLSearchParams(location.search)));
  const render = (): void => {
    const view = layView(readFields(inputs), edition);
    showResults(document, view.figures);
    showWorking(calculator, view);
    for (const name of AMOUNT_FIELDS) showRefusal(calculator, name, view.refusals[name]);
    syncUrl(encodeLay(view.state));
  };
  wireOddsFields(calculator);
  calculator.addEventListener('input', render);
  calculator.addEventListener('change', render);
  render();
}

function layInputs(calculator: HTMLElement): LayInputs | null {
  const input = (hook: string): HTMLInputElement | null => calculator.querySelector<HTMLInputElement>(`[${hook}] input`);
  const backStake = input('data-amount-field="backStake"');
  const commission = input('data-amount-field="commission"');
  const backOdds = input('data-lay-odds="backOdds"');
  const layOdds = input('data-lay-odds="layOdds"');
  return backStake && commission && backOdds && layOdds ? { backStake, backOdds, layOdds, commission } : null;
}

function restore(inputs: LayInputs, state: LayState): void {
  inputs.backStake.value = state.backStake === null ? '' : String(state.backStake);
  inputs.backOdds.value = state.backOdds;
  inputs.layOdds.value = state.layOdds;
  inputs.commission.value = state.commissionPercent === null ? '' : String(state.commissionPercent);
}

function readFields(inputs: LayInputs): LayFields {
  return {
    backStake: inputs.backStake.value,
    backOdds: inputs.backOdds.value,
    layOdds: inputs.layOdds.value,
    commission: inputs.commission.value,
  };
}

function showWorking(calculator: HTMLElement, view: LayView): void {
  const panel = calculator.querySelector<HTMLElement>('[data-lay-working]');
  if (!panel) return;
  panel.hidden = LAY_FIGURES.every(({ key }) => view.working[key] === null);
  for (const { key } of LAY_FIGURES) {
    const line = panel.querySelector(`[data-working-line="${key}"]`);
    const detail = line?.querySelector('[data-working-detail]');
    const amount = line?.querySelector('[data-working-amount]');
    if (detail) detail.textContent = view.working[key] ?? '';
    if (amount) amount.textContent = view.figures[key] ?? '';
  }
}

function showRefusal(calculator: HTMLElement, name: AmountFieldName, reason: string | null): void {
  const field = calculator.querySelector<HTMLElement>(`[data-amount-field="${name}"]`);
  const input = field?.querySelector('input');
  const refusal = field?.querySelector<HTMLElement>('[data-amount-refusal]');
  if (!input || !refusal) return;
  refusal.textContent = reason ?? '';
  refusal.hidden = reason === null;
  if (reason === null) input.removeAttribute('aria-invalid');
  else input.setAttribute('aria-invalid', 'true');
}
