// Approver - the last look at a page before it goes out, on a site that
// publishes without a person. It settles what the SEO review left open, reads
// the whole printed page against the research, and says which words to take out
// so that the rest can go.
//
// It has no web access and it never writes: whether its answer comes to an
// approval is worked out in pipeline/approval.ts, which looks up every quote it
// gives, and its edits are held to content/cuts.ts.
import { z } from 'zod';
import { chatJson, type ChatOptions, schemaCheck, type UsageTracker } from '../llm/index.js';
import { APPROVAL_FIELDS, type ResearchDossier } from '../pipeline/types.js';
import type { EditableText } from '../content/cuts.js';
import type { ArticleSource } from '../content/sources.js';
import type { MonetisationMode } from '../platform/types.js';
import { type PromptContext, siteContext, SOURCE_DISCIPLINE_BY_MODE } from './context.js';

/** The agent id its sessions and its model override carry. */
export const APPROVER_AGENT = 'approver';

/**
 * How an issue the review raised stands now:
 *  - removed: the page no longer says it.
 *  - supported: the research carries it, in the words quoted.
 *  - derived: worked out on the page from figures the research carries, or
 *    called an assumption by the page itself.
 *  - cosmetic: it is about how the page reads, and misleads nobody.
 *  - open: it stands.
 */
export const ISSUE_VERDICTS = ['removed', 'supported', 'derived', 'cosmetic', 'open'] as const;

export type IssueVerdict = (typeof ISSUE_VERDICTS)[number];

export const approverReplySchema = z.object({
  issues: z.array(
    z.object({
      number: z.number().int(),
      verdict: z.enum(ISSUE_VERDICTS),
      quotes: z.array(z.string()).default([]),
      why: z.string().default(''),
    }),
  ),
  problems: z.array(z.object({ quote: z.string(), why: z.string() })),
  edits: z.array(z.object({ field: z.enum(APPROVAL_FIELDS), original: z.string(), replacement: z.string() })),
  summary: z.string(),
});

export type ApproverReply = z.infer<typeof approverReplySchema>;

/** The dossier without the parts that plan the article instead of evidencing it. */
export type Evidence = Omit<ResearchDossier, 'keywords' | 'faqIdeas' | 'sufficiency'>;

/** The page as it would be published. */
export interface PrintedPage extends EditableText {
  tags: readonly string[];
  heroAlt: string | null;
  /** The structured facts printed beside the body: picks with prices, measured claims, the launch date. */
  beside: Record<string, unknown>;
  /** In the order the body's citation markers count them. */
  sources: readonly ArticleSource[];
}

export interface ApproverInput {
  page: PrintedPage;
  evidence: Evidence | null;
  /** What the review and any earlier answer left to settle, numbered from 1 in this order. */
  issues: readonly string[];
  /** Whether words may be taken out; false once the page is live or a person has it. */
  mayEdit: boolean;
  /** What was wrong with the answer before this one; empty on the first. */
  notes: readonly string[];
}

/** What the site prints around every article by itself, which the page below therefore lacks. */
const PRINTED_AROUND: Readonly<Record<MonetisationMode, string>> = {
  amazon: 'the date, the byline and, where there are links to shops, a notice that it earns a commission from them',
  betting: 'the date, the byline and a responsible gambling notice',
  none: 'the date and the byline',
};

const EDIT_RULES = `EDITS. Take out what is wrong and leave everything else alone. An edit either
cuts words or says the same thing shorter without the part that is wrong.
- "original" is copied from the page character for character, from one line, and
  long enough to be found there only once. Include the citation marker of a
  claim you cut.
- "replacement" is "" to cut the original. Otherwise it never has more words than
  the original, and it never brings in a figure, a name, a link or a citation
  marker the original does not have. Never swap one figure for another, even when
  the research has the right one.
- Take a claim out everywhere it appears: title, dek, takeaways, body, tables and
  FAQ. That is one edit for each place.
- To take out a list item or a table row, quote its whole line. Inside a table
  row, keep every "|".
- Keep every heading, every /go/ link and enough of each sentence to read well.
  A heading, the title and the dek can be reworded, never emptied.
- A block that starts with \`\`\` cannot be edited.
Edit only what you called open or listed as a problem. When cutting would leave
the page without its point, make no edit and leave the problem standing.`;

const NO_EDITS = `EDITS. This page is already live, or a person has worked on it, so nothing in it
may change. Return an empty "edits" list.`;

/** The approver's request to the model, without the model and the platform id. Pure, for the tests. */
export function approverRequest(
  ctx: PromptContext,
  { page, evidence, issues, mayEdit, notes }: ApproverInput,
): Pick<ChatOptions, 'system' | 'temperature' | 'prompt'> {
  return {
    system: `${siteContext(ctx)}\n\n${SOURCE_DISCIPLINE_BY_MODE[ctx.platform.monetisation]}`,
    temperature: 0,
    prompt: `You are the Approver for ${ctx.platform.name}. Decide whether this page can go out.
Nobody reads it after you: what you clear is published as it stands, and what
you leave open waits for a person.

Ask one question: could a reader be misled? Not whether the writing could be
better. The research below, every field of it, is the only evidence there is. You
have no web access, and what you remember is not evidence.

A fact is a figure, price, date, spec, name, quote, result, or something said to
come from a source. A fact may stay when one of these is true:
- The research carries it. Loose wording and sensible rounding are fine.
- The page works it out from figures the research carries, and the sum is right.
- The page itself calls it an assumption or an example.

ISSUES. Earlier readings raised the numbered issues below. The page may have
changed since, and a reading can be wrong. Give each one a verdict:
- "removed": the page no longer says it.
- "supported": the research carries it. Put the words that carry it in "quotes",
  copied exactly from the research. Together they must hold every figure in it.
- "derived": the page works it out, or calls it an assumption. Put in "quotes" the
  words it comes from, copied exactly from the research or the page, and give the
  working in "why".
- "cosmetic": it is about wording, tone, length, structure, search terms or how
  strongly the page argues, and no reader would be misled. Never use this for a
  fact the research does not carry.
- "open": it stands. Say why in one plain sentence.

PROBLEMS. Then read the whole page yourself: title, dek, tags, image description,
body, tables and the facts printed beside the body. List every place that could
mislead a reader and is not already in the issues:
- a fact the research does not carry
- a fact credited to the wrong source, or a citation marker on a claim that
  source does not make
- the page disagreeing with itself or with the research: two prices for one
  thing, or a title or dek promising what the body denies
- the day a page was read given as the day something happened or was published
- a claim that ${ctx.platform.name} tested, used or saw something itself
Leave out anything about style. "quote" is copied from the page.

${mayEdit ? EDIT_RULES : NO_EDITS}
${
  notes.length > 0
    ? `
YOUR LAST ANSWER had these faults. The page below already has the edits that were
accepted. Put these right:
${notes.map((note) => `- ${note}`).join('\n')}
`
    : ''
}
Issues to settle:
${issues.map((issue, index) => `${index + 1}. ${issue}`).join('\n') || '(none)'}

THE PAGE
Around it ${ctx.platform.name} itself prints ${PRINTED_AROUND[ctx.platform.monetisation]}.
Nothing is wrong when one of those is missing here.
Title: ${page.title}
Dek: ${page.dek}
Tags: ${page.tags.join(', ') || '(none)'}
Image description: ${page.heroAlt ?? '(none)'}
Sources, as the citation markers number them:
${page.sources.map((source, index) => `[${index + 1}] ${source.publisher}${source.date ? `, ${source.date}` : ''}: ${source.url}`).join('\n') || '(none)'}
Printed beside the body:
${JSON.stringify(page.beside, null, 2)}

Body:
${page.body}

THE RESEARCH
${JSON.stringify(evidence, null, 2)}

Return JSON:
{"issues": [{"number": number, "verdict": "removed"|"supported"|"derived"|"cosmetic"|"open",
             "quotes": [string], "why": string}],
 "problems": [{"quote": string, "why": string}],
 "edits": [{"field": "title"|"dek"|"body", "original": string, "replacement": string}],
 "summary": string (one or two plain sentences: whether the page can go out as it stands and, if not, the main reason)}`,
  };
}

export async function runApprover(
  ctx: PromptContext,
  input: ApproverInput,
  model: string,
  tracker: UsageTracker,
): Promise<ApproverReply> {
  // Parsed again for the defaults: the check only says whether the reply parses.
  return approverReplySchema.parse(
    await chatJson<unknown>(
      { platformId: ctx.platform.id, model, ...approverRequest(ctx, input) },
      tracker,
      schemaCheck(approverReplySchema as z.ZodType<unknown, z.ZodTypeDef, unknown>),
    ),
  );
}
