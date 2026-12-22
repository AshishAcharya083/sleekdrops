// What the lay calculator shows for its fields as typed, worked out without a
// browser ([peakodds.bet-calculator]): lay stake, liability and the result
// either way from lib/lay-calc.ts, each figure's working, and why a typed
// stake or commission cannot be read. scripts/lay-calculator.ts reads the
// form and draws these.
import type { EditionId } from '../data/editions.ts';
import { parseStake } from './bet-calc.ts';
import type { LayState } from './bet-state.ts';
import { formatMoney, formatPercent } from './format.ts';
import { calculateLay, readCommissionPercent, type LayBet } from './lay-calc.ts';
import { oddsInAllFormats, parseOdds } from './odds-input.ts';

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

/** The fields that say beside themselves why what was typed cannot be read; the odds fields do that through the shell. */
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
  const stake = parseStake(fields.backStake);
  const commission = readCommissionPercent(fields.commission);
  const backOdds = parseOdds(fields.backOdds);
  const layOdds = parseOdds(fields.layOdds);
  const state: LayState = {
    backStake: stake.ok ? stake.amount : null,
    backOdds: fields.backOdds,
    layOdds: fields.layOdds,
    commissionPercent: commission.ok && fields.commission.trim() !== '' ? commission.percent : null,
  };
  const refusals = {
    backStake: stake.ok || stake.refusal.code === 'empty' ? null : stake.refusal.reason,
    commission: commission.ok ? null : commission.reason,
  };
  if (!stake.ok || !commission.ok || !backOdds.ok || !layOdds.ok) {
    return { state, figures: NO_FIGURES, working: NO_FIGURES, refusals };
  }
  const bet = { backStake: stake.amount, backOdds: backOdds.decimal, layOdds: layOdds.decimal, commissionPercent: commission.percent };
  return { state, ...layFigures(bet, edition), refusals };
}

const NO_FIGURES: Readonly<Record<LayFigure, null>> = { layStake: null, liability: null, ifBackWins: null, ifBackLoses: null };

function layFigures(bet: LayBet, edition: EditionId): Pick<LayView, 'figures' | 'working'> {
  const result = calculateLay(bet);
  const money = (amount: number): string => formatMoney(amount, edition);
  const odds = (decimal: number): string => oddsInAllFormats(decimal).decimal;
  const commissionRate = formatPercent(bet.commissionPercent);
  return {
    figures: {
      layStake: money(result.layStake),
      liability: money(result.liability),
      ifBackWins: signedMoney(result.ifBackWins, edition),
      ifBackLoses: signedMoney(result.ifBackLoses, edition),
    },
    working: {
      layStake: `${money(bet.backStake)} × ${odds(bet.backOdds)} ÷ ${layDivisor(odds(bet.layOdds), bet.commissionPercent)}`,
      liability: `${money(result.layStake)} × (${odds(bet.layOdds)} − 1)`,
      ifBackWins: `Back profit ${money(result.backProfit)} − liability ${money(result.liability)}`,
      ifBackLoses: `Lay stake ${money(result.layStake)} − ${commissionRate} commission ${money(result.commission)} − back stake ${money(bet.backStake)}`,
    },
  };
}

/** The lay odds less the commission as a decimal, written out as the maths does it: '(3.60 − 0.02 for 2% commission)'. */
function layDivisor(layOdds: string, commissionPercent: number): string {
  if (commissionPercent === 0) return layOdds;
  // toPrecision drops the float tail of the division: 1.1 / 100 is 0.011000000000000001.
  const rate = Number((commissionPercent / 100).toPrecision(12));
  return `(${layOdds} − ${rate} for ${formatPercent(commissionPercent)} commission)`;
}

/** '+$1.90', '-$0.34' or '$0.00': a result either way, its sign written out. */
function signedMoney(amount: number, edition: EditionId): string {
  const text = formatMoney(amount, edition);
  return amount > 0 ? `+${text}` : text;
}
