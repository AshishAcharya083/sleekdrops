// Compliance repair at assembly - the bounded loop that rewords the sentences
// a compliance check failed instead of handing the article to a person.
//
// The checks are not loosened by any of this: every round ends in a full
// re-assembly, so a repaired article passes exactly the gate an unrepaired one
// would have to. Only wording is repaired. A problem rewording cannot fix - a
// contract violation, a blocked source, an offshore destination, the picks
// table - fails the stage straight away, as it always has, and so does wording
// still there after the last round.
import {
  type AssembledArticle,
  ASSEMBLY_VALIDATION_FAILED,
  type AssemblyField,
  type AssemblyProblem,
  AssemblyValidationError,
  runAssembler,
} from '../agents/assembler.js';
import { flaggedSentences, runComplianceFixer, type ComplianceRewrite } from '../agents/complianceFixer.js';
import type { PromptContext } from '../agents/context.js';
import { applySentenceReplacements, type RejectedReplacement } from '../content/sentenceReplacements.js';
import { excerpt } from '../lib/excerpt.js';
import { createLogger, type Logger } from '../lib/log.js';
import { plural } from '../lib/plural.js';
import type { UsageTracker } from '../llm/index.js';
import type { ArticleRow, ProductOffer } from './types.js';

/** Rewrite rounds one assemble attempt may spend before the article goes to a person. */
export const COMPLIANCE_REPAIR_ROUNDS = 2;

/** Characters of a refused rewrite's sentence the failure quotes. */
const REFUSED_SENTENCE_CHARS = 120;

export const NOT_A_FLAGGED_SENTENCE = 'it is not one of the flagged sentences';

export interface RefusedRewrite extends RejectedReplacement {
  field: AssemblyField;
}

/** Wording still breaking the rules after the last repair round. */
export class ComplianceRepairExhaustedError extends Error {
  override readonly name = 'ComplianceRepairExhaustedError';

  constructor(
    readonly rounds: number,
    readonly problems: readonly AssemblyProblem[],
    readonly refused: readonly RefusedRewrite[],
  ) {
    const refusals = refused.map(
      (rewrite) =>
        `${rewrite.field} "${excerpt(rewrite.original, REFUSED_SENTENCE_CHARS)}": ${rewrite.reason}`,
    );
    super(
      `${plural(rounds, 'compliance repair round')} ran and ${ASSEMBLY_VALIDATION_FAILED}:\n` +
        `- ${problems.map((problem) => problem.message).join('\n- ')}` +
        (refusals.length > 0 ? `\nrewrites refused:\n- ${refusals.join('\n- ')}` : ''),
    );
  }
}

export interface ComplianceRepairDeps {
  fix?: typeof runComplianceFixer;
  log?: Logger;
}

export interface RepairedAssembly {
  assembled: AssembledArticle;
  /** The article the passing assembly ran on: the one given, or one carrying the repaired wording. */
  article: ArticleRow;
  /** Repair rounds it took; 0 when the article passed as it was. */
  rounds: number;
}

/**
 * runAssembler, with up to COMPLIANCE_REPAIR_ROUNDS rounds of rewording when
 * the only thing wrong is wording. Writes nothing: the caller decides whether
 * the repaired article is stored. `repairModel` is asked for only when a
 * repair is needed, so an article that passes needs no model at all.
 */
export async function assembleWithRepair(
  ctx: PromptContext,
  article: ArticleRow,
  offers: ProductOffer[],
  tracker: UsageTracker,
  repairModel: () => Promise<string>,
  deps: ComplianceRepairDeps = {},
): Promise<RepairedAssembly> {
  const fix = deps.fix ?? runComplianceFixer;
  const log = deps.log ?? createLogger('pipeline');

  let failure: AssemblyValidationError;
  try {
    return { assembled: await runAssembler(ctx, article, offers), article, rounds: 0 };
  } catch (err) {
    if (!(err instanceof AssemblyValidationError) || !err.repairable) throw err;
    failure = err;
  }

  const model = await repairModel();
  const refused: RefusedRewrite[] = [];
  let current = article;
  for (let round = 1; round <= COMPLIANCE_REPAIR_ROUNDS; round++) {
    const rewrites = await fix(ctx, failure.problems, model, tracker);
    const applied = applyRewrites(current, failure, rewrites);
    current = applied.article;
    refused.push(...applied.refused);
    const logRound = (problemsAfter: number): void =>
      log.info('compliance repair round', {
        article_id: article.id,
        round,
        problems_before: problemCount(failure.problems),
        problems_after: problemsAfter,
        rewrites_applied: rewrites.length - applied.refused.length,
        rewrites_refused: applied.refused.length,
      });
    try {
      const assembled = await runAssembler(ctx, current, offers);
      logRound(0);
      return { assembled, article: current, rounds: round };
    } catch (err) {
      if (!(err instanceof AssemblyValidationError)) throw err;
      logRound(problemCount(err.problems));
      if (!err.repairable) throw err;
      failure = err;
    }
  }
  throw new ComplianceRepairExhaustedError(COMPLIANCE_REPAIR_ROUNDS, failure.problems, refused);
}

/** Each hit is a place to fix; a problem with no one place counts once. */
function problemCount(problems: readonly AssemblyProblem[]): number {
  return problems.reduce((count, problem) => count + Math.max(1, problem.hits.length), 0);
}

/**
 * The article with each acceptable rewrite applied where its field's text
 * comes from: the checked body becomes the draft, and the headline fields go
 * back into the brief (or the hero alt) the assembler builds them from.
 */
function applyRewrites(
  article: ArticleRow,
  failure: AssemblyValidationError,
  rewrites: readonly ComplianceRewrite[],
): { article: ArticleRow; refused: RefusedRewrite[] } {
  const flagged = flaggedSentences(failure.problems);
  const refused: RefusedRewrite[] = [];
  const byField = new Map<AssemblyField, ComplianceRewrite[]>();
  for (const rewrite of rewrites) {
    if (!flagged.some((f) => f.field === rewrite.field && f.sentence === rewrite.original)) {
      refused.push({ ...rewrite, reason: NOT_A_FLAGGED_SENTENCE });
      continue;
    }
    byField.set(rewrite.field, [...(byField.get(rewrite.field) ?? []), rewrite]);
  }

  const rewritten = (field: AssemblyField, text: string): string => {
    const result = applySentenceReplacements(text, byField.get(field) ?? []);
    refused.push(...result.rejected.map((rejected) => ({ ...rejected, field })));
    return result.text;
  };

  const brief = article.outline!;
  const prior = article.frontmatter ?? {};
  const heroAltFromColumn = article.hero_image_url !== null;
  const heroAlt = heroAltFromColumn ? article.hero_alt : typeof prior.heroAlt === 'string' ? prior.heroAlt : null;
  const repairedHeroAlt = heroAlt === null ? null : rewritten('heroAlt', heroAlt);
  const repaired: ArticleRow = {
    ...article,
    draft_md: rewritten('body', failure.body),
    outline: {
      ...brief,
      seoTitle: rewritten('title', brief.seoTitle),
      dek: rewritten('dek', brief.dek),
      // A tag holds no line break, so the list rewritten as lines splits back into the same tags.
      tags: byField.has('tags') ? rewritten('tags', brief.tags.join('\n')).split('\n') : brief.tags,
    },
    ...(heroAltFromColumn
      ? { hero_alt: repairedHeroAlt }
      : repairedHeroAlt !== null
        ? { frontmatter: { ...prior, heroAlt: repairedHeroAlt } }
        : {}),
  };
  return { article: repaired, refused };
}
