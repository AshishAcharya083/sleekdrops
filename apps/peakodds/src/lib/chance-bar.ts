// What the ChanceBar draws ([peakodds.chance-bar]): an implied chance on a
// fixed 0-100% scale, never normalised to the longest bar beside it, with the
// same percentage written as text.

export interface ChanceBarFill {
  /** The fill's width on the 0-100% track, such as '54%'. */
  readonly width: string;
  /** The percentage written beside the bar, such as '54%'. */
  readonly text: string;
  /** Nothing to fill: the fill draws no right edge. */
  readonly empty: boolean;
}

/** Throws RangeError for a chance that is not a whole percent from 0 to 100. */
export function chanceBarFill(chance: number): ChanceBarFill {
  if (!Number.isInteger(chance) || chance < 0 || chance > 100) {
    throw new RangeError(`${chance} is not a whole percent from 0 to 100`);
  }
  return { width: `${chance}%`, text: `${chance}%`, empty: chance === 0 };
}
