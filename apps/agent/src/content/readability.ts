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
// A shape that opens with Key takeaways is also held to it here: the
// key-takeaways graphic first, or the heading and list a draft written before
// graphics carries, then short points either way.
import { excerpt } from '../lib/excerpt.js';
import {
  countWords,
  FAQ_HEADING,
  type MarkdownBlock,
  markdownBlocks,
  normaliseBreaks,
  proseLines,
  SENTENCE_BOUNDARY,
} from '../lib/markdownText.js';
import type { ArticleShape, ShapeSection } from './shapes.js';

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
  /** The fewest points the graphic is drawn with: edits may cut it down to this many. */
  leastPoints: 2,
  maxPoints: 5,
  pointWords: 25,
} as const;

/** The section a shape opens with to ask for Key takeaways. */
export const KEY_TAKEAWAYS_SECTION: ShapeSection = {
  kind: KEY_TAKEAWAYS.kind,
  label: KEY_TAKEAWAYS.heading,
  required: true,
  slot: 'open',
  purpose: `The key-takeaways graphic titled "${KEY_TAKEAWAYS.heading}", with ${KEY_TAKEAWAYS.minPoints}-${KEY_TAKEAWAYS.maxPoints} points of at most ${KEY_TAKEAWAYS.pointWords} words each: the facts and the judgement the piece goes on to support, nothing it does not.`,
  carriesAnswer: false,
};

/** How a shape that opens with Key takeaways tells the writer to start. */
export const KEY_TAKEAWAYS_OPENING = `Open with the "${KEY_TAKEAWAYS.heading}" box, the key-takeaways graphic of
${KEY_TAKEAWAYS.minPoints}-${KEY_TAKEAWAYS.maxPoints} short points, before any paragraph.`;

/** A shape that keeps its own opening for the prose but starts with Key takeaways first. */
export function withTakeawaysOpening(shape: ArticleShape): ArticleShape {
  if (opensWithTakeaways(shape)) return shape;
  return {
    ...shape,
    openingStyle: `${KEY_TAKEAWAYS_OPENING} Then open the prose like this:\n${shape.openingStyle}`,
    sections: [KEY_TAKEAWAYS_SECTION, ...shape.sections],
  };
}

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
  /**
   * The points of the key-takeaways graphic the draft opens with, as the
   * graphic catalogue reads them (openingTakeawayPoints); null or absent when
   * it opens with none.
   */
  openingTakeawayPoints?: readonly string[] | null;
}

/** How much of a paragraph or point a problem quotes, so the editor can find it. */
const QUOTED_TEXT_CHARS = 60;

/** Everything the draft breaks, in the order a reader meets it. */
export function readabilityProblems(markdown: string, options: ReadabilityOptions): ReadabilityProblem[] {
  const list = markdownBlocks(normaliseBreaks(markdown).split('\n'), proseLines(markdown));
  return [
    ...(options.opensWithTakeaways ? takeawaysProblems(list, options.openingTakeawayPoints ?? null) : []),
    ...longParagraphs(list),
    ...unbrokenRuns(list),
  ].sort((a, b) => a.line - b.line);
}

/** Whether a shape asks for the Key takeaways opening. */
export function opensWithTakeaways(shape: { sections: ReadonlyArray<{ kind: string }> } | null | undefined): boolean {
  return shape?.sections[0]?.kind === KEY_TAKEAWAYS.kind;
}

/** Whether a heading's title is the Key takeaways heading, however it is cased or punctuated. */
export function isTakeawaysHeading(title: string): boolean {
  return title.replace(/[*_:]/g, '').trim().toLowerCase() === KEY_TAKEAWAYS.heading.toLowerCase();
}

function longParagraphs(list: MarkdownBlock[]): ReadabilityProblem[] {
  const { paragraphWords, paragraphSentences } = READABILITY_LIMITS;
  return list
    .filter((block) => block.kind === 'paragraph')
    .flatMap((block) => {
      const { words } = block;
      const sentences = sentenceCount(block.text);
      if (words <= paragraphWords && sentences <= paragraphSentences) return [];
      return [
        {
          kind: 'long-paragraph' as const,
          line: block.line,
          message: `the paragraph at line ${block.line} runs ${sentences} sentences and ${words} words ("${quoted(block.text)}")`,
          fix: `Cut it to at most ${paragraphSentences} sentences and ${paragraphWords} words: split it, or move a set of figures, steps or options into a list or table. Keep every fact and citation marker.`,
        },
      ];
    });
}

function unbrokenRuns(list: MarkdownBlock[]): ReadabilityProblem[] {
  const limit = READABILITY_LIMITS.paragraphsBetweenBreaks;
  const problems: ReadabilityProblem[] = [];
  let run: MarkdownBlock[] = [];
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

/** The opening takeaways and the line they start on, from the graphic or from the heading and list. */
function openingTakeaways(list: MarkdownBlock[], graphicPoints: readonly string[] | null): { line: number; points: readonly string[] } | null {
  const [first, second] = list;
  if (first?.kind === 'fence' && graphicPoints !== null) return { line: first.line, points: graphicPoints };
  if (first?.kind === 'heading' && isTakeawaysHeading(first.text) && second?.kind === 'list') {
    return { line: second.line, points: second.items };
  }
  return null;
}

function takeawaysProblems(list: MarkdownBlock[], graphicPoints: readonly string[] | null): ReadabilityProblem[] {
  const { heading, minPoints, maxPoints, pointWords } = KEY_TAKEAWAYS;
  const takeaways = openingTakeaways(list, graphicPoints);
  if (!takeaways) {
    return [
      {
        kind: 'missing-takeaways',
        line: list[0]?.line ?? 1,
        message: `the draft does not open with the ${heading} graphic`,
        fix: `Start the body with the key-takeaways graphic titled "${heading}", holding ${minPoints}-${maxPoints} short points drawn from the piece, before anything else.`,
      },
    ];
  }
  const { line, points } = takeaways;
  const problems: ReadabilityProblem[] = [];
  if (points.length < minPoints || points.length > maxPoints) {
    problems.push({
      kind: 'takeaways-count',
      line,
      message: `the ${heading} list has ${points.length} point(s)`,
      fix: `Give the ${heading} list ${minPoints}-${maxPoints} points, each one the piece goes on to support.`,
    });
  }
  for (const point of points) {
    const words = countWords([point]);
    if (words > pointWords) {
      problems.push({
        kind: 'long-takeaway',
        line,
        message: `a ${heading} point runs ${words} words ("${quoted(point)}")`,
        fix: `Cut each ${heading} point to ${pointWords} words or fewer: one fact or judgement per point, with the detail left for the body.`,
      });
    }
  }
  return problems;
}

const CITATION_MARKER = /\[\d+\]/g;

function sentenceCount(text: string): number {
  // A citation marker sits between a full stop and the next sentence.
  return text
    .replace(CITATION_MARKER, '')
    .split(SENTENCE_BOUNDARY)
    .filter((sentence) => /[a-z0-9]/i.test(sentence)).length;
}

function quoted(text: string): string {
  return excerpt(text.replace(CITATION_MARKER, ''), QUOTED_TEXT_CHARS);
}
