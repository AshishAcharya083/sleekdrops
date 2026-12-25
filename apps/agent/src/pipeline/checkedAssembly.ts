// Assembly as the pipeline runs it: the draft's graphics checked, repaired or
// dropped first (graphicRepair.ts), then the article assembled with its
// wording repaired (complianceRepair.ts). The assemble stage and an
// operator's test run of it both go through here, so a test shows the body
// the pipeline would publish.
import type { PromptContext } from '../agents/context.js';
import type { UsageTracker } from '../llm/index.js';
import { assembleWithRepair, type RepairedAssembly } from './complianceRepair.js';
import { type CheckedGraphics, checkGraphicsWithRepair } from './graphicRepair.js';
import type { ArticleRow, ProductOffer } from './types.js';

export interface CheckedAssembly extends RepairedAssembly {
  graphics: CheckedGraphics;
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
