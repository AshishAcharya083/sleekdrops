// Taking words out of a page that nobody reads again before it goes out.
//
// The model proposes each edit and this code decides whether it lands. An edit
// may cut a claim or reword it shorter. It may not bring anything in: no
// figure the original words lack, no name the page lacks, no link, no citation
// marker, no line break. So the worst an edit can do is remove something, and
// MIN_WORDS_KEPT bounds how much of the article may go that way.
import type { ApprovalEdit, ApprovalField } from '../pipeline/types.js';
import { countWords, markdownBlocks, proseLines } from '../lib/markdownText.js';
import { goSlugsIn } from './contract.js';
import { mapOutsideGraphicBlocks, numbersIn } from './graphics.js';
import { citedSourceIndexes } from './sources.js';

/** The share of the body's words that has to be left after every edit. */
const MIN_WORDS_KEPT = 0.9;

/** The parts of a page an edit may touch. */
export type EditableText = Record<ApprovalField, string>;

export interface RefusedEdit extends ApprovalEdit {
  reason: string;
}

export const EDIT_REFUSED = {
  notFound: 'those words are not there, character for character, on one line of running text',
  repeated: 'those words are there more than once: quote more of the line',
  lineBreak: 'it adds a line break',
  figure: 'it adds a figure the original does not have',
  name: 'it adds a name, or a capitalised word, the page does not have',
  marker: 'it adds a citation marker',
  link: 'it adds or changes a link',
  lastLink: 'it removes the only link to a product',
  longer: 'it has more words than the original',
  markup: 'it breaks the markup of the line',
  emptyHeadline: 'it leaves the title or the dek empty',
  emptyHeading: 'it leaves a heading with nothing under it',
  emptyTable: 'it leaves a table with no rows',
  tooMuch: 'the edits together would cut more than a tenth of the article',
} as const;

const HAS_WORDS = /[\p{L}\p{N}]/u;
/** A capitalised word, or one mixing letters and digits: "Bunnings", "IP67". */
const NAME = /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}\p{N}]*|\p{L}+\d[\p{L}\p{N}]*)/gu;
const LINK_TARGET = /\]\(([^)]*)\)|https?:\/\/[^\s)]+/g;
const TRAILING_MARKERS = /^(?:\s*\[\d+\])+/;
const HEADING = /^\s*#{1,6}\s/;
const TABLE_ROW = /^\s*\|/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const QUOTE = /^\s*>/;

const words = (markdown: string): number => countWords(proseLines(markdown));
const occurrences = (text: string, part: string): number => text.split(part).length - 1;
const lineKind = (line: string): number => [HEADING, TABLE_ROW, LIST_ITEM, QUOTE].findIndex((kind) => kind.test(line));
const cells = (row: string): number => occurrences(row.replaceAll('\\|', ''), '|');

function linkTargets(text: string): string[] {
  return [...text.matchAll(LINK_TARGET)].map((match) => match[1] ?? match[0]);
}

/** What the new words may not bring in; null when they bring in nothing. */
function additionRefusal({ before, after }: ApprovalEdit, page: string): string | null {
  if (after.includes('\n')) return EDIT_REFUSED.lineBreak;
  const cited = citedSourceIndexes(before);
  if (citedSourceIndexes(after).some((marker) => !cited.includes(marker))) return EDIT_REFUSED.marker;
  const figures = numbersIn(before);
  if (numbersIn(after).some((figure) => !figures.includes(figure))) return EDIT_REFUSED.figure;
  const known = new Set(page.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  if ([...after.matchAll(NAME)].some(([name]) => !known.has(name.toLowerCase()))) return EDIT_REFUSED.name;
  const targets = linkTargets(before);
  if (linkTargets(after).some((target) => !targets.includes(target))) return EDIT_REFUSED.link;
  if (countWords([after]) > countWords([before])) return EDIT_REFUSED.longer;
  return null;
}

/** The line with the edit made, its spacing closed up and the markers of a cut claim gone with it. */
function editedLine(line: string, { before, after }: ApprovalEdit): string {
  const at = line.indexOf(before);
  const head = line.slice(0, at);
  let tail = line.slice(at + before.length);
  if (after.trim() !== '') return head + after + tail;
  tail = tail.replace(TRAILING_MARKERS, '');
  if (head === '' || /\s$/.test(head)) tail = tail.trimStart();
  return (head + tail).trimEnd();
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

/** The prose with the edit made on the one line that carries it, or why it was refused. */
function editProse(prose: string, edit: ApprovalEdit): { text: string } | { reason: string } {
  const lines = prose.split('\n');
  const at = lines.findIndex((line) => line.includes(edit.before));
  const line = lines[at];
  const next = editedLine(line, edit);
  const body = next.replace(LIST_ITEM, '');
  if (HAS_WORDS.test(body)) {
    const broken =
      lineKind(line) !== lineKind(next) ||
      (TABLE_ROW.test(line) && cells(line) !== cells(next)) ||
      occurrences(line, '**') % 2 !== occurrences(next, '**') % 2;
    if (broken) return { reason: EDIT_REFUSED.markup };
    lines[at] = next;
    return { text: lines.join('\n') };
  }
  // Nothing readable is left of the line, so the line goes.
  if (HEADING.test(line)) return { reason: EDIT_REFUSED.emptyHeading };
  // A header row, its rule and one row are the least a table can be.
  if (TABLE_ROW.test(line) && (tableRows(lines, at) <= 3 || !TABLE_ROW.test(lines[at - 1] ?? ''))) {
    return { reason: EDIT_REFUSED.emptyTable };
  }
  const alone = !(lines[at - 1] ?? '').trim() && !(lines[at + 1] ?? '').trim();
  lines.splice(at, alone && at + 1 < lines.length ? 2 : 1);
  return { text: lines.join('\n') };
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
    const edited = editProse(prose, edit);
    if ('text' in edited) return edited.text;
    reason = edited.reason;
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
  const text = editedLine(headline, edit).trim();
  return HAS_WORDS.test(text) ? { text } : { reason: EDIT_REFUSED.emptyHeadline };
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
    if (!HAS_WORDS.test(edit.before) || edit.before.includes('\n')) {
      refuse(EDIT_REFUSED.notFound);
      continue;
    }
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
