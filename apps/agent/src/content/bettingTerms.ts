// Betting terms in a betting site's search title and meta description.
//
// A punter searches "boxing day test betting" or "arsenal v chelsea tips", not
// "series score". A title that reads as news never meets that search, so every
// betting article's title and description carry one of these terms. Repeating
// them is stuffing, which search engines now demote, so each field is capped.

/** The terms that make a title or description read as betting. Matched as whole words, in any case. */
export const BETTING_TERMS = [
  'betting',
  'bet',
  'bets',
  'odds',
  'tips',
  'prediction',
  'predictions',
  'punters',
  'markets',
] as const;

export type BettingTerm = (typeof BETTING_TERMS)[number];

export function isBettingTerm(value: unknown): value is BettingTerm {
  return BETTING_TERMS.some((term) => term === value);
}

/** Where the terms are checked. */
export const BETTING_TERM_FIELDS = ['SEO title', 'meta description'] as const;

export type BettingTermField = (typeof BETTING_TERM_FIELDS)[number];

export function isBettingTermField(value: unknown): value is BettingTermField {
  return BETTING_TERM_FIELDS.some((field) => field === value);
}

/** The most betting terms a field may carry in all; past this it reads as stuffed. */
export const BETTING_TERM_LIMITS: Readonly<Record<BettingTermField, number>> = {
  'SEO title': 2,
  'meta description': 3,
};

export interface BettingTermText {
  seoTitle: string;
  /** The meta description. */
  dek: string;
}

/** One field that misses a betting term or stuffs them. */
export interface BettingTermProblem {
  field: BettingTermField;
  message: string;
  fix: string;
}

const TERM_PATTERN = new RegExp(`(?<![\\p{L}\\p{N}])(?:${BETTING_TERMS.join('|')})(?![\\p{L}\\p{N}])`, 'giu');

/** The betting terms a text uses, lowercased, in order. */
export function bettingTermsIn(text: string): BettingTerm[] {
  return [...text.matchAll(TERM_PATTERN)].map(([term]) => term.toLowerCase()).filter(isBettingTerm);
}

const TERM_LIST = BETTING_TERMS.map((term) => `"${term}"`).join(', ');

function fieldProblem(field: BettingTermField, text: string): BettingTermProblem | null {
  const found = bettingTermsIn(text);
  const limit = BETTING_TERM_LIMITS[field];
  if (found.length === 0) {
    return {
      field,
      message: `the ${field} carries no betting term`,
      fix: `Work one of ${TERM_LIST} into the ${field} where it reads naturally, e.g. "Boxing Day Test betting: what the series score means for the markets". Keep what it says true to the piece.`,
    };
  }
  const repeated = found.filter((term, at) => found.indexOf(term) !== at);
  if (repeated.length > 0) {
    return {
      field,
      message: `the ${field} repeats "${repeated[0]}"`,
      fix: `Use each betting term at most once in the ${field}: keep the one that reads most naturally and reword the rest.`,
    };
  }
  if (found.length > limit) {
    return {
      field,
      message: `the ${field} stuffs ${found.length} betting terms (${found.join(', ')})`,
      fix: `Keep at most ${limit} betting terms in the ${field}, the ones that read most naturally, and reword the rest.`,
    };
  }
  return null;
}

/** What is wrong with the betting terms in a title and description; empty when both read right. */
export function bettingTermProblems({ seoTitle, dek }: BettingTermText): BettingTermProblem[] {
  return [fieldProblem('SEO title', seoTitle), fieldProblem('meta description', dek)].filter(
    (problem): problem is BettingTermProblem => problem !== null,
  );
}
