// Assembly as the pipeline runs it: the draft's graphics checked, repaired or
// dropped first (graphicRepair.ts), then the article assembled with its
// wording repaired (complianceRepair.ts). The assemble stage and an
// operator's test run of it both go through here, so a test shows the body
// the pipeline would publish.
import { type AssembledArticle, AssemblyValidationError, runAssembler } from '../agents/assembler.js';
import type { PromptContext } from '../agents/context.js';
import type { UsageTracker } from '../llm/index.js';
import { assembleWithRepair, type RepairedAssembly } from './complianceRepair.js';
import { type CheckedGraphics, checkGraphicsWithRepair, graphicFaults } from './graphicRepair.js';
import type { ArticleRow, ProductOffer } from './types.js';

export interface CheckedAssembly extends RepairedAssembly {
  graphics: CheckedGraphics;
}

/**
 * The columns an assembled article is stored in. `built` is the article the
 * assembly ran on, `stored` the row as it was before: a headline that changed
 * on the way goes back into the brief it is built from, so a later assembly
 * starts from the wording that passed.
 */
export function assembledColumns(stored: ArticleRow, built: ArticleRow, assembled: AssembledArticle): Record<string, unknown> {
  return {
    draft_md: assembled.body,
    frontmatter: JSON.stringify(assembled.frontmatter),
    affiliate_links: JSON.stringify(assembled.affiliateLinks),
    ...(assembled.oddsAsAt ? { odds_as_at: assembled.oddsAsAt } : {}),
    ...(built.outline && JSON.stringify(built.outline) !== JSON.stringify(stored.outline)
      ? { outline: JSON.stringify(built.outline), title: built.outline.seoTitle }
      : {}),
    ...(built.hero_alt !== stored.hero_alt ? { hero_alt: built.hero_alt } : {}),
  };
}

/**
 * The article's graphics settled, then the article assembled from the draft
 * that carries them. Writes nothing itself: `keepGraphics` is handed the
 * settled graphics before assembly runs, so a caller that stores them keeps
 * them even when the assembly below rejects the draft.
 */
export async function assembleWithCheckedGraphics(
  ctx: PromptContext,
  article: ArticleRow,
  offers: ProductOffer[],
  tracker: UsageTracker,
  repairModel: () => Promise<string>,
  keepGraphics: (graphics: CheckedGraphics) => Promise<void> = async () => {},
): Promise<CheckedAssembly> {
  const graphics = await checkGraphicsWithRepair(ctx, article, tracker, repairModel);
  await keepGraphics(graphics);
  const checked: ArticleRow = { ...article, draft_md: graphics.body };
  return { ...(await assembleWithRepair(ctx, checked, offers, tracker, repairModel)), graphics };
}

/**
 * A page that has been through the assembly above, assembled again once words
 * were cut from it. Nothing is reworded and no graphic is repaired or dropped:
 * that would change a page that has been read. A breach is thrown, and the cut
 * is not kept. A graphic is in breach once a price is cut from its data and its
 * alt still quotes it.
 */
export async function assembleAfterCuts(ctx: PromptContext, article: ArticleRow, offers: ProductOffer[]): Promise<AssembledArticle> {
  const faults = graphicFaults(ctx, article);
  if (faults.length > 0) {
    throw new AssemblyValidationError(
      faults.map((message) => ({ message, rule: 'graphics', field: 'body', repairable: false, hits: [] })),
      article.draft_md ?? '',
    );
  }
  return runAssembler(ctx, article, offers);
}
