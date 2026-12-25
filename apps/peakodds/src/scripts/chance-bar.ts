// Redraws a ChanceBar in the browser when the chance it shows changes. The bar
// keeps its fixed 0-100% scale and its written percentage from chanceBarFill.
import { chanceBarFill } from '../lib/chance-bar.ts';

/** Draws `chance`, a whole percent from 0 to 100, on the ChanceBar marked [data-chance-bar]. */
export function drawChance(bar: Element, chance: number): void {
  const fill = chanceBarFill(chance);
  const track = bar.querySelector<HTMLElement>('[data-chance-fill]');
  const value = bar.querySelector<HTMLElement>('[data-chance-value]');
  if (!track || !value) return;
  track.style.setProperty('--chance', fill.width);
  track.toggleAttribute('data-empty', fill.empty);
  value.textContent = fill.text;
}
