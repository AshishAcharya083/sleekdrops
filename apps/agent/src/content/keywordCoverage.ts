// Keyword coverage - whether a draft carries the keywords its plan was built
// around, where they do the most work.
//
// Deterministic, so the reviewer's verdict on it is an answer rather than an
// opinion, and so the editor can be told exactly which keyword is missing and
// where it belongs. Matching is by word, in any order, with plurals folded: a
// keyword reads as present when every word of it is in the text, so "rodriguez
// vs garcia prediction" is found in "Rodriguez v Garcia Predictions". Exact
// phrase matching would fail drafts that read naturally.
import type { KeywordPlan } from '../pipeline/types.js';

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
  'first paragraph': { missingFrom: 'the first paragraph', belongsIn: 'the first paragraph' },
  'H2 headings': { missingFrom: 'every H2 heading', belongsIn: 'at least one H2 heading' },
  body: { missingFrom: 'the body', belongsIn: 'the body, in a section that already covers it' },
};

const SECONDARY_REASON =
  'it is a related query the keyword plan targets, and a page that never uses it does not rank for it';

/** Words a keyword can drop without changing what it asks for. */
const FILLER_WORDS = new Set(['a', 'an', 'the']);

/** Spellings that mean the same thing in a keyword and a headline. */
const SAME_WORD: Record<string, string> = { v: 'vs', versus: 'vs' };

/**
 * The planned keywords the draft is missing: the primary keyword from the SEO
 * title, the first paragraph or every H2 (high severity), and any secondary
 * keyword from the whole body (medium). Empty when the draft carries them all,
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

  const seen = new Set([normalisedKey(primary)]);
  for (const keyword of plan.secondaryKeywords ?? []) {
    const wanted = keyword?.trim() ?? '';
    const key = normalisedKey(wanted);
    if (keywordWords(wanted).length === 0 || seen.has(key)) continue;
    seen.add(key);
    if (carries(draft.body, wanted)) continue;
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

function carries(text: string, keyword: string): boolean {
  const words = new Set(wordsOf(text));
  return keywordWords(keyword).every((word) => words.has(word));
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

/** The first block of prose: not a heading, a table, an image or a comment. */
function firstParagraph(body: string): string {
  const blocks = body.split(/\n\s*\n/).map((block) => block.trim());
  return blocks.find((block) => block !== '' && !/^(?:#|\||!\[|<!--)/.test(block)) ?? '';
}

function h2Headings(body: string): string[] {
  return [...body.matchAll(/^##[ \t]+(.+)$/gm)].map((match) => match[1]);
}
