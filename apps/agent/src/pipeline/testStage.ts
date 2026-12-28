// Isolated single-stage run — "what would this agent produce right now?"
//
// The same agent call the pipeline makes, against the same stored input, with
// every write to the article removed: nothing is stamped on `articles`, no
// stage routing happens, and the publisher is never reached (a test that
// pushed to the site would not be a test). What it does record is an agent_sessions
// row marked `kind = 'test'`, because the tokens are spent either way and
// spend that does not show up in /api/usage is spend nobody can govern.
import { offersForArticle } from '../db/offers.js';
import { insertFinishedSession } from '../db/sessions.js';
import { withDeadline } from '../lib/deadline.js';
import { runAngleEditor } from '../agents/angleEditor.js';
import { type PromptContext, resolvePromptContext } from '../agents/context.js';
import { runEditor } from '../agents/editor.js';
import { runImageAgent } from '../agents/imageAgent.js';
import { runKeywordStrategist } from '../agents/keywordStrategist.js';
import { runOutliner } from '../agents/outliner.js';
import { runResearcher } from '../agents/researcher.js';
import { runSeoReviewer } from '../agents/seoReviewer.js';
import { runWriter } from '../agents/writer.js';
import { describeLlmCall, newLlmCallTrace, withLlmCallTrace } from '../llm/callTrace.js';
import { platformImageModel, UsageTracker } from '../llm/index.js';
import { newWebUse, summaryWithWebUse, withWebUse } from '../tools/webUse.js';
import { decideApproval } from './approval.js';
import { assembleWithCheckedGraphics } from './checkedAssembly.js';
import { parseStageParam, type StageParse } from './retry.js';
import { ASSEMBLE_REPAIR_AGENT, modelFor, NO_LLM_AGENTS, STAGE_AGENT, topicFor } from './runner.js';
import { scrubSecrets, stageBudgetSeconds, stageTimeoutError } from './stageTimeout.js';
import { StageTimeoutError, type ArticleRow, type Stage } from './types.js';

export interface TestStageResult {
  sessionId: string;
  stage: Stage;
  agent: string;
  model: string | null;
  output: unknown;
  tokensInput: number;
  tokensOutput: number;
  costUsd: number;
  llmCalls: number;
  durationMs: number;
}

/** Publishing is the one thing a test must never do: it would push to the live
 *  site, which is the opposite of running a stage in isolation. */
export const UNTESTABLE_STAGE_ERROR = 'the publish stage cannot be tested in isolation';

/**
 * The `stage` body param of a test-stage request. Same validation as the retry
 * path, plus the one refusal that only applies here: publish is a runnable
 * stage that a test may not run. 'done' is left to the shared parser, which
 * already answers that it runs nothing at all - an operator who typed 'done'
 * should not be told about publish.
 */
export function parseTestStageParam(input: unknown): StageParse {
  if (typeof input === 'string' && input.trim() === 'publish') {
    return { ok: false, error: UNTESTABLE_STAGE_ERROR };
  }
  return parseStageParam(input);
}

/**
 * The agent call a test run makes. A parameter for the same reason runStage's
 * executor is one: what is being tested around it - the budget that stops a
 * stage which never comes back - cannot be driven by a real agent.
 */
export type StageCall = (
  article: ArticleRow,
  stage: Stage,
  model: string | null,
  tracker: UsageTracker,
  ctx: PromptContext,
) => Promise<unknown>;

const callAgent: StageCall = async function (
  article: ArticleRow,
  stage: Stage,
  model: string | null,
  tracker: UsageTracker,
  ctx: PromptContext,
): Promise<unknown> {
  switch (stage) {
    case 'research':
      return (await runResearcher(ctx, article, await topicFor(article), model!, tracker)).dossier;
    case 'keyword':
      return runKeywordStrategist(ctx, article, await topicFor(article), model!, tracker);
    case 'angle':
      return runAngleEditor(ctx, article, await topicFor(article), model!, tracker);
    case 'outline':
      return (await runOutliner(ctx, article, model!, tracker)).brief;
    case 'write':
      return (await runWriter(ctx, article, await topicFor(article), model!, tracker)).body;
    case 'seo_review':
      return runSeoReviewer(ctx, article, model!, tracker);
    case 'edit': {
      // Shown as the markdown it is, with a revised SEO title and meta description above it as the editor wrote them.
      const revised = await runEditor(ctx, article, model!, tracker);
      const fields = [
        revised.seoTitle ? `SEO title: ${revised.seoTitle}` : '',
        revised.dek ? `Meta description: ${revised.dek}` : '',
      ].filter(Boolean);
      return [...fields, revised.body].join('\n\n');
    }
    case 'assemble': {
      // The same graphics check and repair the pipeline runs, on a copy: nothing it changes is stored.
      const { assembled } = await assembleWithCheckedGraphics(
        ctx,
        article,
        await offersForArticle(article.id),
        tracker,
        () => modelFor(ASSEMBLE_REPAIR_AGENT, article.platform_id),
      );
      return assembled;
    }
    case 'image':
      return runImageAgent(ctx, article, model!, await platformImageModel(article.platform_id), tracker);
    case 'approve':
      // The decision and any edits, on a copy: nothing is stored and nothing moves on.
      return (await decideApproval(ctx, article, await topicFor(article), await offersForArticle(article.id), model!, tracker))
        .approval;
    default:
      // publish and done are refused before this is reached.
      throw new Error(UNTESTABLE_STAGE_ERROR);
  }
};

/** Record the test run's spend against the article without touching it. */
async function recordSession(
  article: ArticleRow,
  agent: string,
  model: string | null,
  status: 'done' | 'failed' | 'timed_out',
  summary: string,
  error: string | null,
  tracker: UsageTracker,
  startedAt: number,
): Promise<string> {
  return insertFinishedSession({
    platform_id: article.platform_id,
    article_id: article.id,
    agent,
    model,
    status,
    summary,
    error,
    kind: 'test',
    attempt: article.attempt ?? 1,
    usage: tracker,
    elapsed_ms: Date.now() - startedAt,
  });
}

/**
 * What a failure here is allowed to say. A test run spawns the same agents the
 * pipeline does, so the message is whatever an SDK wrote about the child
 * process it just ran - and that child's environment is where our credentials
 * live. It is persisted on the session and served back to the browser as the
 * 500 body, so it goes through the same scrubber runStage uses before either.
 */
function scrubbedFailure(err: unknown): Error {
  const message = scrubSecrets(err instanceof Error ? err.message : String(err));
  return new Error(message, { cause: err });
}

/**
 * Run one stage's agent against the article's stored input and return what it
 * produced. Writes nothing to `articles`; the only row this creates is the
 * test session. A failing agent is rethrown (the caller answers 500) after its
 * session has been recorded, so a failed test still shows its cost.
 *
 * The run is raced against the same stage budget the pipeline gives it. A test
 * has no lease and no reaper behind it - it is one HTTP request - so without
 * this the hang that made the pipeline need a budget in the first place would
 * simply move here, holding the request open with nothing to stop it.
 */
export async function runTestStage(
  article: ArticleRow,
  stage: Stage,
  call: StageCall = callAgent,
): Promise<TestStageResult> {
  const agent = STAGE_AGENT[stage as Exclude<Stage, 'done'>];
  const tracker = new UsageTracker();
  const startedAt = Date.now();

  let model: string | null = null;
  let ctx: PromptContext;
  try {
    // The article's own platform and edition: the agent is told what the
    // pipeline would tell it, and an unknown platform fails before any spend.
    ctx = await resolvePromptContext(article.platform_id, article.edition_id);
    model = NO_LLM_AGENTS.has(agent) ? null : await modelFor(agent, article.platform_id);
  } catch (err) {
    const failure = scrubbedFailure(err);
    await recordSession(
      article,
      agent,
      null,
      'failed',
      `${stage} test could not start`,
      failure.message,
      tracker,
      startedAt,
    );
    throw failure;
  }

  const budgetSeconds = stageBudgetSeconds(stage);
  const trace = newLlmCallTrace();
  const webUse = newWebUse();
  try {
    const output = await withDeadline(
      budgetSeconds * 1000,
      () => withWebUse(webUse, () => withLlmCallTrace(trace, () => call(article, stage, model, tracker, ctx))),
      () =>
        stageTimeoutError({
          agent,
          stage,
          budgetSeconds,
          elapsedSeconds: (Date.now() - startedAt) / 1000,
          lastCall: describeLlmCall(trace.last),
          timeoutCause: 'budget',
        }),
    );
    const sessionId = await recordSession(
      article,
      agent,
      model,
      'done',
      summaryWithWebUse(`${stage} test run - nothing written to the article`, webUse),
      null,
      tracker,
      startedAt,
    );
    return {
      sessionId,
      stage,
      agent,
      model,
      output,
      tokensInput: tracker.tokensInput,
      tokensOutput: tracker.tokensOutput,
      costUsd: tracker.costUsd,
      llmCalls: tracker.llmCalls,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const failure = scrubbedFailure(err);
    // A stage stopped by its budget is not a stage that failed - the same
    // distinction the pipeline records, so a test run that ran out of time
    // reads as one in the session log rather than as an error nobody wrote.
    const timedOut = err instanceof StageTimeoutError;
    await recordSession(
      article,
      agent,
      model,
      timedOut ? 'timed_out' : 'failed',
      summaryWithWebUse(
        timedOut ? `${stage} test timed out - nothing was written to the article` : `${stage} test failed`,
        webUse,
      ),
      failure.message,
      tracker,
      startedAt,
    );
    throw failure;
  }
}
