// Approver - the last look at a page before it goes out, on a site that
// publishes without a person. It settles what the SEO review left open, reads
// the whole printed page against the research, and says which words to take out
// so that the rest can go. The claims, its own finds and the serious faults it
// calls settled, and what its last cuts were for, it is asked about a second
// time, on those points alone.
//
// It may search to check a fact, but it judges the page against the research
// alone and it never writes: whether its answer comes to an approval is worked
// out in pipeline/approval.ts, which looks up every quote it gives in the
// research, and its edits are held to content/cuts.ts.
import { z } from 'zod';
import { chatJson, type ChatOptions, schemaCheck, type UsageTracker } from '../llm/index.js';
import { shapeOf } from '../llm/replyShape.js';
import { APPROVAL_FIELDS, type ApprovalEdit, GRAPHIC_APPROVAL_FIELD, type ResearchDossier, type TopicRow } from '../pipeline/types.js';
import { type CitationStyle, citationStyleFor } from '../content/citations.js';
import type { PageFacts } from '../content/contract.js';
import type { EditableText } from '../content/cuts.js';
import { GRAPHIC_FENCE } from '../content/graphics.js';
import type { OfferEvidence } from '../content/offers.js';
import { KEY_TAKEAWAYS } from '../content/readability.js';
import type { MonetisationMode } from '../platform/types.js';
import { CHECK_ONLY_SEARCH, type PromptContext, siteContext, sourceDiscipline, verificationRules } from './context.js';

/** The agent id its sessions and its model override carry. */
export const APPROVER_AGENT = 'approver';

/** How an issue the review raised stands now. */
export const ISSUE_VERDICTS = ['removed', 'supported', 'derived', 'cosmetic', 'open'] as const;

export type IssueVerdict = (typeof ISSUE_VERDICTS)[number];

export function isIssueVerdict(value: unknown): value is IssueVerdict {
  return ISSUE_VERDICTS.some((verdict) => verdict === value);
}

/** What each verdict says, and what the answer has to give with it. */
const VERDICT_MEANINGS: Readonly<Record<IssueVerdict, string>> = {
  removed: `the page no longer says it, in any words, or now says only the part of
  it that is true.`,
  supported: `the research carries it, of that very product, team or source. Put
  the words that carry it in "quotes", copied exactly from the research, in whole
  phrases. Together they must hold every figure in it.`,
  derived: `the page works it out, or calls it an assumption. Put in "quotes" the
  words it comes from, copied exactly from the research or the page, and give the
  working in "why".`,
  cosmetic: `it is about wording, tone, length, structure, search terms, how
  strongly the page argues or something it leaves out, and no reader would be
  misled. Say in "why" how you know. Never use this for a fact.`,
  open: 'it stands. Say why in one plain sentence.',
};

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
  /** Said outright, so that a page never goes out on an answer that only lists nothing. */
  canGoOut: z
    .boolean()
    .describe('true when the page can go out exactly as it stands; when it cannot, the lists above say why'),
  summary: z
    .string()
    .describe('one or two plain sentences: whether the page can go out as it stands and, if not, the main reason'),
});

export type ApproverReply = z.infer<typeof approverReplySchema>;

export const closingReplySchema = z.object({
  checks: z.array(
    z.object({
      number: z.number().int(),
      ok: z.boolean(),
      why: z.string().default('').describe('what is wrong, or "" when it is ok'),
    }),
  ),
});

export type ClosingReply = z.infer<typeof closingReplySchema>;

/** The reply to this many lines. One it leaves out is asked for again: with dozens of them a slip is no verdict. */
const closingReplyTo = (lines: number) =>
  closingReplySchema.refine(
    ({ checks }) => {
      const answered = new Set(checks.map(({ number }) => number));
      return answered.size === lines && Array.from({ length: lines }, (_, index) => index + 1).every((number) => answered.has(number));
    },
    { path: ['checks'], message: `answer every line from 1 to ${lines}, and no other` },
  );

/** The dossier without the parts that plan the article instead of evidencing it, and what a person gave it to work from. */
export type Evidence = Omit<ResearchDossier, 'keywords' | 'faqIdeas' | 'sufficiency'> & {
  attachedOffers?: OfferEvidence[];
  operatorBrief?: { instructions: TopicRow['instructions']; references: TopicRow['research_notes'] };
};

/** The page as it would be published. */
export interface PrintedPage extends EditableText {
  tags: readonly string[];
  heroAlt: string | null;
  /** The structured facts printed beside the body: picks with prices, measured claims, the launch date. */
  beside: Omit<PageFacts, 'sources'>;
  /** In the order the page lists them, which is how its citation markers count them where it has any. */
  sources: NonNullable<PageFacts['sources']>;
}

export interface ApproverInput {
  page: PrintedPage;
  evidence: Evidence | null;
  /** What the review and any earlier answer left to settle, numbered from 1 in this order. */
  issues: readonly string[];
  /** Whether words may be taken out; false once the page is live or a person has it. */
  mayEdit: boolean;
  /** What the answers before this one left to put right; empty on the first. */
  notes: readonly string[];
}

export interface ClosingInput {
  page: PrintedPage;
  evidence: Evidence | null;
  /** What the last reading left open or called settled, and what it said of the page as a whole. */
  points: readonly string[];
  /** The edits it asked for, as they were made; empty when it asked for none. */
  changes: readonly ApprovalEdit[];
}

/** What the site prints around every article by itself, which the page below therefore lacks. */
const PRINTED_AROUND: Readonly<Record<MonetisationMode, string>> = {
  amazon: 'the date, the byline and, where there are links to shops, a notice that it earns a commission from them',
  betting: 'the date, the byline and a responsible gambling notice',
  none: 'the date and the byline',
};

/** What the approver has to know about the site's own links, which no research carries. */
const GO_LINKS: Readonly<Record<MonetisationMode, string>> = {
  amazon: `
Every /go/ link opens Amazon, and its words have to say so or name the product.
That is Amazon's rule for the site, not a claim the research has to carry.`,
  betting: '',
  none: '',
};

/** The edit rules, as the page cites: with numbered markers, or with none. */
function editRules(citations: CitationStyle): string {
  const markers = citations === 'markers';
  return `EDITS. Take out what is wrong and leave everything else alone. An edit either
cuts words or says the same thing shorter without the part that is wrong.
- "original" is copied from the page character for character: whole words, from
  one line, and long enough to be found there only once.${markers ? ` Include the citation
  marker of a claim you cut.` : ''}
- "replacement" is "" to cut the original. Otherwise it is never longer than the
  original, and it never brings in a figure, a name, a link or a citation marker
  the original does not have. Never swap one figure for another, even when the
  research or a suggested fix has the right one.
- Never take out a "not", a "no" or a "never" and leave the words it was about.
  That turns the sentence round.
- Take a claim out everywhere it appears: title, dek, takeaways, body, tables,
  graphics and FAQ. That is one edit for each place.
${markers ? `- When a fact is right and only its citation marker is wrong, cut the marker and
  keep the fact.
` : ''}- To take out a list item or a table row, quote its whole line. Inside a table
  row, keep every "|".
- Keep every heading, every link with its words as they are, and enough of each
  sentence to read well. A heading, and the page's own title and dek, can be
  reworded, never emptied.
- A block that starts with \`\`\`${GRAPHIC_FENCE} is what the site draws a graphic from. Its
  words are edited with the field "${GRAPHIC_APPROVAL_FIELD}" and the rules above. Copy "original"
  from between two quotation marks of its title, alt or data: all that stands
  there, or a part. The alt says again what the data shows, so a claim in one is
  nearly always in the other. The same words are edited in both at once, other
  words need an edit of their own. But what is quoted whole and has no full stop
  is edited there alone: to reach the alt as well, quote it there with the word
  or the mark beside it.
- The bare numbers in a graphic, their "unit", its "date", its "assumptions" and
  its "sources" cannot be changed. When one is wrong, cut the label beside it,
  quoted whole, even when other text has the same words: the tile, row, step or
  price goes with it. A unit cut whole takes its tile, or the whole chart. Words
  that point to what is gone, or count it ("Five prices"), then have to go as
  well.
- A graphic goes when its title is cut whole, and also when its alt is: say a
  wrong alt shorter instead. The key takeaways never go and keep at least
  ${KEY_TAKEAWAYS.leastPoints} points, and a graphic that is all there is under a heading stays.
Edit only what you called open or listed as a problem. The tags, the image
description, the sources and the facts printed beside the body cannot be edited:
list what is wrong there. When cutting would leave the page without its point,
make no edit and leave the problem standing. A page with an edit is read again
before it goes out.`;
}

const NO_EDITS = `EDITS. This page is already live, or a person has worked on it, so nothing in it
may change. Return an empty "edits" list.`;

const EVIDENCE_RULE = `The research below, every field of it, is the only evidence there is.
A page you find by search can show a fact has gone stale, but it never lets a
fact stay, and what you remember is not evidence.`;

const MAY_STAY = `- The research carries it. Loose wording and sensible rounding are fine.
- The page works it out from figures the research carries, and the sum is right.
- The page itself calls it an assumption or an example.`;

/** The research as both requests show it. */
export const researchShown = (evidence: Evidence | null): string => JSON.stringify(evidence, null, 2);

/** The sources as the page lists them: numbered as its citation markers number them, or listed where it has none. */
const sourceLines = (sources: PrintedPage['sources'], citations: CitationStyle): string =>
  sources
    .map(({ publisher, date, url }, index) => {
      const from = [publisher, date].filter(Boolean).join(', ');
      return `${citations === 'markers' ? `[${index + 1}]` : '-'} ${from ? `${from}: ` : ''}${url}`;
    })
    .join('\n');

const SOURCES_HEADING: Readonly<Record<CitationStyle, string>> = {
  markers: 'Sources, as the citation markers number them:',
  'plain-words': 'Sources, as the page lists them under the article:',
};

/** The page as a reader gets it, then the research, as both requests show them. */
function pageAndResearch(ctx: PromptContext, page: PrintedPage, evidence: Evidence | null): string {
  const citations = citationStyleFor(ctx.platform.id);
  return `THE PAGE
Around it ${ctx.platform.name} itself prints ${PRINTED_AROUND[ctx.platform.monetisation]}.
Nothing is wrong when one of those is missing here.${GO_LINKS[ctx.platform.monetisation]}
Title: ${page.title}
Dek: ${page.dek}
Tags: ${page.tags.join(', ') || '(none)'}
Image description: ${page.heroAlt ?? '(none)'}
${SOURCES_HEADING[citations]}
${sourceLines(page.sources, citations) || '(none)'}
Printed beside the body:
${JSON.stringify(page.beside, null, 2)}

Body:
${page.body}

THE RESEARCH
${researchShown(evidence)}`;
}

type Request = Pick<ChatOptions, 'system' | 'temperature' | 'prompt'>;

const systemFor = (ctx: PromptContext): string =>
  [siteContext(ctx), sourceDiscipline(ctx.platform), verificationRules(ctx.edition, ctx.platform), CHECK_ONLY_SEARCH].join(
    '\n\n',
  );

/** The approver's request to the model, without the model and the platform id. Pure, for the tests. */
export function approverRequest(
  ctx: PromptContext,
  { page, evidence, issues, mayEdit, notes }: ApproverInput,
): Request {
  const citations = citationStyleFor(ctx.platform.id);
  return {
    system: systemFor(ctx),
    temperature: 0,
    prompt: `You are the Approver for ${ctx.platform.name}. Decide whether this page can go out.
Nobody reads it after you: what you clear is published as it stands, and what
you leave open waits for a person.

Ask one question: could a reader be misled? Not whether the writing could be
better. ${EVIDENCE_RULE}

A fact is a figure, price, date, spec, name, quote, result, or something said to
come from a source. A fact may stay when one of these is true:
${MAY_STAY}

ISSUES. Earlier readings raised the numbered issues below. The page may have
changed since, and a reading can be wrong. Give each one a verdict:
${ISSUE_VERDICTS.map((verdict) => `- "${verdict}": ${VERDICT_MEANINGS[verdict]}`).join('\n')}
An issue marked [serious] comes from a reviewer who could open live pages, and
those are newer than the research. The research cannot settle it, so it is never
"supported" or "derived". Where it says a fact is wrong or out of date, leave it
open and cut that fact.

PROBLEMS. Then read the whole page yourself: title, dek, tags, image description,
body, tables and the facts printed beside the body. List every place that could
mislead a reader and is not already in the issues:
- a fact the research does not carry
${citations === 'markers' ? `- a fact credited to the wrong source, or a citation marker on a claim that
  source does not make` : '- a fact credited to the wrong source'}
- the page disagreeing with itself or with the research: two prices for one
  thing, or a title, dek or heading promising what the body denies
- a rule, a sum or a comparison that comes out the wrong way round
- advice on health, safety, money or a bet that goes further than a sourced fact
  in the research, or that another line of the page contradicts
- the day a page was read given as the day something happened or was published
- a claim that ${ctx.platform.name} tested, used or saw something itself
Leave out anything about style, and what the image description says is in the
picture: you cannot see it, and an object, a colour or a place in it needs no
research. A price, a date or a result there is a fact like any other. "quote" is
copied from the page.

${mayEdit ? editRules(citations) : NO_EDITS}
${
  notes.length > 0
    ? `
STILL TO PUT RIGHT after your last answer. The page below already has the edits
that were accepted.
${notes.map((note) => `- ${note}`).join('\n')}
`
    : ''
}
Issues to settle:
${issues.map((issue, index) => `${index + 1}. ${issue}`).join('\n') || '(none)'}

${pageAndResearch(ctx, page, evidence)}

Return JSON:
${shapeOf(approverReplySchema)}`,
  };
}

const changeLine = ({ field, before, after }: ApprovalEdit): string =>
  after.trim() === '' ? `Cut from the ${field}: "${before}"` : `Reworded in the ${field}: "${before}" now reads "${after}"`;

const CHANGES_MADE = `The last changes you asked for on this
page are made. Say whether they did what they were for. Nobody reads the page
after you: it goes out as it stands, or it waits for a person.`;

const CHANGE_RULE = `
- "Cut" and "Reworded" are the changes. One is ok when what stands there now is
  true by the research, says nothing the old words did not, and reads as finished
  writing, and no other sentence leans on the words that went.`;

const CALLED_SETTLED = `Your last answer called the
faults below settled, and asked for no change. Say whether they are. When they
are, the page goes out as it stands, and nobody reads it after you.`;

/** The closing check's request to the model. Pure, for the tests. */
export function closingRequest(ctx: PromptContext, { page, evidence, points, changes }: ClosingInput): Request {
  return {
    system: systemFor(ctx),
    temperature: 0,
    prompt: `You are the Approver for ${ctx.platform.name}. ${changes.length > 0 ? CHANGES_MADE : CALLED_SETTLED}

${EVIDENCE_RULE}

Answer every numbered line below and look for nothing else:
- A "Point" is a fault an earlier reading found. It is ok when the page no longer
  has it anywhere, in any words, or when what the page still says of it may stay.
  One about how the page is written, or what it leaves out, is ok when no reader
  would be misled. Look at the title, dek, takeaways, body, tables, graphics and
  their alt, image description and the facts printed beside the body.${changes.length > 0 ? CHANGE_RULE : ''}
A fact may stay when one of these is true of that very product, team or source:
${MAY_STAY}
What a point says a live page has is newer than the research, which cannot
settle it.
When you are not sure, it is not ok. Say what is wrong in "why", in one plain
sentence.

${[...points.map((point) => `Point: ${point}`), ...changes.map(changeLine)].map((line, index) => `${index + 1}. ${line}`).join('\n')}

${pageAndResearch(ctx, page, evidence)}

Return JSON:
${shapeOf(closingReplySchema)}`,
  };
}

async function ask<T>(
  ctx: PromptContext,
  request: Request,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  model: string,
  tracker: UsageTracker,
): Promise<T> {
  // Parsed again for the defaults: the check only says whether the reply parses.
  return schema.parse(
    await chatJson<unknown>(
      { platformId: ctx.platform.id, model, search: true, ...request },
      tracker,
      schemaCheck(schema as z.ZodType<unknown, z.ZodTypeDef, unknown>),
    ),
  );
}

export const runApprover = (
  ctx: PromptContext,
  input: ApproverInput,
  model: string,
  tracker: UsageTracker,
): Promise<ApproverReply> => ask(ctx, approverRequest(ctx, input), approverReplySchema, model, tracker);

/** Whether what was wrong is gone, and what the last edits left is true: the one answer given on the page after them. */
export const runClosingCheck = (
  ctx: PromptContext,
  input: ClosingInput,
  model: string,
  tracker: UsageTracker,
): Promise<ClosingReply> =>
  ask(ctx, closingRequest(ctx, input), closingReplyTo(input.points.length + input.changes.length), model, tracker);
