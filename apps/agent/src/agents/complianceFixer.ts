// Compliance fixer - rewords the few sentences that broke a platform's
// compliance rules at assembly, and nothing else.
//
// The model never returns the article. It returns sentence replacements, and
// code applies them (content/sentenceReplacements.ts), so a model that wanders
// cannot touch a sentence it was not shown, a /go/ link or a citation marker.
// Whether a rewrite is good enough is not the model's call either: assembly
// runs the same checks again on the result.
//
// It may search to check a fact in a sentence it rewords, never to add one.
import { z } from 'zod';
import { chatJson, schemaCheck, UsageTracker } from '../llm/index.js';
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';
import { PEAKODDS_REPAIR_GUIDANCE } from '../platform/peakodds/repairGuidance.js';
import { ASSEMBLY_FIELDS, type AssemblyField, type AssemblyProblem } from './assembler.js';
import { CHECK_ONLY_SEARCH, type PromptContext, sourceDiscipline, verificationRules } from './context.js';

export const complianceRewriteSchema = z.object({
  replacements: z.array(
    z.object({
      field: z.enum(ASSEMBLY_FIELDS),
      original: z.string().min(1),
      replacement: z.string(),
    }),
  ),
});

export type ComplianceRewrite = z.infer<typeof complianceRewriteSchema>['replacements'][number];

/** One sentence to reword, with every rule it breaks. */
interface FlaggedSentence {
  field: AssemblyField;
  sentence: string;
  breaches: string[];
}

/** The rules every rewrite follows, whatever the platform. */
const REWRITE_RULES: readonly string[] = [
  `Keep the sentence's meaning and tone. Never add a fact, figure, name, price or
  claim that is not already in the sentence; dropping the clause that breaks the
  rule is fine.`,
  'A flagged word is never kept, whatever the sentence uses it for.',
  `A blocked domain becomes a generic description of the site; a currency amount
  is removed or described without the figure.`,
  `Keep every /go/<slug> link with the same target, and every citation marker
  such as [2] where it is. Only link text that itself breaks a rule may change.`,
  'One sentence in, one sentence out: no line breaks, headings or list markers.',
  'A tag stays a short tag.',
  '"original" is the sentence exactly as quoted below, character for character.',
];

/** Each platform's own rewording rules, on top of the ones every rewrite follows. */
const REPAIR_GUIDANCE: Readonly<Record<string, readonly string[]>> = {
  [PEAKODDS_PLATFORM_ID]: PEAKODDS_REPAIR_GUIDANCE,
};

const FIELD_NAMES: Record<AssemblyField, string> = {
  body: 'body',
  title: 'title',
  dek: 'dek',
  tags: 'tag',
  heroAlt: 'hero image alt text',
};

/** Each flagged sentence once, in the order the problems name them. */
export function flaggedSentences(problems: readonly AssemblyProblem[]): FlaggedSentence[] {
  const bySentence = new Map<string, FlaggedSentence>();
  for (const problem of problems) {
    if (!problem.field) continue;
    for (const hit of problem.hits) {
      const key = `${problem.field}\n${hit.sentence}`;
      const flagged = bySentence.get(key) ?? { field: problem.field, sentence: hit.sentence, breaches: [] };
      const breach = `the rule "${problem.rule}" with "${hit.matched.trim()}"${hit.rule === problem.rule ? '' : ` (${hit.rule})`}`;
      if (!flagged.breaches.includes(breach)) flagged.breaches.push(breach);
      bySentence.set(key, flagged);
    }
  }
  return [...bySentence.values()];
}

export async function runComplianceFixer(
  ctx: PromptContext,
  problems: readonly AssemblyProblem[],
  model: string,
  tracker: UsageTracker,
): Promise<ComplianceRewrite[]> {
  const sentences = flaggedSentences(problems);
  const { replacements } = await chatJson(
    {
      platformId: ctx.platform.id,
      model,
      system: [
        `You are the compliance sub-editor for ${ctx.platform.name}. An article has passed every
editorial stage, but a few of its sentences break the publication's compliance
rules. You reword only those sentences; the rest of the article is final.`,
        ctx.platform.editorialRules,
        sourceDiscipline(ctx.platform),
        verificationRules(ctx.edition, ctx.platform),
        CHECK_ONLY_SEARCH,
      ].join('\n\n'),
      search: true,
      temperature: 0.2,
      prompt: `Reword each flagged sentence so it no longer breaks the rules named under it.

Rules for every rewrite:
${[...REWRITE_RULES, ...(REPAIR_GUIDANCE[ctx.platform.id] ?? [])].map((rule) => `- ${rule}`).join('\n')}

Flagged sentences:
${sentences
  .map(
    (flagged, i) =>
      `${i + 1}. field "${flagged.field}" (${FIELD_NAMES[flagged.field]}): "${flagged.sentence}"\n` +
      flagged.breaches.map((breach) => `   - breaks ${breach}`).join('\n'),
  )
  .join('\n')}

Reply with JSON only, one replacement per flagged sentence:
{"replacements": [{"field": "body", "original": "<the sentence exactly as quoted>", "replacement": "<the reworded sentence>"}]}`,
    },
    tracker,
    schemaCheck(complianceRewriteSchema),
  );
  return replacements;
}
