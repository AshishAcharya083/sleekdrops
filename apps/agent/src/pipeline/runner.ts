// Stage runner — executes one pipeline stage for one claimed article,
// records an agent_session (model, tokens, cost, duration), and routes the
// article to its next stage. Verdict-driven, bounded revision loop —
// a light version of devteam-platform's card lane pattern.
//
// A stage that throws is classified before it is failed (pipeline/failures.ts):
// a transient fault costs a retry with backoff, a genuine one fails the card
// immediately with the operator-facing reason intact. Either way the card
// carries the class and the attempt count, so the panel can say whether the
// failure needs a human or just another run. A run stopped from outside - its
// budget spent, or its lease taken - is not classified and not retried here:
// the card already says what stopped it, and repeating the attempt at once
// would cost the same budget again to learn nothing. A run that meets the Claude
// subscription's usage hold is neither: it goes back to the queue as it stands,
// with no attempt counted, and waits for the reset (llm/claudeUsage.ts).
import { z } from 'zod';
import { MONETISED_INTENTS, storedHeroImage } from '../content/contract.js';
import { comparesProducts, NoProductsError, withDiscoveredProducts } from '../content/evidence.js';
import { FACT_REFUSALS, type FoundFactsOutcome, withFoundFacts } from '../content/foundFacts.js';
import { describeShapeSelection } from '../content/shapes.js';
import { isSitePage } from '../content/sitePages.js';
import { offersForArticle } from '../db/offers.js';
import { getSetting, q } from '../db/pool.js';
import { describeEnqueue, enqueuePublishedArticle } from '../distribution/queue.js';
import { withDeadline } from '../lib/deadline.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger } from '../lib/log.js';
import { countWords, proseLines } from '../lib/markdownText.js';
import { plural } from '../lib/plural.js';
import {
  AGENT_EVENTS,
  type AgentEvent,
  type ArticleEventProperties,
  type FactsRefusedByReason,
  trackAgentEvent,
} from '../lib/productEvents.js';
import { type JobSpan, withJobSpan } from '../lib/telemetry.js';
import { describeLlmCall, newLlmCallTrace, withLlmCallTrace } from '../llm/callTrace.js';
import type { ClaudePoolDeps } from '../llm/claudePool.js';
import { isClaudeUsageHold } from '../llm/claudeUsage.js';
import {
  defaultGeminiModel,
  engineConfigured,
  engineNotConfigured,
  engineOf,
  llmSettings,
  platformImageModel,
  proseModel,
  recordsFoundFacts,
  UsageTracker,
} from '../llm/index.js';
import { runAngleEditor } from '../agents/angleEditor.js';
import { APPROVER_AGENT } from '../agents/approver.js';
import { type PromptContext, resolvePromptContext } from '../agents/context.js';
import { DEAL_SCOUT_AGENT } from '../agents/dealScout.js';
import { runEditor } from '../agents/editor.js';
import { drawsOwnArtwork, runImageAgent } from '../agents/imageAgent.js';
import { runKeywordStrategist } from '../agents/keywordStrategist.js';
import { runOutliner } from '../agents/outliner.js';
import { runPublisher } from '../agents/publisher.js';
import { runProductDiscovery, runResearcher } from '../agents/researcher.js';
import { runSeoReviewer } from '../agents/seoReviewer.js';
import { TOPIC_PICKER_AGENT } from '../agents/topicPicker.js';
import { runWriter } from '../agents/writer.js';
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';
import { buildsAmazonLinks } from '../platform/types.js';
import { newWebUse, summaryWithWebUse, withWebUse } from '../tools/webUse.js';
import { approvalEditCounts, decideApproval, describeApproval } from './approval.js';
import { issuesToCarry } from './approvalIssues.js';
import { stageBudgetSeconds } from './budgets.js';
import {
  AssemblyRewritesExhaustedError,
  assemblyRejection,
  carryPendingAssemblyIssues,
  failedAssemblyRules,
  maxAssemblyRewriteRounds,
  pendingAssemblyIssues,
  sendBackSummary,
  withAssemblyIssues,
  withoutAssemblyIssues,
} from './assemblyRewrite.js';
import { assembledColumns, assembleWithCheckedGraphics, type CheckedAssembly } from './checkedAssembly.js';
import type { CheckedGraphics } from './graphicRepair.js';
import { maxRevisionRounds } from './revisionRounds.js';
import { classifyFailure, MAX_STAGE_ATTEMPTS, stageRetryDelayMs } from './failures.js';
import {
  LEASE_LOST_MESSAGE,
  LEASE_RELEASED,
  LeaseLostError,
  renewLease,
  startHeartbeat,
  updateClaimed,
} from './lease.js';
import { scrubSecrets, stageTimeoutError } from './stageTimeout.js';
import { type PublishMode, publishModeOf } from './publishMode.js';
import { hasBeenLive, StageTimeoutError } from './types.js';
import type { ArticleRow, FactFindingStage, SeoReview, SessionStatus, Stage, TopicRow } from './types.js';

const log = createLogger('pipeline');

/** The agent that runs each stage. A stage missing here has no named session. */
export const STAGE_AGENT: Record<Exclude<Stage, 'done'>, string> = {
  research: 'researcher',
  keyword: 'keyword_strategist',
  angle: 'angle_editor',
  outline: 'outliner',
  write: 'writer',
  seo_review: 'seo_reviewer',
  edit: 'editor',
  assemble: 'assembler',
  image: 'image_agent',
  approve: APPROVER_AGENT,
  publish: 'publisher',
};

/**
 * The other half of a stage's definition: how long it may run. It belongs
 * beside STAGE_AGENT and is re-exported here to be read beside it, but the
 * literal lives in budgets.ts so that resolving a budget - which the admin API
 * does on every article request - costs an import of configuration rather than
 * an import of every agent in this file.
 */
export { STAGE_TIMEOUT_SECONDS } from './budgets.js';

/** Stages that run deterministic code — no LLM chat, no model to pick. */
export const NO_LLM_AGENTS = new Set(['assembler', 'publisher']);

/** Whether an article has its hero already: the operator's, or one an earlier pass stored. The image stage keeps it. */
const hasHero = (article: ArticleRow): boolean => Boolean(article.hero_image_url || storedHeroImage(article.frontmatter));

/** Whether this run needs a model. The image stage asks none about an article that has its hero, or on a site that draws its own artwork. */
function needsModel(article: ArticleRow, stage: Exclude<Stage, 'done'>): boolean {
  if (stage === 'image' && (hasHero(article) || drawsOwnArtwork(article.platform_id))) return false;
  return !NO_LLM_AGENTS.has(STAGE_AGENT[stage]);
}

/** The agent whose model assemble rewords compliance breaches on. */
export const ASSEMBLE_REPAIR_AGENT = 'editor';

/**
 * A deterministic stage that calls a model only now and then, and the agent
 * whose model it calls on. Its model is picked when it is needed, not when the
 * stage starts.
 */
export const BORROWED_MODEL_AGENT: Partial<Record<Exclude<Stage, 'done'>, string>> = {
  assemble: ASSEMBLE_REPAIR_AGENT,
};

/**
 * Every agent that runs a prompt. All of them follow the admin engine toggle,
 * which defaults to Claude (Opus 5).
 *
 * This started as writer + editor, then grew to the six article stages, and
 * now includes the topic scout as well. The reasoning is the same each time: a
 * stage is only as good as the one feeding it. A weaker scout picks the topics
 * everything downstream then spends its budget on, so leaving it on the cheap
 * model saved the least valuable tokens in the pipeline.
 *
 * The image agent was pinned to Gemini until every engine could be shown a
 * photo: with no Gemini key each candidate failed its check, and articles went
 * out with no hero. Only the picture it generates when no photo will do still
 * needs that key, on the platform's image model.
 */
export const ENGINE_AGENTS = new Set([
  'topic_scout',
  TOPIC_PICKER_AGENT,
  APPROVER_AGENT,
  'researcher',
  'keyword_strategist',
  'angle_editor',
  'outliner',
  'writer',
  'seo_reviewer',
  'editor',
  'image_agent',
  DEAL_SCOUT_AGENT,
]);

/** The per-platform setting overriding the model an agent runs on, by agent id. */
export const MODELS_SETTING = 'models';

/** What it may be saved as: agent ids to the model id each runs on. */
export const modelsSchema = z.record(z.string(), z.string().min(1));

/**
 * The model each of these agents runs on for this platform, without asking
 * whether its engine can sign in: what the worker reads to tell which queued
 * stages a Claude usage hold keeps waiting. One read of the settings for all
 * of them.
 */
export async function agentModels(platformId: string, agents: readonly string[]): Promise<Map<string, string>> {
  const settings = await llmSettings(platformId);
  const overrides = await getSetting<Record<string, string>>(platformId, MODELS_SETTING, {});
  return new Map(
    agents.map((agent) => [
      agent,
      overrides[agent] || (ENGINE_AGENTS.has(agent) ? proseModel(settings) : defaultGeminiModel(settings)),
    ]),
  );
}

export async function modelFor(agent: string, platformId: string, pool: ClaudePoolDeps = {}): Promise<string> {
  const settings = await llmSettings(platformId);
  const pick = (await agentModels(platformId, [agent])).get(agent)!;

  // A Claude pick without a credential used to degrade to Gemini and log a
  // warning nobody reads — so the panel said Opus 5 while every session row
  // said gemini-2.5-flash, and the articles came out of the cheap model
  // unnoticed. Refusing to start is the honest failure: it names the missing
  // credential on the article, in the pipeline, where an operator will see it.
  // Codex is held to the same rule, against the credential kind its platform
  // chose. Gemini still fails at its first call, as it always has.
  const engine = engineOf(pick);
  if (engine !== 'gemini' && !(await engineConfigured(engine, platformId, pool))) {
    throw new Error(`${agent} is set to run on ${pick}. ${engineNotConfigured(engine, settings)}`);
  }
  return pick;
}

/**
 * The axes in the order an operator reads them: the current set first, the
 * pre-rebuild ones after. Needed because JSONB does not preserve key order - a
 * review read back out of the column comes out sorted by key length - and
 * because a review written before the restructure still has to render its own
 * keys instead of five "undefined"s.
 */
const DIMENSION_ORDER = [
  'evidence',
  'position',
  'structure',
  'citability',
  'links',
  'seo',
  'geo',
  'voice',
  'eeat',
];

const dimensionRank = (name: string): number => {
  const at = DIMENSION_ORDER.indexOf(name);
  return at === -1 ? DIMENSION_ORDER.length : at;
};

/** The seo_review session line an operator reads in the panel. */
export function summariseReview(review: SeoReview): string {
  const dims = review.dimensions
    ? ` [${Object.entries(review.dimensions)
        .sort(([a], [b]) => dimensionRank(a) - dimensionRank(b) || a.localeCompare(b))
        .map(([name, value]) => `${name} ${value}`)
        .join(' · ')}]`
    : '';
  const slop = review.slop
    ? `, slop scan ${review.slop.score}/100 (${review.slop.findings} finding(s))`
    : '';
  const delta = review.competitorDelta
    ? `, vs top ${review.competitorDelta.comparedWith.length}: ${review.competitorDelta.verdict}`
    : '';
  const claims = review.claimAudit
    ? `, ${review.claimAudit.unsupported}/${review.claimAudit.checked} specifics unsupported`
    : '';
  return `score ${review.score}/100${dims}, ${review.pass ? 'PASS' : 'FAIL'} (${review.issues.length} issues)${delta}${claims}${slop}${
    review.forcedThrough ? ' - max revisions reached, proceeding' : ''
  }`;
}

/**
 * A stage body's own output - a dossier, a draft, an assembled frontmatter.
 * Lands while the run still owns the article, which is what keeps the partial
 * output of a stage that is later stopped: everything written before the
 * budget expired was written under a live claim. Every write a stage makes
 * goes through the claim guard, not just the one that ends it - `withDeadline`
 * settles the promise runStage is waiting on, it does not stop the work behind
 * it, so an abandoned stage runs on with more writes in it.
 *
 * A write that finds the claim gone is dropped, and ends the stage the way
 * losing the lease does. Dropping it alone would not be enough - the body
 * would carry on to its next write, and to the model calls between them - and
 * the run that took the article over has already recorded what became of it.
 *
 * `stamped` names the columns set to the moment of the write.
 *
 * Exported only so a test can drive the guard against a real row: every stage
 * body that uses it is in this file.
 */
export async function updateArticle(
  article: ArticleRow,
  fields: Record<string, unknown>,
  stamped: readonly string[] = [],
): Promise<void> {
  if (await updateClaimed(article, fields, stamped)) return;
  log.warn('stage output dropped: the article moved on while the stage ran', {
    article_id: article.id,
    stage: article.stage,
    claimed_by: article.claimed_by,
    columns: [...Object.keys(fields), ...stamped],
  });
  throw new LeaseLostError();
}

/**
 * The write that ends this run, and whether it landed. Same guard, but a drop
 * is only logged: the routing decision of a run nobody is waiting for must not
 * land on top of the state that replaced it, and by this point there is no
 * stage left to stop.
 */
async function finishArticle(article: ArticleRow, fields: Record<string, unknown>): Promise<boolean> {
  if (await updateClaimed(article, fields)) return true;
  log.warn('stage result dropped: the article moved on while the stage ran', {
    article_id: article.id,
    stage: article.stage,
    claimed_by: article.claimed_by,
  });
  return false;
}

/**
 * The brief's slug, numbered when another article, a post or a page of the
 * site has it. Publishing at the slug of a post replaces that post, and one
 * from before this platform has no article to go by. An article that has been
 * live keeps its own: at another, its old page would stay up beside the new one.
 */
async function uniqueSlug(article: ArticleRow, want: string): Promise<string> {
  if (hasBeenLive(article) && article.slug) return article.slug;
  for (let n = 0; n < 20; n++) {
    const candidate = n === 0 ? want : `${want}-${n + 1}`;
    if (isSitePage(article.platform_id, candidate)) continue;
    const clash = await q(
      `SELECT 1 FROM articles WHERE slug = $1 AND id <> $2
       UNION ALL
       SELECT 1 FROM posts WHERE platform_id = $3 AND slug = $1`,
      [candidate, article.id, article.platform_id],
    );
    if (clash.length === 0) return candidate;
  }
  return `${want}-${article.id.slice(0, 8)}`;
}

/** Where a finished stage sends the article, and the line its session carries. */
export interface StageOutcome {
  next: { stage: Stage; status: string };
  summary: string;
  /**
   * What the stage reports once its move to `next` has been committed: its
   * outcome log line and product event. Never called when the result is
   * dropped, so nothing is reported for a move that did not happen.
   */
  onCommitted?: (trackEvent: (event: AgentEvent) => void) => void;
}

/**
 * The body of one stage: everything between "the article is claimed" and "the
 * stage has an answer". Separate from runStage because runStage is what is
 * raced against the budget, and the thing being raced has to be a value it can
 * hold - and because injecting one is how the timeout path is driven in a test
 * without a live model. `ctx` is the claimed article's platform and edition,
 * which every agent builds its prompt from.
 */
export type StageExecutor = (
  article: ArticleRow,
  stage: Exclude<Stage, 'done'>,
  model: string | null,
  tracker: UsageTracker,
  ctx: PromptContext,
) => Promise<StageOutcome>;

/** The topic an article was commissioned from, with any brief a person gave it. */
export async function topicFor(article: ArticleRow): Promise<TopicRow | null> {
  if (!article.topic_id) return null;
  return (await q<TopicRow>('SELECT * FROM topics WHERE id = $1', [article.topic_id]))[0] ?? null;
}

export const executeStage: StageExecutor = async (article, stage, model, tracker, ctx) => {
  let next: { stage: Stage; status: string } = { stage: 'done', status: 'done' };
  let summary = '';
  let onCommitted: StageOutcome['onCommitted'];

  switch (stage) {
    case 'research':
      return researchStage(article, ctx, model!, tracker);
    case 'keyword': {
      const topic = await topicFor(article);
      const plan = await runKeywordStrategist(ctx, article, topic, model!, tracker);
      await updateArticle(article, { keyword_plan: JSON.stringify(plan) });
      // Earliest point at which "this piece has nothing to link" is knowable:
      // the dossier is built, and the SERP read has just named the intent. A
      // guide or a roundup compares products whatever the intent.
      // Deal with it here rather than at assemble - outline, write, review
      // and up to two edit rounds all run on Opus 5 in between.
      //
      // A missing product list is a narrow, recoverable fault, so it gets a
      // discovery pass before the card is failed: the research stage filed
      // its evidence and skipped the contenders, and one focused search is
      // what it takes to fill that in. Only an empty result is terminal. A
      // platform that builds no Amazon links has nothing to discover.
      let discoveryNote = '';
      if (
        buildsAmazonLinks(ctx.platform.monetisation) &&
        (article.research?.products?.length ?? 0) === 0 &&
        (MONETISED_INTENTS.has(plan.intent) || comparesProducts(article.post_type))
      ) {
        const products = await runProductDiscovery(
          ctx,
          article,
          topic,
          plan.primaryKeyword,
          model!,
          tracker,
        );
        if (products.length === 0) {
          throw new NoProductsError(plan.primaryKeyword, plan.intent, article.post_type);
        }
        await updateArticle(article, {
          research: JSON.stringify(withDiscoveredProducts(article.research, products)),
        });
        discoveryNote = `, ${products.length} product(s) recovered by a discovery pass`;
      }
      summary = `"${plan.primaryKeyword}" — ${plan.intent}, ${plan.difficulty} difficulty, ${plan.zeroClickRisk} zero-click risk, ${plan.wordCountTarget} words, ${plan.contentGaps.length} gap(s) to exploit${discoveryNote}`;
      next = { stage: 'angle', status: 'queued' };
      break;
    }
    case 'angle': {
      const topic = await topicFor(article);
      const angle = await runAngleEditor(ctx, article, topic, model!, tracker);
      await updateArticle(article, { editorial_angle: JSON.stringify(angle) });
      summary = angle.defensible
        ? `"${angle.thesis}" - ${angle.shape} shape, ${angle.informationGain.length} claim(s) the top results miss, ${angle.byline} beat`
        : `no defensible take recorded (${angle.weakness}) - ${angle.shape} shape, ${angle.byline} beat`;
      next = { stage: 'outline', status: 'queued' };
      break;
    }
    case 'outline': {
      const { brief, found } = await runOutliner(ctx, article, model!, tracker);
      brief.slug = await uniqueSlug(article, brief.slug);
      // The shape goes in its own column as well as inside the brief: the
      // brief is what carries it into the writer and reviewer prompts, the
      // column is the record of the decision an operator can see and query.
      // Both are written here so they can never disagree.
      const shape = brief.structureShape ?? null;
      await updateArticle(article, {
        outline: JSON.stringify(brief),
        structure_shape: shape ? JSON.stringify(shape) : null,
        slug: brief.slug,
        title: brief.seoTitle,
        ...researchWithFoundFacts(article, found),
      });
      onCommitted = reportFoundFacts(article, 'outline', model!, found);
      summary = `"${brief.seoTitle}" — ${shape ? `${describeShapeSelection(shape)}, ` : ''}${brief.sections?.length ?? 0} sections, target ${brief.wordCountTarget} words`;
      next = { stage: 'write', status: 'queued' };
      break;
    }
    case 'write': {
      const topic = await topicFor(article);
      const { body: draft, found } = await runWriter(ctx, article, topic, model!, tracker);
      await updateArticle(article, { draft_md: draft, ...researchWithFoundFacts(article, found) });
      const reportFound = reportFoundFacts(article, 'write', model!, found);
      onCommitted = reportFound;
      summary = `draft written (${draft.split(/\s+/).length} words)`;
      next = { stage: 'seo_review', status: 'queued' };
      if (PUNTERGANG_FUNNEL_SITES.has(article.platform_id)) {
        const words = countWords(proseLines(draft));
        onCommitted = (trackEvent) => {
          reportFound(trackEvent);
          trackEvent({
            name: AGENT_EVENTS.puntergangArticleWritten,
            distinctId: article.id,
            properties: { ...articleEventIds(article), words },
          });
        };
      }
      break;
    }
    case 'seo_review': {
      const review = carryPendingAssemblyIssues(await runSeoReviewer(ctx, article, model!, tracker), article);
      const earlierIssues = issuesToCarry(article.seo_review);
      if (earlierIssues.length > 0) review.earlierIssues = earlierIssues;
      const maxRounds = await maxRevisionRounds(ctx.platform.id);
      if (!review.pass && article.revision_round >= maxRounds) {
        review.forcedThrough = true;
      }
      await updateArticle(article, { seo_review: JSON.stringify(review) });
      summary = summariseReview(review);
      next =
        review.pass || review.forcedThrough
          ? { stage: 'assemble', status: 'queued' }
          : { stage: 'edit', status: 'queued' };
      break;
    }
    case 'edit': {
      const revised = await runEditor(ctx, article, model!, tracker);
      // The SEO title and meta description live in the brief the assembler
      // builds the page from, so revised ones go back there, and a revised
      // title onto the title the board shows.
      const outline = article.outline;
      const retitled = outline && revised.seoTitle && revised.seoTitle !== outline.seoTitle ? revised.seoTitle : null;
      const redescribed = outline && revised.dek && revised.dek !== outline.dek ? revised.dek : null;
      const briefChanges = outline && (retitled || redescribed)
        ? {
            outline: JSON.stringify({ ...outline, seoTitle: retitled ?? outline.seoTitle, dek: redescribed ?? outline.dek }),
            ...(retitled ? { title: retitled } : {}),
          }
        : {};
      await updateArticle(
        article,
        {
          draft_md: revised.body,
          ...briefChanges,
          ...researchWithFoundFacts(article, revised.found),
          revision_round: article.revision_round + 1,
          // Admin feedback is consumed by exactly one edit pass.
          feedback: null,
        },
        article.feedback ? ['feedback_applied_at'] : [],
      );
      onCommitted = reportFoundFacts(article, 'edit', model!, revised.found);
      summary = `revision round ${article.revision_round + 1} applied${article.feedback ? ' (incl. admin feedback)' : ''}${
        retitled ? `, SEO title now "${retitled}"` : ''
      }${redescribed ? ', meta description revised' : ''}`;
      next = { stage: 'seo_review', status: 'queued' };
      break;
    }
    case 'assemble':
      return assembleStage(article, ctx, tracker);
    case 'image':
      return imageStage(article, ctx, model!, tracker);
    case 'approve':
      return approveStage(article, ctx, model!, tracker);
    case 'publish':
      return publishStage(article);
  }

  return { next, summary, onCommitted };
};

/** The sites whose articles report the PunterGang funnel: a draft written, then the piece live for the first time. */
const PUNTERGANG_FUNNEL_SITES: ReadonlySet<string> = new Set([PEAKODDS_PLATFORM_ID]);

/** The ids every event about one article carries. */
function articleEventIds(article: ArticleRow): ArticleEventProperties {
  return {
    article_id: article.id,
    platform_id: article.platform_id,
    edition_id: article.edition_id,
    post_type: article.post_type,
  };
}

/** The research stage's seams: the researcher, so a test can give it any dossier without a model or the web, and the clock. */
export interface ResearchStageDeps {
  runResearcher?: typeof runResearcher;
  now?: () => Date;
}

/**
 * Research the topic and save the dossier that cleared the evidence gate. A
 * dossier the gate turns down and a search that is down throw from the
 * researcher and fail the stage; a saved one reports that its evidence was
 * accepted once the move to the keyword stage is committed.
 *
 * Exported only so a test can drive it with its own researcher.
 */
export async function researchStage(
  article: ArticleRow,
  ctx: PromptContext,
  model: string,
  tracker: UsageTracker,
  deps: ResearchStageDeps = {},
): Promise<StageOutcome> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const topic = await topicFor(article);
  const { dossier, secondSweep } = await (deps.runResearcher ?? runResearcher)(ctx, article, topic, model, tracker);
  await updateArticle(article, { research: JSON.stringify(dossier) });
  const accepted = {
    ...articleEventIds(article),
    facts: dossier.facts?.length ?? 0,
    products: dossier.products?.length ?? 0,
    second_sweep: secondSweep,
    duration_ms: now().getTime() - startedAt.getTime(),
  };
  return {
    next: { stage: 'keyword', status: 'queued' },
    summary: `${accepted.facts} facts, ${accepted.products} products, primary keyword "${dossier.keywords?.primary}"`,
    onCommitted: (trackEvent) =>
      trackEvent({ name: AGENT_EVENTS.researchEvidenceAccepted, distinctId: article.id, properties: accepted }),
  };
}

/** The publish stage's seam: the publisher, so a test can publish any platform's article without its site. */
export interface PublishStageDeps {
  runPublisher?: typeof runPublisher;
}

/**
 * Push the article to its site, mark its topic approved and enqueue its social
 * posts. A daily article, and any PunterGang article, going live for the first
 * time reports it once the move to done is committed.
 *
 * Exported only so a test can drive it with its own publisher.
 */
export async function publishStage(article: ArticleRow, deps: PublishStageDeps = {}): Promise<StageOutcome> {
  // Read before this pass stamps it: a republish, a retry and the
  // editorial feedback loop all come back here with it set.
  const firstPublish = article.published_at === null;
  const result = await (deps.runPublisher ?? runPublisher)(article);
  await updateArticle(article, {}, ['published_at']);
  if (article.topic_id) {
    await q("UPDATE topics SET status = 'approved', updated_at = now() WHERE id = $1", [
      article.topic_id,
    ]);
  }
  // Social posting is enqueued, never sent from here. This stage is
  // re-entered by a republish, by a retry-from-stage and by the editorial
  // feedback loop, so a send would fire again for the same slug every
  // time; the queue is unique on (slug, channel) and every later pass is a
  // no-op. A draft enqueues nothing, on the same reading of the publish
  // mode that keeps `dispatchContentUpdated` from firing for one.
  const distribution = article.daily_auto
    ? 'scheduled website article only'
    : describeEnqueue(await enqueuePublishedArticle(article, { postStatus: result.postStatus }));
  const wentLive = firstPublish && result.postStatus === 'published';
  const reported: AgentEvent[] = [];
  if (wentLive && article.daily_auto === true) {
    reported.push({
      name: AGENT_EVENTS.dailyArticlePublished,
      distinctId: article.platform_id,
      properties: articleEventIds(article),
    });
  }
  if (wentLive && PUNTERGANG_FUNNEL_SITES.has(article.platform_id)) {
    reported.push({
      name: AGENT_EVENTS.puntergangArticlePublished,
      distinctId: article.id,
      properties: { ...articleEventIds(article), daily_auto: article.daily_auto === true },
    });
  }
  return {
    next: { stage: 'done', status: 'done' },
    summary: `${result.slug} → site as '${result.postStatus}'${result.dispatched ? ', site rebuild dispatched' : ''}; ${distribution}`,
    onCommitted: reported.length > 0 ? (trackEvent) => reported.forEach((event) => trackEvent(event)) : undefined,
  };
}

/**
 * The first step of a stage's funnel, sent as the stage begins work rather
 * than once its move is committed: it has to count the runs that go on to
 * fail, or the funnel would only ever hold the ones that got through.
 */
function stageStartedEvent(article: ArticleRow, stage: Exclude<Stage, 'done'>): AgentEvent | null {
  if (stage !== 'research') return null;
  return { name: AGENT_EVENTS.researchStarted, distinctId: article.id, properties: articleEventIds(article) };
}

/**
 * The research column with the facts a writing stage found added to its end,
 * written in the same update as the stage's own output. Nothing when it found
 * none.
 */
function researchWithFoundFacts(article: ArticleRow, { facts }: FoundFactsOutcome): { research?: string } {
  if (facts.length === 0 || !article.research) return {};
  return { research: JSON.stringify(withFoundFacts(article.research, facts)) };
}

/**
 * What a writing stage reports once its move has landed: a line with the facts
 * it found and those it was refused by why, and, when its engine was offered
 * record_fact, the research_facts_found event with the same counts.
 */
function reportFoundFacts(
  article: ArticleRow,
  stage: FactFindingStage,
  model: string,
  { facts, refused }: FoundFactsOutcome,
): NonNullable<StageOutcome['onCommitted']> {
  const engine = engineOf(model);
  const refusedByReason = Object.fromEntries(
    FACT_REFUSALS.map((refusal) => [`refused_${refusal}`, refused[refusal]]),
  ) as FactsRefusedByReason;
  const reported = {
    article_id: article.id,
    platform_id: article.platform_id,
    stage,
    engine,
    recorded: facts.length,
    ...refusedByReason,
  };
  if (!recordsFoundFacts(model)) return () => log.info('found facts recorded', reported);
  const found: AgentEvent = {
    name: AGENT_EVENTS.researchFactsFound,
    distinctId: article.id,
    properties: {
      ...articleEventIds(article),
      stage,
      engine,
      recorded: facts.length,
      refused: FACT_REFUSALS.reduce((total, refusal) => total + refused[refusal], 0),
      ...refusedByReason,
    },
  };
  return (trackEvent) => {
    log.info('found facts recorded', reported);
    trackEvent(found);
  };
}

/**
 * Where an article with its image settled goes. A site that publishes on its
 * own has every article read by the approver first; a draft goes straight on,
 * since the site does not show it.
 */
const AFTER_IMAGE: Record<PublishMode, StageOutcome['next']> = {
  approval: { stage: 'publish', status: 'waiting_approval' },
  auto: { stage: 'approve', status: 'queued' },
  draft: { stage: 'publish', status: 'queued' },
};

/** The image stage's seams: the image agent, so a test can give it any outcome without a model or the web, and the clock. */
export interface ImageStageDeps {
  runImageAgent?: typeof runImageAgent;
  now?: () => Date;
}

/**
 * Settle the article's hero: the operator's, one already stored, or what the
 * image agent finds or makes. A run in which the agent looked for a photo
 * reports that it did once its move is committed, and that a photo was found
 * when one was stored.
 *
 * Exported only so a test can drive it with its own image agent.
 */
export async function imageStage(
  article: ArticleRow,
  ctx: PromptContext,
  model: string,
  tracker: UsageTracker,
  deps: ImageStageDeps = {},
): Promise<StageOutcome> {
  const settled = async (summary: string, onCommitted?: StageOutcome['onCommitted']): Promise<StageOutcome> => ({
    next: AFTER_IMAGE[await publishModeOf(article.platform_id)],
    summary,
    onCommitted,
  });
  // Every path that settles a hero also records where it came from.
  // Provenance is a rights fact, not a note: distribution may upload an
  // image we generated to a social network and may not upload a
  // photograph the agent found on someone else's site, and that decision
  // cannot be made by parsing this stage's summary line.
  if (article.hero_image_url) {
    // The operator dropped a file in the admin panel; the assembler has
    // already stamped it into frontmatter. Searching would be waste.
    await updateArticle(article, { hero_image_source: 'operator' });
    return settled('operator-supplied hero image — image search skipped');
  }
  if (hasHero(article)) return settled('hero image already set — keeping it');

  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const image = await (deps.runImageAgent ?? runImageAgent)(ctx, article, model, await platformImageModel(article.platform_id), tracker);
  if (image.heroImage) {
    await updateArticle(article, {
      frontmatter: JSON.stringify({
        ...(article.frontmatter ?? {}),
        heroImage: image.heroImage,
        heroAlt: image.heroAlt ?? undefined,
      }),
      hero_image_source: image.source,
    });
  }
  const { webSearch } = image;
  if (!webSearch) return settled(image.summary);

  const durationMs = now().getTime() - startedAt.getTime();
  const ids = { article_id: article.id, platform_id: article.platform_id };
  return settled(image.summary, (trackEvent) => {
    trackEvent({ name: AGENT_EVENTS.articleImageStageStarted, distinctId: article.id, occurredAt: startedAt, properties: ids });
    if (image.heroImage && image.source === 'found') {
      trackEvent({
        name: AGENT_EVENTS.heroImageFound,
        distinctId: article.id,
        properties: {
          ...ids,
          searches: webSearch.searches,
          photos_considered: webSearch.photosConsidered,
          duration_ms: durationMs,
        },
      });
    }
  });
}

/**
 * Have the approver decide, and store what it decided with any words it took
 * out. Approved, the article goes on to publish; held, it waits for a person at
 * the gate every article on an approval site waits at.
 */
async function approveStage(
  article: ArticleRow,
  ctx: PromptContext,
  model: string,
  tracker: UsageTracker,
): Promise<StageOutcome> {
  const [topic, offers] = await Promise.all([topicFor(article), offersForArticle(article.id)]);
  const decision = await decideApproval(ctx, article, topic, offers, model, tracker);
  const { approval, edited } = decision;
  await updateArticle(article, {
    ...(edited ? assembledColumns(article, edited.article, edited.assembled) : {}),
    approval: JSON.stringify(approval),
  });
  // Read again: an operator may have taken the site off auto while it was read.
  const goesOut = approval.decision === 'approved' && (await publishModeOf(article.platform_id)) === 'auto';
  const reported = {
    article_id: article.id,
    platform_id: article.platform_id,
    decision: approval.decision,
    review_passed: article.seo_review?.pass === true,
    edits: approval.edits.length,
    ...approvalEditCounts(decision),
    reasons: approval.reasons.length,
    daily_auto: article.daily_auto === true,
  };
  return {
    next: { stage: 'publish', status: goesOut ? 'queued' : 'waiting_approval' },
    summary: describeApproval(approval),
    onCommitted: (trackEvent) => {
      log.info('article approval decided', reported);
      trackEvent({ name: AGENT_EVENTS.articleApprovalDecided, distinctId: article.id, properties: reported });
    },
  };
}

/**
 * Assemble, and when the assembly check rejects the draft, send it back to the
 * edit stage with the reasons while the article has rewrite rounds left.
 */
async function assembleStage(article: ArticleRow, ctx: PromptContext, tracker: UsageTracker): Promise<StageOutcome> {
  // The offers an editor attached are read here, not inside the assembler:
  // the assembler stays a pure function of the card it is handed, which is
  // what lets it be driven straight from a fixture.
  const offers = await offersForArticle(article.id);
  const repairModel = () => modelFor(ASSEMBLE_REPAIR_AGENT, article.platform_id);
  // Graphics are stored as soon as they are settled, so a draft sent back from
  // the assembly reaches the editor with them already checked.
  const storeGraphics = async ({ body }: CheckedGraphics): Promise<void> => {
    if (body !== article.draft_md) await updateArticle(article, { draft_md: body });
  };
  let result: CheckedAssembly;
  try {
    result = await assembleWithCheckedGraphics(ctx, article, offers, tracker, repairModel, storeGraphics);
  } catch (err) {
    return sendBackFromAssembly(article, ctx, err);
  }
  const { assembled, article: repaired, rounds, graphics } = result;
  const passedAfterSendBack = pendingAssemblyIssues(article).length > 0;
  await updateArticle(article, {
    ...assembledColumns(article, repaired, assembled),
    // What a send-back asked for has now passed the check it came from.
    ...(article.seo_review && passedAfterSendBack
      ? { seo_review: JSON.stringify(withoutAssemblyIssues(article.seo_review)) }
      : {}),
  });
  const summary = `frontmatter + ${assembled.affiliateLinks.length} affiliate link(s) validated${
    rounds > 0 ? ` after ${plural(rounds, 'compliance repair round')}` : ''
  }${
    assembled.offerSlugs.length > 0
      ? ` (${assembled.offerSlugs.length} from attached offer(s): ${assembled.offerSlugs.join(', ')})`
      : ''
  }${
    assembled.healedSlugs.length > 0
      ? ` (${assembled.healedSlugs.length} healed from the draft: ${assembled.healedSlugs.join(', ')})`
      : ''
  }${assembled.droppedSlugs.length > 0 ? `; stripped unlinkable: ${assembled.droppedSlugs.join(', ')}` : ''}${describeGraphics(graphics)}`;
  return {
    next: { stage: 'image', status: 'queued' },
    summary,
    onCommitted: (trackEvent) => {
      if (graphics.repaired > 0 || graphics.dropped.length > 0) {
        log.info('graphics checked at assembly', {
          article_id: article.id,
          platform_id: article.platform_id,
          graphics_kept: graphics.kept,
          graphics_repaired: graphics.repaired,
          graphics_dropped: graphics.dropped.length,
        });
      }
      // Once per send-back: the pending issues are cleared above, so assembling
      // the same article again reports nothing.
      if (passedAfterSendBack) {
        trackEvent({
          name: AGENT_EVENTS.articleAssembledAfterSendBack,
          distinctId: article.id,
          properties: {
            article_id: article.id,
            platform_id: article.platform_id,
            send_back_rounds: article.assembly_rewrite_round,
          },
        });
      }
    },
  };
}

/** The assemble session's words on the draft's graphics; empty when it carried none. */
function describeGraphics(graphics: CheckedGraphics): string {
  const { kept, repaired, dropped } = graphics;
  if (kept === 0 && repaired === 0 && dropped.length === 0) return '';
  const changes = [
    ...(repaired > 0 ? [`${repaired} repaired`] : []),
    ...(dropped.length > 0 ? [`dropped ${dropped.map((graphic) => `graphic ${graphic.block} (${graphic.problems[0]})`).join('; ')}`] : []),
  ];
  return `; ${plural(kept, 'graphic')} kept${changes.length > 0 ? `, ${changes.join(', ')}` : ''}`;
}

/**
 * Where an assembly failure goes: back to the edit stage, its problems filed
 * as "Assembly - " issues on the review the editor reads, while the article
 * has rewrite rounds left; otherwise the stage fails as it always has, saying
 * how many rounds ran. Anything that is not the assembly check's verdict is
 * rethrown for the runner to classify.
 */
async function sendBackFromAssembly(article: ArticleRow, ctx: PromptContext, err: unknown): Promise<StageOutcome> {
  const rejection = assemblyRejection(err);
  if (!rejection) throw err;
  const maxRounds = await maxAssemblyRewriteRounds(ctx.platform.id);
  const spent = article.assembly_rewrite_round;
  if (spent >= maxRounds) throw new AssemblyRewritesExhaustedError(spent, rejection);
  const round = spent + 1;
  await updateArticle(article, {
    seo_review: JSON.stringify(withAssemblyIssues(article.seo_review, rejection.problems)),
    assembly_rewrite_round: round,
  });
  const reported = {
    article_id: article.id,
    platform_id: article.platform_id,
    round,
    max_rounds: maxRounds,
    problem_count: rejection.problems.length,
  };
  return {
    next: { stage: 'edit', status: 'queued' },
    summary: sendBackSummary(round, maxRounds, rejection.problems),
    onCommitted: (trackEvent) => {
      log.info('assembly sent back', reported);
      trackEvent({
        name: AGENT_EVENTS.assemblySentBack,
        distinctId: article.id,
        properties: { ...reported, failed_rules: failedAssemblyRules(rejection.problems) },
      });
    },
  };
}

/** Overridable seams: the clock, so a test can skip the backoff, where product events go, and the token pool's Vault. */
export interface StageDeps {
  sleep?: (ms: number) => Promise<void>;
  trackEvent?: (event: AgentEvent) => void;
  pool?: ClaudePoolDeps;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run the article's current stage to its outcome, as one `pipeline.stage`
 * span: the queries and model calls it makes nest under it, and a run that
 * fails or times out marks it as an error with the message it recorded.
 */
export async function runStage(
  article: ArticleRow,
  execute: StageExecutor = executeStage,
  deps: StageDeps = {},
): Promise<void> {
  const stage = article.stage;
  if (stage === 'done') return;
  await withJobSpan(
    'pipeline.stage',
    { article_id: article.id, stage, platform_id: article.platform_id },
    (span) => runStageAttempts(article, stage, execute, deps, span),
  );
}

async function runStageAttempts(
  article: ArticleRow,
  stage: Exclude<Stage, 'done'>,
  execute: StageExecutor,
  deps: StageDeps,
  span: JobSpan,
): Promise<void> {
  const sleep = deps.sleep ?? wait;
  const trackEvent = deps.trackEvent ?? ((event: AgentEvent) => void trackAgentEvent(event));
  const agent = STAGE_AGENT[stage];
  const budgetSeconds = stageBudgetSeconds(stage);

  // Picking the model can fail now (a Claude stage with no credential), and it
  // happens before there is a session row to fail. Record one anyway: an
  // article left 'running' would be reaped as a timeout it never got to have,
  // with nothing on screen to say why.
  //
  // Not retried whatever the class says: nothing about the next few seconds
  // supplies a credential, and the claim is released either way, so an
  // operator retry re-runs it. The class is still recorded - it is the whole
  // point of the column that a card says which kind of failure it hit.
  //
  // The prompt context is resolved here for the same reason: an article whose
  // platform or edition does not resolve cannot run any stage, and saying so
  // once, before a session is opened, beats every attempt failing on it.
  let model: string | null;
  let ctx: PromptContext;
  try {
    ctx = await resolvePromptContext(article.platform_id, article.edition_id);
    model = needsModel(article, stage) ? await modelFor(agent, article.platform_id, deps.pool) : null;
  } catch (err) {
    const message = scrubSecrets(err instanceof Error ? err.message : String(err));
    const { failureClass } = classifyFailure(err);
    await q(
      `INSERT INTO agent_sessions (article_id, platform_id, agent, status, summary, error, attempt, ended_at)
       VALUES ($1, $6, $2, 'failed', $3, $4, $5, now())`,
      [article.id, agent, `${stage} could not start`, message, article.attempt ?? 1, article.platform_id],
    );
    await finishArticle(article, {
      status: 'failed',
      error: message,
      failure_class: failureClass,
      stage_attempts: 1,
      ...LEASE_RELEASED,
    });
    log.error('stage could not start', {
      operation: 'run_stage',
      outcome: 'failed',
      article_id: article.id,
      stage,
      platform_id: article.platform_id,
      failure_class: failureClass,
      ...errorLogFields(err),
    });
    span.fail(message);
    return;
  }

  // The stage runs under a wall-clock budget and holds its lease open while it
  // does: the budget is what stops a stage that has stopped making progress,
  // the lease is what lets another process see that this one stopped too.
  //
  // One lease covers the run, retries and backoff included - a card being
  // retried is being worked on, not stranded - while the budget is per
  // attempt, because each attempt is a whole stage that has to be given time
  // to do its work.
  const startedAt = Date.now();
  // A run that reaches here without a claim (an inline invocation, a test
  // harness) holds no lease and therefore has none to lose; everything the
  // worker starts is claimed, which is the path this guards.
  const holder = article.claimed_by;
  let stopHeartbeat = () => {};
  // Losing the lease ends the stage the same way its budget running out does:
  // by settling the promise runStage is waiting on. Nothing can cancel the
  // work itself - a JavaScript promise has no cancel - so what matters is that
  // this run stops writing, and that is the claim guard on every article write
  // rather than this race: the body abandoned here runs on, and its next
  // updateArticle is where it finds out the article is no longer its own.
  let abandon: (reason: Error) => void = () => {};
  const leaseLost = new Promise<never>((_, reject) => {
    abandon = reject;
  });
  leaseLost.catch(() => {
    /* rejected after the race has been decided is nobody's failure to handle */
  });

  try {
    if (holder) {
      stopHeartbeat = startHeartbeat(article.id, holder, {
        onLost: () => abandon(new LeaseLostError()),
        onError: (err) =>
          log.warn('lease renewal failed', { article_id: article.id, stage, error: err }),
      });
    }

    // Each attempt gets its own session row, so the tokens a failed attempt
    // spent stay on the record instead of being overwritten by the one that
    // worked.
    let current = article;
    for (let attempt = 1; ; attempt++) {
      const tracker = new UsageTracker();
      const trace = newLlmCallTrace();
      const webUse = newWebUse();
      const attemptStartedAt = Date.now();

      const [session] = await q<{ id: string }>(
        `INSERT INTO agent_sessions (article_id, platform_id, agent, model, attempt)
         VALUES ($1, $5, $2, $3, $4)
         RETURNING id`,
        [article.id, agent, model, article.attempt ?? 1, article.platform_id],
      );

      // Only while this run's session is still open. A reaper or a boot
      // recovery that already closed it has written what actually became of
      // the run, and this process - which by then is the one that was reaped -
      // is in no position to correct them.
      const finishSession = async (status: SessionStatus, summary: string, error?: string) => {
        await q(
          `UPDATE agent_sessions SET status = $2, summary = $3, error = $4,
             tokens_input = $5, tokens_output = $6, cost_usd = $7, llm_calls = $8,
             model = COALESCE($9, model), ended_at = now()
           WHERE id = $1 AND status = 'running'`,
          [
            session.id,
            status,
            summaryWithWebUse(summary, webUse),
            error ?? null,
            tracker.tokensInput,
            tracker.tokensOutput,
            tracker.costUsd,
            tracker.llmCalls,
            tracker.models.size > 0 ? [...tracker.models].join(',') : null,
          ],
        );
      };

      try {
        // Renewed before the first await of the stage itself, so the attempt
        // is covered by the reaper rather than only from the next heartbeat
        // onwards - and so a claim that is already gone stops the run here
        // rather than after it has paid for another stage.
        if (holder && !(await renewLease(article.id, holder))) throw new LeaseLostError();
        const started = attempt === 1 ? stageStartedEvent(article, stage) : null;
        if (started) trackEvent(started);

        const { next, summary, onCommitted } = await withDeadline(
          budgetSeconds * 1000,
          () =>
            Promise.race([
              leaseLost,
              withWebUse(webUse, () => withLlmCallTrace(trace, () => execute(current, stage, model, tracker, ctx))),
            ]),
          () =>
            stageTimeoutError({
              agent,
              stage,
              budgetSeconds,
              elapsedSeconds: (Date.now() - attemptStartedAt) / 1000,
              lastCall: describeLlmCall(trace.last),
              timeoutCause: 'budget',
            }),
        );
        await finishSession('done', summary);
        const committed = await finishArticle(current, {
          stage: next.stage,
          status: next.status,
          error: null,
          failure_class: null,
          stage_attempts: attempt,
          ...LEASE_RELEASED,
        });
        if (!committed) return;
        onCommitted?.(trackEvent);
        log.info('stage finished', {
          operation: 'run_stage',
          outcome: 'ok',
          article_id: article.id,
          stage,
          platform_id: article.platform_id,
          next_stage: next.stage,
          next_status: next.status,
          attempt,
          duration_ms: Date.now() - startedAt,
        });
        return;
      } catch (err) {
        if (err instanceof LeaseLostError) {
          // Whoever took the article away from this run has already written
          // what happened to it - reaped to 'timed_out', cancelled from the
          // panel, or claimed again. Touching an article column here is how
          // that outcome gets overwritten, so this run records only its own
          // session, and there is nothing left to retry.
          await finishSession('failed', `${stage} stopped`, LEASE_LOST_MESSAGE);
          span.fail(LEASE_LOST_MESSAGE);
          log.warn('stage stopped: lease lost', {
            article_id: article.id,
            stage,
            agent,
            claimed_by: holder,
            elapsed_seconds: Math.round((Date.now() - startedAt) / 1000),
          });
          return;
        }
        if (err instanceof StageTimeoutError) {
          // Terminal whatever the taxonomy would make of the word "timeout":
          // a stage that spent its whole budget and stopped is not a hiccup,
          // and another attempt costs the same budget again to find out. It is
          // the operator's to retry, from the card that says so, or the daily
          // scheduler's when the site started the article itself.
          await finishSession('timed_out', `${stage} timed out`, err.message);
          // The article keeps its stage and everything the run had written: a
          // half-finished draft is the operator's to look at and retry from,
          // not something to throw away because the run that produced it was
          // stopped.
          await finishArticle(current, {
            status: 'timed_out',
            error: err.message,
            // No class: the taxonomy is a verdict on what a stage threw, and
            // this stage threw nothing - it was stopped. Clearing it is what
            // keeps an earlier attempt's verdict from reading as this one's.
            failure_class: null,
            stage_attempts: attempt,
            ...LEASE_RELEASED,
          });
          span.fail(err.message);
          log.warn('stage timed out', {
            article_id: article.id,
            stage,
            agent,
            cause: err.timeoutCause,
            budget_seconds: err.budgetSeconds,
            elapsed_seconds: Math.round(err.elapsedSeconds),
            last_llm_call: err.lastCall,
          });
          return;
        }
        if (isClaudeUsageHold(err)) {
          // Not a verdict on the stage or the article: the Claude subscription
          // token is at its usage limit, or the stage started as a hold began.
          // The article goes back in the queue as it stands - everything the
          // stage wrote stays, no attempt is counted, nothing is failed - and
          // the worker does not claim it again until the hold ends. The
          // session row keeps the tokens this attempt spent and says why it
          // stopped, like a stage handed back at shutdown.
          const until = err.until.toISOString();
          await finishSession('failed', `${stage} paused for the Claude usage hold`, err.message);
          await finishArticle(current, { status: 'queued', ...LEASE_RELEASED });
          span.setAttributes({ claude_usage_hold_until: until });
          log.warn('stage re-queued: claude usage hold', {
            article_id: article.id,
            stage,
            agent,
            hold_until: until,
            hold_reason: err.reason ?? undefined,
          });
          return;
        }

        const message = scrubSecrets(err instanceof Error ? err.message : String(err));
        const { failureClass, signal } = classifyFailure(err);
        const retrying = failureClass === 'transient' && attempt < MAX_STAGE_ATTEMPTS;

        await finishSession(
          'failed',
          retrying
            ? `${stage} failed (${signal}, attempt ${attempt} of ${MAX_STAGE_ATTEMPTS}) - retrying`
            : `${stage} failed`,
          message,
        );

        if (!retrying) {
          await finishArticle(current, {
            status: 'failed',
            error: message,
            failure_class: failureClass,
            stage_attempts: attempt,
            ...LEASE_RELEASED,
          });
          log.error('stage failed', {
            operation: 'run_stage',
            outcome: 'failed',
            article_id: article.id,
            stage,
            platform_id: article.platform_id,
            failure_class: failureClass,
            attempt,
            duration_ms: Date.now() - startedAt,
            ...errorLogFields(err),
          });
          span.fail(message);
          return;
        }

        // The count lands before the wait, not after it, so a process that dies
        // mid-backoff leaves the attempts it already spent on the row.
        // Through the claim guard like every other write this run makes - a
        // card that is no longer ours is not ours to retry either.
        if (
          !(await updateClaimed(current, { failure_class: failureClass, stage_attempts: attempt }))
        ) {
          log.warn('stage retry abandoned: the article moved on while the stage ran', {
            article_id: article.id,
            stage,
            attempt,
          });
          return;
        }

        const delay = stageRetryDelayMs(attempt);
        log.warn('stage retrying after a transient failure', {
          operation: 'run_stage',
          outcome: 'failed',
          article_id: article.id,
          stage,
          platform_id: article.platform_id,
          signal,
          attempt,
          retry_in_ms: delay,
          ...errorLogFields(err),
        });
        await sleep(delay);

        // Re-read rather than retry against the row we claimed: a failed
        // attempt may have written part of its work, and an operator may have
        // cancelled the card while we waited. Anything that is no longer ours
        // to run ends the loop without touching the row.
        const [reloaded] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [article.id]);
        if (
          !reloaded ||
          reloaded.status !== 'running' ||
          reloaded.stage !== stage ||
          reloaded.claimed_by !== holder
        ) {
          log.warn('stage retry abandoned: the article moved on while we waited', {
            article_id: article.id,
            stage,
            attempt,
          });
          return;
        }
        current = reloaded;
      }
    }
  } finally {
    stopHeartbeat();
  }
}
