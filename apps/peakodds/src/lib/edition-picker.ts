// What each edition card on the picker at / says beside the edition's name.
import type { Edition } from '../data/editions.ts';
import { formatZoneName } from './format.ts';
import { sportInSentence } from './listing.ts';

export interface EditionCardFacts {
  /** The edition's zone at the build: 'AEDT' or 'AEST' by season, 'UTC'. */
  readonly zone: string;
  /** 'AFL, NRL, cricket and more'. */
  readonly sports: string;
}

export function editionCardFacts(edition: Pick<Edition, 'locale' | 'timeZone' | 'leadSports'>, now: Date): EditionCardFacts {
  const [first, ...rest] = edition.leadSports;
  return {
    zone: formatZoneName(now, edition),
    sports: `${[first, ...rest.map(sportInSentence)].join(', ')} and more`,
  };
}
