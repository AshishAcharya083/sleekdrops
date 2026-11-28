// The implied-chance peak: a price drawn as a mountain whose summit height is
// the chance the odds imply, on a fixed 0-100% scale, with a contour band
// every 10% of altitude. Coordinates are in the peak's 64 x 52 viewBox.

export const PEAK_VIEWBOX = '0 0 64 52';
export const PEAK_BASELINE_Y = 50;
/** The y of the dashed 100% line and the faint 50% line. */
export const PEAK_FULL_Y = 4;
export const PEAK_HALF_Y = 27;

const FULL_HEIGHT = PEAK_BASELINE_Y - PEAK_FULL_Y;
const SUMMIT_X = 36;
const BAND_STEP_PERCENT = 10;

/** The ridge either side of the summit, as [x, fraction of the summit's height]. */
const RIDGE: readonly (readonly [number, number])[] = [
  [0, 0],
  [13, 0.5],
  [20, 0.36],
  [SUMMIT_X, 1],
  [49, 0.48],
  [55, 0.4],
  [64, 0],
];

export interface PeakShape {
  /** The mountain's outline, for a <polygon points>. */
  points: string;
  /** One horizontal segment per stretch of mountain above each 10% contour, for a <path d>. */
  bands: string;
  summitX: number;
  summitY: number;
}

/** The peak for a whole-percent chance from 0 to 100. */
export function peakShape(chancePercent: number): PeakShape {
  if (!Number.isFinite(chancePercent) || chancePercent < 0 || chancePercent > 100) {
    throw new RangeError(`${chancePercent} is not a percent from 0 to 100`);
  }
  const summitHeight = (FULL_HEIGHT * chancePercent) / 100;
  const ridge = RIDGE.map(([x, share]) => [x, round(share * summitHeight, 2)] as const);
  const points = ridge.map(([x, height]) => `${x},${round(PEAK_BASELINE_Y - height, 2)}`).join(' ');

  const bands: string[] = [];
  for (let percent = BAND_STEP_PERCENT; percent < chancePercent; percent += BAND_STEP_PERCENT) {
    const level = (FULL_HEIGHT * percent) / 100;
    const y = (PEAK_BASELINE_Y - level).toFixed(1);
    for (const [from, to] of stretchesAbove(ridge, level)) {
      bands.push(`M${from.toFixed(1)} ${y}H${to.toFixed(1)}`);
    }
  }

  return {
    points,
    bands: bands.join(''),
    summitX: SUMMIT_X,
    summitY: round(PEAK_BASELINE_Y - summitHeight, 2),
  };
}

/** The x ranges where the ridge line stands above `level`. */
function stretchesAbove(ridge: readonly (readonly [number, number])[], level: number): [number, number][] {
  const stretches: [number, number][] = [];
  let start: number | null = null;
  for (let i = 1; i < ridge.length; i++) {
    const [x0, h0] = ridge[i - 1];
    const [x1, h1] = ridge[i];
    const crossing = x0 + ((level - h0) / (h1 - h0)) * (x1 - x0);
    if (h0 <= level && h1 > level) start = crossing;
    if (h0 > level && h1 <= level && start !== null) {
      stretches.push([start, crossing]);
      start = null;
    }
  }
  return stretches;
}

function round(value: number, places: number): number {
  return Number(value.toFixed(places));
}
