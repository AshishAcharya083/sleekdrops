// Keyword coverage - whether a draft carries the keywords its plan was built
// around, where they do the most work.
//
// Deterministic, so the reviewer's verdict on it is an answer rather than an
// opinion, and so the editor can be told exactly which keyword is missing and
// where it belongs. Matching is by word, in any order, with plurals folded: a
// keyword reads as present when every word of it sits within a few words of
// the others in one block of the draft, so "rodriguez vs garcia prediction" is
// found in "Rodriguez v Garcia Predictions". Exact phrase matching would fail
// drafts that read naturally; matching words anywhere in the text would pass
// a long-tail keyword whose words the topic scatters through every section.
import type { KeywordPlan } from '../pipeline/types.js';
import { isTakeawaysHeading } from './readability.js';

/** Where a planned keyword was looked for and not found. */
export type KeywordPlacement = 'SEO title' | 'first paragraph' | 'H2 headings' | 'body';

/** One planned keyword the draft does not carry where it should. */
export interface KeywordGap {
  keyword: string;
  kind: 'primary' | 'secondary';
  placement: KeywordPlacement;
  /** The placement as the editor is told it: "the SEO title", "every H2 heading". */
  missingFrom: string;
  belongsIn: string;
  severity: 'high' | 'medium';
  /** Why the keyword belongs there, for the editor. */
  reason: string;
}

/** The part of a keyword plan the check reads. */
export type KeywordCoveragePlan = Pick<KeywordPlan, 'primaryKeyword' | 'secondaryKeywords'>;

export interface KeywordCoverageDraft {
  seoTitle: string;
  /** The markdown body. */
  body: string;
}

const PRIMARY_REASONS: Record<Exclude<KeywordPlacement, 'body'>, string> = {
  'SEO title':
    'it is the query this piece is built to rank for, and the title is the strongest signal a search engine reads of what the page answers',
  'first paragraph':
    'search engines and AI answers judge what a page is about from its opening, and a reader who searched for it should see it answered at once',
  'H2 headings':
    'at least one section heading should name it, so the page structure says what it answers and a generative engine can lift that section',
};

const PLACEMENT_WORDING: Record<KeywordPlacement, { missingFrom: string; belongsIn: string }> = {
  'SEO title': { missingFrom: 'the SEO title', belongsIn: 'the SEO title' },
  'first paragraph': {
    missingFrom: 'the first paragraph',
    belongsIn: 'the first paragraph of prose, below any Key takeaways list',
  },
  'H2 headings': { missingFrom: 'every H2 heading', belongsIn: 'at least one H2 heading' },
  body: { missingFrom: 'the body', belongsIn: 'the body, in a section that already covers it' },
};

const SECONDARY_REASON =
  'it is a related query the keyword plan targets, and a page that never uses it does not rank for it';

/** Words a keyword can drop without changing what it asks for. */
const FILLER_WORDS = new Set(['a', 'an', 'the']);

/** Spellings that mean the same thing in a keyword and a headline. */
const SAME_WORD: Record<string, string> = { v: 'vs', versus: 'vs' };

/** How many other words may sit among a keyword's own and it still reads as that keyword. */
const KEYWORD_WINDOW_SLACK = 3;

/** A block that opens with a list item. */
const LIST_BLOCK = /^(?:[-*+]|\d+[.)])\s/;

/** A markdown line that is a block of its own even without a blank line around it. */
const STANDALONE_LINE = /^(?:#{1,6}\s|\||[-*+]\s|\d+[.)]\s)/;

/**
 * The planned keywords the draft is missing: the primary keyword from the SEO
 * title, the first paragraph or every H2 (high severity), and any secondary
 * keyword no block of the body carries (medium). Empty when the draft carries them all,
 * or when there is no plan to check against.
 */
export function keywordGaps(
  plan: KeywordCoveragePlan | null | undefined,
  draft: KeywordCoverageDraft,
): KeywordGap[] {
  if (!plan) return [];
  const gaps: KeywordGap[] = [];
  const primary = plan.primaryKeyword?.trim() ?? '';

  if (keywordWords(primary).length > 0) {
    const places: Array<[Exclude<KeywordPlacement, 'body'>, string[]]> = [
      ['SEO title', [draft.seoTitle]],
      ['first paragraph', [firstParagraph(draft.body)]],
      ['H2 headings', h2Headings(draft.body)],
    ];
    for (const [placement, texts] of places) {
      if (texts.some((text) => carries(text, primary))) continue;
      gaps.push({
        keyword: primary,
        kind: 'primary',
        placement,
        ...PLACEMENT_WORDING[placement],
        severity: 'high',
        reason: PRIMARY_REASONS[placement],
      });
    }
  }

  const bodyBlocks = textBlocks(draft.body);
  const seen = new Set([normalisedKey(primary)]);
  for (const keyword of plan.secondaryKeywords ?? []) {
    const wanted = keyword?.trim() ?? '';
    const key = normalisedKey(wanted);
    if (keywordWords(wanted).length === 0 || seen.has(key)) continue;
    seen.add(key);
    if (bodyBlocks.some((block) => carries(block, wanted))) continue;
    gaps.push({
      keyword: wanted,
      kind: 'secondary',
      placement: 'body',
      ...PLACEMENT_WORDING.body,
      severity: 'medium',
      reason: SECONDARY_REASON,
    });
  }
  return gaps;
}

/** Whether every word of the keyword falls inside one short run of the text's words. */
function carries(text: string, keyword: string): boolean {
  const wanted = keywordWords(keyword);
  const words = wordsOf(text);
  const window = wanted.length + KEYWORD_WINDOW_SLACK;
  for (let start = 0; start < words.length; start++) {
    const run = new Set(words.slice(start, start + window));
    if (wanted.every((word) => run.has(word))) return true;
  }
  return false;
}

function keywordWords(keyword: string): string[] {
  return wordsOf(keyword).filter((word) => !FILLER_WORDS.has(word));
}

function normalisedKey(keyword: string): string {
  return keywordWords(keyword).join(' ');
}

function wordsOf(text: string): string[] {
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

/**
 * The first block of prose: not a heading, a table, an image, a comment or a
 * fenced block (the Key takeaways graphic a shape opens with is one), and not
 * the Key takeaways list an older draft opens with, which is a summary of the
 * piece rather than its opening.
 */
function firstParagraph(body: string): string {
  const blocks = body.split(/\n\s*\n/).map((block) => block.trim());
  let underTakeaways = false;
  for (const block of blocks) {
    const heading = /^#{1,6}\s+(.*)/.exec(block);
    if (heading) {
      underTakeaways = isTakeawaysHeading(heading[1]);
      continue;
    }
    if (block === '' || /^(?:\||!\[|<!--|```)/.test(block)) continue;
    if (underTakeaways && LIST_BLOCK.test(block)) continue;
    return block;
  }
  return '';
}

/** The body as its paragraphs, headings, list items and table rows, each one block. */
function textBlocks(body: string): string[] {
  const blocks: string[] = [];
  let paragraph: string[] = [];
  const endParagraph = (): void => {
    if (paragraph.length > 0) blocks.push(paragraph.join(' '));
    paragraph = [];
  };
  for (const line of body.split('\n').map((text) => text.trim())) {
    if (line !== '' && !STANDALONE_LINE.test(line)) {
      paragraph.push(line);
      continue;
    }
    endParagraph();
    if (line !== '') blocks.push(line);
  }
  endParagraph();
  return blocks;
}

function h2Headings(body: string): string[] {
  return [...body.matchAll(/^##[ \t]+(.+)$/gm)].map((match) => match[1]);
}
