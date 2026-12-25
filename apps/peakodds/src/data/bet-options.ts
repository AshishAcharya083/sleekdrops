// What the bet calculator offers on each edition: its bet type chips and
// their names, how deductions are taken and what a Lucky bonus starts on.
import type { BetType } from '../lib/bet-calc.ts';
import type { EditionId } from './editions.ts';

export const BET_TYPE_LABELS: Readonly<Record<BetType, string>> = {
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
export const EDITION_BET_TYPES: Readonly<Record<EditionId, readonly BetType[]>> = {
  au: ['single', 'multi', 'same-game-multi', ...FULL_COVER],
  global: ['single', 'multi', 'doubles', 'trebles', 'round-robin', ...FULL_COVER],
};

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
