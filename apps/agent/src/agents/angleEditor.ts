// Angle editor - decides what the piece argues, before anybody writes it.
//
// The gap this fills is the one a human reviewer reads as "no meaningful
// curation". Research gathers evidence, the keyword stage picks a query, the
// outliner turns the dossier into sections and the writer fills them. At no
// point does anything decide what the article is FOR, so the output is
// complete, correct and says nothing - the same silhouette and the same
// non-position on every topic.
//
// Grounded strictly in the dossier and the keyword plan's competitor reads.
// It may search, but only to check the evidence it reasons from: an angle is a
// judgement about evidence we already hold, and one built on the top three
// results would come back with their take, which is the one take we cannot use.
//
// The stage is allowed to come back empty-handed. `defensible: false` records
// that the evidence supports no real position, which is a far better input to
// the writer than a manufactured contrarian claim it would then have to
// defend with invented reasons.
import { chatJson, requireKeys, UsageTracker } from '../llm/index.js';
import { voiceFor, voicesFor } from '../content/contract.js';
import { shapesForPostType } from '../content/shapes.js';
import {
  CHECK_ONLY_SEARCH,
  editionMarket,
  keywordPlanBrief,
  moneyExample,
  operatorBrief,
  type PromptContext,
  siteContext,
  sourceDiscipline,
  verificationRules,
  withAgentGoal,
} from './context.js';
import type { ArticleRow, EditorialAngle, TopicRow } from '../pipeline/types.js';
import type { Edition, MonetisationMode, Platform } from '../platform/types.js';

/**
 * The shape a post type falls back to when the model names one the platform
 * does not publish. Deliberately not a single default: one fallback shape for
 * everything would rebuild the uniform skeleton this stage exists to break.
 */
const SHAPE_BY_POST_TYPE: Record<string, string> = {
  guide: 'segmented-buyers',
  roundup: 'ranked-list',
  article: 'question-led',
};

/** The fallback for a post type with no preference of its own, where the platform offers it. */
const DEFAULT_SHAPE = 'question-led';

/** The angle prompt's worked examples, in the language of what the platform publishes. */
interface AngleExamples {
  /** A thesis and a non-thesis, and where the evidence for one comes from. */
  thesis: string;
  /** A reader as a situation, beating one as a demographic. */
  reader: string;
  /** Where a non-obvious take usually lives, ending on an example of one. */
  take: string;
  /** The reflex the shape choice must not fall back on. */
  shapeDefault: string;
  /** What every piece on the platform must be, beyond what its topic is about; empty where nothing is set. */
  focus: string;
}

function shoppingAngleExamples(edition: Edition): AngleExamples {
  const thresholdPrice = moneyExample(edition, 300);
  const market = editionMarket(edition);
  return {
    thesis: `"The Ninja is the only one
of these worth buying ${thresholdPrice ? `above ${thresholdPrice}` : 'at full price'}, and the Dyson is not" is a thesis. "There
are several good options depending on your needs" is not - it is the absence
of one. The thesis must be provable from the dossier: point at the facts,
complaints, failure modes or prices that carry it.`,
    reader: `"Someone replacing a corded vacuum in
a two-bedroom flat with no carpet" beats "${market ? `${market.adjective} ` : ''}shoppers aged 25-45".`,
    take: `Owner complaints and
failure modes are where these usually live - a product everyone recommends
that owners say dies in year two is a take.`,
    shapeDefault: `do not default to the list format because the topic is a product
roundup`,
    focus: '',
  };
}

function bettingAngleExamples(edition: Edition): AngleExamples {
  const market = editionMarket(edition);
  return {
    thesis: `"Home advantage is worth
less in this competition than its prices assume" is a thesis. "There are
several ways this could go" is not - it is the absence of one. The thesis must
be provable from the dossier: point at the facts, form, team news or prices
that carry it.`,
    reader: `"Someone who bets most rounds and has
never used a line market" beats "${market ? `${market.adjective} ` : ''}sports fans aged 25-45".`,
    take: `Team news, schedule
quirks and how a market is priced are where these usually live - a favourite
everyone tips that has lost four of its last five on a short turnaround is a
take.`,
    shapeDefault: `do not default to the shape the last piece on this
sport took`,
    focus: `BETTING ANGLE. Every piece is betting analysis, never a news report. A news
topic becomes the betting question it raises: "series score" becomes "Boxing
Day Test betting: what the series score means for the markets". The thesis
names the market it bears on and where the evidence points, so the piece can
close on a hedged lean or an explicit pass. Only a topic with no betting market
at all makes no call.`,
  };
}

const ANGLE_EXAMPLES_BY_MODE: Readonly<Record<MonetisationMode, (edition: Edition) => AngleExamples>> = {
  amazon: shoppingAngleExamples,
  none: shoppingAngleExamples,
  betting: bettingAngleExamples,
};

export async function runAngleEditor(
  ctx: PromptContext,
  article: ArticleRow,
  topic: TopicRow | null,
  model: string,
  tracker: UsageTracker,
): Promise<EditorialAngle> {
  const plan = article.keyword_plan;
  const planBrief = keywordPlanBrief(plan);
  const brief = operatorBrief(topic);
  const shapes = shapesForPostType(ctx.platform, article.post_type);
  const voices = voicesFor(ctx.platform);
  const examples = ANGLE_EXAMPLES_BY_MODE[ctx.platform.monetisation](ctx.edition);

  const angle = await chatJson<EditorialAngle>(
    {
      platformId: ctx.platform.id,
      model,
      search: true,
      system: withAgentGoal(
        ctx,
        'angle',
        [siteContext(ctx), sourceDiscipline(ctx.platform), verificationRules(ctx.edition, ctx.platform), CHECK_ONLY_SEARCH].join(
          '\n\n',
        ),
      ),
      temperature: 0.6,
      maxTokens: 4000,
      prompt: `You are the commissioning editor. Before this piece is outlined, decide what it
argues. Everything downstream is held to what you write here.
${brief ? `\n${brief}\n` : ''}${planBrief ? `\n${planBrief}\n` : ''}
Working title: ${article.title}
Post type: ${article.post_type} | Category: ${article.category}

Research dossier - the ONLY evidence you may reason from:
${JSON.stringify(article.research, null, 2)}

What to decide:

THESIS. One sentence someone could disagree with. ${examples.thesis}
${examples.focus ? `\n${examples.focus}\n` : ''}
READER. A situation, not a demographic. ${examples.reader}

CONTRARIAN OR NON-OBVIOUS TAKE. The thing the evidence supports that a reader
skimming the top three results would not come away with. ${examples.take} Do NOT invent one. If the dossier
does not support a position beyond what the competition already says, set
defensible=false, leave contrarianTake empty, and say in "weakness" exactly
what evidence was missing. That is a legitimate outcome and it will be
recorded on the article: a fabricated take is worse than none.

INFORMATION GAIN. What this piece says that the top three results do not, one
entry per claim. Each names the competitor URL that lacks it (use the URLs in
the keyword plan above - never invent one) and the dossier evidence that lets
us say it. If the keyword plan has no competitors, return an empty list rather
than guessing at what they cover.

SHAPE. The structural silhouette the piece takes. Pick the one that fits this
thesis; ${examples.shapeDefault}. Every article on this site currently opens the same way, and that
sameness is the defect this stage exists to fix.
${shapes.map((shape) => `  - ${shape.id}: ${shape.description}`).join('\n')}

${
  voices.length === 1
    ? `BYLINE. The piece publishes as ${ctx.platform.bylineName} in its one house voice, so
the byline is always "${voices[0].id}".`
    : `BYLINE. The piece publishes as ${ctx.platform.bylineName} whatever you choose; what you
are picking is which beat's voice writes it, judged on the thesis and the
subject. The beat becomes a tag on the byline, never a byline of its own.
${voices.map((a) => `  - ${a.id}: ${a.label || 'house voice'} - ${a.beat}. Cares about: ${a.voice.cares}`).join('\n')}`
}

Return JSON:
{"thesis": string (one sentence, arguable, provable from the dossier),
 "reader": string (a situation),
 "defensible": boolean (false when the evidence supports no real position),
 "contrarianTake": string (the non-obvious take, or "" when defensible is false),
 "weakness": string (when defensible is false, the evidence that was missing; "" otherwise),
 "informationGain": [{"claim": string, "absentFrom": string (a competitor URL from the plan), "evidence": string (what in the dossier proves it)}],
 "shape": one of ${shapes.map((shape) => `"${shape.id}"`).join(' | ')},
 "shapeRationale": string (1-2 sentences: why this shape beats the others here),
 "byline": one of ${voices.map((a) => `"${a.id}"`).join(' | ')} (the beat voice),
 "bylineRationale": string (one sentence)}`,
    },
    tracker,
    // The thesis is the whole product of this stage; without it the record is
    // an empty shell that every downstream prompt would still be told to obey.
    requireKeys<EditorialAngle>('thesis', 'shape'),
  );

  return normaliseAngle(angle, {
    postType: article.post_type,
    category: article.category,
    competitorUrls: (plan?.competitors ?? []).map((c) => c.url),
    shapes: shapes.map((shape) => shape.id),
    platform: ctx.platform,
  });
}

/** The shape recorded when the model named none the platform publishes. */
function fallbackShape(postType: string, shapes: readonly string[]): string {
  const preferred = Object.hasOwn(SHAPE_BY_POST_TYPE, postType) ? SHAPE_BY_POST_TYPE[postType] : DEFAULT_SHAPE;
  return [preferred, DEFAULT_SHAPE].find((id) => shapes.includes(id)) ?? shapes[0];
}

/**
 * Turn whatever the model returned into a record four downstream prompts and
 * the admin panel can rely on. Exported for the tests.
 *
 * Two rules here carry weight beyond shape-checking:
 *
 *  - A thesis-less angle is not defensible, whatever the model said about
 *    itself. A model that returns `defensible: true` with an empty thesis has
 *    told us it found nothing; recording that as a defended position would
 *    hand the writer a claim with no content behind it.
 *  - Information gain is checked against the competitor URLs the keyword
 *    stage actually read. A claim attributed to a URL nobody fetched is not
 *    information gain, it is a guess about a page we never opened.
 */
export function normaliseAngle(
  raw: unknown,
  opts: {
    postType: string;
    category: string;
    competitorUrls: string[];
    /** The shape ids the platform offers for the post type - the only ones an angle may record. */
    shapes: readonly string[];
    /** The platform whose voices are the only ones an angle may commission. */
    platform: Pick<Platform, 'id'>;
  },
): EditorialAngle {
  const record = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

  const a = record(raw);
  const thesis = text(a.thesis);
  const contrarianTake = text(a.contrarianTake);
  // A take is only defensible when there is something to defend. Both the
  // model's own verdict and the presence of a thesis have to agree.
  const defensible = a.defensible !== false && thesis !== '' && contrarianTake !== '';

  const known = new Set(opts.competitorUrls);
  const informationGain = (Array.isArray(a.informationGain) ? a.informationGain : [])
    .map((entry) => {
      const g = record(entry);
      const absentFrom = text(g.absentFrom);
      return {
        claim: text(g.claim),
        // An unread URL is dropped rather than kept: the claim survives, the
        // false attribution does not.
        absentFrom: known.has(absentFrom) ? absentFrom : '',
        evidence: text(g.evidence),
      };
    })
    .filter((g) => g.claim !== '');

  const shape = text(a.shape);
  const byline = voiceFor(opts.platform, text(a.byline), opts.category);

  return {
    thesis,
    reader: text(a.reader),
    defensible,
    contrarianTake: defensible ? contrarianTake : '',
    weakness: defensible
      ? ''
      : text(a.weakness) ||
        (thesis === ''
          ? 'The angle stage returned no thesis, so nothing was recorded for this piece to argue.'
          : 'No take beyond what the top results already say was supported by the dossier.'),
    informationGain,
    shape: opts.shapes.includes(shape) ? shape : fallbackShape(opts.postType, opts.shapes),
    shapeRationale: text(a.shapeRationale),
    byline: byline.id,
    bylineRationale: text(a.bylineRationale),
  };
}
