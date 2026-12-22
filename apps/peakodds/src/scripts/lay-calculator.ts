// The lay calculator in the browser: draws lib/lay-view.ts for the fields as
// typed, each line of working beside its figure, and keeps the bet in the
// page address so a reload or a shared link opens it.
import { isEditionId } from '../data/editions.ts';
import { decodeLay, encodeLay, type LayState } from '../lib/bet-state.ts';
import { AMOUNT_FIELDS, LAY_FIGURES, layView, type LayFields, type LayView } from '../lib/lay-view.ts';
import { showResults, syncUrl, wireOddsFields } from './calculator-shell.ts';

type LayInputs = Readonly<Record<keyof LayFields, HTMLInputElement>>;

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
    for (const name of AMOUNT_FIELDS) showRefusal(inputs[name], view.refusals[name]);
    syncUrl(encodeLay(view.state));
  };
  wireOddsFields(calculator);
  calculator.addEventListener('input', render);
  calculator.addEventListener('change', render);
  render();
}

function layInputs(calculator: HTMLElement): LayInputs | null {
  const input = (selector: string): HTMLInputElement | null => calculator.querySelector<HTMLInputElement>(selector);
  const backStake = input('input[data-lay-field="backStake"]');
  const commission = input('input[data-lay-field="commission"]');
  const backOdds = input('[data-lay-odds="backOdds"] input');
  const layOdds = input('[data-lay-odds="layOdds"] input');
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

/** Shows `reason` in the NumberField's FieldError beside `input`, or hides it when null. */
function showRefusal(input: HTMLInputElement, reason: string | null): void {
  const error = input.closest('[data-number-field]')?.querySelector<HTMLElement>('[data-field-error]');
  const text = error?.querySelector('[data-field-error-text]');
  if (!error || !text) return;
  text.textContent = reason ?? '';
  error.hidden = reason === null;
  input.setAttribute('aria-invalid', String(reason !== null));
  if (reason === null) input.removeAttribute('aria-describedby');
  else input.setAttribute('aria-describedby', error.id);
}
