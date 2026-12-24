// The readability check: a draft that reads as a wall of text goes back for a
// rewrite, on every platform.
//
// Measured, never judged, so the editor is told exactly which paragraph runs
// long and where a run of prose needs breaking up. A list, a table or a fenced
// graphic block breaks a run; a heading does not, because heading after
// heading of long paragraphs is the wall this check exists to catch. The FAQ
// is the one exception: each answer sits under its own question, which the
// site builds FAQPage markup from, so its answers are not counted as a run.
//
// A shape that opens with Key takeaways is also held to it here: the heading
// first, then a list of short points.
import { countWords, FAQ_HEADING, proseLines, SENTENCE_BOUNDARY } from './slop.js';

/** Every threshold the check gates on. The writer and editor prompts quote the same numbers. */
export const READABILITY_LIMITS = {
  paragraphWords: 90,
  paragraphSentences: 4,
  /** Prose paragraphs allowed in a row before a list, table or graphic has to break them up. */
  paragraphsBetweenBreaks: 4,
} as const;

/** The opening list a takeaways shape starts with. */
export const KEY_TAKEAWAYS = {
  /** The section kind a shape opens with to ask for it. */
  kind: 'key-takeaways',
  heading: 'Key takeaways',
  minPoints: 3,
  maxPoints: 5,
  pointWords: 25,
} as const;

export type ReadabilityProblemKind =
  | 'long-paragraph'
  | 'unbroken-run'
  | 'missing-takeaways'
  | 'takeaways-count'
  | 'long-takeaway';

export interface ReadabilityProblem {
  kind: ReadabilityProblemKind;
  /** 1-based line of the draft the problem starts on. */
  line: number;
  message: string;
  fix: string;
}

export interface ReadabilityOptions {
  /** The draft's shape opens with a Key takeaways list. */
  opensWithTakeaways: boolean;
}

type BlockKind = 'heading' | 'paragraph' | 'list' | 'table' | 'fence' | 'quote' | 'rule';

interface Block {
  kind: BlockKind;
  /** 1-based line the block starts on. */
  line: number;
  /** Prose text: a heading's title, a paragraph's text; empty for the rest. */
  text: string;
  /** Heading level, 0 for everything else. */
  level: number;
  /** One entry per item, for a list. */
  items: string[];
}

/** Everything the draft breaks, in the order a reader meets it. */
export function readabilityProblems(markdown: string, options: ReadabilityOptions): ReadabilityProblem[] {
  const list = blocks(markdown);
  return [
    ...(options.opensWithTakeaways ? takeawaysProblems(list) : []),
    ...longParagraphs(list),
    ...unbrokenRuns(list),
  ].sort((a, b) => a.line - b.line);
}

/** Whether a shape asks for the Key takeaways opening. */
export function opensWithTakeaways(shape: { sections: ReadonlyArray<{ kind: string }> } | null | undefined): boolean {
  return shape?.sections[0]?.kind === KEY_TAKEAWAYS.kind;
}

function longParagraphs(list: Block[]): ReadabilityProblem[] {
  const { paragraphWords, paragraphSentences } = READABILITY_LIMITS;
  return list
    .filter((block) => block.kind === 'paragraph')
    .flatMap((block) => {
      const words = countWords([block.text]);
      const sentences = sentenceCount(block.text);
      if (words <= paragraphWords && sentences <= paragraphSentences) return [];
      return [
        {
          kind: 'long-paragraph' as const,
          line: block.line,
          message: `the paragraph at line ${block.line} runs ${sentences} sentences and ${words} words ("${opening(block.text)}")`,
          fix: `Cut it to at most ${paragraphSentences} sentences and ${paragraphWords} words: split it, or move a set of figures, steps or options into a list or table. Keep every fact and citation marker.`,
        },
      ];
    });
}

function unbrokenRuns(list: Block[]): ReadabilityProblem[] {
  const limit = READABILITY_LIMITS.paragraphsBetweenBreaks;
  const problems: ReadabilityProblem[] = [];
  let run: Block[] = [];
  const close = () => {
    if (run.length > limit) {
      const first = run[0].line;
      problems.push({
        kind: 'unbroken-run',
        line: first,
        message: `${run.length} paragraphs in a row from line ${first} with no list, table or graphic between them`,
        fix: `Break the run so no more than ${limit} paragraphs follow each other: turn the steps, figures, options or reasons in it into a bulleted or numbered list, or a table. Headings alone do not break it.`,
      });
    }
    run = [];
  };
  let inFaq = false;
  for (const block of list) {
    if (block.kind === 'heading' && block.level <= 2) {
      inFaq = FAQ_HEADING.test(block.text);
      if (inFaq) close();
    }
    if (block.kind === 'paragraph' && !inFaq) run.push(block);
    else if (block.kind === 'list' || block.kind === 'table' || block.kind === 'fence') close();
  }
  close();
  return problems;
}

function takeawaysProblems(list: Block[]): ReadabilityProblem[] {
  const { heading, minPoints, maxPoints, pointWords } = KEY_TAKEAWAYS;
  const [first, second] = list;
  const opensWithHeading =
    first?.kind === 'heading' && first.text.replace(/[*_:]/g, '').trim().toLowerCase() === heading.toLowerCase();
  if (!opensWithHeading || second?.kind !== 'list') {
    return [
      {
        kind: 'missing-takeaways',
        line: first?.line ?? 1,
        message: `the draft does not open with a "## ${heading}" heading followed by a bulleted list`,
        fix: `Start the body with "## ${heading}" and a bulleted list of ${minPoints}-${maxPoints} short points drawn from the piece, before anything else.`,
      },
    ];
  }
  const problems: ReadabilityProblem[] = [];
  if (second.items.length < minPoints || second.items.length > maxPoints) {
    problems.push({
      kind: 'takeaways-count',
      line: second.line,
      message: `the ${heading} list has ${second.items.length} point(s)`,
      fix: `Give the ${heading} list ${minPoints}-${maxPoints} points, each one the piece goes on to support.`,
    });
  }
  for (const item of second.items) {
    const words = countWords([item]);
    if (words > pointWords) {
      problems.push({
        kind: 'long-takeaway',
        line: second.line,
        message: `a ${heading} point runs ${words} words ("${opening(item)}")`,
        fix: `Cut each ${heading} point to ${pointWords} words or fewer: one fact or judgement per point, with the detail left for the body.`,
      });
    }
  }
  return problems;
}

function sentenceCount(text: string): number {
  // A citation marker sits between a full stop and the next sentence.
  return text
    .replace(/\[\d+\]/g, '')
    .split(SENTENCE_BOUNDARY)
    .filter((sentence) => /[a-z0-9]/i.test(sentence)).length;
}

function opening(text: string): string {
  const words = text.replace(/\[\d+\]/g, '').split(/\s+/).filter(Boolean);
  return words.length > 8 ? `${words.slice(0, 8).join(' ')}...` : words.join(' ');
}

const FENCE = /^\s*(?:```|~~~)/;
const HEADING = /^\s*(#{1,6})\s+(.*)$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const TABLE_ROW = /^\s*\|/;
const QUOTE = /^\s*>/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

function startsBlock(line: string): boolean {
  return [FENCE, HEADING, LIST_ITEM, TABLE_ROW, QUOTE, RULE].some((pattern) => pattern.test(line));
}

/**
 * The draft as markdown blocks. Structure is read off the raw lines, so a
 * fenced block is seen; the text comes from the same line of proseLines, which
 * drops link targets and inline code while keeping line numbers.
 */
function blocks(markdown: string): Block[] {
  const prose = proseLines(markdown);
  const raw = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  const textOf = (from: number, to: number) =>
    prose
      .slice(from, to)
      .map((line) => line.trim())
      .join(' ');
  while (i < raw.length) {
    const line = raw[i];
    const start = i;
    if (!line.trim()) {
      i += 1;
    } else if (FENCE.test(line)) {
      i += 1;
      while (i < raw.length && !FENCE.test(raw[i])) i += 1;
      i += 1;
      out.push({ kind: 'fence', line: start + 1, text: '', level: 0, items: [] });
    } else if (HEADING.test(line)) {
      i += 1;
      const [, hashes = '', title = ''] = HEADING.exec(prose[start]) ?? [];
      out.push({ kind: 'heading', line: start + 1, text: title.trim(), level: hashes.length, items: [] });
    } else if (LIST_ITEM.test(line)) {
      const items: string[] = [];
      // A list runs on through its continuation lines, and through a blank
      // line only when the next line is another item or indented under one.
      while (i < raw.length) {
        const current = raw[i];
        const next = raw[i + 1] ?? '';
        if (LIST_ITEM.test(current)) items.push(prose[i].replace(LIST_ITEM, '').trim());
        else if (current.trim() && !startsBlock(current)) items[items.length - 1] += ` ${prose[i].trim()}`;
        else if (current.trim() || !(LIST_ITEM.test(next) || /^\s+\S/.test(next))) break;
        i += 1;
      }
      out.push({ kind: 'list', line: start + 1, text: '', level: 0, items });
    } else if (TABLE_ROW.test(line) || QUOTE.test(line)) {
      const pattern = TABLE_ROW.test(line) ? TABLE_ROW : QUOTE;
      while (i < raw.length && pattern.test(raw[i])) i += 1;
      out.push({ kind: pattern === TABLE_ROW ? 'table' : 'quote', line: start + 1, text: '', level: 0, items: [] });
    } else if (RULE.test(line)) {
      i += 1;
      out.push({ kind: 'rule', line: start + 1, text: '', level: 0, items: [] });
    } else {
      i += 1;
      while (i < raw.length && raw[i].trim() && !startsBlock(raw[i])) i += 1;
      out.push({ kind: 'paragraph', line: start + 1, text: textOf(start, i), level: 0, items: [] });
    }
  }
  return out;
}
