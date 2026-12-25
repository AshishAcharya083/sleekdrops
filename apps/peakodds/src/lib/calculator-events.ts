// The calculator_used event ([peakodds.analytics-events]): which calculator
// worked out a bet, and the bet's shape - its type, how many selections and
// whether each way was on - and the dutching calculator's dutching_used: the
// calculator and how many selections. It is built from those fields alone, so a stake,
// odds, dividend or result can never reach analytics, and it is sent through
// trackEvent, so only after the reader accepts analytics.
import { EVENTS, trackEvent, type EventName, type EventProperties, type EventQueue } from './analytics-events.ts';
import type { Bet } from './bet-calc.ts';
import type { ExoticType, FlexiSelection } from './flexi-calc.ts';

export type CalculatorUse = EventProperties[typeof EVENTS.calculatorUsed];

/** A bet the bet calculator worked out, on the page whose slug is `calculator`. */
export function betCalculatorUse(calculator: string, bet: Pick<Bet, 'type' | 'eachWay' | 'selections'>): CalculatorUse {
  const sameGameMulti = bet.type === 'same-game-multi';
  return {
    calculator,
    bet_type: bet.type,
    selections: sameGameMulti ? 1 : bet.selections.length,
    each_way: !sameGameMulti && bet.eachWay,
  };
}

/** A flexi bet the exotics calculator worked out: its selections are the runners picked. */
export function flexiCalculatorUse(calculator: string, type: ExoticType, selection: FlexiSelection): CalculatorUse {
  return { calculator, bet_type: type, selections: runnersPicked(selection), each_way: false };
}

/** Distinct runners in one race; in a quaddie, every leg's picks, since each leg is a different race. */
function runnersPicked(selection: FlexiSelection): number {
  switch (selection.kind) {
    case 'boxed':
      return selection.box.length;
    case 'standout':
      return new Set(selection.positions.flat()).size;
    case 'legs':
      return selection.legs.reduce((total, picks) => total + picks.length, 0);
    default: {
      const unknown: never = selection;
      throw new Error(`Unknown flexi selection '${JSON.stringify(unknown)}'`);
    }
  }
}

export type DutchingUse = EventProperties[typeof EVENTS.dutchingUsed];

export interface CalculatorUseDeps {
  readonly trackEvent?: EventQueue['track'];
}

/**
 * Reports each bet a calculator works out once: call it with the use on every
 * redraw, or null while the bet has no result. It sends only when the shape
 * differs from the last one sent, so typing a stake or odds sends nothing new.
 */
export function calculatorUseReporter(deps: CalculatorUseDeps = {}): (use: CalculatorUse | null) => void {
  return shapeReporter(EVENTS.calculatorUsed, deps);
}

/** calculatorUseReporter for the dutching calculator's dutching_used event: one send per new selection count. */
export function dutchingUseReporter(deps: CalculatorUseDeps = {}): (use: DutchingUse | null) => void {
  return shapeReporter(EVENTS.dutchingUsed, deps);
}

function shapeReporter<Name extends EventName>(name: Name, deps: CalculatorUseDeps): (use: EventProperties[Name] | null) => void {
  const send = deps.trackEvent ?? trackEvent;
  let lastSent: string | null = null;
  return (use) => {
    if (use === null) return;
    const shape = JSON.stringify(use);
    if (shape === lastSent) return;
    lastSent = shape;
    send(name, use);
  };
}
