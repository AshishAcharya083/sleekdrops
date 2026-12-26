// The approve stage: whether an article goes out without a person.
//
// The approver (agents/approver.ts) reads the page and answers; this module
// decides what the answer comes to. It fails closed. An issue the approver does
// not mention stays open, and so does a problem it found itself. A quote that is
// not where it says it is counts for nothing, and an answer that cannot be used
// holds the article. What can be fixed by taking words out is fixed that way
// (content/cuts.ts), and the page is then assembled and read again from the top.
// The last reading's cuts are made too: the page goes out after them when every
// one was made and nothing that reading found is left, and waits for a person
// otherwise.
import { runAssembler, type AssembledArticle, articleHeroAlt, AssemblyValidationError } from '../agents/assembler.js';
import {
  type ApproverInput,
  type ApproverReply,
  type Evidence,
  type PrintedPage,
  runApprover,
} from '../agents/approver.js';
import type { PromptContext } from '../agents/context.js';
import { ISSUE_PREFIX, MAX_CLAIM_ISSUES } from '../agents/seoReviewer.js';
import { stripComplianceFooter } from '../content/compliance.js';
import { applyCuts, type EditableText } from '../content/cuts.js';
import { numbersIn } from '../content/graphics.js';
import type { ArticleSource } from '../content/sources.js';
import { excerpt } from '../lib/excerpt.js';
import { plural } from '../lib/plural.js';
import { UnusableJsonError, type UsageTracker } from '../llm/index.js';
import type {
  ApprovalDecision,
  ApprovalEdit,
  ArticleApproval,
  ArticleRow,
  ProductOffer,
  ResearchDossier,
  SeoReview,
} from './types.js';

/** Times the approver may answer. A fresh reading nearly always finds one more thing to cut, so it has to end somewhere. */
const MAX_READINGS = 3;

/** Characters of a claim or an issue a reason quotes. */
const REASON_CHARS = 240;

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

/** Issue classes about what a page says, which only the research or a cut can settle. */
const FACT_PREFIXES: readonly string[] = [ISSUE_PREFIX.claim, FOUND_PREFIX];

type ReviewIssue = SeoReview['issues'][number];

export interface ApprovalResult {
  approval: ArticleApproval;
  /** The article with its edits made and assembled again; null when nothing was changed. */
  edited: { article: ArticleRow; assembled: AssembledArticle } | null;
}

export interface ApprovalDeps {
  read?: typeof runApprover;
  assemble?: typeof runAssembler;
}

/** The issues the approver has to settle, from this review and the ones before it. */
export function issuesToSettle(review: SeoReview | null): string[] {
  const raised = [...(review?.issues ?? []), ...(review?.earlierIssues ?? [])].map((issue) => issue.issue);
  return [...new Set(raised)].filter((issue) => !STYLE_PREFIXES.some((prefix) => issue.startsWith(prefix)));
}

/** The high issues a review leaves for the ones after it, its own and the ones it was left. */
export function issuesToCarry(review: SeoReview | null): ReviewIssue[] {
  const high = [...(review?.issues ?? []), ...(review?.earlierIssues ?? [])].filter(
    (issue) => issue.severity === 'high' && !STYLE_PREFIXES.some((prefix) => issue.issue.startsWith(prefix)),
  );
  return [...new Map(high.map((issue) => [issue.issue, issue])).values()];
}

/** What the review found that no amount of cutting puts right. */
function beyondCutting(review: SeoReview | null): string[] {
  if (!review || review.pass) return [];
  const { competitorDelta: delta, positionCheck: position, claimAudit: audit } = review;
  return [
    ...(delta && (delta.verdict === 'adds-nothing' || delta.additions.length === 0)
      ? ['the review found nothing in it that the top search results do not already say']
      : []),
    ...(position && !position.takesStance ? ['the review found that it takes no position'] : []),
    ...(audit && audit.checked === 0 ? ['the review found no fact in it that could be checked'] : []),
    ...(audit && audit.unsupported > MAX_CLAIM_ISSUES
      ? [`the review found ${audit.unsupported} facts the research does not support, too many to cut one by one`]
      : []),
  ];
}

/** Text as a quote is looked up in it: one case, one kind of quote mark and dash, single spaces. */
function comparable(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‛`]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\\(?=["\\/])/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function evidenceOf(dossier: ResearchDossier | null): Evidence | null {
  if (!dossier) return null;
  const { keywords: _keywords, faqIdeas: _faqIdeas, sufficiency: _sufficiency, ...evidence } = dossier;
  return evidence;
}

function leaves(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'object') return Object.values(value).flatMap(leaves);
  return [String(value)];
}

function printedPage(article: ArticleRow, ctx: PromptContext): PrintedPage {
  const frontmatter = article.frontmatter ?? {};
  const { picks, claims, launch } = frontmatter;
  return {
    title: article.outline?.seoTitle ?? article.title,
    dek: article.outline?.dek ?? '',
    body: stripComplianceFooter(article.draft_md ?? '', ctx.edition).trim(),
    tags: article.outline?.tags ?? [],
    heroAlt: articleHeroAlt(article),
    beside: { ...(picks ? { picks } : {}), ...(claims ? { claims } : {}), ...(launch ? { launch } : {}) },
    sources: (frontmatter.sources as ArticleSource[] | undefined) ?? [],
  };
}

function withEdits(article: ArticleRow, page: EditableText): ArticleRow {
  const brief = article.outline;
  return {
    ...article,
    draft_md: page.body,
    ...(brief ? { outline: { ...brief, seoTitle: page.title, dek: page.dek }, title: page.title } : {}),
  };
}

/** The words of the page an issue about a fact is about, or null for any other issue. */
function claimIn(issue: string): string | null {
  const prefix = FACT_PREFIXES.find((start) => issue.startsWith(start));
  if (prefix === undefined) return null;
  return /^(?:\[\w+\] )?"([\s\S]*?)"(?: - |$)/.exec(issue.slice(prefix.length))?.[1] ?? null;
}

/**
 * What is wrong with a verdict that would settle an issue, or null when it
 * holds up. These are faults in the answer, so the approver may try again.
 */
function verdictFault(
  issue: string,
  { verdict, quotes: given }: ApproverReply['issues'][number],
  page: string,
  research: string,
  pageChanged: boolean,
): string | null {
  const claim = claimIn(issue);
  const quotes = given.map(comparable).filter(Boolean);
  const missingFrom = (text: string): string | undefined => quotes.find((quote) => !text.includes(quote));
  switch (verdict) {
    case 'removed':
      if (claim !== null && page.includes(comparable(claim))) return 'called removed, but the page still says it';
      return issue.startsWith(FOUND_PREFIX) && !pageChanged ? 'called removed, but nothing has been cut since' : null;
    case 'supported': {
      if (quotes.length === 0) return 'called supported, with no words from the research';
      const missing = missingFrom(research);
      if (missing) return `called supported by words the research does not have: "${excerpt(missing, REASON_CHARS)}"`;
      const carried = quotes.flatMap(numbersIn);
      const uncarried = numbersIn(claim ?? '').filter((figure) => !carried.includes(figure));
      return uncarried.length > 0 ? `called supported, but the words quoted do not have ${uncarried.join(', ')}` : null;
    }
    case 'derived': {
      if (quotes.length === 0) return 'called worked out, with nothing it is worked out from';
      const missing = missingFrom(`${research} ${page}`);
      return missing ? `called worked out from words that are not there: "${excerpt(missing, REASON_CHARS)}"` : null;
    }
    case 'cosmetic':
      return FACT_PREFIXES.some((prefix) => issue.startsWith(prefix)) ? 'called cosmetic, but it is about a fact' : null;
    case 'open':
      return null;
  }
}

/** An issue as a person reads it: the claim it is about, or its own words. */
function named(issue: string): string {
  const claim = claimIn(issue);
  if (claim === null) return excerpt(issue, REASON_CHARS);
  const quoted = `"${excerpt(claim, REASON_CHARS)}"`;
  return issue.startsWith(FOUND_PREFIX) ? quoted : `Not in the research: ${quoted}`;
}

/** Everything a reader sees on the page, as quotes are looked up in it. */
function printedText({ title, dek, tags, heroAlt, body, beside }: PrintedPage): string {
  return comparable([title, dek, tags.join(' '), heroAlt ?? '', body, ...leaves(beside)].join('\n'));
}

/** Something that keeps the page from going out. */
interface Blocker {
  /** In words a person can act on. */
  reason: string;
  /** The words of the page it is about; null when it names none. */
  quote: string | null;
  /** What was wrong with the answer, when the fault is there; null when it is in the page. */
  fault: string | null;
}

function blockersIn(
  reply: ApproverReply,
  issues: readonly string[],
  printed: string,
  research: string,
  pageChanged: boolean,
): Blocker[] {
  const verdicts = new Map(reply.issues.map((verdict) => [verdict.number, verdict]));
  const unsettled = issues.flatMap((issue, index): Blocker[] => {
    const verdict = verdicts.get(index + 1);
    const about = { quote: claimIn(issue) };
    if (verdict?.verdict === 'open') {
      return [{ ...about, reason: `${named(issue)} - ${verdict.why.trim() || 'the approver left it open'}`, fault: null }];
    }
    const fault = verdict
      ? verdictFault(issue, verdict, printed, research, pageChanged)
      : 'the approver gave no verdict on it';
    return fault === null
      ? []
      : [{ ...about, reason: `${named(issue)} - ${fault}`, fault: `Issue ${index + 1}: ${fault}.` }];
  });
  const found = reply.problems.map(
    ({ quote, why }): Blocker => ({ quote, reason: `"${excerpt(quote, REASON_CHARS)}" - ${why}`, fault: null }),
  );
  return [...unsettled, ...found];
}

const reasonsOf = (blockers: readonly Blocker[]): string[] => blockers.map(({ reason }) => reason);

/** What is left of the blockers after an edit: a cut settles one whose words were on the page and are no longer. */
function leftAfter(blockers: readonly Blocker[], before: string, after: string): Blocker[] {
  return blockers.filter(({ quote }) => {
    const words = comparable(quote ?? '');
    return words === '' || !before.includes(words) || after.includes(words);
  });
}

/** Why the page waits, in one line. */
function heldBecause(reply: ApproverReply, blockers: readonly Blocker[]): string {
  if (blockers.every(({ fault }) => fault !== null)) {
    return `The approver found nothing wrong, but could not back that up on ${plural(blockers.length, 'point')}.`;
  }
  return reply.summary.trim() || blockers[0].reason;
}

/** The issues the next reading settles: these, and what this reading found that is not among them. */
function withFound(issues: readonly string[], problems: ApproverReply['problems']): string[] {
  const known = new Set(issues.map(claimIn).map((claim) => claim !== null && comparable(claim)));
  const found = problems.filter(({ quote }) => !known.has(comparable(quote)));
  return [...issues, ...found.map(({ quote, why }) => `${FOUND_PREFIX}"${quote}" - ${why}`)];
}

/**
 * Read the article and decide. Writes nothing: the caller stores the decision,
 * and the edited article with it. A usage hold and an engine fault are thrown
 * for the runner to handle, as in any other stage.
 */
export async function decideApproval(
  ctx: PromptContext,
  article: ArticleRow,
  offers: ProductOffer[],
  model: string,
  tracker: UsageTracker,
  deps: ApprovalDeps = {},
): Promise<ApprovalResult> {
  const read = deps.read ?? runApprover;
  const assemble = deps.assemble ?? runAssembler;
  let edited: ApprovalResult['edited'] = null;
  const edits: ApprovalEdit[] = [];
  const decided = (decision: ApprovalDecision, summary: string, reasons: string[] = []): ApprovalResult => ({
    approval: { decision, summary, reasons, edits, decidedAt: new Date().toISOString() },
    edited,
  });

  const unfixable = beyondCutting(article.seo_review);
  if (unfixable.length > 0) return decided('held', `Held without a reading: ${unfixable.join('; ')}.`);

  let issues = issuesToSettle(article.seo_review);
  // A person's words are theirs, and a live page is corrected by one.
  const mayEdit = !article.approval && article.pub_date === null;
  const evidence = evidenceOf(article.research);
  const research = comparable([...leaves(evidence), JSON.stringify(evidence)].join('\n'));
  let current = article;
  let page = printedPage(current, ctx);
  const fullBody = page.body;
  let notes: string[] = [];
  let pageChanged = true;

  for (let reading = 1; ; reading++) {
    const input: ApproverInput = { page, evidence, issues, mayEdit, notes };
    let reply: ApproverReply;
    try {
      reply = await read(ctx, input, model, tracker);
    } catch (err) {
      if (!(err instanceof UnusableJsonError)) throw err;
      return decided('held', 'The approver gave no answer that could be used.');
    }
    const before = printedText(page);
    const blockers = blockersIn(reply, issues, before, research, pageChanged);
    if (blockers.length === 0) return decided('approved', reply.summary.trim());

    const proposed = mayEdit
      ? reply.edits.map(({ field, original, replacement }) => ({ field, before: original, after: replacement }))
      : [];
    const cut = applyCuts(page, proposed, fullBody);
    if (cut.applied.length > 0) {
      const candidate = withEdits(current, cut.page);
      try {
        const assembled = await assemble(ctx, candidate, offers);
        current = { ...candidate, draft_md: assembled.body, frontmatter: assembled.frontmatter };
        edited = { article: current, assembled };
      } catch (err) {
        if (!(err instanceof AssemblyValidationError)) throw err;
        const [problem] = err.problems;
        return decided(
          'held',
          `${heldBecause(reply, blockers)} Cutting it breaks the page: ${problem.message}.`,
          reasonsOf(blockers),
        );
      }
      edits.push(...cut.applied);
      page = printedPage(current, ctx);
    }
    pageChanged = cut.applied.length > 0;
    const refusals = cut.refused.map(
      (edit) => `The edit of "${excerpt(edit.before, REASON_CHARS)}" was refused: ${edit.reason}.`,
    );
    if (reading === MAX_READINGS) {
      const left = [...reasonsOf(leftAfter(blockers, before, printedText(page))), ...refusals];
      if (left.length === 0) {
        return decided('approved', `The last reading found ${plural(blockers.length, 'more thing')} to take out, and all of it was cut.`);
      }
      // Its own words are about the page before these cuts.
      return decided('held', pageChanged ? `${plural(left.length, 'point')} left after the last cuts. ${left[0]}` : heldBecause(reply, blockers), left);
    }
    notes = [...blockers.flatMap(({ fault }) => fault ?? []), ...refusals];
    // The same page and nothing to tell the approver: it would answer the same.
    if (!pageChanged && notes.length === 0) return decided('held', heldBecause(reply, blockers), reasonsOf(blockers));
    issues = withFound(issues, reply.problems);
  }
}

/** The approve session's line in the panel. */
export function describeApproval({ decision, edits, summary }: ArticleApproval): string {
  const changes = edits.length > 0 ? ` after ${plural(edits.length, 'edit')}` : '';
  return `${decision === 'approved' ? 'approved' : 'held for a person'}${changes}: ${summary}`;
}
