// The approve stage: whether an article goes out without a person.
//
// The approver (agents/approver.ts) reads the page and answers; this module
// decides what the answer comes to. It fails closed: whatever an answer leaves
// unsaid or cannot show (approvalIssues.ts) holds the article, and so does an
// answer that cannot be used. What can be fixed by taking words out is fixed
// that way (content/cuts.ts), and the page is then assembled and read again.
//
// A page goes out only on an answer that read it as it stands and asked for
// nothing more. After the last reading's cuts that answer is the closing check,
// which looks only at whether they did what they were for.
import { runAssembler, type AssembledArticle, articleHeroAlt, AssemblyValidationError } from '../agents/assembler.js';
import {
  type ApproverReply,
  type ClosingReply,
  type Evidence,
  type PrintedPage,
  runApprover,
  runClosingCheck,
} from '../agents/approver.js';
import type { PromptContext } from '../agents/context.js';
import { MAX_CLAIM_ISSUES } from '../agents/seoReviewer.js';
import { stripComplianceFooter } from '../content/compliance.js';
import { applyCuts, type EditableText } from '../content/cuts.js';
import type { ArticleSource } from '../content/sources.js';
import { excerpt } from '../lib/excerpt.js';
import { plural } from '../lib/plural.js';
import { UnusableJsonError, type UsageTracker } from '../llm/index.js';
import {
  asked,
  type Blocker,
  blockersIn,
  issuesToSettle,
  leftAfter,
  type Lookup,
  lookup,
  pointToCheck,
  REASON_CHARS,
  withFound,
} from './approvalIssues.js';
import type {
  ApprovalDecision,
  ApprovalEdit,
  ArticleApproval,
  ArticleRow,
  ProductOffer,
  ResearchDossier,
  SeoReview,
  TopicRow,
} from './types.js';

/** Times the approver may read the page. A fresh reading nearly always finds one more thing to cut, so it has to end somewhere. */
const MAX_READINGS = 3;

export interface ApprovalResult {
  approval: ArticleApproval;
  /** The article with its edits made and assembled again; null when nothing was changed. */
  edited: { article: ArticleRow; assembled: AssembledArticle } | null;
}

export interface ApprovalDeps {
  read?: typeof runApprover;
  close?: typeof runClosingCheck;
  assemble?: typeof runAssembler;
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

function evidenceOf(dossier: ResearchDossier | null, topic: TopicRow | null): Evidence | null {
  if (!dossier) return null;
  const { keywords: _keywords, faqIdeas: _faqIdeas, sufficiency: _sufficiency, ...evidence } = dossier;
  // The writer had a person's own brief as well, and works from it as from the research.
  return topic?.source === 'manual'
    ? { ...evidence, operatorBrief: { instructions: topic.instructions, references: topic.research_notes } }
    : evidence;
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

/** Everything a reader sees on the page, to look words up in. */
function printed({ title, dek, tags, heroAlt, body, beside }: PrintedPage): Lookup {
  return lookup([title, dek, tags.join(' '), heroAlt ?? '', body, ...leaves(beside)].join('\n'));
}

const reasonsOf = (blockers: readonly Blocker[]): string[] => blockers.map(({ reason }) => reason);

/** Why the page waits, in one line. */
function heldBecause(reply: ApproverReply, blockers: readonly Blocker[]): string {
  if (reply.canGoOut && blockers.every(({ fault }) => fault !== null)) {
    return `The approver found nothing wrong, but could not back that up on ${plural(blockers.length, 'point')}.`;
  }
  return reply.summary.trim() || blockers[0].reason;
}

/** What the closing check did not clear, in words a person can act on. */
function notCleared({ checks }: ClosingReply, subjects: readonly string[]): string[] {
  if (checks.some(({ number }) => number < 1 || number > subjects.length)) {
    return ['The closing check answered a line it was not given, so its answer cannot be relied on.'];
  }
  return subjects.flatMap((subject, index) => {
    const given = checks.filter(({ number }) => number === index + 1);
    if (given.length > 0 && given.every(({ ok }) => ok)) return [];
    return [`${subject} - ${given.find(({ ok }) => !ok)?.why.trim() || 'the closing check did not clear it'}`];
  });
}

/** The model's answer, or null when none could be used. A usage hold and an engine fault go to the runner. */
async function usable<T>(answer: Promise<T>): Promise<T | null> {
  try {
    return await answer;
  } catch (err) {
    if (err instanceof UnusableJsonError) return null;
    throw err;
  }
}

/**
 * Read the article and decide. Writes nothing: the caller stores the decision,
 * and the edited article with it. A usage hold and an engine fault are thrown
 * for the runner to handle, as in any other stage.
 */
export async function decideApproval(
  ctx: PromptContext,
  article: ArticleRow,
  topic: TopicRow | null,
  offers: ProductOffer[],
  model: string,
  tracker: UsageTracker,
  deps: ApprovalDeps = {},
): Promise<ApprovalResult> {
  const { read = runApprover, close = runClosingCheck, assemble = runAssembler } = deps;
  let edited: ApprovalResult['edited'] = null;
  // An earlier run's edits are in the page this one reads.
  const edits: ApprovalEdit[] = [...(article.approval?.edits ?? [])];
  const decided = (decision: ApprovalDecision, summary: string, reasons: string[] = []): ApprovalResult => ({
    approval: { decision, summary, reasons, edits, decidedAt: new Date().toISOString() },
    edited,
  });
  const unusable = (): ApprovalResult => decided('held', 'The approver gave no answer that could be used.');
  const pointsLeft = (reasons: string[]): ApprovalResult =>
    decided('held', `${plural(reasons.length, 'point')} left after the last reading. ${reasons[0]}`, reasons);

  const unfixable = beyondCutting(article.seo_review);
  if (unfixable.length > 0) return decided('held', `Held without a reading: ${unfixable.join('; ')}.`);

  let issues = issuesToSettle(article.seo_review);
  // Words a person has asked for or read are theirs, and a live page is corrected by one.
  const mayEdit = !article.approval && !article.feedback_applied_at && article.pub_date === null;
  const evidence = evidenceOf(article.research, topic);
  const research = lookup(leaves(evidence).join('\n'));
  let current = article;
  let page = printedPage(current, ctx);
  const fullBody = page.body;
  let notes: string[] = [];

  for (let reading = 1; ; reading++) {
    const reply = await usable(
      read(ctx, { page, evidence, issues: issues.map(asked), mayEdit, notes }, model, tracker),
    );
    if (!reply) return unusable();
    const ground = { page: printed(page), research, edits: edits.length, mayEdit };
    const blockers = blockersIn(reply, issues, ground);
    if (blockers.length === 0 && reply.edits.length === 0) return decided('approved', reply.summary.trim());

    const proposed = reply.edits.map(({ field, original, replacement }) => ({ field, before: original, after: replacement }));
    const cut = applyCuts(page, mayEdit ? proposed : [], fullBody);
    const changed = cut.applied.length > 0;
    if (changed) {
      const candidate = withEdits(current, cut.page);
      try {
        const assembled = await assemble(ctx, candidate, offers);
        current = { ...candidate, draft_md: assembled.body, frontmatter: assembled.frontmatter };
        edited = { article: current, assembled };
      } catch (err) {
        if (!(err instanceof AssemblyValidationError)) throw err;
        const [{ message }] = err.problems;
        const why = blockers.length > 0 ? `${heldBecause(reply, blockers)} ` : '';
        return decided('held', `${why}An edit it asked for breaks the page: ${message}.`, reasonsOf(blockers));
      }
      edits.push(...cut.applied);
      page = printedPage(current, ctx);
    }
    const refusals = cut.refused.map(
      (edit) => `The edit of "${excerpt(edit.before, REASON_CHARS)}" was refused: ${edit.reason}.`,
    );

    if (reading === MAX_READINGS) {
      if (!changed && blockers.length > 0) return decided('held', heldBecause(reply, blockers), [...reasonsOf(blockers), ...refusals]);
      const after = printed(page);
      const left = [...reasonsOf(leftAfter(blockers, ground.page, after)), ...refusals];
      if (left.length > 0) return pointsLeft(left);
      // Nobody has read the page with these cuts made.
      const points = blockers.map((blocker) => pointToCheck(blocker, after, research));
      const closing = await usable(close(ctx, { page, evidence, points, changes: cut.applied }, model, tracker));
      if (!closing) return unusable();
      const uncleared = notCleared(closing, [
        ...reasonsOf(blockers),
        ...cut.applied.map((edit) => `The edit of "${excerpt(edit.before, REASON_CHARS)}"`),
      ]);
      if (uncleared.length > 0) return pointsLeft(uncleared);
      return decided('approved', 'The last cuts took out what was left to settle, and the page was checked again after them.');
    }
    notes = [...blockers.flatMap(({ fault }) => fault ?? []), ...refusals];
    // The same page and nothing to tell the approver: it would answer the same.
    if (!changed && notes.length === 0) return decided('held', heldBecause(reply, blockers), reasonsOf(blockers));
    issues = withFound(issues, reply.problems, ground.edits);
  }
}

/** The approve session's line in the panel. */
export function describeApproval({ decision, edits, summary }: ArticleApproval): string {
  const changes = edits.length > 0 ? ` after ${plural(edits.length, 'edit')}` : '';
  return `${decision === 'approved' ? 'approved' : 'held for a person'}${changes}: ${summary}`;
}
