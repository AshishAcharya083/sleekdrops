// How the header switcher and the footer name each edition.
import type { EditionId } from './editions.ts';

export const EDITION_SHORT_NAMES: Readonly<Record<EditionId, string>> = { au: 'AU', global: 'Global' };

/** 'AU edition', 'Global edition'. */
export function editionLabel(id: EditionId): string {
  return `${EDITION_SHORT_NAMES[id]} edition`;
}

/** 'AU edition home', 'Global edition home'. */
export function editionHomeLabel(id: EditionId): string {
  return `${editionLabel(id)} home`;
}
