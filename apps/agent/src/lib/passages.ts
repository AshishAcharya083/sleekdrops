// The parts of a long text that speak to a question, for a prompt that cannot
// carry all of it. A web page opens with its menus, and what a search found it
// for stands somewhere below them: its first lines say little about either.
import { SENTENCE_BOUNDARY, TABLE_RULE } from './markdownText.js';
import { wordsOf } from './words.js';

/** Long enough to keep a figure beside what it measures, short enough to leave the rest out. */
const PASSAGE_CHARS = 300;
/** This many figures make a passage worth one more word asked for, and any more add nothing: a price table is not the answer to every question. */
const FIGURES_FOR_A_WORD = 5;
/** A longer line that starts like a table's row is a page laid out in a table, and is cut as prose is. */
const ROW_CHARS = 1_000;
/** Below this many letters a word is only itself: "lab" is not "label". */
const STEM_CHARS = 4;
/** Stands on a line of its own wherever something is left out. */
const GAP = '\n…';

/** Where something stands in the text, counted in the pieces the text is cut into. */
interface Place {
  from: number;
  to: number;
}

/** What stands over a passage: section headings by their rank, and a table's head below them all. */
interface Heading extends Place {
  line: string;
  level: number;
}
const TABLE_HEAD_LEVEL = 7;

interface Passage extends Place {
  text: string;
  /** The headings it starts under: without them its figures belong to nothing. */
  under: Heading[];
  /** The headings in it. */
  has: Heading[];
}

/**
 * The passages of `text` with a word of `query` in them or in a heading over
 * them, `maxChars` at most: in the order they stand in, each under its
 * headings, and with "…" wherever something is left out. A text that fits is
 * given whole. Null when no passage has such a word.
 *
 * When there are too many, a passage counts for the words of the query it has,
 * once more if none has more of them, and a little for its figures. A word
 * counts for less each time a passage with it is taken: what is given then
 * speaks to the whole query.
 */
export function passagesFor(query: string, text: string, maxChars: number): string | null {
  const lines = text.split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const whole = lines.join('\n');
  if (whole.length <= maxChars) return whole;

  const passages = passagesOf(lines);
  const asked = [...new Set(wordsIn(query))].filter((word) => word.length > 1 && !SMALL_WORDS.has(word));
  const left = passages.flatMap((passage) => {
    const said = wordsIn([passage.text, ...passage.under.map(({ line }) => line)].join(' '));
    const words = asked.filter((word) => said.some(formsOf(word)));
    const figures = Math.min((passage.text.match(FIGURE)?.length ?? 0) / FIGURES_FOR_A_WORD, 1);
    return words.length > 0 ? [{ passage, words, figures }] : [];
  });

  const most = Math.max(...left.map(({ words }) => words.length));
  const taken = new Map<string, number>();
  const worth = ({ words, figures }: (typeof left)[number]) =>
    words.reduce((sum, word) => sum + 1 / (1 + (taken.get(word) ?? 0)), figures + (words.length === most ? 1 : 0));
  const kept = new Map<string, Passage>();
  let shown: string | null = null;
  while (left.length > 0) {
    const best = left.reduce((a, b) => (worth(b) > worth(a) ? b : a));
    left.splice(left.indexOf(best), 1);
    // A page repeats itself: an offer in every section, its reviews on every slide.
    if (kept.has(best.passage.text)) continue;
    const next = laidOut(passages, new Set([...kept.values(), best.passage]));
    if (next.length > maxChars) continue;
    kept.set(best.passage.text, best.passage);
    shown = next;
    for (const word of best.words) taken.set(word, (taken.get(word) ?? 0) + 1);
  }
  return shown;
}

/** The kept passages as they are given, a heading only where it is not above them already. */
function laidOut(passages: readonly Passage[], kept: ReadonlySet<Passage>): string {
  const given = new Set<Heading>();
  let text = '';
  let end = 0;
  const give = (words: string, { from, to }: Place) => {
    text += from > end ? `${GAP}\n${words.trim()}` : words;
    end = to;
  };
  for (const passage of passages.filter((each) => kept.has(each))) {
    for (const heading of passage.under) if (!given.has(heading)) give(`\n${heading.line}`, heading);
    give(passage.text, passage);
    for (const heading of [...passage.under, ...passage.has]) given.add(heading);
  }
  return (end < (passages.at(-1)?.to ?? 0) ? text + GAP : text).trim();
}

/** The lines packed into passages: short ones together, so a value stays beside its label, and long ones cut between sentences. */
function passagesOf(lines: readonly string[]): Passage[] {
  const passages: Passage[] = [];
  let passage: Passage = { text: '', from: 0, to: 0, under: [], has: [] };
  let over: Heading[] = [];
  // The page's title stands over all of it, and tells no part from another.
  const title = lines.findIndex((line) => /^#\s/.test(line));
  lines.forEach((line, i) => {
    if (TABLE_RULE.test(line)) return;
    const isRow = line.startsWith('|');
    const next = lines[i + 1] ?? '';
    // A row of empty cells looks like the rule under a head, but for the dashes.
    const headsATable = isRow && TABLE_RULE.test(next) && next.includes('-');
    const rank = /^(#{1,6})\s/.exec(line)?.[1].length;
    const level = rank ?? (isRow && !headsATable ? Infinity : TABLE_HEAD_LEVEL);
    over = over.filter((heading) => heading.level < level);
    const from = passage.to;
    const inOnePiece = (isRow && line.length <= ROW_CHARS) || (rank && line.length < PASSAGE_CHARS);
    for (const part of inOnePiece ? [`\n${line}`] : partsOf(line)) {
      if (passage.text && passage.text.length + part.length > PASSAGE_CHARS) {
        passages.push(passage);
        passage = { text: '', from: passage.to, to: passage.to, under: over, has: [] };
      }
      passage.text += part;
      passage.to += 1;
    }
    if ((rank || headsATable) && i !== title && line.length < PASSAGE_CHARS) {
      const heading = { line, level, from, to: passage.to };
      passage.has.push(heading);
      over = [...over, heading];
    }
  });
  return [...passages, passage];
}

/** The sentences of a line, one longer than a passage in pieces, each with the break or the space it stands behind. */
function partsOf(line: string): string[] {
  return line
    .split(SENTENCE_BOUNDARY)
    .flatMap((sentence) => sentence.match(PIECES) ?? [])
    .map((piece, i) => (i === 0 ? '\n' : ' ') + piece);
}

const PIECES = new RegExp(`\\S.{0,${PASSAGE_CHARS - 2}}(?=\\s|$)|\\S{1,${PASSAGE_CHARS - 1}}`, 'g');

/** The words of a text, with each number in one form: "$1,999.00" and "1999Wh" both have the word "1999". */
function wordsIn(text: string): string[] {
  return wordsOf(
    text.replace(NUMBER, (written) => {
      const number = String(Number(written.replaceAll(',', '')));
      // One digit stays with its letters: "5G" is not a five.
      return number.length > 1 ? ` ${number.replace('.', 'd')} ` : written;
    }),
  );
}

/** A number on its own or before its unit, not one of those in "WH-1000XM6". */
const NUMBER = /(?<![a-z\d.,])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?!\d|[a-z]+\d)/gi;

/** Tells a word with any ending: "pricing" and "priciest" are both forms of "price". A number has none, and "AC1800" is not a form of "AC180". */
function formsOf(word: string): (other: string) => boolean {
  const stem = word.replace(ENDING, '');
  return (other) =>
    other === word || (stem.length >= STEM_CHARS && !/^\d/.test(stem) && other.startsWith(stem) && !/^\d/.test(other.slice(stem.length)));
}

const ENDING = new RegExp(`(?<=.{${STEM_CHARS}})(?:ing|ed|er|e|y)$`);

const SMALL_WORDS = new Set(
  wordsOf(
    'about after all an and any are as at be been best but by can could did do does for from had has have how if in into is it its me more most ' +
      'my no not of on or our out over so some than that the their them then there these they this to up us vs was we were what when where which ' +
      'who why will with would you your',
  ),
);

/** A number that can be a finding: not a bare year, and not the time a comment was left. */
const FIGURE = /(?<![\d:.,])(?!(?<![$€£])(?:19|20)\d\d(?![\d%a-z]|[.,]\d))\d[\d.,]*(?!:\d|\d)/gi;
