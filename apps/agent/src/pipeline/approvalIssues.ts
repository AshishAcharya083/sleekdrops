// What the approver has to settle, and whether its answer settles it.
//
// An answer is only words, so whatever can be looked up is looked up: the words
// an issue is about, on the page; the words that are said to carry a fact, in
// the research. An issue the answer does not mention stays open, and so does one
// whose verdict does not hold up. What is called settled and cannot be seen to
// be is put to the closing check.
import type { ApproverReply } from '../agents/approver.js';
import { ISSUE_PREFIX } from '../agents/seoReviewer.js';
import { numbersIn } from '../content/graphics.js';
import { excerpt } from '../lib/excerpt.js';
import { countWords, withoutLinkAddresses } from '../lib/markdownText.js';
import type { SeoReview } from './types.js';

/** Characters of a claim or an issue a reason quotes. */
export const REASON_CHARS = 240;

/** Fewest words that prove anything, over all the quotes: "the" and "$24.95" are in any research, and on any page. */
const PROOF_WORDS = 4;

/** Whether words are enough to know again. */
const telling = (words: string): boolean => countWords([words]) >= PROOF_WORDS;

/** Issue classes about how a page is written, which never keep one from going out. */
const STYLE_PREFIXES: readonly string[] = [
  ISSUE_PREFIX.scan,
  ISSUE_PREFIX.keyword,
  ISSUE_PREFIX.readability,
  // Cleared by the assembly the article has passed since.
  ISSUE_PREFIX.assembly,
];

/**
 * What an issue is about, which says what can settle it:
 *  - fact: something the page states. The research or a cut settles it.
 *  - finding: what the reviewer wrote itself and called serious. It could open
 *    live pages, which are newer than the research, so the research settles none.
 *  - other: anything else.
 */
type IssueAbout = 'fact' | 'finding' | 'other';

type ReviewIssue = SeoReview['issues'][number];
type Problem = ApproverReply['problems'][number];
type Verdict = ApproverReply['issues'][number];

/** Something the approver has to give a verdict on. */
export interface OpenIssue {
  text: string;
  /** How the reviewer would put it right; empty unless it wrote the issue itself. */
  fix: string;
  about: IssueAbout;
  /** The claim it is about; null when it quotes none. */
  claim: string | null;
  /** What it says, for the person who settles it when the approver cannot. */
  title: string;
  /** The words it quotes that the page had when the approver was first asked about it. */
  onPage: readonly string[];
  /** The approver's edits when it was raised; null when others may have changed the page since. */
  raisedAfter: number | null;
}

// ── Looking words up ────────────────────────────────────────────────────────

const CITATION_MARKERS = /\[\d{1,3}\]/g;
const withoutMarkers = (text: string): string => text.replace(CITATION_MARKERS, '');
const straightQuotes = (text: string): string => text.replace(/[‘’‛`]/g, "'").replace(/[“”„]/g, '"');

/** Text as a reader sees it: no markup, one case, one kind of quote mark and dash, single spaces. */
function asRead(text: string): string {
  return straightQuotes(withoutLinkAddresses(text).normalize('NFKC').toLowerCase())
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

/** Whether these words are on the page, or every part of words quoted with a gap. */
function printed(page: Lookup, words: string): boolean {
  const parts = words.split(/…|\.{3}/).filter((part) => /[\p{L}\p{N}]/u.test(part));
  return parts.length > 0 && parts.every((part) => says(page, part));
}

/** What a text quotes, in double marks or single, where it is enough to know again: with `orFigure`, a date or a price too. */
function quotedIn(text: string, orFigure = false): string[] {
  const straight = straightQuotes(text);
  const double = [...straight.matchAll(/"([^"]+)"/g)];
  const single = [...straight.replace(/"[^"]+"/g, ' ').matchAll(/(?<![\p{L}\p{N}])'((?:[^']|'(?=[\p{L}\p{N}]))+)'(?![\p{L}\p{N}])/gu)];
  return [...double, ...single]
    .map(([, words]) => words)
    .filter((words) => telling(words) || (orFigure && /\p{N}/u.test(words)));
}

/** Whether an issue quotes words that can be looked for. */
const quotesWords = ({ claim, text }: OpenIssue): boolean => claim !== null || quotedIn(text).length > 0;

/** A claim without what the audit wrote around the page's words: "Table row:", "(FAQ)". */
const bare = (claim: string): string => claim.replace(/^\p{L}[\p{L} ]{0,30}: /u, '').replace(/\s*\([^()]*\)$/, '');

/** What an issue quotes: the parts of its claim, or what stands in quote marks. */
function quotedParts({ text, claim }: Pick<OpenIssue, 'text' | 'claim'>): string[] {
  return claim === null ? quotedIn(text) : [...new Set([...bare(claim).split(' / ').map(bare), ...quotedIn(claim)])];
}

/** The words an issue quotes that this page has: a claim whole when it is there whole, or else its parts. */
function quotedOnPage(issue: Pick<OpenIssue, 'text' | 'claim'>, page: Lookup): string[] {
  if (issue.claim !== null && printed(page, issue.claim)) return [issue.claim];
  return quotedParts(issue).filter((words) => telling(words) && printed(page, words));
}

/** The issue's words that are still on the page. */
const stillThere = ({ onPage }: OpenIssue, page: Lookup): string[] => onPage.filter((words) => printed(page, words));

/**
 * What the page still has of some words: all of them or, after a cut inside
 * them, a run long enough to know again. Fewer words are one run.
 */
function leftOf(words: string, page: Lookup): string[] {
  if (printed(page, words)) return [words];
  const each = asRead(withoutMarkers(words)).split(' ');
  const runs = each.slice(0, Math.max(1, each.length + 1 - PROOF_WORDS)).map((_, at) => each.slice(at, at + PROOF_WORDS).join(' '));
  return runs.filter((run) => says(page, run)).slice(0, 1);
}

/** The figures of its claim, or of the words it quotes, that are on the page. */
function figuresLeft({ text, claim }: OpenIssue, page: Lookup): number[] {
  const onPage = numbersIn(page.plain);
  return numbersIn(withoutMarkers(claim ?? quotedIn(text, true).join('\n'))).filter((figure) => onPage.includes(figure));
}

/** Whether all it quotes was on the page and can be seen to be gone from it, to the last figure. */
function seenGone(issue: OpenIssue, page: Lookup): boolean {
  const { claim, onPage } = issue;
  const whole = onPage[0] === claim || quotedParts(issue).every((words) => onPage.includes(words));
  return onPage.length > 0 && whole && onPage.every((words) => leftOf(words, page).length === 0) && figuresLeft(issue, page).length === 0;
}

// ── What there is to settle ─────────────────────────────────────────────────

/** Each issue once, without the ones about style. */
function ofSubstance(issues: readonly ReviewIssue[]): ReviewIssue[] {
  const each = new Map(issues.map((issue) => [issue.issue, issue]));
  return [...each.values()].filter(({ issue }) => !STYLE_PREFIXES.some((prefix) => issue.startsWith(prefix)));
}

function reviewIssue({ issue: text, fix, severity }: ReviewIssue, raisedAfter: number | null, page: Lookup): OpenIssue {
  if (text.startsWith(ISSUE_PREFIX.claim)) {
    const claim = /^(?:\[\w+\] )?"([\s\S]*?)"(?: - |$)/.exec(text.slice(ISSUE_PREFIX.claim.length))?.[1] ?? null;
    const title = claim === null ? text : `Not in the research: "${excerpt(claim, REASON_CHARS)}"`;
    return { text, fix: '', about: 'fact', claim, title, onPage: claim === null ? [] : quotedOnPage({ text, claim }, page), raisedAfter };
  }
  const written = !Object.values(ISSUE_PREFIX).some((prefix) => text.startsWith(prefix));
  return {
    text,
    fix: written ? fix : '',
    about: written && severity === 'high' ? 'finding' : 'other',
    claim: null,
    title: text,
    onPage: quotedOnPage({ text, claim: null }, page),
    raisedAfter,
  };
}

/** A problem the approver found itself, to settle like the review's own. */
const foundIssue = ({ quote, why }: Problem, raisedAfter: number, page: Lookup): OpenIssue => ({
  text: `Found on an earlier reading - "${quote}" - ${why}`,
  fix: '',
  about: 'fact',
  claim: quote,
  title: `"${excerpt(quote, REASON_CHARS)}"`,
  onPage: quotedOnPage({ text: quote, claim: quote }, page),
  raisedAfter,
});

/** The issues the approver has to settle on this page, from its review and the ones before that. */
export function issuesToSettle(review: SeoReview | null, page: Lookup): OpenIssue[] {
  const own = ofSubstance(review?.issues ?? []);
  const earlier = ofSubstance(review?.earlierIssues ?? []).filter(({ issue }) => !own.some((other) => other.issue === issue));
  return [
    // Since this review only assembly has touched the page. It drops a graphic and rewords a sentence, so words
    // that are not there may have gone with it.
    ...own
      .map((issue) => reviewIssue(issue, 0, page))
      .map((issue) => (quotesWords(issue) && issue.onPage.length === 0 ? { ...issue, raisedAfter: null } : issue)),
    // An earlier count of claims names none, and this review has counted again.
    ...earlier.map((issue) => reviewIssue(issue, null, page)).filter(({ about, claim }) => about !== 'fact' || claim !== null),
  ];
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

/** The issues the next reading settles: these, and what this one found that is not about the words of one still open. */
export function withFound(
  issues: readonly OpenIssue[],
  blockers: readonly Blocker[],
  problems: readonly Problem[],
  { edits, page }: Pick<Ground, 'edits' | 'page'>,
): OpenIssue[] {
  const open = issues.filter((issue) => blockers.some((blocker) => blocker.issue === issue));
  const known = new Set(open.map(({ claim }) => claim !== null && asRead(claim)));
  const found = problems.filter(({ quote }) => !known.has(asRead(quote)));
  return [...issues, ...found.map((problem) => foundIssue(problem, edits, page))];
}

// ── Whether an answer settles it ────────────────────────────────────────────

/** What a verdict is held against. */
export interface Ground {
  page: Lookup;
  research: Lookup;
  /** The approver's edits so far, in this run. */
  edits: number;
  /** Whether one of them put other words in place of the old ones, which can say the same thing again. */
  reworded: boolean;
  /** Whether an earlier run's edits are in the page as well, made after the review or before it. */
  editedBefore: boolean;
  /** What the closing check did not clear when it was asked. */
  refused: readonly (OpenIssue | null)[];
  mayEdit: boolean;
}

/** Words the quotes have besides the claim they are to prove. */
function wordsBeside(quotes: readonly string[], claim: string | null): number {
  const own = asRead(withoutMarkers(claim ?? ''));
  const beside = quotes
    .map((quote) => asRead(withoutMarkers(quote)))
    .map((quote) => (own === '' ? quote : own.includes(quote) ? '' : quote.replace(own, ' ')));
  return countWords(beside);
}

/**
 * What is wrong with a verdict that would settle an issue, or null when it
 * holds up. These are faults in the answer, so the approver may try again.
 */
function verdictFault(issue: OpenIssue, { verdict, quotes: given, why }: Verdict, ground: Ground): string | null {
  const { about, claim, onPage, raisedAfter } = issue;
  const { page, research } = ground;
  const quotes = given.filter((quote) => asRead(quote) !== '');
  const named = (quote: string): string => `"${excerpt(quote, REASON_CHARS)}"`;
  const saysStill = ([words]: readonly string[]): string => `the page still says ${words === claim ? 'it' : named(words)}`;
  switch (verdict) {
    case 'open':
      return null;
    case 'removed': {
      const left = stillThere(issue, page);
      // Two cases are for the closing check: some of the words are gone, which may have been the wrong ones, and
      // all are left of what an earlier review called serious, which the editor may have put right around them.
      const standing = about === 'fact' || (about === 'finding' && raisedAfter !== null);
      if (standing && left.length > 0 && left.length === onPage.length) return `called removed, but ${saysStill(left)}`;
      const uncut = raisedAfter !== null && ground.edits <= raisedAfter && !ground.editedBefore;
      return uncut ? 'called removed, but nothing has been cut since it was raised' : null;
    }
    case 'cosmetic': {
      if (about === 'fact') return 'called cosmetic, but it is about a fact';
      const left = [...onPage.flatMap((words) => leftOf(words, page)), ...quotedIn(issue.text, true).filter((words) => printed(page, words))];
      if (about === 'finding' && left.length > 0) return `called cosmetic, but the review called it serious and ${saysStill(left)}`;
      return why.trim() === '' ? 'called cosmetic, without saying why' : null;
    }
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

const verdictsOn = (reply: ApproverReply, index: number): Verdict[] => reply.issues.filter(({ number }) => number === index + 1);

/** Something that keeps the page from going out. */
export interface Blocker {
  /** What it is about; null when it is the page as a whole or, with a fault, the answer itself. */
  issue: OpenIssue | null;
  /** Why it does; empty when the closing check has still to say. */
  why: string;
  /** What was wrong with the answer, when the fault is there; null when it is in the page. */
  fault: string | null;
}

const because = (title: string, why: string): string => (why ? `${title} - ${why}` : title);

/** A blocker in a line a person can act on. */
export function reasonOf({ issue, why, fault }: Blocker): string {
  if (issue === null) return fault === null ? why : `The approver's answer cannot be relied on: ${why}.`;
  return because(issue.claim === null ? excerpt(issue.title, REASON_CHARS) : issue.title, why);
}

/** Everything an answer leaves standing between the page and its readers. */
export function blockersIn(reply: ApproverReply, issues: readonly OpenIssue[], ground: Ground): Blocker[] {
  const unsettled = issues.flatMap((issue, index): Blocker[] => {
    const verdicts = verdictsOn(reply, index);
    const open = verdicts.find(({ verdict }) => verdict === 'open');
    if (open) return [{ issue, why: open.why.trim() || 'the approver left it open', fault: null }];
    const fault =
      verdicts.length === 0
        ? 'the approver gave no verdict on it'
        : verdicts.map((verdict) => verdictFault(issue, verdict, ground)).find((found) => found !== null);
    return fault ? [{ issue, why: fault, fault: `Issue ${index + 1}: ${fault}.` }] : [];
  });
  const found = reply.problems.map(
    (problem): Blocker => ({ issue: foundIssue(problem, ground.edits, ground.page), why: problem.why, fault: null }),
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
    ...[...outOfStep, ...overreach, ...unexplained].map((why): Blocker => ({ issue: null, why, fault: `The answer: ${why}.` })),
  ];
}

/**
 * What the answer calls settled and nobody can see is, beside what holds the
 * page already. Any of these can be right, so they do not hold the page: the
 * closing check reads it for them. The words of the research can be about
 * another product, and a new wording can say the same thing again. Only words
 * that were on the page and were cut from it, with no figure of theirs left, can
 * be seen to be gone. What the review did not call serious is asked about when
 * it is called removed and all the words it quotes still stand. What the closing
 * check has refused before is always asked about again.
 */
export function unconfirmed(
  reply: ApproverReply,
  issues: readonly OpenIssue[],
  blockers: readonly Blocker[],
  { page, reworded, refused }: Ground,
): Blocker[] {
  const unseen = issues.filter((issue, index) => {
    if (blockers.some((blocker) => blocker.issue === issue)) return false;
    if (refused.includes(issue)) return true;
    const { about, onPage } = issue;
    if (about !== 'other') return reworded || !seenGone(issue, page);
    const removed = verdictsOn(reply, index).some(({ verdict }) => verdict === 'removed');
    return removed && onPage.length > 0 && stillThere(issue, page).length === onPage.length;
  });
  return unseen.map((issue) => ({ issue, why: '', fault: null }));
}

/**
 * Whether the last cuts may have settled a blocker: it quotes words, and none of
 * them still stand that are enough to know again. "$299" can stand there for
 * something else.
 */
export function maybeCut({ issue }: Blocker, page: Lookup): boolean {
  return issue !== null && quotesWords(issue) && !stillThere(issue, page).some(telling);
}

/** A blocker as the closing check is asked about it, with any figure of its claim that only the page has. */
export function pointToCheck(blocker: Blocker, page: Lookup, research: Lookup): string {
  const { issue, why, fault } = blocker;
  if (issue === null) return `Said of the page as a whole: ${why}`;
  const researched = numbersIn(research.plain);
  const left = issue.claim === null ? [] : figuresLeft(issue, page).filter((figure) => !researched.includes(figure));
  const hint = left.length > 0 ? ` (The page still has ${left.join(', ')}, and the research does not.)` : '';
  // The issue's own text says why it was raised, when nothing has been said about the page since.
  return `${why && fault === null ? because(issue.title, why) : issue.text}${hint}`;
}
