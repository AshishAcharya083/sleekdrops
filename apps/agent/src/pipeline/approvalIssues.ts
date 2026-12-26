// What the approver has to settle, and whether its answer settles it.
//
// An answer is only words, so whatever can be looked up is looked up: the words
// an issue is about, on the page; the words that are said to carry a fact, in
// the research. An issue the answer does not mention stays open, and so does one
// whose verdict does not hold up.
import type { ApproverReply } from '../agents/approver.js';
import { ISSUE_PREFIX } from '../agents/seoReviewer.js';
import { numbersIn } from '../content/graphics.js';
import { excerpt } from '../lib/excerpt.js';
import { countWords, withoutLinkAddresses } from '../lib/markdownText.js';
import type { SeoReview } from './types.js';

/** Characters of a claim or an issue a reason quotes. */
export const REASON_CHARS = 240;

/** Fewest words that prove anything, over all the quotes: "the" and "$24.95" are in any research. */
const PROOF_WORDS = 4;

/** Issue classes about how a page is written, which never keep one from going out. */
const STYLE_PREFIXES: readonly string[] = [
  ISSUE_PREFIX.scan,
  ISSUE_PREFIX.keyword,
  ISSUE_PREFIX.readability,
  // Cleared by the assembly the article has passed since.
  ISSUE_PREFIX.assembly,
];

/** How a problem the approver found is put to it again, as an issue to settle like the review's own. */
const FOUND_PREFIX = 'Found on an earlier reading - ';

/**
 * What an issue is about, which says what can settle it:
 *  - fact: something the page states. The research or a cut settles it.
 *  - finding: what the reviewer wrote itself and called serious. It could open
 *    live pages, which are newer than the research, so the research settles none.
 *  - other: anything else.
 */
type IssueAbout = 'fact' | 'finding' | 'other';

type ReviewIssue = SeoReview['issues'][number];
type Verdict = ApproverReply['issues'][number];

/** Something the approver has to give a verdict on. */
export interface OpenIssue {
  text: string;
  /** How the reviewer would put it right; empty unless it wrote the issue itself. */
  fix: string;
  about: IssueAbout;
  /** The words of the page it is about; null when it quotes none. */
  claim: string | null;
  /** The approver's edits when it was raised; null when others may have changed the page since. */
  raisedAfter: number | null;
}

/** Each issue once, without the ones about style. */
function ofSubstance(issues: readonly ReviewIssue[]): ReviewIssue[] {
  const each = new Map(issues.map((issue) => [issue.issue, issue]));
  return [...each.values()].filter(({ issue }) => !STYLE_PREFIXES.some((prefix) => issue.startsWith(prefix)));
}

function openIssue({ issue: text, fix, severity }: ReviewIssue, raisedAfter: number | null): OpenIssue {
  if (text.startsWith(ISSUE_PREFIX.claim)) {
    const claim = /^(?:\[\w+\] )?"([\s\S]*?)"(?: - |$)/.exec(text.slice(ISSUE_PREFIX.claim.length))?.[1] ?? null;
    return { text, fix: '', about: 'fact', claim, raisedAfter };
  }
  const written = !Object.values(ISSUE_PREFIX).some((prefix) => text.startsWith(prefix));
  return {
    text,
    fix: written ? fix : '',
    about: written && severity === 'high' ? 'finding' : 'other',
    claim: null,
    raisedAfter,
  };
}

/** The issues the approver has to settle, from this review and the ones before it. */
export function issuesToSettle(review: SeoReview | null): OpenIssue[] {
  const own = ofSubstance(review?.issues ?? []);
  const earlier = ofSubstance(review?.earlierIssues ?? []).filter(({ issue }) => !own.some((other) => other.issue === issue));
  // This review read the page as it stands, so only the approver can have changed it since.
  return [...own.map((issue) => openIssue(issue, 0)), ...earlier.map((issue) => openIssue(issue, null))];
}

/** The high issues a review leaves for the ones after it, its own and the ones it was left. */
export function issuesToCarry(review: SeoReview | null): ReviewIssue[] {
  const high = [...(review?.issues ?? []), ...(review?.earlierIssues ?? [])].filter(({ severity }) => severity === 'high');
  return ofSubstance(high);
}

/** The issue as the approver reads it. */
export function asked({ text, fix, about }: OpenIssue): string {
  return `${about === 'finding' ? '[serious] ' : ''}${text}${fix ? ` Suggested fix: ${fix}` : ''}`;
}

/** The issues the next reading settles: these, and what this one found that is not among them. */
export function withFound(
  issues: readonly OpenIssue[],
  problems: ApproverReply['problems'],
  raisedAfter: number,
): OpenIssue[] {
  const known = new Set(issues.map(({ claim }) => claim !== null && asRead(claim)));
  const found = problems.filter(({ quote }) => !known.has(asRead(quote)));
  return [
    ...issues,
    ...found.map(
      ({ quote, why }): OpenIssue => ({
        text: `${FOUND_PREFIX}"${quote}" - ${why}`,
        fix: '',
        about: 'fact',
        claim: quote,
        raisedAfter,
      }),
    ),
  ];
}

const CITATION_MARKERS = /\[\d{1,3}\]/g;
const withoutMarkers = (text: string): string => text.replace(CITATION_MARKERS, '');

/** Text as a reader sees it: no markup, one case, one kind of quote mark and dash, single spaces. */
function asRead(text: string): string {
  return withoutLinkAddresses(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‛`]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\\(?=["\\/|])/g, '')
    .replace(/[*_|#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ (?=[.,;:!?)]|\[\d)/g, '')
    .trim();
}

/** Text to look words up in, with its citation markers and without. */
export interface Lookup {
  marked: string;
  plain: string;
}

export const lookup = (text: string): Lookup => ({ marked: asRead(text), plain: asRead(withoutMarkers(text)) });

/**
 * Whether the text has these words, as whole words: "7 July" is not in
 * "17 July". They count wherever in a sentence they stand, so not the stop they
 * end on. Its citation markers count only when the words have one: then it can
 * be the marker that is wrong, and gone.
 */
function says({ marked, plain }: Lookup, words: string): boolean {
  const sought = asRead(words).replace(/[.,;:!?]+$/, '');
  const text = withoutMarkers(sought) === sought ? plain : marked;
  if (sought === '') return false;
  for (let at = text.indexOf(sought); at !== -1; at = text.indexOf(sought, at + 1)) {
    const end = at + sought.length;
    const startsInside = /^[\p{L}\p{N}]/u.test(sought) && /(?:[\p{L}\p{N}]|\p{N}[.,])$/u.test(text.slice(Math.max(0, at - 2), at));
    const endsInside = /[\p{L}\p{N}]$/u.test(sought) && /^(?:[\p{L}\p{N}]|[.,]\p{N})/u.test(text.slice(end, end + 2));
    if (!startsInside && !endsInside) return true;
  }
  return false;
}

/** Whether a claim is on the page, or every part of one quoted with a gap. */
function stillSays(page: Lookup, claim: string): boolean {
  const parts = claim.split(/…|\.{3}/).filter((part) => /[\p{L}\p{N}]/u.test(part));
  return parts.length > 0 && parts.every((part) => says(page, part));
}

/** Words the quotes have besides the claim they are to prove. */
function wordsBeside(quotes: readonly string[], claim: string | null): number {
  const own = asRead(withoutMarkers(claim ?? ''));
  const beside = quotes
    .map((quote) => asRead(withoutMarkers(quote)))
    .map((quote) => (own === '' ? quote : own.includes(quote) ? '' : quote.replace(own, ' ')));
  return countWords(beside);
}

/** What a verdict is held against. */
export interface Ground {
  page: Lookup;
  research: Lookup;
  /** The approver's edits so far. */
  edits: number;
  mayEdit: boolean;
}

/**
 * What is wrong with a verdict that would settle an issue, or null when it
 * holds up. These are faults in the answer, so the approver may try again.
 */
function verdictFault(
  { about, claim, raisedAfter }: OpenIssue,
  { verdict, quotes: given, why }: Verdict,
  { page, research, edits }: Ground,
): string | null {
  const quotes = given.filter((quote) => asRead(quote) !== '');
  const named = (quote: string): string => `"${excerpt(quote, REASON_CHARS)}"`;
  switch (verdict) {
    case 'open':
      return null;
    case 'removed':
      if (claim !== null && stillSays(page, claim)) return 'called removed, but the page still says it';
      return raisedAfter !== null && edits <= raisedAfter
        ? 'called removed, but nothing has been cut since it was raised'
        : null;
    case 'cosmetic':
      if (about === 'fact') return 'called cosmetic, but it is about a fact';
      return why.trim() === '' ? 'called cosmetic, without saying why' : null;
    case 'supported': {
      if (about === 'finding') return 'called supported, but the review may have seen a page newer than the research';
      if (quotes.length === 0) return 'called supported, with no words from the research';
      const missing = quotes.find((quote) => !says(research, quote));
      if (missing) return `called supported by words the research does not have: ${named(missing)}`;
      if (countWords(quotes) < PROOF_WORDS) return 'called supported, by words too few to show it';
      const carried = quotes.flatMap(numbersIn);
      const uncarried = numbersIn(withoutMarkers(claim ?? '')).filter((figure) => !carried.includes(figure));
      return uncarried.length > 0 ? `called supported, but the words quoted do not have ${uncarried.join(', ')}` : null;
    }
    case 'derived': {
      if (about === 'finding') return 'called worked out, but the review may have seen a page newer than the research';
      if (quotes.length === 0) return 'called worked out, with nothing it is worked out from';
      const missing = quotes.find((quote) => !says(research, quote) && !says(page, quote));
      if (missing) return `called worked out from words that are not there: ${named(missing)}`;
      return why.trim() === '' || wordsBeside(quotes, claim) < PROOF_WORDS
        ? 'called worked out, without the working or what it starts from'
        : null;
    }
  }
}

/** An issue as a person reads it: the words of the page it is about, or its own. */
function named({ text, claim }: OpenIssue): string {
  if (claim === null) return excerpt(text, REASON_CHARS);
  const quoted = `"${excerpt(claim, REASON_CHARS)}"`;
  return text.startsWith(FOUND_PREFIX) ? quoted : `Not in the research: ${quoted}`;
}

/** Something that keeps the page from going out. */
export interface Blocker {
  /** In words a person can act on. */
  reason: string;
  /** The words of the page it is about; null when it quotes none. */
  quote: string | null;
  /** What was wrong with the answer, when the fault is there; null when it is in the page. */
  fault: string | null;
}

/** Everything an answer leaves standing between the page and its readers. */
export function blockersIn(reply: ApproverReply, issues: readonly OpenIssue[], ground: Ground): Blocker[] {
  const unsettled = issues.flatMap((issue, index): Blocker[] => {
    const verdicts = reply.issues.filter(({ number }) => number === index + 1);
    const open = verdicts.find(({ verdict }) => verdict === 'open');
    if (open) {
      const reason = `${named(issue)} - ${open.why.trim() || 'the approver left it open'}`;
      return [{ reason, quote: issue.claim, fault: null }];
    }
    const fault =
      verdicts.length === 0
        ? 'the approver gave no verdict on it'
        : verdicts.map((verdict) => verdictFault(issue, verdict, ground)).find((found) => found !== null);
    if (!fault) return [];
    return [{ reason: `${named(issue)} - ${fault}`, quote: issue.claim, fault: `Issue ${index + 1}: ${fault}.` }];
  });
  const found = reply.problems.map(
    ({ quote, why }): Blocker => ({ reason: `"${excerpt(quote, REASON_CHARS)}" - ${why}`, quote, fault: null }),
  );
  const [stray] = reply.issues.filter(({ number }) => number < 1 || number > issues.length);
  const outOfStep = stray ? [`it answers issue ${stray.number}, and there is none`] : [];
  const overreach = !ground.mayEdit && reply.edits.length > 0 ? ['it asks for an edit, and nothing on this page may change'] : [];
  const unexplained =
    !reply.canGoOut && unsettled.length + found.length + reply.edits.length === 0
      ? ['it says the page cannot go out, and lists nothing that keeps it from going out']
      : [];
  return [
    ...unsettled,
    ...found,
    ...[...outOfStep, ...overreach, ...unexplained].map(
      (fault): Blocker => ({ reason: `The approver's answer cannot be relied on: ${fault}.`, quote: null, fault: `The answer: ${fault}.` }),
    ),
  ];
}

/** What is left of the blockers after an edit: a cut settles one whose words were on the page and are no longer. */
export function leftAfter(blockers: readonly Blocker[], before: Lookup, after: Lookup): Blocker[] {
  return blockers.filter(({ quote }) => quote === null || !stillSays(before, quote) || stillSays(after, quote));
}

/**
 * A blocker whose words are cut, as the closing check is asked about it. A
 * figure of it that is still on the page is pointed out: it can be the claim
 * again, in the dek or a chart, or a sum the page works out by itself.
 */
export function pointToCheck({ reason, quote }: Blocker, page: Lookup, research: Lookup): string {
  const printed = numbersIn(page.plain);
  const researched = numbersIn(research.plain);
  const left = numbersIn(withoutMarkers(quote ?? '')).filter((figure) => printed.includes(figure) && !researched.includes(figure));
  return left.length > 0 ? `${reason} (The page still has ${left.join(', ')}, and the research does not.)` : reason;
}
