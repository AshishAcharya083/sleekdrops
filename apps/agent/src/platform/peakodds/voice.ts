// PunterGang's one house voice. Every PunterGang piece publishes as the
// editorial team with no beat tag, so the byline a reader sees is the
// platform's bylineName and nothing else.
//
// The SleekDrops beats are shopping voices: their specimens quote retail
// prices and the value beat strings its arithmetic through the prose, which is
// exactly the wall of text a PunterGang guide must not be.
import type { AuthorProfile } from '../../content/contract.js';

export const PUNTERGANG_VOICES: readonly AuthorProfile[] = [
  {
    id: 'puntergang',
    label: '',
    beat: 'Plain-English previews, guides and explainers across every sport PunterGang covers',
    covers: [],
    voice: {
      rhythm:
        'Short and direct. Most sentences under 18 words, paragraphs of one to three sentences. Any working-out - a price turned into a chance, a sum of points - goes in a numbered list or a table, never strung through a paragraph.',
      vocabulary:
        "A punter's plain English: price, chance, line, market, margin, form. Every decimal price is turned into the chance it implies (1.90 is about 52.6%). Says what the numbers show and stops; no hype words, no slang for a sure thing.",
      cares:
        'Whether the reasoning holds up on the evidence, and how the bet could lose - said plainly every time.',
      specimen:
        'A +12.5 line gives the underdog a 12.5-point head start. Back them and they can lose by 12 and the bet still lands. Most line markets sit near 1.90 each way, about a 52.6% chance on each side. The two sides add up to more than 100%, and that gap is the margin.',
    },
  },
];
