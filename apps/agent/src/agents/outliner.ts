// Outliner — turns the research dossier and the keyword plan into an SEO
// content brief: title, dek, slug, section-by-section outline, FAQ.
//
// The keyword plan owns the strategy (which query, which format, how long,
// which gaps); the angle owns what the piece argues; the structure library
// owns the silhouette it takes. This stage executes all three. When the plan
// is missing (an article queued before the keyword stage existed) it falls
// back to the dossier's own keywords.
//
// The shape is picked here rather than by the model, and it is picked from
// records that already exist: the angle stage's chosen silhouette, then the
// live SERP read. Selection is deterministic code (content/shapes.ts), so the
// running order of an article is a decision on the row, reproducible and
// visible in the admin panel, instead of whatever the outliner improvised.
import { z } from 'zod';
import { chatJson, recordsFoundFacts, schemaCheck, UsageTracker } from '../llm/index.js';
import { slugify, voiceFor } from '../content/contract.js';
import { FoundFactLedger, type FoundFactsOutcome } from '../content/foundFacts.js';
import {
  articleGraphicMenu,
  GRAPHICS_PER_ARTICLE,
  graphicMenuText,
  graphicTypesOffered,
  type GraphicMenu,
  TAKEAWAYS_GRAPHIC_TYPE,
} from '../content/graphics.js';
import { opensWithTakeaways } from '../content/readability.js';
import { selectShape, shapeRecord, structureBrief } from '../content/shapes.js';
import type { ShapeRecord } from '../content/shapes.js';
import {
  editorialAngleBrief,
  foundFactRules,
  keywordPlanBrief,
  type PromptContext,
  searchOptimisationRules,
  siteContext,
  sourceDiscipline,
  verificationRules,
  withAgentGoal,
} from './context.js';
import { wordFloor } from './keywordStrategist.js';
import { type ArticleRow, type ContentBrief, type KeywordPlan, plannedGraphicSchema } from '../pipeline/types.js';
import type { MonetisationMode, Platform } from '../platform/types.js';

/** The outline prompt's examples, in the language of what the platform publishes. */
interface OutlineWording {
  /** What a repeating section gets one heading for. */
  repeatedItems: string;
  /** Example badge labels for the brief's "kind". */
  kindExamples: string;
  /** What a section's points draw from the dossier. */
  dossierItems: string;
}

const SHOPPING_OUTLINE_WORDING: OutlineWording = {
  repeatedItems: 'contender, segment, cost line or question',
  kindExamples: '"Buying guide", "Comparison", "Trend watch"',
  dossierItems: 'which products/facts from the\n               dossier to use',
};

const OUTLINE_WORDING_BY_MODE: Readonly<Record<MonetisationMode, OutlineWording>> = {
  amazon: SHOPPING_OUTLINE_WORDING,
  none: SHOPPING_OUTLINE_WORDING,
  betting: {
    repeatedItems: 'fixture, pick, team, angle or question',
    kindExamples: '"Explainer", "Season guide", "Form guide"',
    dossierItems: 'which facts, figures and prices\n               from the dossier to use',
  },
};

/** The brief, and the facts the outliner found and added to the research for it. */
export interface OutlinedBrief {
  brief: ContentBrief;
  found: FoundFactsOutcome;
}

export async function runOutliner(
  ctx: PromptContext,
  article: ArticleRow,
  model: string,
  tracker: UsageTracker,
): Promise<OutlinedBrief> {
  const plan = article.keyword_plan;
  const planBrief = keywordPlanBrief(plan);
  const angle = article.editorial_angle;
  const angleBrief = editorialAngleBrief(angle, ctx.platform);
  const shape = selectShape({
    platform: ctx.platform,
    postType: article.post_type,
    angle,
    winningFormat: plan?.winningFormat,
    intent: plan?.intent,
    seed: article.id,
  });
  const budget = shape.passageBudget;
  const wording = OUTLINE_WORDING_BY_MODE[ctx.platform.monetisation];
  const graphics = articleGraphicMenu(ctx.platform.id, article.category);
  const found = new FoundFactLedger(article.research, ctx.platform, 'outline');
  const recordsFacts = recordsFoundFacts(model);

  const brief = await chatJson<ContentBrief>(
    {
      platformId: ctx.platform.id,
      model,
      search: true,
      recordFacts: recordsFacts ? found : undefined,
      system: withAgentGoal(
        ctx,
        'outline',
        [
          siteContext(ctx),
          sourceDiscipline(ctx.platform),
          verificationRules(ctx.edition, ctx.platform),
          foundFactRules(ctx.platform, recordsFacts),
          searchOptimisationRules(ctx.platform),
        ].join('\n\n'),
      ),
      temperature: 0.5,
      maxTokens: 8000,
      prompt: `Create the SEO content brief for this piece.

Working title: ${article.title}
Post type: ${article.post_type} | Category: ${article.category}
${angleBrief ? `\n${angleBrief}\n` : ''}${planBrief ? `\n${planBrief}\n` : ''}
${structureBrief(shape, ctx.platform)}

Research dossier:
${JSON.stringify(article.research, null, 2)}

Build the outline to execute the shape, the angle and the keyword plan:
- The sections ARE the shape's running order above. Every required section kind
  gets at least one heading; a section marked "repeats" gets one heading per
  ${wording.repeatedItems} the dossier supports.
- Write the headings for this piece. The shape's labels say what a section is
  for, not what to call it — a heading copied from the label is a template.
${angle ? `- The sections must argue the thesis. Every claim under "what this piece says
  that the top results do not" gets a section or a named sub-point. That list
  is the reason this piece exists.` : ''}
- Every People Also Ask question is answered — inside the section that owns it,
  or as an FAQ entry where the shape carries an FAQ. None get dropped.
- Every content gap is covered — inside the section that owns it, or as an
  extra section placed within the shape's running order rather than appended to
  it. The gaps are the reason this piece can outrank the pages already there.
  Give an extra section an empty "kind".
- Exactly ${budget.passages} section${budget.passages === 1 ? '' : 's'} carry an extractable answer (${budget.words.min}-${budget.words.max} words), and they are
  the ones the shape marks "extractable answer". Set "extractable": true on
  those and false on every other section, and put the answer block verbatim in
  the extractable sections' points.
- Order sections by the shape, then by the reader's decision path — never by
  copying the running order of a competing page.
${plan ? `- seoTitle: use one of the plan's title options, or a better one under 60 chars.
- dek: use the plan's meta description, or a better one in 140-160 chars.
- wordCountTarget: ${plan.wordCountTarget}, from the live SERP read. Do not raise it to pad.
` : ''}${graphics ? `\n${graphicPlanBrief(graphics, opensWithTakeaways(shape))}\n` : ''}
Return JSON:
{"seoTitle": string (≤60 chars, front-loaded primary keyword, include the year when natural),
 "dek": string (140-160 chars, includes primary keyword, sells the click honestly),
 "slug": string (kebab-case, short, keyword-bearing),
 "kind": string (human badge label, e.g. ${wording.kindExamples}),
 "searchIntent": string,
 "primaryKeyword": string,
 "secondaryKeywords": string[],
 "tags": string[] (4-7 lowercase tags),
 "wordCountTarget": number (${plan ? plan.wordCountTarget : `at least ${wordFloor(article.post_type, ctx.platform.monetisation)}`}),
 "sections": [{"heading": string (H2 text, written for this piece),
               "kind": string (the shape's section kind this heading executes),
               "extractable": boolean (true for exactly ${budget.passages} of the sections),
               "points": string[] (what it must cover, ${wording.dossierItems}, and for an extractable section the answer block verbatim)}],
 "faq": ${faqInstruction(shape, plan)}${
        graphics
          ? `,
 "graphics": [{"type": string (one of the graphic types above),
               "section": string (the heading it sits under, or "opening"),
               "title": string (what it shows, up to 90 chars),
               "data": string (the dossier facts, figures or prices that fill it)}]`
          : ''
      }}`,
    },
    tracker,
    schemaCheck(outlineReplySchema(graphics)),
  );

  return { brief: finaliseBrief(brief, { platform: ctx.platform, article, plan, shape }), found: found.outcome() };
}

/**
 * The reply's fields the pipeline relies on. The slug and title are written
 * straight onto the article row, so a brief missing either leaves an
 * untitled, unroutable piece in the pipeline; a planned graphic must be one
 * the article's site draws for its sport.
 */
function outlineReplySchema(graphics: GraphicMenu | null) {
  const reply = z
    .object({ seoTitle: z.string().trim().min(1), slug: z.string(), sections: z.array(z.unknown()) })
    .passthrough();
  if (!graphics) return reply;
  const offered: readonly string[] = graphicTypesOffered(graphics);
  const planned = plannedGraphicSchema.extend({
    type: plannedGraphicSchema.shape.type.refine((type) => offered.includes(type), {
      message: `must be one of ${offered.join(', ')}`,
    }),
  });
  return reply.extend({
    graphics: z
      .array(planned)
      .refine((list) => list.filter((graphic) => graphic.type !== TAKEAWAYS_GRAPHIC_TYPE).length <= GRAPHICS_PER_ARTICLE.max, {
        message: `must plan at most ${GRAPHICS_PER_ARTICLE.max} graphics besides the key takeaways`,
      }),
  });
}

/** What the outliner is told about the graphics it plans. */
function graphicPlanBrief(menu: GraphicMenu, takeaways: boolean): string {
  const { min, max } = GRAPHICS_PER_ARTICLE;
  return `Graphics - the site draws each graphic from data the writer puts in the body. Plan the
ones this piece carries under "graphics":
- ${min}-${max} besides the key takeaways, each chosen for what this piece argues and the
  data the dossier holds. A type goes in the plan only when the dossier carries
  every figure it needs: plan fewer when it cannot, never one on figures nobody
  published.
${takeaways ? `- The shape's Key takeaways section is drawn as a key-takeaways graphic: plan it
  first, with section "opening".
` : ''}- Place each under the section whose point it makes, and give it a title that says
  what it shows.

Graphic types for this piece, and the data each needs:
${graphicMenuText(menu)}`;
}

/** What to ask the model for under "faq", given the shape's rule. */
function faqInstruction(shape: ShapeRecord, plan: KeywordPlan | null): string {
  if (shape.faq === 'omit') {
    return '[] (this shape carries no FAQ — the questions are the body of the piece)';
  }
  const source = plan?.paaQuestions?.length ? ' — prefer the plan\'s PAA list' : '';
  return shape.faq === 'required'
    ? `[{"question": string}] (3-5 long-tail questions${source})`
    : `[{"question": string}] (only the long-tail questions no section above answers${source}; [] when there are none)`;
}

/**
 * The deterministic half of the brief: everything the pipeline decides rather
 * than the model. Exported for the tests, because this is the part of the
 * structure contract that can be proved without a model call.
 *
 * The FAQ rule is the one to read twice. It used to be "never let the FAQ come
 * back empty", which is right when every article ends in an FAQ and wrong the
 * moment shapes differ: a shape that suppresses the FAQ would still get a
 * populated `faq[]`, the writer would emit the section, and the uniformity
 * would come back through the side door.
 */
export function finaliseBrief(
  brief: ContentBrief,
  opts: { platform: Pick<Platform, 'id'>; article: ArticleRow; plan: KeywordPlan | null; shape: ShapeRecord },
): ContentBrief {
  const { platform, article, plan, shape } = opts;

  brief.slug = slugify(brief.slug || brief.seoTitle || article.title);
  // The byline belongs to the angle stage, which picked it against the thesis
  // and the beat; the outliner is not asked for one. An article that predates
  // the angle stage falls back to the beat that owns its category.
  brief.author = voiceFor(platform, article.editorial_angle?.byline, article.category).id;
  // The plan's keyword is the decision of record: the outliner may reword the
  // title, but it does not get to re-target the piece.
  if (plan?.primaryKeyword) brief.primaryKeyword = plan.primaryKeyword;
  if (plan?.wordCountTarget) brief.wordCountTarget = plan.wordCountTarget;

  brief.sections = enforcePassageBudget(brief.sections, shape);
  brief.faq = enforceFaqRule(brief.faq, shape, plan);
  // The record of decision travels with the brief: the writer and the SEO
  // reviewer both serialise the whole brief into their prompt, so this is what
  // carries the shape downstream without either of them loading anything.
  brief.structureShape = shapeRecord(shape);
  return brief;
}

/**
 * The passage budget as a hard cap. A model asked for three extractable
 * answers will sometimes return eight, and eight is the uniform per-H2 block
 * this library replaced. The kinds the shape marks are preferred; ties break
 * on the running order, so the article's lead answer is never the one dropped.
 */
function enforcePassageBudget(
  sections: ContentBrief['sections'],
  shape: ShapeRecord,
): ContentBrief['sections'] {
  const list = (Array.isArray(sections) ? sections : []).filter((s) => s?.heading?.trim());
  const answerKinds = new Set(
    shape.sections.filter((s) => s.carriesAnswer).map((s) => s.kind),
  );
  const ranked = list
    .map((section, index) => ({ section, index }))
    .filter(({ section }) => section.extractable !== false)
    .sort((a, b) => {
      const kindA = answerKinds.has(a.section.kind ?? '') ? 0 : 1;
      const kindB = answerKinds.has(b.section.kind ?? '') ? 0 : 1;
      return kindA - kindB || a.index - b.index;
    });
  const spend = new Set(
    ranked.slice(0, shape.passageBudget.passages).map(({ index }) => index),
  );
  return list.map((section, index) => ({ ...section, extractable: spend.has(index) }));
}

/**
 * The FAQ, by the shape's rule rather than by reflex.
 *
 * - required: never empty — the site parses the visible "## FAQ" into FAQPage
 *   markup, so a shape that promises one has to deliver questions.
 * - optional: whatever the model judged this piece needed, left alone.
 * - omit: dropped, so nothing downstream sees entries to write a section from.
 */
function enforceFaqRule(
  faq: ContentBrief['faq'],
  shape: ShapeRecord,
  plan: KeywordPlan | null,
): ContentBrief['faq'] {
  if (shape.faq === 'omit') return [];
  const entries = (Array.isArray(faq) ? faq : []).filter((entry) => entry?.question?.trim());
  if (shape.faq === 'optional' || entries.length > 0) return entries;
  return (plan?.paaQuestions ?? []).slice(0, 4).map((question) => ({ question }));
}
