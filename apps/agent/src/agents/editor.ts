// Editor — revises the draft to resolve the SEO reviewer's issues (and any
// admin feedback) while preserving voice, facts, and the /go/<slug> link
// contract.
//
// The voice-scan findings are re-derived here rather than read off the review:
// the review may be a round old, and an editor working from a stale line
// number wastes the pass. The list it gets is what the scan says about the
// draft in front of it, right now.
//
// That re-derived scan reads the published corpus, exactly as the reviewer's
// does. It has to: issuesForEditor drops the review's scan issues on the
// grounds that they are re-derived here, so anything this scan cannot see is
// something the editor is never told about. Without the corpus that is every
// cross-corpus repetition finding: the piece would be failed for recycling a
// published article and handed an issue list that never mentions it.
//
// The editor may search, and add what it finds to the research, on the same
// terms as the writer: only through record_fact, from a page it read. When the
// reviewer's issue is "this figure is unverified", the fix is to cut or hedge
// it, or to read its source and record it so the next review can check it -
// never a number from memory slid into a draft on its way out.
import { chat, cleanMarkdownReply, recordsFoundFacts, UsageTracker } from '../llm/index.js';
import { BETTING_TERMS } from '../content/bettingTerms.js';
import { type CitationStyle, citationStyleFor } from '../content/citations.js';
import { appendComplianceFooter, stripComplianceFooter } from '../content/compliance.js';
import { voiceFor } from '../content/contract.js';
import { FoundFactLedger, type FoundFactsOutcome } from '../content/foundFacts.js';
import { articleGraphicMenu, GRAPHIC_EDIT_RULE, graphicWritingBrief } from '../content/graphics.js';
import { opensWithTakeaways } from '../content/readability.js';
import { detectSlop, formatSlopReport } from '../content/slop.js';
import { loadPublishedCorpus } from '../content/corpus.js';
import { ISSUE_PREFIX, SCAN_ISSUE_PATTERN } from './seoReviewer.js';
import {
  antiSlopRules,
  authorVoiceBrief,
  betCallRule,
  editorialAngleBrief,
  foundFactRules,
  keywordPlanBrief,
  priceAndLinkRules,
  type PromptContext,
  READABILITY_RULES,
  searchOptimisationRules,
  siteContext,
  sourceDiscipline,
  verificationRules,
  withAgentGoal,
} from './context.js';
import type { CorpusDocument } from '../content/corpus.js';
import type { ArticleRow } from '../pipeline/types.js';

/** Most severe first - the order the prompt claims the issue list is in. */
const SEVERITY_ORDER = ['high', 'medium', 'low'];

const severityRank = (severity: string): number => {
  const at = SEVERITY_ORDER.indexOf(severity);
  return at === -1 ? SEVERITY_ORDER.length : at;
};

/** Every issue class the editor's list keeps: the scan's are dropped, and the voice scan brief covers them. */
type EditorIssuePrefix = Exclude<(typeof ISSUE_PREFIX)[keyof typeof ISSUE_PREFIX], typeof ISSUE_PREFIX.scan>;

/**
 * How each class of reviewer issue is fixed. The classes exist because they
 * are not interchangeable: a fabricated price is cut, a missing position is
 * argued, and "adds nothing" is only fixed with evidence the top results lack
 * - never with a better sentence.
 */
function issueClassGuide(citations: CitationStyle, recordsFacts: boolean): Record<EditorIssuePrefix, string> {
  return {
    [ISSUE_PREFIX.claim]: recordsFacts
      ? `- "${ISSUE_PREFIX.claim}" - the dossier does not carry that specific. Cut it,
  restate it in words the dossier does support, or read it on its own page and
  record it with record_fact, then keep it as that page says it. Never swap in a
  number you have not recorded.`
      : `- "${ISSUE_PREFIX.claim}" - the dossier does not carry that specific. Cut it, or
  restate it in words the dossier does support. Never swap in another number.`,
    [ISSUE_PREFIX.delta]: `- "${ISSUE_PREFIX.delta}" - the piece says nothing the pages already ranking do
  not. Fixing it means landing a specific from the dossier that they lack: a
  failure mode with a timeframe, an owner pattern with a denominator, a price
  observation with a date, a buyer this is wrong for. Not a better sentence.`,
    [ISSUE_PREFIX.position]: `- "${ISSUE_PREFIX.position}" - the piece will not commit. Say which option
  loses and what it costs the buyer. Every pick keeps a concrete con drawn from
  the dossier; "may not suit everyone" is not a con.`,
    [ISSUE_PREFIX.keyword]: `- "${ISSUE_PREFIX.keyword}" - a keyword the plan targets is missing from where
  the issue says it belongs. Work that exact keyword in there, in a sentence or
  heading that reads naturally and says something true from the dossier. Never
  add a claim, a figure or a section just to make room for it, and never repeat
  it where it already appears.`,
    [ISSUE_PREFIX.assembly]: `- "${ISSUE_PREFIX.assembly}" - the publishing check rejected the draft for
  this, and it runs again after your edit. Fix exactly what it names, at its
  source: rebuild a table row, replace a price that is not a decimal, take out a
  currency amount, reword a phrase it quotes. Change nothing else to do it.`,
    [ISSUE_PREFIX.readability]: `- "${ISSUE_PREFIX.readability}" - the readability check measured a wall of
  text, and it runs again after your edit. Split the paragraph it names, or
  break the run with a bulleted or numbered list or a table built from what
  those paragraphs already say. Keep every fact${citations === 'markers' ? ', figure and citation marker' : ' and figure'};
  restructure, never pad and never cut substance to get under a limit.`,
    [ISSUE_PREFIX.bettingTerm]: `- "${ISSUE_PREFIX.bettingTerm}" - the SEO title or the meta description misses a
  betting term or stuffs them, and the check runs again after your edit. Revise
  only the field it names, on its own line as set out below: one of
  ${BETTING_TERMS.join(', ')}, worked in where a punter would search it. Keep what
  it says true to the piece.`,
    [ISSUE_PREFIX.citation]: `- "${ISSUE_PREFIX.citation}" - this site writes no citation markers, and the
  check runs again after your edit. Delete every bracketed number it names. Where
  the sentence states a price, odds or a start time, name where and when it was
  seen in plain words instead. Change nothing else.`,
  };
}

/** The first line an edit reply carries when it revises the SEO title. */
const SEO_TITLE_LINE = /^SEO title:[ \t]*(.+)\n+/i;

/** The line an edit reply carries before the body when it revises the meta description. */
const DEK_LINE = /^Meta description:[ \t]*(.+)\n+/i;

/** Issue classes that can be about the SEO title, which lives in the brief rather than the body. */
const TITLE_ISSUE_PREFIXES: readonly string[] = [ISSUE_PREFIX.keyword, ISSUE_PREFIX.assembly, ISSUE_PREFIX.bettingTerm];

/** Issue classes that can be about the meta description, which lives in the brief too. */
const DEK_ISSUE_PREFIXES: readonly string[] = [ISSUE_PREFIX.bettingTerm];

/** What an edit pass hands back: the revised body, and a revised SEO title or meta description when an issue called for one. */
export interface EditedDraft {
  body: string;
  seoTitle: string | null;
  dek: string | null;
}

/** An edit pass's draft, and the facts it found and added to the research for it. */
export interface RevisedDraft extends EditedDraft {
  found: FoundFactsOutcome;
}

/** Which of the brief's fields an edit pass may revise besides the body. */
export interface BriefFieldsInPlay {
  title: boolean;
  dek: boolean;
}

/**
 * The issue list this stage actually works from, off whatever review the row
 * carries.
 *
 * The reviewer already filed the scan's hits as issues; those are dropped here
 * because the scan is re-run below and the editor should not be told the same
 * thing twice in two formats. What is left is ordered by severity - the prompt
 * promises it is, and an edit pass that runs out of attention should run out
 * of it on the low ones.
 */
export function issuesForEditor(
  review: ArticleRow['seo_review'],
): NonNullable<ArticleRow['seo_review']>['issues'] {
  return (review?.issues ?? [])
    .filter((i) => !SCAN_ISSUE_PATTERN.test(i.issue))
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}

/**
 * The voice scan as the edit pass is shown it: the same scan the reviewer runs,
 * over the same corpus, so every finding the review could have failed on is one
 * the editor can act on. `corpus` is empty when the content store is
 * unreachable, which drops the cross-corpus metrics and nothing else.
 */
export function voiceScanBrief(draft: string, corpus: CorpusDocument[]): string {
  return formatSlopReport(detectSlop(draft, { corpus }));
}

export async function runEditor(
  ctx: PromptContext,
  article: ArticleRow,
  model: string,
  tracker: UsageTracker,
): Promise<RevisedDraft> {
  // Sent back after assembly, a page carries the site's own footer. It is not the model's to change.
  const stored = article.draft_md ?? '';
  const draft = stripComplianceFooter(stored, ctx.edition);
  const feedback = article.feedback?.trim();
  const planBrief = keywordPlanBrief(article.keyword_plan);
  const angleBrief = editorialAngleBrief(article.editorial_angle, ctx.platform);
  // The edit pass gets the same single voice the writer had. Without it a
  // revision rounds the byline's rhythm off and every draft converges on the
  // house voice by the second pass, which undoes the point of having bylines.
  const author = voiceFor(ctx.platform, article.outline?.author, article.category);

  const issues = issuesForEditor(article.seo_review);
  // Same corpus the reviewer scanned against, and the article's own published
  // body excluded for the same reason: a feedback round on a live piece is not
  // a near-duplicate of itself.
  const corpus = await loadPublishedCorpus(ctx.platform.id, { excludeSlug: article.slug });
  const slopReport = voiceScanBrief(draft, corpus);
  const delta = article.seo_review?.competitorDelta ?? null;
  // Only explain the classes this round actually has to fix. A guide to issues
  // that are not in the list is prompt the model has to read past.
  const recordsFacts = recordsFoundFacts(model);
  const found = new FoundFactLedger(article.research, ctx.platform, 'edit');
  const classGuide = Object.entries(issueClassGuide(citationStyleFor(ctx.platform.id), recordsFacts))
    .filter(([prefix]) => issues.some((i) => i.issue.startsWith(prefix)))
    .map(([, guide]) => guide);
  const seoTitle = article.outline?.seoTitle ?? article.title;
  const dek = article.outline?.dek ?? '';
  const raisedBy = (prefixes: readonly string[]): boolean =>
    issues.some((i) => prefixes.some((prefix) => i.issue.startsWith(prefix)));
  const inPlay: BriefFieldsInPlay = { title: raisedBy(TITLE_ISSUE_PREFIXES), dek: raisedBy(DEK_ISSUE_PREFIXES) };
  const graphics = articleGraphicMenu(ctx.platform.id, article.category);
  const factBoundary = recordsFacts
    ? `Never add facts that are not in
the research dossier unless you recorded them with record_fact: where an issue
says a claim is unverified, cut it, hedge it in plain words or record its
source, rather than replacing it with a figure from memory.`
    : `Never add facts that are not in
the research dossier: where an issue says a claim is unverified, cut it or
hedge it in plain words rather than replacing it with a figure from memory.`;

  const result = await chat({
    platformId: ctx.platform.id,
    model,
    search: true,
    recordFacts: recordsFacts ? found : undefined,
    system: withAgentGoal(
      ctx,
      'edit',
      [
        siteContext(ctx),
        ctx.platform.editorialRules,
        sourceDiscipline(ctx.platform),
        verificationRules(ctx.edition, ctx.platform),
        foundFactRules(ctx.platform, recordsFacts),
        antiSlopRules(ctx.platform.monetisation, ctx.edition),
        priceAndLinkRules(ctx, article.post_type),
        betCallRule(ctx, article.post_type),
        searchOptimisationRules(ctx.platform),
        READABILITY_RULES,
        authorVoiceBrief(author, ctx.platform),
      ]
        .filter(Boolean)
        .join('\n\n'),
    ),
    temperature: 0.4,
    prompt: `Revise this draft to resolve every issue below. Keep everything that already
works — this is a surgical edit, not a rewrite. ${factBoundary}
Keep all /go/<slug> links intact (fix them if malformed).${graphics ? `\n${GRAPHIC_EDIT_RULE}` : ''}
${feedback ? `
ADMIN FEEDBACK — highest priority, apply it even where it goes beyond the SEO
issues (but never break the editorial rules or invent facts):
${feedback}
` : ''}${angleBrief ? `\n${angleBrief}\n` : ''}${planBrief ? `\n${planBrief}\n` : ''}
Issues to resolve (from the SEO review, most severe first):
${issues
  .map((i) => `- [${i.severity}] ${i.issue}\n  Fix: ${i.fix}`)
  .join('\n') || '- (none listed - do a light quality pass only)'}

${
  classGuide.length > 0
    ? `
These issue classes are not fixed the same way as an ordinary editorial note:
${classGuide.join('\n')}
`
    : ''
}${
  inPlay.title
    ? `
The SEO title is: ${seoTitle}
It lives in the brief, not the body. Only if an issue above is about the SEO
title, start your reply with one line "SEO title: <the revised title>" and a
blank line, then the body. Keep the revised title as close to the current one
as the fix allows.
`
    : ''
}${
  inPlay.dek
    ? `
The meta description is: ${dek}
It lives in the brief too. Only if an issue above is about the meta
description, put one line "Meta description: <the revised description>" and a
blank line before the body, after any SEO title line. Keep it as close to the
current one as the fix allows.
`
    : ''
}${
  delta && delta.additions.length > 0
    ? `
WHAT THIS PIECE ADDS OVER THE TOP RESULTS - keep every one of these intact, and
do not blunt them while fixing anything above:
${delta.additions.map((a) => `- ${a.claim}${a.absentFrom ? ` (absent from ${a.absentFrom})` : ''}`).join('\n')}
`
    : ''
}
${
  slopReport
    ? `VOICE SCAN on the draft below. Every one of these is a mechanical find with
a line number — fix each one at its source. Rewriting the sentence is fine;
swapping in a synonym for a banned word is not, because the sentence around it
is usually the real problem. This scan runs again after your edit, so anything
you leave comes straight back.

${slopReport}`
    : 'Voice scan: clean. Do not introduce banned vocabulary, phrases or structures while editing.'
}

${graphics ? `${graphicWritingBrief(graphics, { opensWithTakeaways: opensWithTakeaways(article.outline?.structureShape) })}\n\n` : ''}Research dossier (fact boundary):
${JSON.stringify(article.research, null, 2)}

Current draft:
${draft}

Reply with the complete revised markdown body only — no frontmatter, no H1, no commentary.`,
  });
  tracker.add(result);

  const edited = parseEditReply(result.text, inPlay);
  // Put back at once: a person can publish a draft that was not assembled again.
  const body = draft === stored ? edited.body : appendComplianceFooter(edited.body, ctx.edition);
  return { ...edited, body, found: found.outcome() };
}

/**
 * The body and, where the pass was allowed to revise them, the SEO title and
 * meta description of an edit reply. A field line in a reply that was not
 * asked for one is dropped with the rest of anything that is not the body.
 */
export function parseEditReply(reply: string, inPlay: BriefFieldsInPlay): EditedDraft {
  let text = cleanMarkdownReply(reply);
  let seoTitle: string | null = null;
  let dek: string | null = null;
  // The field lines lead the reply, in whichever order the model put them.
  for (;;) {
    const title = SEO_TITLE_LINE.exec(text);
    const description = title ? null : DEK_LINE.exec(text);
    const leading = title ?? description;
    if (!leading) break;
    if (title) seoTitle = title[1].trim();
    if (description) dek = description[1].trim();
    // Cleaned again: an H1 after a field line was not leading the first time.
    text = cleanMarkdownReply(text.slice(leading[0].length));
  }
  return {
    body: text,
    seoTitle: (inPlay.title && seoTitle) || null,
    dek: (inPlay.dek && dek) || null,
  };
}
