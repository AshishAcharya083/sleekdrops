// Taking words out of a page that nobody reads again before it goes out.
//
// The model proposes each edit and this code decides whether it lands. An edit
// may cut a claim or reword it shorter. It may not bring anything in: no
// figure, amount, name or "not" the original words lack, no citation marker, no
// address, no line break, and no link but one the line already has, word for
// word. MIN_WORDS_KEPT bounds how much of the article may go.
//
// Fewer words can still say something else, so an accepted edit is not yet a
// page that can go out: the result is read again (pipeline/approval.ts).
import type { ApprovalEdit, ApprovalField } from '../pipeline/types.js';
import { countWords, markdownBlocks, proseLines } from '../lib/markdownText.js';
import { goSlugsIn } from './contract.js';
import { mapOutsideGraphicBlocks } from './graphics.js';
import { applySentenceReplacements, type SentenceReplacement } from './sentenceReplacements.js';
import { citedSourceIndexes } from './sources.js';

/**
 * The share of the body's words that has to be left after every edit. Three
 * careful readings take out up to a tenth, so this stops only an approver that
 * is taking the page apart.
 */
const MIN_WORDS_KEPT = 0.85;

/** The parts of a page an edit may touch. */
export type EditableText = Record<ApprovalField, string>;

export interface RefusedEdit extends ApprovalEdit {
  reason: string;
}

export const EDIT_REFUSED = {
  notFound: 'those words are not there, character for character, on one line of running text',
  repeated: 'those words are there more than once: quote more of the line',
  inside: 'it starts or ends inside a word or a figure, which would leave another one',
  lineBreak: 'it adds a line break',
  figure: 'it adds a figure the original does not have',
  amount: 'it adds an amount in words, or "am" or "pm", the original does not have',
  negation: 'it only takes out a "not", which turns the sentence round',
  negated: 'it adds a "not", or a word like it, the original does not have',
  name: 'it adds a name, or a capitalised word, the original does not have',
  marker: 'it adds a citation marker',
  link: 'it adds or changes a link or an address',
  lastLink: 'it removes the only link to a product',
  longer: 'it is longer than the original',
  markup: 'it breaks the markup of the line',
  emptyHeadline: 'it leaves the title or the dek empty',
  emptyHeading: 'it leaves a heading with nothing under it',
  emptyTable: 'it leaves a table with no rows',
  tooMuch: 'with it, more than 15% of the article would be gone',
} as const;

const HAS_WORDS = /[\p{L}\p{N}]/u;
/** A capitalised word, or one mixing letters and digits: "Bunnings", "IP67". */
const NAME = /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}\p{N}]*|\p{L}+\d[\p{L}\p{N}]*)/gu;
/** A figure with whatever is written onto it: "24.95", "40%", "7pm". "IP67" is a name and "[7]" a citation marker. */
const FIGURE = /(?<![\p{L}\p{N}[])\p{N}(?:[\p{L}\p{N}.,:%]*[\p{L}\p{N}%])?/gu;
/** "One" and "first" are left out: they are as often a pronoun and a plain word. */
const AMOUNT =
  /(?<!\p{L})(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|billion|trillion|dozen|half|third|quarter|double|triple|twice|[ap]m)s?(?!\p{L})/giu;
/** Plain words a shorter sentence can open with, whether or not the page has them without a capital. */
const OPENERS = ['we', 'it', 'they', 'this', 'these', 'there', 'some', 'most', 'what', 'how', 'who', 'when', 'where', 'why'];
const NEGATION = /^(?:not|non|no|never|none|nor|neither|nobody|nothing|nowhere)$/;
const WORD = /[\p{L}\p{N}]+/gu;
/** Whatever a reader could follow: a link's target, a tag, a word with "//" or "@" in it, a domain. */
const ADDRESS =
  /\]\([^)]*\)|<[/!\p{L}][^>]*>?|[^\s()[\]]*(?:\/\/|@)[^\s()[\]]*|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?:[^\s()[\]]*[^\s()[\].,;:!?'"])?/giu;
const LINK = /\[[^\]]*\]\([^)]*\)/g;
const MARKER = /\[\d{1,3}\]/g;
const TRAILING_MARKERS = /^(?:\s*\[\d+\])+/;
/** Where a list item or a table cell starts. */
const ITEM_BEFORE = /(?:^\s*(?:[-*+]|\d+[.)])|\|)\s*$/;
/** What a whole sentence follows: nothing, or a stop or a label, and its markers. The stop of "p.m." is none. */
const SENTENCE_BEFORE = /(?:^|(?<!\.\p{L})[.!?:]["'”’)*_]*(?:\s*\[\d+\])*)\s+$|^$/u;
/** A first word in small letters, as in the middle of a sentence. "iPhone" has a capital. */
const GOES_ON = /^[^\p{L}\p{N}]*\p{Ll}+(?!\p{L})/u;
/** The stop a sentence was cut without, with any marker before it. */
const LEFT_STOP = /^(?:\[\d+\])*[.!?]+/;
/** Punctuation that stands close up to the word before it. */
const PUNCTUATION_FIRST = /^[.,;:!?]+(?=[\s["'”’)]|$)/;
/** The stop and the markers a sentence ends on. */
const SENTENCE_END = /(?:\s*\[\d+\]|[.!?])*\s*$/;
/** A line break put inside a word, a figure or a domain: "jer|sey", "1,|250", "site|.com". */
const BROKEN_WORD = /[\p{L}\p{N}][.,:]?\n[.,:]?[\p{L}\p{N}]/u;
const HEADING = /^\s*#{1,6}\s/;
const TABLE_ROW = /^\s*\|/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const QUOTE = /^\s*>/;

const words = (markdown: string): number => countWords(proseLines(markdown));
const occurrences = (text: string, part: string): number => text.split(part).length - 1;
const lineKind = (line: string): number => [HEADING, TABLE_ROW, LIST_ITEM, QUOTE].findIndex((kind) => kind.test(line));
const cells = (row: string): number => occurrences(row.replaceAll('\\|', ''), '|');

const found = (pattern: RegExp, text: string): string[] => (text.match(pattern) ?? []).map((part) => part.toLowerCase());

/** Whether the new words have something this pattern finds that the original lacks. */
const added = (pattern: RegExp, { before, after }: ApprovalEdit): boolean => {
  const had = found(pattern, before);
  return found(pattern, after).some((part) => !had.includes(part));
};

/** The words of a line without its negations, a contraction and a "without" read out. */
function wordsBesideNot(text: string): { rest: string; negations: number } {
  const all = text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\bwon't\b/g, 'will not')
    .replace(/\b(?:can't|cannot)\b/g, 'can not')
    .replace(/n't\b/g, ' not')
    .replace(/\bwithout\b/g, 'not with')
    .match(WORD) ?? [];
  const rest = all.filter((word) => !NEGATION.test(word));
  return { rest: rest.join(' '), negations: all.length - rest.length };
}

/** Why an edit may not change what the sentence denies; null when it does not. */
function negationRefusal({ before, after }: ApprovalEdit): string | null {
  const [was, now] = [wordsBesideNot(before), wordsBesideNot(after)];
  if (now.negations > was.negations) return EDIT_REFUSED.negated;
  return was.rest === now.rest && now.negations < was.negations ? EDIT_REFUSED.negation : null;
}

/** Whether the new words have a name the original lacks. A capital is no name when the page uses the word without one. */
function addsName({ before, after }: ApprovalEdit, page: string): boolean {
  const known = new Set([...OPENERS, ...(before.toLowerCase().match(WORD) ?? []), ...(page.match(WORD) ?? [])]);
  return [...after.matchAll(NAME)].some(([name]) => !known.has(name.toLowerCase()));
}

/** Whether an edit starts or ends inside a word of the line. */
function splitsWord(line: string, { before }: ApprovalEdit): boolean {
  const start = line.indexOf(before);
  return [start, start + before.length].some((at) => BROKEN_WORD.test(`${line.slice(0, at)}\n${line.slice(at)}`));
}

/** Whether an edit left bold marks or round brackets open, or half a link. */
function breaksPairs(line: string, next: string): boolean {
  const [was, now] = [line, next].map((text) => {
    const rest = text.replace(LINK, '').replace(MARKER, '');
    return {
      open: `${occurrences(text, '**') % 2} ${occurrences(rest, '(') - occurrences(rest, ')')}`,
      square: occurrences(rest, '[') + occurrences(rest, ']'),
    };
  });
  return now.open !== was.open || now.square > was.square;
}

/** What the new words may not bring in; null when they bring in nothing. */
function additionRefusal(edit: ApprovalEdit, page: string): string | null {
  const { before, after } = edit;
  if (after.includes('\n')) return EDIT_REFUSED.lineBreak;
  if (added(ADDRESS, edit)) return EDIT_REFUSED.link;
  const cited = citedSourceIndexes(before);
  if (citedSourceIndexes(after).some((marker) => !cited.includes(marker))) return EDIT_REFUSED.marker;
  if (added(FIGURE, edit)) return EDIT_REFUSED.figure;
  if (added(AMOUNT, edit)) return EDIT_REFUSED.amount;
  if (addsName(edit, page)) return EDIT_REFUSED.name;
  return negationRefusal(edit) ?? (after.length > before.length ? EDIT_REFUSED.longer : null);
}

/**
 * The line with the edit made. A cut takes its own markers with it, and a whole
 * sentence its stop and the markers after that. Words that stay keep theirs.
 */
function editedLine(line: string, { before, after }: ApprovalEdit): string {
  const at = line.indexOf(before);
  const head = line.slice(0, at);
  let tail = line.slice(at + before.length);
  if (after.trim() !== '') return head + after + tail;
  const lead = /^\s/.test(before) ? `${head} ` : head;
  const whole = ITEM_BEFORE.test(lead) || (SENTENCE_BEFORE.test(lead) && !GOES_ON.test(before));
  if (whole) tail = tail.replace(LEFT_STOP, '');
  tail = tail.replace(TRAILING_MARKERS, '');
  if (head === '' || /\s$/.test(head)) tail = tail.trimStart();
  if (!PUNCTUATION_FIRST.test(tail)) return (head + tail).trimEnd();
  const kept = head.trimEnd();
  // "7 p.m." has its stop already.
  return kept + (/[.!?]$/.test(kept) ? tail.replace(/^[.!?]/, '') : tail);
}

function emptySections(body: string): number {
  const blocks = markdownBlocks(body.split('\n'));
  return blocks.filter((block, index) => {
    const next = blocks[index + 1];
    return block.kind === 'heading' && (!next || (next.kind === 'heading' && next.level <= block.level));
  }).length;
}

function tableRows(lines: readonly string[], at: number): number {
  let first = at;
  while (first > 0 && TABLE_ROW.test(lines[first - 1])) first -= 1;
  let last = at;
  while (last + 1 < lines.length && TABLE_ROW.test(lines[last + 1])) last += 1;
  return last - first + 1;
}

/** A line of the page and what it becomes, or why it may not change. */
type LineChange = SentenceReplacement | { reason: string };

/** The text with a change these rules let through. */
const changed = (text: string, change: SentenceReplacement): string =>
  applySentenceReplacements(text, [change], () => null).text;

/** What the edit makes of the one line of prose that carries it. */
function proseChange(prose: string, edit: ApprovalEdit): LineChange {
  const lines = prose.split('\n');
  const at = lines.findIndex((line) => line.includes(edit.before));
  const line = lines[at];
  if (splitsWord(line, edit)) return { reason: EDIT_REFUSED.inside };
  const next = editedLine(line, edit);
  // A cut takes the space after a list item's number with it.
  const body = `${next} `.replace(LIST_ITEM, '');
  if (HAS_WORDS.test(body)) {
    const broken =
      lineKind(line) !== lineKind(next) ||
      (TABLE_ROW.test(line) && cells(line) !== cells(next)) ||
      breaksPairs(line, next);
    if (broken) return { reason: EDIT_REFUSED.markup };
    // Whole links, words and all: the words of a shop link have to say where it leads.
    if (added(LINK, { ...edit, before: line, after: next })) return { reason: EDIT_REFUSED.link };
    return { original: line, replacement: next };
  }
  // Nothing readable is left of the line, so the line goes.
  if (HEADING.test(line)) return { reason: EDIT_REFUSED.emptyHeading };
  // A header row, its rule and one row are the least a table can be.
  if (TABLE_ROW.test(line) && (tableRows(lines, at) <= 3 || !TABLE_ROW.test(lines[at - 1] ?? ''))) {
    return { reason: EDIT_REFUSED.emptyTable };
  }
  const alone = !(lines[at - 1] ?? '').trim() && !(lines[at + 1] ?? '').trim();
  const end = Math.min(at + (alone ? 2 : 1), lines.length);
  const gone = lines.slice(at, end).join('\n');
  if (end < lines.length) return { original: `${gone}\n`, replacement: '' };
  return { original: at > 0 ? `\n${gone}` : gone, replacement: '' };
}

function editBody(body: string, edit: ApprovalEdit, leastWords: number): { text: string } | { reason: string } {
  let found = 0;
  mapOutsideGraphicBlocks(body, (prose) => {
    found += prose.split('\n').reduce((count, line) => count + occurrences(line, edit.before), 0);
    return prose;
  });
  if (found !== 1) return { reason: found === 0 ? EDIT_REFUSED.notFound : EDIT_REFUSED.repeated };
  let reason: string | null = null;
  const text = mapOutsideGraphicBlocks(body, (prose) => {
    if (!prose.includes(edit.before)) return prose;
    const change = proseChange(prose, edit);
    if ('original' in change) return changed(prose, change);
    reason = change.reason;
    return prose;
  });
  if (reason !== null) return { reason };
  const linked = goSlugsIn(text);
  if (goSlugsIn(body).some((slug) => !linked.includes(slug))) return { reason: EDIT_REFUSED.lastLink };
  if (emptySections(text) > emptySections(body)) return { reason: EDIT_REFUSED.emptyHeading };
  if (words(text) < leastWords) return { reason: EDIT_REFUSED.tooMuch };
  return { text };
}

function editHeadline(headline: string, edit: ApprovalEdit): { text: string } | { reason: string } {
  const found = occurrences(headline, edit.before);
  if (found !== 1) return { reason: found === 0 ? EDIT_REFUSED.notFound : EDIT_REFUSED.repeated };
  if (splitsWord(headline, edit)) return { reason: EDIT_REFUSED.inside };
  const replacement = editedLine(headline, edit).trim();
  if (!HAS_WORDS.test(replacement)) return { reason: EDIT_REFUSED.emptyHeadline };
  return { text: changed(headline, { original: headline, replacement }) };
}

/**
 * Each acceptable edit made in order, and the rest with why they were refused.
 * `fullBody` is the body the word limit counts from: the one the first edit was
 * made to, when this is not the first round.
 */
export function applyCuts(
  page: EditableText,
  edits: readonly ApprovalEdit[],
  fullBody: string = page.body,
): { page: EditableText; applied: ApprovalEdit[]; refused: RefusedEdit[] } {
  const leastWords = words(fullBody) * MIN_WORDS_KEPT;
  let current = page;
  const applied: ApprovalEdit[] = [];
  const refused: RefusedEdit[] = [];
  for (const edit of edits) {
    const refuse = (reason: string): void => void refused.push({ ...edit, reason });
    if (!HAS_WORDS.test(edit.before)) {
      refuse(EDIT_REFUSED.notFound);
      continue;
    }
    // A cut takes the stop and the markers along, so only the words can say whether it is made.
    const cut = edit.after.trim() === '';
    const sought = cut ? edit.before.replace(SENTENCE_END, '') : edit.before;
    const covered = applied.some(
      ({ field, before, after }) =>
        field === edit.field && (cut ? before.includes(sought) : before === edit.before && after === edit.after),
    );
    // Made above already, or a cut inside an edit made above and gone with it: there is nothing left to do.
    if (covered && !current[edit.field].includes(sought)) continue;
    const addition = additionRefusal(edit, `${current.title}\n${current.dek}\n${current.body}`);
    if (addition) {
      refuse(addition);
      continue;
    }
    const result =
      edit.field === 'body'
        ? editBody(current.body, edit, leastWords)
        : editHeadline(current[edit.field], edit);
    if ('reason' in result) {
      refuse(result.reason);
      continue;
    }
    current = { ...current, [edit.field]: result.text };
    applied.push(edit);
  }
  return { page: current, applied, refused };
}
