// Taking words out of a page that nobody reads again before it goes out.
//
// The model proposes each edit and this code decides whether it lands. An edit
// may cut a claim or reword it shorter. It may not bring anything in: no
// figure, amount, name or "not" the original words lack, no citation marker, no
// address, no line break, and no link but one the line already has, word for
// word. Nor may words lose the "not" they had and stay, or a cut leave others
// under it. MIN_WORDS_KEPT bounds how much of the article may go.
//
// Words a graphic prints are held to the same rules but for MIN_WORDS_KEPT,
// which counts the running text alone. What a graphic draws from them stays: an
// edit can take out a point, a row or the graphic, never change a figure in it,
// nor the unit printed beside one.
//
// Fewer words can still say something else, so an accepted edit is not yet a
// page that can go out: the result is read again (pipeline/approval.ts).
import type { ApprovalEdit, ApprovalField } from '../pipeline/types.js';
import { countWords, markdownBlocks, proseLines } from '../lib/markdownText.js';
import { goSlugsIn } from './contract.js';
import {
  graphicBlocks,
  graphicTexts,
  isTakeawaysBlock,
  mapOutsideGraphicBlocks,
  rewriteGraphicTexts,
} from './graphics.js';
import { applySentenceReplacements, type SentenceReplacement } from './sentenceReplacements.js';
import { citedSourceIndexes } from './sources.js';

/**
 * The share of the body's words that has to be left after every edit. Three
 * careful readings take out up to a tenth, so this stops only an approver that
 * is taking the page apart.
 */
const MIN_WORDS_KEPT = 0.85;

/** The parts of a page an edit may touch. Its graphics are in the body. */
export type EditableText = Record<Exclude<ApprovalField, 'graphic'>, string>;

export interface RefusedEdit extends ApprovalEdit {
  reason: string;
}

export const EDIT_REFUSED = {
  notFound: 'those words are not there, character for character, on one line of running text',
  notInGraphic: 'no title, alt or printed text in the data of a graphic has those words, character for character',
  sameLabels:
    'the graphics have more than one label that reads exactly that: cut a value of the same table row, or the title to take out the graphic',
  repeated: 'those words are there more than once: quote more of the line',
  nothing: 'it changes nothing',
  inside: 'it starts or ends inside a word or a figure, which would leave another one',
  lineBreak: 'it adds a line break',
  figure: 'it adds a figure the original does not have',
  amount: 'it adds an amount in words, or "am" or "pm", the original does not have',
  negation:
    'it leaves words without the "not" or "no" they had, or under one they did not have, which turns the sentence round',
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
  emptyTakeaways: 'it leaves too little of the key takeaways',
  unit: 'it changes the unit of a drawn figure: cut the unit whole to take out what it measures',
  tooMuch: 'with it, more than 15% of the article would be gone',
} as const;

const HAS_WORDS = /[\p{L}\p{N}]/u;
/** A capitalised word, or one mixing letters and digits: "Bunnings", "IP67". */
const NAME = /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}\p{N}]*|\p{L}+\d[\p{L}\p{N}]*)/gu;
/** A figure with its sign and whatever is written onto it: "24.95", "+6.5", ".650", "40%", "7pm". "IP67" is a name and "[7]" a citation marker. */
const FIGURE = /(?<![\p{L}\p{N}[])(?:(?<![^\s(|*])[+−-])?\.?\p{N}(?:[\p{L}\p{N}.,:%]*[\p{L}\p{N}%])?/gu;
const AMOUNT =
  /(?<!\p{L})(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|billion|trillion|dozen|half|quarter|second|third|(?:four|fif|six|seven|eigh|nin|ten|eleven|twelf)th|double|triple|twice|[ap]m)s?(?!\p{L})/giu;
/** As often a pronoun as an amount, so these count only in the place of one: "two days" said as "one day". */
const ONE = /(?<!\p{L})(?:one|once|first|single)(?!\p{L})/giu;
/** Plain words a shorter sentence can open with, whether or not the page has them without a capital. */
const OPENERS = ['we', 'it', 'they', 'this', 'these', 'there', 'some', 'most', 'what', 'how', 'who', 'when', 'where', 'why'];
const NEGATION = /^(?:not|non|no|never|none|nor|neither|nobody|nothing|nowhere|hardly|barely|scarcely|rarely|seldom)$/;
/**
 * Where the words a "not" is about end: at a stop, a dash, a table cell, ", only" or a word that opens another
 * clause, as "if" does not in "does not say if". A label such as "**Not in it:**" is about what follows it.
 */
const DENIAL_END =
  /(?:[.;!?]+["'”’)*_]*|:)(?=\s|$)|\s[-–—]\s|\||,\s*(?:only|just)\b|\b(?:and|but|except|so|because|since|while|which|unless|though|although)\b|(?<!\b(?:know|clear|sure|say|tell)\s)\bif\b/;
/** Words of three and four letters that count only where a "not" is about nothing else. Shorter ones are plain too. */
const PLAIN_WORDS =
  /^(?:the|for|has|are|was|its|can|you|any|all|had|been|have|with|from|that|this|they|your|more|than|into|\p{L}{1,2})$/u;
/** What a word ends in when it is the same word: "support", "supports", "supported". */
const WORD_ENDING = /(?:ing|ed|es|e|s)$/;
const WORD = /[\p{L}\p{N}]+/gu;
/** Whatever a reader could follow: a link's target, a tag, a word with "//" or "@" in it, a domain. */
const ADDRESS =
  /\]\([^)]*\)|<[/!\p{L}][^>]*>?|[^\s()[\]]*(?:\/\/|@)[^\s()[\]]*|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?:[^\s()[\]]*[^\s()[\].,;:!?'"])?/giu;
const LINK = /\[[^\]]*\]\([^)]*\)/g;
/** Where a link of the page leads, or a source of its graphics. */
const LINK_TARGET = /\]\([^)]*\)|https?:[^\s"<>]+/g;
const MARKER = /\[\d{1,3}\]/g;
const TRAILING_MARKERS = /^(?:\s*\[\d+\])+/;
/**
 * What a whole sentence follows: the start of a line, a list item or a table
 * cell, or a stop or a label and its markers. The stop of "p.m." or "vs." is none.
 */
const SENTENCE_BEFORE =
  /(?:^\s*(?:#{1,6}|[-*+>]|\d+[.)])?\s*|\|\s*|(?<!\.\p{L}|\bvs)[.!?:]["'”’)*_]*(?:\s*\[\d+\])*\s+)$/u;
/** The stop a sentence was cut without, with any marker before it. */
const LEFT_STOP = /^(?:\s*\[\d+\])*[.!?]+/;
/** The stop a clause was cut with: " and it costs $9.[3]". */
const CLAUSE_STOP = /(?<!\.\p{L}|\bvs)([.!?])["'”’*_]*(?:\s*\[\d+\])*\s*$/u;
/** A stop a sentence can go on after: that of "Jr." or "et al.", or the last one of a quotation. */
const LOOSE_STOP = /(?:\b(?:Jr|Sr|al|etc|Inc|Ltd|Co|St)\.|[.!?]["”’])$/u;
/** What goes on with the sentence before it. A name such as "iPhone" can start the next one. */
const GOES_ON = /^(?:[,;:]|\s+(?:\(|\p{Ll}(?!\p{Lu})))/u;
/** Where one sentence ends and the next one starts. The stop of "Jr." or "No. 4" is none here. */
const SENTENCE_BREAK = /(?<!\.\p{L}|\b(?:vs|Jr|Sr|al))(?!(?<=\bNo)\.\s*\d)[.!?]["'”’)*_]*(?:\s*\[\d+\])*\s+\S/u;
/** What joins a clause to the words before it, and to the words after it. */
const JOINT = /[\s,;:–—-]+$/;
const NEXT_JOINT = /^\s*(?:[,;:]+|[–—-]+)(?=\s)/;
/** What needs no joint before it: punctuation, a closing mark, a dash of its own, the end of the line. */
const CLOSES = /^(?:[.,;:!?)"'”’*_]|\s+[–—-]+\s|$)/;
/** A mark that stands close up to the words after it, and not to any before it. */
const OPENS = /(?:^|[\s|>–—-])["'“‘(*_]+$/;
/** The colon of a sentence that goes on after it. That of a label has its bold marks beside it. */
const AFTER_COLON = /:\s+$/;
/** The stop and the markers a sentence ends on. */
const SENTENCE_END = /(?:\s*\[\d+\]|[.!?])*\s*$/;
/**
 * An edge of an edit, written as a zero character, inside a word, a figure or a
 * domain: "jer|sey", "can|'t", "1,|250", "site|.com", "US|$450", "$9|–$12", "+|6.5",
 * "40|%".
 */
const BROKEN_WORD =
  /[\p{L}\p{N}][.,:'’/–—-]?\0[.,:'’/–—-]?\p{Sc}?[\p{L}\p{N}]|[\p{Sc}+−–-]\0\p{Sc}?\p{N}|\p{N}\0[%°]/u;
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

/**
 * The text without its citation markers, and with its contractions and every "without" read out, so that a "not" is
 * a word of its own. "No. 1" has none.
 */
const readOut = (text: string): string =>
  text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\bwon't\b/g, 'will not')
    .replace(/\b(?:can't|cannot)\b/g, 'can not')
    .replace(/n't\b/g, ' not')
    .replace(/\bwithout\b/g, 'not with')
    .replace(/\bno\.\s*(?=\d)/g, 'number ')
    .replace(MARKER, ' ');

/** The words of a text without its negations. */
function wordsBesideNot(text: string): { rest: string; negations: number } {
  const all = readOut(text).match(WORD) ?? [];
  const rest = all.filter((word) => !NEGATION.test(word));
  return { rest: rest.join(' '), negations: all.length - rest.length };
}

/** Why an edit may not change what the sentence denies; null when it does not. */
function negationRefusal({ before, after }: ApprovalEdit): string | null {
  const [was, now] = [wordsBesideNot(before), wordsBesideNot(after)];
  if (now.negations > was.negations) return EDIT_REFUSED.negated;
  return was.rest === now.rest && now.negations < was.negations ? EDIT_REFUSED.negation : null;
}

/** The words of a line by what its "not"s have to do with them. */
interface Sense {
  /** What a "not" is about: the words after it in its clause, or the one right before it at the end of one. */
  denied: string[];
  said: string[];
  /** Words of a clause that follow one another, with a "not" between the two or without. An "or" may stand for one. */
  parted: string[];
  joined: string[];
}

function senseOf(line: string): Sense {
  const sense: Sense = { denied: [], said: [], parted: [], joined: [] };
  const counts = (word: string): boolean => !NEGATION.test(word) && !PLAIN_WORDS.test(word);
  const same = (word: string): string => word.replace(/ie[sd]$/, 'y').replace(WORD_ENDING, '');
  for (const clause of readOut(line).split(DENIAL_END)) {
    const all = clause.match(WORD) ?? [];
    const not = all.findIndex((word) => NEGATION.test(word));
    const from = not === -1 ? all.length : not - (not === all.length - 1 ? 1 : 0);
    const about = all.slice(from).filter((word) => !NEGATION.test(word));
    sense.said.push(...all.slice(0, from).map(same));
    sense.denied.push(...(about.some(counts) ? about.filter(counts) : about).map(same));
    let [last, between] = ['', ''];
    for (const word of all) {
      if (word === 'or' || NEGATION.test(word)) between = word;
      if (!counts(word)) continue;
      if (between !== 'or') sense[between === '' ? 'joined' : 'parted'].push(`${last} ${same(word)}`);
      [last, between] = [same(word), ''];
    }
  }
  return sense;
}

/** Whether something in one list of a line's words went to another. */
function moves(was: Sense, now: Sense, from: keyof Sense, to: keyof Sense): boolean {
  const times = (all: readonly string[], word: string): number => all.filter((each) => each === word).length;
  return was[from].some(
    (word) => times(now[from], word) < times(was[from], word) && times(now[to], word) > times(was[to], word),
  );
}

/**
 * Whether an edit turns a sentence round: words lose the "not" they had, or the
 * one between them, and still stand there. A rewording can put its "not" before
 * other words and be right, so that is asked of a cut alone: "not cheap but
 * light" without "cheap but".
 */
function turnsRound(line: string, next: string, { after }: ApprovalEdit): boolean {
  const [was, now] = [senseOf(line), senseOf(next)];
  return (
    moves(was, now, 'denied', 'said') ||
    moves(was, now, 'parted', 'joined') ||
    (after.trim() === '' && moves(now, was, 'denied', 'said'))
  );
}

/**
 * Whether the new words have a name the original lacks. A capital is no name
 * when the page uses the word without one. An address does not: a page that
 * links to bunnings.com.au still has Bunnings for a name.
 */
function addsName({ before, after }: ApprovalEdit, page: string): boolean {
  const used = page.replace(LINK_TARGET, ' ').match(WORD) ?? [];
  const known = new Set([...OPENERS, ...(before.toLowerCase().match(WORD) ?? []), ...used]);
  return [...after.matchAll(NAME)].some(([name]) => !known.has(name.toLowerCase()));
}

/** Whether an edit starts or ends inside a word of the line. */
function splitsWord(line: string, { before }: ApprovalEdit): boolean {
  const start = line.indexOf(before);
  return [start, start + before.length].some((at) => BROKEN_WORD.test(`${line.slice(0, at)}\0${line.slice(at)}`));
}

/** Whether an edit left bold marks, quotation marks or round brackets open or round nothing, or half a link. */
function breaksPairs(line: string, next: string): boolean {
  const [was, now] = [line, next].map((text) => {
    const rest = text.replace(LINK, '').replace(MARKER, '');
    const more = (open: string, close: string): number => occurrences(rest, open) - occurrences(rest, close);
    return {
      open: [occurrences(text, '**') % 2, occurrences(rest, '"') % 2, more('“', '”'), more('(', ')')].join(' '),
      square: occurrences(rest, '[') + occurrences(rest, ']'),
      empty:
        text.split('**').filter((part, at) => at % 2 === 1 && !HAS_WORDS.test(part)).length +
        found(/\(\s*\)|""|“”|‘’|''/g, rest).length,
    };
  });
  return now.open !== was.open || now.square > was.square || now.empty > was.empty;
}

/** Why the new words may not stand for the original ones; null when they may. */
function wordingRefusal(edit: ApprovalEdit, page: string): string | null {
  const { before, after } = edit;
  if (after === before) return EDIT_REFUSED.nothing;
  if (after.includes('\n')) return EDIT_REFUSED.lineBreak;
  if (added(ADDRESS, edit)) return EDIT_REFUSED.link;
  const cited = citedSourceIndexes(before);
  if (citedSourceIndexes(after).some((marker) => !cited.includes(marker))) return EDIT_REFUSED.marker;
  if (added(FIGURE, edit)) return EDIT_REFUSED.figure;
  const lost = { ...edit, before: after, after: before };
  const swapped = added(ONE, edit) && (added(AMOUNT, lost) || added(FIGURE, lost));
  if (added(AMOUNT, edit) || swapped) return EDIT_REFUSED.amount;
  if (addsName(edit, page)) return EDIT_REFUSED.name;
  return negationRefusal(edit) ?? (after.length > before.length ? EDIT_REFUSED.longer : null);
}

/**
 * The line with the edit made. Words that are cut take their markers with them,
 * and a whole sentence its stop and the markers after that. Words that stay keep
 * theirs, and the stop they end in when the clause before it was cut with it. A
 * cut after an abbreviation such as "Ltd." counts as a whole sentence.
 */
function editedLine(line: string, { before, after }: ApprovalEdit): string {
  if (after.trim() !== '') return line.replace(before, () => after);
  // The spaces at the ends of a quote stay between the words on either side of it.
  const cut = before.trim();
  const at = line.indexOf(before) + before.indexOf(cut);
  let head = line.slice(0, at);
  let tail = line.slice(at + cut.length);
  const stop = LOOSE_STOP.test(cut) && GOES_ON.test(tail) ? '' : (cut.match(CLAUSE_STOP)?.[1] ?? '');
  const opened = OPENS.test(head);
  // The first of two sentences inside marks is a whole one. After a colon the full stop is that of the words before it.
  const whole = opened
    ? stop !== '' || LEFT_STOP.test(tail)
    : SENTENCE_BEFORE.test(head) && !(AFTER_COLON.test(head) && (stop || tail).startsWith('.'));
  if (whole) tail = tail.replace(LEFT_STOP, '');
  else {
    // What stands after a cut that runs on into another sentence are the markers of that one, which is gone.
    if (SENTENCE_BREAK.test(cut)) tail = tail.replace(/^([.!?]*)(?:\s*\[\d+\])+/, '$1');
    tail = stop + tail;
  }
  if (HAS_WORDS.test(cut.replace(MARKER, ''))) tail = tail.replace(TRAILING_MARKERS, '');

  if (whole || opened) tail = tail.replace(NEXT_JOINT, '');
  const closed = CLOSES.test(tail);
  if (closed || /^\s*\|/.test(tail)) head = head.replace(JOINT, '');
  const [left, right] = [head.trimEnd(), tail.trimStart()];
  if (left === '') return (head + right).trimEnd();
  const space = !opened && right !== tail ? ' ' : '';
  // "7 p.m." has its stop already.
  const rest = closed && /[.!?]$/.test(left) ? right.replace(/^[.!?]/, '') : right;
  return (left + space + rest).trimEnd();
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
  // A cut takes the space after a list item's number with it. An "and" that led to the next item says nothing alone.
  const body = `${next} `.replace(LIST_ITEM, '').replace(/^\s*(?:and|or)\s*$/, '');
  if (HAS_WORDS.test(body)) {
    const broken =
      lineKind(line) !== lineKind(next) ||
      (TABLE_ROW.test(line) && cells(line) !== cells(next)) ||
      breaksPairs(line, next);
    if (broken) return { reason: EDIT_REFUSED.markup };
    if (turnsRound(line, next, edit)) return { reason: EDIT_REFUSED.negation };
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

/** What the edit makes of a text that stands by itself: '' when nothing readable is left of it. */
function editText(line: string, edit: ApprovalEdit): { text: string } | { reason: string } {
  const found = occurrences(line, edit.before);
  if (found !== 1) return { reason: found === 0 ? EDIT_REFUSED.notFound : EDIT_REFUSED.repeated };
  if (splitsWord(line, edit)) return { reason: EDIT_REFUSED.inside };
  const text = editedLine(line, edit).trim();
  if (!HAS_WORDS.test(text)) return { text: '' };
  if (breaksPairs(line, text)) return { reason: EDIT_REFUSED.markup };
  if (turnsRound(line, text, edit)) return { reason: EDIT_REFUSED.negation };
  return { text };
}

function editHeadline(headline: string, edit: ApprovalEdit): { text: string } | { reason: string } {
  const result = editText(headline, edit);
  return 'text' in result && result.text === '' ? { reason: EDIT_REFUSED.emptyHeadline } : result;
}

/** Whether a text of a graphic is no sentence but a name, a day or a value. The stop of "Jr." or "7 p.m." ends none. */
const isLabel = (text: string): boolean => !CLAUSE_STOP.test(text) || LOOSE_STOP.test(text);

/**
 * What the edit makes of every graphic text that has its words: a graphic says a
 * thing in its data and again in its alt. A label is a word of other texts as
 * well, so one that is quoted whole is meant alone. `read` is the graphic texts
 * the edits were asked for on: when a label was there twice, the one an earlier
 * edit left may be the other one. `gone` is the texts that went whole, with what
 * could not do without them.
 */
function editGraphics(
  body: string,
  edit: ApprovalEdit,
  read: readonly string[],
): { text: string; gone: string[] } | { reason: string } {
  const texts = graphicTexts(body);
  if (!texts.some((text) => text.includes(edit.before))) return { reason: EDIT_REFUSED.notInGraphic };
  const labels = [read, texts].map((all) => all.filter((text) => text === edit.before && isLabel(text)).length);
  if (labels.some((count) => count > 1)) return { reason: EDIT_REFUSED.sameLabels };
  const alone = labels[1] === 1;
  const became = new Map<string, string>();
  let reason: string | null = null;
  const text = rewriteGraphicTexts(body, (printed, kind) => {
    if (alone ? printed !== edit.before : !printed.includes(edit.before)) return undefined;
    const result = editText(printed, edit);
    if ('reason' in result || (kind === 'unit' && result.text !== '')) {
      reason = 'reason' in result ? result.reason : EDIT_REFUSED.unit;
      return undefined;
    }
    became.set(printed, result.text);
    return result.text;
  });
  if (reason !== null) return { reason };
  const takeaways = (markdown: string): number => graphicBlocks(markdown).filter(isTakeawaysBlock).length;
  if (takeaways(text) < takeaways(body)) return { reason: EDIT_REFUSED.emptyTakeaways };
  if (emptySections(text) > emptySections(body)) return { reason: EDIT_REFUSED.emptyHeading };
  const left = graphicTexts(text);
  return { text, gone: texts.filter((each) => !left.includes(became.get(each) ?? each)) };
}

/** The edit in the words a reader has: the page shows a graphic as JSON, where a quotation mark is \". */
function asPrinted(edit: ApprovalEdit): ApprovalEdit {
  if (edit.field !== 'graphic') return edit;
  const [before, after] = [edit.before, edit.after].map((words) => words.replaceAll('\\"', '"'));
  return { ...edit, before, after };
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
  const read = graphicTexts(page.body);
  /** The graphic texts the edits above took out whole. */
  const gone: string[] = [];
  for (const edit of edits.map(asPrinted)) {
    const { field } = edit;
    const refuse = (reason: string): void => void refused.push({ ...edit, reason });
    if (!HAS_WORDS.test(edit.before)) {
      refuse(EDIT_REFUSED.notFound);
      continue;
    }
    // Listed twice, or a cut of words an edit above took out: there is nothing left to do. A cut takes the stop
    // and the markers along, so what is gone is known by its words alone. Words that still stand are another
    // place's: a claim is cut in each place that has it.
    const texts = field === 'graphic' ? graphicTexts(current.body) : [current[field]];
    const stands = (words: string): boolean => texts.some((text) => text.includes(words));
    const cutWords = edit.before.replace(SENTENCE_END, '');
    const isCut = edit.after.trim() === '';
    const made = applied.some((other) => {
      if (other.field !== field) return false;
      if (other.before === edit.before && other.after === edit.after) return true;
      return isCut && other.before.includes(cutWords) && !stands(cutWords);
    });
    // What a row of a graphic said went with the row. A label is meant alone: a sentence with its words is not.
    const wentAlong =
      field === 'graphic' &&
      gone.some((text) => (text === edit.before && isLabel(text)) || (text.includes(edit.before) && !stands(edit.before)));
    if (made || wentAlong) continue;
    // Of a graphic text that goes whole no words are left to lose their "not".
    const goesWhole = field === 'graphic' && isCut && texts.includes(edit.before);
    const wording = goesWhole ? null : wordingRefusal(edit, `${current.title}\n${current.dek}\n${current.body}`);
    if (wording) {
      refuse(wording);
      continue;
    }
    const result: { text: string; gone?: string[] } | { reason: string } =
      field === 'graphic'
        ? editGraphics(current.body, edit, read)
        : field === 'body'
          ? editBody(current.body, edit, leastWords)
          : editHeadline(current[field], edit);
    if ('reason' in result) {
      refuse(result.reason);
      continue;
    }
    gone.push(...(result.gone ?? []));
    current = { ...current, [field === 'graphic' ? 'body' : field]: result.text };
    applied.push(edit);
  }
  return { page: current, applied, refused };
}
