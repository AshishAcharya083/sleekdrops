// Applying a model's rewording of single sentences to a text, and refusing any
// rewording that would change more than the words. The model proposes; this
// code decides what lands, so every byte outside an accepted sentence is the
// text as it was.
import { GO_LINK } from './contract.js';
import { citedSourceIndexes } from './sources.js';

export interface SentenceReplacement {
  /** The sentence as the text has it, verbatim. */
  original: string;
  replacement: string;
}

export interface RejectedReplacement extends SentenceReplacement {
  reason: string;
}

export const ORIGINAL_NOT_FOUND_MESSAGE = 'the original sentence is not in the text verbatim';
export const GO_LINK_CHANGED_MESSAGE = 'it drops or changes a /go/ link';
export const CITATION_CHANGED_MESSAGE = 'it drops or changes a citation marker';
export const LINE_BREAK_ADDED_MESSAGE = 'it adds a line break';

function goLinks(text: string): string {
  return [...text.matchAll(GO_LINK)]
    .map((match) => match[1])
    .sort()
    .join(' ');
}

function rejection({ original, replacement }: SentenceReplacement, text: string): string | null {
  if (!original || !text.includes(original)) return ORIGINAL_NOT_FOUND_MESSAGE;
  if (goLinks(original) !== goLinks(replacement)) return GO_LINK_CHANGED_MESSAGE;
  if (citedSourceIndexes(original).join(' ') !== citedSourceIndexes(replacement).join(' ')) return CITATION_CHANGED_MESSAGE;
  if (replacement.includes('\n') && !original.includes('\n')) return LINE_BREAK_ADDED_MESSAGE;
  return null;
}

/**
 * Each acceptable replacement applied in order, to every place its original
 * appears; the rest returned with the reason they were refused. A caller with
 * rules of its own (cuts.ts) passes what decides that in place of the ones above.
 */
export function applySentenceReplacements(
  text: string,
  replacements: readonly SentenceReplacement[],
  refusal: (replacement: SentenceReplacement, text: string) => string | null = rejection,
): { text: string; rejected: RejectedReplacement[] } {
  let result = text;
  const rejected: RejectedReplacement[] = [];
  for (const replacement of replacements) {
    const reason = refusal(replacement, result);
    if (reason) {
      rejected.push({ ...replacement, reason });
      continue;
    }
    result = result.split(replacement.original).join(replacement.replacement);
  }
  return { text: result, rejected };
}
