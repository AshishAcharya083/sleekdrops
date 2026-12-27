// Graphic fixer - repairs the graphic blocks that failed their check at
// assembly, and nothing else.
//
// The model never returns the article. It returns one graphic per failing
// block, and code puts each back in its block's place, so a model that wanders
// cannot touch the prose. Whether a repair is good enough is not the model's
// call either: the pipeline checks every repaired graphic again and drops the
// ones that still fail (pipeline/graphicRepair.ts).
//
// It may search to check a figure the dossier gives, never to add one.
import { z } from 'zod';
import { GRAPHIC_FIELD_RULES, graphicMenuText, type GraphicMenu } from '../content/graphics.js';
import { chatJson, schemaCheck, UsageTracker } from '../llm/index.js';
import type { ResearchDossier } from '../pipeline/types.js';
import { CHECK_ONLY_SEARCH, type PromptContext, sourceDiscipline, verificationRules } from './context.js';

export const graphicRepairSchema = z.object({
  graphics: z.array(
    z.object({
      /** The failing block's number, as the prompt gives it. */
      block: z.number().int().min(1),
      /** The repaired graphic, or null when the dossier cannot back it. */
      graphic: z.record(z.unknown()).nullable(),
    }),
  ),
});

export type GraphicRepair = z.infer<typeof graphicRepairSchema>['graphics'][number];

/** One graphic block that failed its check, as the fixer is shown it. */
export interface FailingGraphic {
  /** 1-based position among the body's graphic blocks. */
  block: number;
  /** The JSON as the block holds it; null when the block was never closed. */
  json: string | null;
  problems: readonly string[];
}

/** How a repair is made, on top of what every graphic holds. */
const REPAIR_RULES: readonly string[] = [
  'Keep the type, title and point of the graphic where the dossier supports them. Change a figure only to the one the dossier gives, and drop a row, bar, mark or point the dossier cannot back.',
  'When the dossier cannot back the graphic at all, return null for it rather than a graphic with figures nobody published.',
];

export async function runGraphicFixer(
  ctx: PromptContext,
  menu: GraphicMenu,
  failing: readonly FailingGraphic[],
  research: ResearchDossier | null,
  model: string,
  tracker: UsageTracker,
): Promise<GraphicRepair[]> {
  const asked = new Set(failing.map((graphic) => graphic.block));
  const schema = graphicRepairSchema.refine(
    (reply) => reply.graphics.every((repair) => asked.has(repair.block)),
    { message: `every "block" must be one of ${[...asked].join(', ')}`, path: ['graphics'] },
  );
  const { graphics } = await chatJson(
    {
      platformId: ctx.platform.id,
      model,
      system: [
        `You are the graphics sub-editor for ${ctx.platform.name}. An article has passed every editorial
stage, but some of its graphics failed the checks a graphic passes before it is
published. You repair only those graphics; the rest of the article is final.`,
        ctx.platform.editorialRules,
        sourceDiscipline(ctx.platform),
        verificationRules(ctx.edition, ctx.platform),
        CHECK_ONLY_SEARCH,
      ].join('\n\n'),
      search: true,
      temperature: 0.2,
      prompt: `Repair each graphic below so it passes every check named under it, using only the research dossier.

Rules for every graphic:
${[...GRAPHIC_FIELD_RULES, ...REPAIR_RULES].map((rule) => `- ${rule}`).join('\n')}

Graphic types for this piece, and the data each needs:
${graphicMenuText(menu)}

Research dossier:
${JSON.stringify(research, null, 2)}

Graphics to repair:
${failing
  .map(
    (graphic) =>
      `Block ${graphic.block}, as written:\n${graphic.json ?? '(no JSON: the block was never closed)'}\n` +
      graphic.problems.map((problem) => `  - fails: ${problem}`).join('\n'),
  )
  .join('\n\n')}

Reply with JSON only, one entry per block above:
{"graphics": [{"block": <its number>, "graphic": {"type": "...", "title": "...", "alt": "...", "sources": [{"label": "...", "url": "https://..."}], "assumptions": [], "data": {}} or null}]}`,
    },
    tracker,
    schemaCheck(schema),
  );
  return graphics;
}
