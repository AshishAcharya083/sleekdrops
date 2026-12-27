// Graphic repair at assembly - every graphic block in a draft is checked
// against the catalogue before the article is assembled: its schema, every
// figure against the research and its words against the compliance rules
// (content/graphics.ts graphicProblems).
//
// The blocks that fail go back to a model once, all in one call, with what
// each one failed. Every block is then checked again, and one that still
// fails is dropped: a graphic is something an article can do without, so a
// bad one never holds the article up or reaches a page. A dropped key
// takeaways graphic leaves the points the research backs behind as the
// heading and list a page shows without it. A repair reply that stays
// unusable repairs nothing, so the failing blocks are dropped. An article
// never carries more than the catalogue's graphics per article; the later
// ones go.
import { type FailingGraphic, type GraphicRepair, runGraphicFixer } from '../agents/graphicFixer.js';
import type { PromptContext } from '../agents/context.js';
import {
  articleGraphicMenu,
  type GraphicBlockReport,
  type GraphicCheckContext,
  type GraphicEvidence,
  type GraphicMenu,
  graphicBlockMarkdown,
  graphicBlockReports,
  graphicBlocks,
  graphicProblems,
  GRAPHICS_PER_ARTICLE,
  isTakeawaysBlock,
  rewriteGraphicBlocks,
  takeawaysAsList,
} from '../content/graphics.js';
import { type UsageTracker, UnusableJsonError } from '../llm/index.js';
import type { ArticleRow } from './types.js';

/** A graphic the check took out of the draft, and why. */
export interface DroppedGraphic {
  /** 1-based position among the draft's graphic blocks. */
  block: number;
  problems: string[];
}

export interface CheckedGraphics {
  /** The draft with every graphic passing, repaired or dropped. */
  body: string;
  /** Graphics the body carries besides the key takeaways. */
  kept: number;
  /** Blocks that failed, were repaired and now pass. */
  repaired: number;
  dropped: DroppedGraphic[];
}

export interface GraphicRepairDeps {
  fix?: typeof runGraphicFixer;
  /** The clock a seen-at time is judged against. */
  now?: Date;
}

/** Research with nothing in it: every figure a graphic carries is then unsupported. */
const NO_EVIDENCE: GraphicEvidence = {
  summary: '',
  facts: [],
  products: [],
  failureModes: [],
  whoShouldNotBuy: [],
  ownerComplaints: [],
  priceObservations: [],
  testedClaims: [],
  competitorNotes: '',
};

/** What the article's graphics are checked against. */
function checkFor(ctx: PromptContext, { platform, sport, ownScores }: GraphicMenu, article: ArticleRow, now?: Date): GraphicCheckContext {
  return { platform, sport, evidence: article.research ?? NO_EVIDENCE, compliance: ctx, ownScores, now };
}

/** What stops the graphics in the article's draft being published; empty when every one passes. */
export function graphicFaults(ctx: PromptContext, article: ArticleRow): string[] {
  const menu = articleGraphicMenu(ctx.platform.id, article.category);
  return menu ? graphicProblems(article.draft_md ?? '', checkFor(ctx, menu, article)) : [];
}

/**
 * The article's draft with its graphics checked, repaired once and the rest
 * dropped. Writes nothing: the caller decides whether the body is stored.
 * `repairModel` is asked for only when a block fails, so a draft whose
 * graphics all pass needs no model at all.
 */
export async function checkGraphicsWithRepair(
  ctx: PromptContext,
  article: ArticleRow,
  tracker: UsageTracker,
  repairModel: () => Promise<string>,
  deps: GraphicRepairDeps = {},
): Promise<CheckedGraphics> {
  const draft = article.draft_md ?? '';
  if (graphicBlocks(draft).length === 0) return { body: draft, kept: 0, repaired: 0, dropped: [] };
  const menu = articleGraphicMenu(ctx.platform.id, article.category);
  if (!menu) {
    const problems = [`${ctx.platform.name} draws no graphics`];
    return settle(graphicBlocks(draft).map((block, index) => ({ index, block, problems })), draft);
  }

  const check = checkFor(ctx, menu, article, deps.now);
  const first = graphicBlockReports(draft, check);
  const failing = first.filter((report) => report.problems.length > 0);
  if (failing.length === 0) return settle(first, draft);

  const repairs = await repair(ctx, menu, failing, article, tracker, repairModel, deps.fix ?? runGraphicFixer);
  const repaired = rewriteGraphicBlocks(draft, (_, index) => {
    const graphic = repairs.get(index);
    // A block the fixer could not back stays as written, to be dropped below.
    return graphic ? graphicBlockMarkdown(graphic) : undefined;
  });
  const second = graphicBlockReports(repaired, check);
  const checked = settle(second, repaired);
  return {
    ...checked,
    repaired: failing.filter((report) => second[report.index]?.problems.length === 0).length,
  };
}

/** One repair call for every failing block, as each block's repaired graphic by its 0-based position. */
async function repair(
  ctx: PromptContext,
  menu: GraphicMenu,
  failing: readonly GraphicBlockReport[],
  article: ArticleRow,
  tracker: UsageTracker,
  repairModel: () => Promise<string>,
  fix: typeof runGraphicFixer,
): Promise<Map<number, NonNullable<GraphicRepair['graphic']>>> {
  const shown: FailingGraphic[] = failing.map((report) => ({
    block: report.index + 1,
    json: report.block.json,
    problems: report.problems,
  }));
  let replies: GraphicRepair[];
  try {
    replies = await fix(ctx, menu, shown, article.research, await repairModel(), tracker);
  } catch (err) {
    // Only a reply that never fit the shape: an outage or a usage hold still
    // stops the stage, to be retried or held like any other.
    if (!(err instanceof UnusableJsonError)) throw err;
    return new Map();
  }
  return new Map(
    replies.flatMap((reply) => (reply.graphic ? [[reply.block - 1, reply.graphic] as const] : [])),
  );
}

/** The body with every failing block dropped and the graphics past the per-article limit taken out. */
function settle(reports: readonly GraphicBlockReport[], body: string): CheckedGraphics {
  const dropped: DroppedGraphic[] = [];
  let kept = 0;
  const settled = rewriteGraphicBlocks(body, (block, index) => {
    const problems = reports[index]?.problems ?? [];
    if (problems.length > 0) {
      dropped.push({ block: index + 1, problems });
      return takeawaysAsList(block, problems) ?? '';
    }
    if (isTakeawaysBlock(block)) return undefined;
    if (kept === GRAPHICS_PER_ARTICLE.max) {
      dropped.push({ block: index + 1, problems: [`is past the ${GRAPHICS_PER_ARTICLE.max} graphics an article carries besides its key takeaways`] });
      return '';
    }
    kept += 1;
    return undefined;
  });
  return { body: dropped.length > 0 ? settled : body, kept, repaired: 0, dropped };
}
