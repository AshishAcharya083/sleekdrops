// The words of a text, folded so that two spellings of one word are one: for
// matching what a text says, never for showing it.

/** Spellings that mean the same thing in a keyword and a headline. */
const SAME_WORD: Record<string, string> = { v: 'vs', versus: 'vs' };

export function wordsOf(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((word) => SAME_WORD[word] ?? singular(word));
}

/** A plural folded to its singular, closely enough to match a keyword against a headline. */
function singular(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(?:ss|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}
