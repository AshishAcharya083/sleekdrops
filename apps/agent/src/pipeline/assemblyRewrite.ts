// Assembly send-backs - an article the assembly check rejects goes back to the
// edit stage with the reasons, instead of stopping for a person.
//
// Compliance repair (complianceRepair.ts) rewords flagged sentences inside the
// assemble stage, and that is all it can do: a picks table with the wrong
// cells, a price that is not a decimal, or wording still wrong after its last
// round fails the stage. Those are edits to the draft, which is the editor's
// job, so the failure is filed as "Assembly - " issues on the review the
// editor reads, and the article runs edit -> seo_review -> assemble again. The
// loop is bounded per article by max_assembly_rewrite_rounds, counted apart
// from the SEO review's own revision rounds; only once it is spent does the
// stage fail, and the article is turned down.
import { z } from 'zod';
import { type AssemblyProblem, AssemblyValidationError } from '../agents/assembler.js';
import { ISSUE_PREFIX } from '../agents/seoReviewer.js';
import { getSetting } from '../db/pool.js';
import { plural } from '../lib/plural.js';
import { ComplianceRepairExhaustedError } from './complianceRepair.js';
import type { ArticleRow, SeoReview } from './types.js';

/** The per-platform setting bounding how often one article is sent back from assembly. */
export const MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING = 'max_assembly_rewrite_rounds';

const DEFAULT_MAX_ASSEMBLY_REWRITE_ROUNDS = 2;

/** What an operator may set it to: no send-backs at all, up to five. */
export const maxAssemblyRewriteRoundsSchema = z.number().int().min(0).max(5);

/** How many times this platform sends one article back from assembly before it is turned down. */
export function maxAssemblyRewriteRounds(platformId: string): Promise<number> {
  return getSetting<number>(platformId, MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING, DEFAULT_MAX_ASSEMBLY_REWRITE_ROUNDS);
}

type ReviewIssue = SeoReview['issues'][number];

/** The assembly check's verdict on a draft, with or without a compliance repair behind it. */
export type AssemblyRejection = AssemblyValidationError | ComplianceRepairExhaustedError;

/**
 * `err` when it is the assembly check's verdict on the draft, whose problems
 * an edit could address. Null for any other failure, which the runner handles
 * as it always has.
 */
export function assemblyRejection(err: unknown): AssemblyRejection | null {
  return err instanceof AssemblyValidationError || err instanceof ComplianceRepairExhaustedError ? err : null;
}

/** The send-backs are spent: the assembly failure, with how many rewrite rounds ran before it. */
export class AssemblyRewritesExhaustedError extends Error {
  override readonly name = 'AssemblyRewritesExhaustedError';

  constructor(
    readonly rounds: number,
    readonly failure: AssemblyRejection,
  ) {
    super(`${failure.message}\n${rewriteRoundsNote(rounds)}`, { cause: failure });
  }
}

function rewriteRoundsNote(rounds: number): string {
  if (rounds === 0) return `No rewrite round with the writer ran: ${MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING} is 0.`;
  return `${plural(rounds, 'rewrite round')} with the writer did not fix it.`;
}

/**
 * How the editor fixes each rule the assembly check enforces. Keyed by the
 * rule's name; a rule with no entry gets the generic fix for its kind.
 */
const ASSEMBLY_FIXES: Record<string, string> = {
  'picks table':
    'Rebuild the picks table with exactly the columns its header must carry, one pick per row and exactly ' +
    'one cell per column: a market, a selection, a decimal price such as 1.85, and an As at time with an ' +
    'explicit zone (e.g. 2026-10-03 14:00 AEST) that is not in the future. Drop a pick with no published ' +
    'decimal price from the table rather than writing "No published price", and move any note into the prose. ' +
    'Copy the price and time from one observed market for this event. Never invent either to fill a row.',
  'currency amount in an edition with no currency':
    'Take the currency amount out: this edition serves readers who pay in different currencies. Say it ' +
    'without a currency (a decimal price, a percentage, "about double") or cut it.',
  'affiliate links':
    'Link the products the piece recommends with /go/<slug> links on their first mention, using the slugs ' +
    'the dossier carries. Do not invent a product or a slug.',
  'blocked source': 'Remove the citation of the blocked domain and anything that rests only on it.',
  'offshore operator': 'Remove the link to the offshore operator and the sentence that recommends it.',
};

const REWORD_FIX =
  'Reword the sentences it quotes so they no longer break this rule, keeping the facts they carry. ' +
  'Do not swap in a synonym for the same claim.';

const CONTRACT_FIX = 'Change the draft so it meets what this names. Do not add a fact the dossier does not carry.';

function assemblyIssue(problem: AssemblyProblem): ReviewIssue {
  return {
    severity: 'high',
    issue: `${ISSUE_PREFIX.assembly}${problem.message}`,
    fix: ASSEMBLY_FIXES[problem.rule] ?? (problem.repairable ? REWORD_FIX : CONTRACT_FIX),
  };
}

const isAssemblyIssue = (issue: ReviewIssue): boolean => issue.issue.startsWith(ISSUE_PREFIX.assembly);

type SentBackArticle = Pick<ArticleRow, 'seo_review' | 'assembly_rewrite_round'>;

/**
 * The assembly issues a send-back filed that no assembly has checked since.
 * Gated on the counter, so issues a retry left behind when it reset the count
 * for a new draft are not read as pending.
 */
export function pendingAssemblyIssues(article: SentBackArticle): ReviewIssue[] {
  if (article.assembly_rewrite_round <= 0) return [];
  return (article.seo_review?.issues ?? []).filter(isAssemblyIssue);
}

/**
 * The review the editor reads after a send-back: what it held, with the
 * assembly problems in place of any an earlier send-back filed. A review the
 * article never got is an empty failing one, so the editor still has a list.
 */
export function withAssemblyIssues(review: SeoReview | null, problems: readonly AssemblyProblem[]): SeoReview {
  const base: SeoReview = review ?? { score: 0, pass: false, issues: [], summary: '' };
  return { ...base, issues: [...base.issues.filter((issue) => !isAssemblyIssue(issue)), ...problems.map(assemblyIssue)] };
}

/**
 * A fresh review with the pending assembly issues of the one it replaces
 * carried over: the reviewer does not check what assembly checks, so they hold
 * until the article reaches assembly again, and any further edit round has to
 * see them. They do not change the review's score or verdict.
 */
export function carryPendingAssemblyIssues(fresh: SeoReview, article: SentBackArticle): SeoReview {
  const pending = pendingAssemblyIssues(article);
  if (pending.length === 0) return fresh;
  return { ...fresh, issues: [...fresh.issues.filter((issue) => !isAssemblyIssue(issue)), ...pending] };
}

/** The review once an assembly has passed: nothing is pending any more. */
export function withoutAssemblyIssues(review: SeoReview): SeoReview {
  return { ...review, issues: review.issues.filter((issue) => !isAssemblyIssue(issue)) };
}

/** The assemble session's line for a send-back: where the article went, and why. */
export function sendBackSummary(round: number, maxRounds: number, problems: readonly AssemblyProblem[]): string {
  const [first] = problems;
  const more = problems.length > 1 ? ` (+${problems.length - 1} more)` : '';
  return `assembly failed -> sent back to writer (round ${round} of ${maxRounds}): ${first?.message ?? 'no reason given'}${more}`;
}

/** The names of the rules a send-back's problems break, each once and sorted: fixed names, never the draft's text. */
export function failedAssemblyRules(problems: readonly AssemblyProblem[]): string[] {
  return [...new Set(problems.map((problem) => problem.rule))].sort();
}

/**
 * The first reason of a send-back the article is still working through, for
 * the board; NULL when it has none pending. `alias` is the `articles` alias in
 * scope. The SQL twin of pendingAssemblyIssues.
 */
export function assemblySendBackReasonSql(alias: string): string {
  return `(
    SELECT substr(i.value ->> 'issue', ${ISSUE_PREFIX.assembly.length + 1})
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(${alias}.seo_review -> 'issues') = 'array'
                  THEN ${alias}.seo_review -> 'issues' ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS i(value, n)
     WHERE ${alias}.assembly_rewrite_round > 0
       AND left(i.value ->> 'issue', ${ISSUE_PREFIX.assembly.length}) = '${ISSUE_PREFIX.assembly}'
     ORDER BY i.n
     LIMIT 1
  )`;
}
