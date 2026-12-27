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
// which looks only at whether they did what they were for. It is also asked
// about every claim the review found no support for, every problem found on an
// earlier reading, and every fault the reviewer itself called serious, that an
// answer calls settled.
import { type AssembledArticle, articleHeroAlt, AssemblyValidationError, withArticleHeroAlt } from '../agents/assembler.js';
import {
  type ApproverReply,
  type ClosingReply,
  type Evidence,
  type PrintedPage,
  researchShown,
  runApprover,
  runClosingCheck,
} from '../agents/approver.js';
import type { PromptContext } from '../agents/context.js';
import { ISSUE_PREFIX, MAX_CLAIM_ISSUES } from '../agents/seoReviewer.js';
import { stripComplianceFooter } from '../content/compliance.js';
import { storedPageFacts } from '../content/contract.js';
import { applyCuts, type EditableText } from '../content/cuts.js';
import { offerEvidence } from '../content/offers.js';
import { COPIED_PASSAGE_RULES } from '../content/slop.js';
import { excerpt } from '../lib/excerpt.js';
import { createLogger, type Logger } from '../lib/log.js';
import type { AGENT_EVENTS, AgentEventProperties } from '../lib/productEvents.js';
import { plural } from '../lib/plural.js';
import { UnusableJsonError, type UsageTracker } from '../llm/index.js';
import {
  asked,
  type Blocker,
  blockersIn,
  type Ground,
  issuesToSettle,
  type Lookup,
  lookup,
  maybeCut,
  type OpenIssue,
  pointToCheck,
  REASON_CHARS,
  reasonOf,
  unconfirmed,
  withFound,
} from './approvalIssues.js';
import { assembleAfterCuts } from './checkedAssembly.js';
import { hasBeenLive } from './types.js';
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
  /** Each reading in which edits the approver asked for were not made, in reading order. */
  refusedEdits: RefusedEdits[];
}

/** The edits of one reading that were not made, as counts: never the words asked for or why they were refused. */
export interface RefusedEdits {
  /** The reading, from 1. */
  reading: number;
  /** Edits not made; when the edits broke the assembled page together, each of them. */
  refused: number;
  /** Of those, the edits of words inside a graphic. */
  graphic: number;
  /** Whether the edits that could be made broke the assembled page together, so none of them was. */
  brokePage: boolean;
}

export interface ApprovalDeps {
  read?: typeof runApprover;
  close?: typeof runClosingCheck;
  assemble?: typeof assembleAfterCuts;
  now?: () => Date;
  log?: Logger;
}

const COPIED_PASSAGE_ISSUES = Object.values(COPIED_PASSAGE_RULES).map((rule) => `${ISSUE_PREFIX.scan}${rule}`);

/** What the review found that no amount of cutting puts right. */
function beyondCutting(review: SeoReview | null): string[] {
  const copied = (review?.issues ?? []).some(({ issue }) => COPIED_PASSAGE_ISSUES.some((found) => issue.startsWith(found)));
  // Found on its own it does not fail a review, and no cut can say the same thing in other words.
  if (copied) return ['the review found that part of it repeats another article of the site'];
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

function evidenceOf(dossier: ResearchDossier | null, topic: TopicRow | null, offers: readonly ProductOffer[]): Evidence | null {
  if (!dossier) return null;
  const { keywords: _keywords, faqIdeas: _faqIdeas, sufficiency: _sufficiency, ...evidence } = dossier;
  return {
    ...evidence,
    ...(offers.length > 0 ? { attachedOffers: offers.map(offerEvidence) } : {}),
    // The writer had a person's own brief as well, and works from it as from the research.
    ...(topic?.source === 'manual'
      ? { operatorBrief: { instructions: topic.instructions, references: topic.research_notes } }
      : {}),
  };
}

function leaves(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'object') return Object.values(value).flatMap(leaves);
  return [String(value)];
}

function printedPage(article: ArticleRow, ctx: PromptContext): PrintedPage {
  const { sources, ...beside } = storedPageFacts(article.frontmatter);
  return {
    title: article.outline?.seoTitle ?? article.title,
    dek: article.outline?.dek ?? '',
    body: stripComplianceFooter(article.draft_md ?? '', ctx.edition).trim(),
    tags: article.outline?.tags ?? [],
    heroAlt: articleHeroAlt(article),
    beside,
    sources: sources ?? [],
  };
}

function withEdits(article: ArticleRow, page: EditableText): ArticleRow {
  const brief = article.outline;
  if (!brief) return { ...article, draft_md: page.body };
  const edited = { ...article, draft_md: page.body, title: page.title, outline: { ...brief, seoTitle: page.title, dek: page.dek } };
  // A picture nobody described carries the headline (agents/imageAgent.ts).
  const heroAlt = articleHeroAlt(article);
  return heroAlt?.includes(brief.seoTitle)
    ? withArticleHeroAlt(edited, heroAlt.split(brief.seoTitle).join(page.title))
    : edited;
}

/** Everything a reader sees on the page, to look words up in. */
function printed({ title, dek, tags, heroAlt, body, beside }: PrintedPage): Lookup {
  return lookup([title, dek, tags.join(' '), heroAlt ?? '', body, ...leaves(beside)].join('\n'));
}

/** Why the page waits, in one line. */
function heldBecause(reply: ApproverReply, blockers: readonly Blocker[]): string {
  if (reply.canGoOut && blockers.every(({ fault }) => fault !== null)) {
    return `The approver found nothing wrong, but could not back that up on ${plural(blockers.length, 'point')}.`;
  }
  return reply.summary.trim() || reasonOf(blockers[0]);
}

/** A line the closing check did not clear, in words a person can act on. */
interface Refusal {
  /** What it is about; null when it is a change that was made, or the page as a whole. */
  issue: OpenIssue | null;
  reason: string;
}

const reasonsOf = (refusals: readonly Refusal[]): string[] => refusals.map(({ reason }) => reason);

/** How a reason names a cut, and a change, before the words it was asked for. */
export const CUT_NAMED_MESSAGE = 'The cut of';
export const CHANGE_NAMED_MESSAGE = 'The change of';
/** What follows an edit's name when it was refused, before why. */
export const EDIT_REFUSED_MESSAGE = 'was refused:';
/** What stands before the problems when the edits of one reading broke the assembled page. */
export const EDITS_BREAK_PAGE_MESSAGE = 'The edits break the page together, so none of them was made:';

/** An edit in a reason: whoever reads it, a person or the next reading, has not seen what was asked for. */
function named({ before, after }: ApprovalEdit): string {
  const quoted = (words: string): string => `"${excerpt(words, REASON_CHARS)}"`;
  return after.trim() === ''
    ? `${CUT_NAMED_MESSAGE} ${quoted(before)}`
    : `${CHANGE_NAMED_MESSAGE} ${quoted(before)} to ${quoted(after)}`;
}

function notCleared({ checks }: ClosingReply, lines: readonly Refusal[]): Refusal[] {
  return lines.flatMap(({ issue, reason }, index) => {
    const given = checks.filter(({ number }) => number === index + 1);
    if (given.length > 0 && given.every(({ ok }) => ok)) return [];
    return [{ issue, reason: `${reason} - ${given.find(({ ok }) => !ok)?.why.trim() || 'the closing check did not clear it'}` }];
  });
}

/** What the approver is told of a refusal: of the page as it is, or as it was before its last edits. */
const secondLook = ({ reason }: Refusal, changedSince: boolean): string =>
  changedSince
    ? `Not settled before your last edits, so judge it again on the page as it is now: ${reason}`
    : `Called settled, and a second look at the page said it was not: ${reason}`;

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
  const {
    read = runApprover,
    close = runClosingCheck,
    assemble = assembleAfterCuts,
    now = () => new Date(),
    log = createLogger('pipeline'),
  } = deps;
  let edited: ApprovalResult['edited'] = null;
  // An earlier run's edits are in the page this one reads.
  const editsBefore = article.approval?.edits ?? [];
  const edits: ApprovalEdit[] = [];
  const refusedEdits: RefusedEdits[] = [];
  const decided = (decision: ApprovalDecision, summary: string, reasons: string[] = []): ApprovalResult => ({
    approval: { decision, summary, reasons, edits: [...editsBefore, ...edits], decidedAt: now().toISOString() },
    edited,
    refusedEdits: [...refusedEdits],
  });
  const unusable = (): ApprovalResult => decided('held', 'The approver gave no answer that could be used.');
  const pointsLeft = (reasons: string[]): ApprovalResult =>
    decided('held', `${plural(reasons.length, 'point')} left after the last reading. ${reasons[0]}`, reasons);

  const unfixable = beyondCutting(article.seo_review);
  if (unfixable.length > 0) return decided('held', `Held without a reading: ${unfixable.join('; ')}.`);

  // Words a person has asked for or read are theirs, and a live page is corrected by one.
  const mayEdit = !article.approval && !article.feedback_applied_at && !hasBeenLive(article);
  const evidence = evidenceOf(article.research, topic, offers);
  // Words copied from the research as the approver is shown it can carry the names of its fields.
  const research = lookup([...leaves(evidence), researchShown(evidence)].join('\n'));
  let current = article;
  let page = printedPage(current, ctx);
  let issues = issuesToSettle(article.seo_review, printed(page));
  const fullBody = page.body;
  let notes: string[] = [];
  /** What the closing check did not clear, which it is asked about again once the page has changed. */
  let refused: Refusal[] = [];
  let changedSince = false;

  /** What the closing check does not clear, reading the page as it is now; null when its answer cannot be used. */
  const uncleared = async (points: readonly Blocker[], changes: readonly ApprovalEdit[]): Promise<Refusal[] | null> => {
    const asPrinted = printed(page);
    const input = { page, evidence, points: points.map((point) => pointToCheck(point, asPrinted, research)), changes };
    const closing = await usable(close(ctx, input, model, tracker));
    return closing && notCleared(closing, [
      ...points.map((point) => ({ issue: point.issue, reason: reasonOf(point) })),
      ...changes.map((edit) => ({ issue: null, reason: named(edit) })),
    ]);
  };

  for (let reading = 1; ; reading++) {
    const reply = await usable(
      read(ctx, { page, evidence, issues: issues.map(asked), mayEdit, notes }, model, tracker),
    );
    if (!reply) return unusable();
    const ground: Ground = {
      page: printed(page),
      research,
      edits: edits.length,
      editedBefore: editsBefore.length > 0,
      refused: refused.map(({ issue }) => issue),
      mayEdit,
    };
    const blockers = blockersIn(reply, issues, ground);
    const settled = unconfirmed(reply, issues, blockers, ground);
    if (blockers.length === 0 && reply.edits.length === 0) {
      // Asked again about the same page, the closing check could only contradict itself.
      if (refused.length > 0 && !changedSince) return pointsLeft(reasonsOf(refused));
      const left = settled.length > 0 ? await uncleared(settled, []) : [];
      if (!left) return unusable();
      if (left.length === 0) return decided('approved', reply.summary.trim());
      if (reading === MAX_READINGS) return pointsLeft(reasonsOf(left));
      refused = left;
      changedSince = false;
      notes = refused.map((refusal) => secondLook(refusal, changedSince));
      continue;
    }

    const proposed = reply.edits.map(({ field, original, replacement }) => ({ field, before: original, after: replacement }));
    const cut = applyCuts(page, mayEdit ? proposed : [], fullBody);
    const refusals = cut.refused.map((edit) => `${named(edit)} ${EDIT_REFUSED_MESSAGE} ${edit.reason}.`);
    let changed = false;
    let brokePage = false;
    if (cut.applied.length > 0) {
      const candidate = withEdits(current, cut.page);
      try {
        const assembled = await assemble(ctx, candidate, offers);
        current = { ...candidate, draft_md: assembled.body, frontmatter: assembled.frontmatter };
        edited = { article: current, assembled };
        edits.push(...cut.applied);
        page = printedPage(current, ctx);
        changed = true;
        changedSince = true;
      } catch (err) {
        if (!(err instanceof AssemblyValidationError)) throw err;
        const broken = err.problems.map(({ message }) => message).join('; ');
        refusals.push(`${EDITS_BREAK_PAGE_MESSAGE} ${broken}.`);
        brokePage = true;
      }
    }
    const notMade = [...cut.refused, ...(brokePage ? cut.applied : [])];
    if (notMade.length > 0) {
      const notMadeHere = { reading, refused: notMade.length, graphic: notMade.filter(isGraphicEdit).length, brokePage };
      refusedEdits.push(notMadeHere);
      logRefusedEdits(log, article, notMadeHere);
    }

    if (reading === MAX_READINGS) {
      if (!changed && blockers.length > 0) {
        return decided('held', heldBecause(reply, blockers), [...blockers.map(reasonOf), ...refusals]);
      }
      const after = printed(page);
      const standing = [...blockers.filter((blocker) => !maybeCut(blocker, after)).map(reasonOf), ...refusals];
      if (standing.length > 0) return pointsLeft(standing);
      // Nobody has read the page with these cuts made, and the summary may be the only place that says what else is wrong.
      const said = reply.canGoOut ? '' : reply.summary.trim();
      const whole: Blocker[] = said === '' ? [] : [{ issue: null, why: said, fault: null }];
      const left = await uncleared([...blockers, ...settled, ...whole], cut.applied);
      if (!left) return unusable();
      if (left.length > 0) return pointsLeft(reasonsOf(left));
      return decided('approved', 'The last cuts took out what was left to settle, and the page was checked again after them.');
    }
    const faults = [...blockers.flatMap(({ fault }) => fault ?? []), ...refusals];
    // The same page and nothing new to tell the approver: it would answer the same.
    if (!changed && faults.length === 0) return decided('held', heldBecause(reply, blockers), blockers.map(reasonOf));
    notes = [...faults, ...refused.map((refusal) => secondLook(refusal, changedSince))];
    issues = withFound(issues, blockers, reply.problems, ground);
  }
}

const isGraphicEdit = ({ field }: ApprovalEdit): boolean => field === 'graphic';

export type ApprovalEditCounts = Pick<
  AgentEventProperties[typeof AGENT_EVENTS.articleApprovalDecided],
  'graphic_edits' | 'edits_refused' | 'graphic_edits_refused'
>;

/** The edits a decision made and could not make, as article_approval_decided counts them. */
export function approvalEditCounts({ approval, refusedEdits }: Pick<ApprovalResult, 'approval' | 'refusedEdits'>): ApprovalEditCounts {
  return {
    graphic_edits: approval.edits.filter(isGraphicEdit).length,
    edits_refused: refusedEdits.reduce((total, { refused }) => total + refused, 0),
    graphic_edits_refused: refusedEdits.reduce((total, { graphic }) => total + graphic, 0),
  };
}

/**
 * Written as soon as a reading's edits are known not to be made, so a refusal
 * is on record even when the stage later fails. Counts and ids only: the words
 * an edit quoted and why it was refused can carry the draft's text.
 */
function logRefusedEdits(
  log: Logger,
  article: Pick<ArticleRow, 'id' | 'platform_id'>,
  { reading, refused, graphic, brokePage }: RefusedEdits,
): void {
  log.warn('approval edits refused', {
    operation: 'approval_edits',
    outcome: 'refused',
    article_id: article.id,
    platform_id: article.platform_id,
    reading,
    edits_refused: refused,
    graphic_edits_refused: graphic,
    broke_page: brokePage,
  });
}

/** The approve session's line in the panel. */
export function describeApproval({ decision, edits, summary }: ArticleApproval): string {
  const changes = edits.length > 0 ? ` after ${plural(edits.length, 'edit')}` : '';
  return `${decision === 'approved' ? 'approved' : 'held for a person'}${changes}: ${summary}`;
}
