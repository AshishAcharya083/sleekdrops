// The odds converter in the browser: draws lib/odds-converter-view.ts for the
// typed price, with its implied chance on the ChanceBar. The price lives in
// the page address, so a reload or a shared link opens the same conversion.
import { isEditionId } from '../data/editions.ts';
import { decodeOddsConverter, encodeOddsConverter } from '../lib/bet-state.ts';
import { converterView } from '../lib/odds-converter-view.ts';
import { drawChance } from './chance-bar.ts';
import { showResults, syncUrl, wireOddsFields } from './calculator-shell.ts';

/** Wires the converter marked [data-odds-converter]: restores the address's price, then follows every edit. */
export function wireOddsConverter(document: Document): void {
  const converter = document.querySelector<HTMLElement>('[data-odds-converter]');
  const input = converter?.querySelector<HTMLInputElement>('[data-converter-odds] input');
  const chanceRow = converter?.querySelector<HTMLElement>('[data-converter-chance]');
  const bar = chanceRow?.querySelector('[data-chance-bar]');
  const edition = converter?.dataset.edition;
  if (!converter || !input || !chanceRow || !bar || !edition || !isEditionId(edition)) return;

  input.value = decodeOddsConverter(new URLSearchParams(location.search)).odds;
  const render = (): void => {
    const view = converterView(input.value, edition);
    showResults(document, view.figures);
    chanceRow.hidden = view.chance === null;
    if (view.chance !== null) drawChance(bar, view.chance);
    syncUrl(encodeOddsConverter(view.state));
  };
  wireOddsFields(converter);
  converter.addEventListener('input', render);
  converter.addEventListener('change', render);
  render();
}
