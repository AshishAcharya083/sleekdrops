// Assembly send-backs through the real runner, against Postgres seeded the way
// boot seeds it: a PunterGang preview whose picks table assembly rejects goes
// back to the edit stage with the reason, runs edit -> seo_review -> assemble
// again and moves on; once the rewrite rounds are spent the stage fails for a
// person, saying how many ran. A SleekDrops article takes the same route. Each
// send-back the runner commits, and each pass after one, is a product event; a
// first-time pass, spent rounds and a dropped result send none. A
// database of its own, where the editor and the reviewer run on a Gemini
// model: that needs no credential, so the stub answers every call wherever the
// suite runs.
import '../lib/testOffline.js';
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { captureConsole } from '../lib/captureConsole.js';
import { call, TEST_OPERATOR_AUTH } from '../api/testClient.js';
import { DAY_MS, HOUR_MS } from '../lib/timeUnits.js';

const scratch = scratchDatabase('agent_assembly_rewrite');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(
  reachable ? { DATABASE_URL: scratch.url } : {},
  () => import('../db/pool.js'),
);

const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { executeStage, runStage } = await import('./runner.js');
const { claimNext } = await import('./worker.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { deleteInsertedArticles, insertArticle } = await import('../db/testFixtures.js');
const { ISSUE_PREFIX } = await import('../agents/seoReviewer.js');
const { ASSEMBLY_VALIDATION_FAILED_MESSAGE } = await import('../agents/assembler.js');
const { MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING } = await import('./assemblyRewrite.js');
const { createApp } = await import('../api/server.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { cancelArticle, retryFromStage } = await import('./retry.js');

import type { AgentEvent } from '../lib/productEvents.js';
import type { StubbedCall } from '../llm/modelStub.js';
import type { StageExecutor } from './runner.js';
import type { ArticleRow, ContentBrief, SeoReview } from './types.js';

const GEMINI = 'gemini-2.5-flash';

if (reachable) {
  await migrate();
  await seedPlatforms();
  for (const platformId of ['peakodds', 'sleekdrops']) {
    await setSetting(platformId, 'models', { editor: GEMINI, seo_reviewer: GEMINI });
  }
}

const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });

/** The product events the runner reported, in order. */
const events: AgentEvent[] = [];

// Each test claims whatever its platform has queued, so none may leave work behind.
afterEach(async () => {
  events.length = 0;
  if (reachable) await deleteInsertedArticles();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** "YYYY-MM-DD HH:MM UTC", the way a picks table states when a price was seen. */
function asAtUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const priceSeen = new Date(Date.now() - HOUR_MS);
priceSeen.setUTCSeconds(0, 0);
const kickOff = new Date(Date.now() + 3 * DAY_MS);

const ROW_WITH_A_NOTE = `| Line | Swans -6.5 | 1.90 | ${asAtUtc(priceSeen)} | our best bet |`;
const FIXED_ROW = `| Line | Swans -6.5 | 1.90 | ${asAtUtc(priceSeen)} |`;

function preview(row: string): string {
  return `- Swans v Lions at the SCG, ${kickOff.toISOString().slice(0, 16).replace('T', ' ')} UTC.
- The Lions have lost their first-choice ruck.

## The picks

| Market | Selection | Indicative odds (decimal) | As at |
| --- | --- | --- | --- |
${row}

## Why the Swans at the line

Their midfield won the contested ball by 18 in the last meeting.

## Verdict

A lean, not a lock: the Swans' pressure game suits a ruck-less Lions side, and the prices are subject to change.`;
}

const BRIEF: Omit<ContentBrief, 'slug'> = {
  seoTitle: 'Swans v Lions tips and preview',
  dek: 'A ruck-less Lions side, and why the line is the lean rather than the head to head.',
  author: 'desk',
  kind: 'Match preview',
  searchIntent: 'Informational',
  primaryKeyword: 'swans v lions tips',
  secondaryKeywords: [],
  tags: ['afl'],
  wordCountTarget: 900,
  sections: [],
  faq: [],
};

/** The review the SEO loop pushed through to assembly once its rounds ran out. */
const FORCED_REVIEW: SeoReview = {
  score: 75,
  pass: false,
  forcedThrough: true,
  summary: 'Thin on form.',
  issues: [{ severity: 'medium', issue: 'The verdict repeats the intro.', fix: 'Cut the repeat.' }],
};

/** A preview waiting in assemble with the SEO review's rounds already spent, as the board showed them. */
async function insertPreview(fields: Partial<Record<keyof ArticleRow, unknown>> = {}): Promise<ArticleRow> {
  const brief: ContentBrief = { ...BRIEF, slug: `swans-v-lions-preview-${randomUUID().slice(0, 8)}` };
  return insertArticle({
    platform_id: 'peakodds',
    edition_id: 'au',
    title: BRIEF.seoTitle,
    category: 'AFL',
    post_type: 'preview',
    stage: 'assemble',
    status: 'queued',
    lease_expires_at: null,
    event_starts_at: kickOff.toISOString(),
    outline: JSON.stringify(brief),
    draft_md: preview(ROW_WITH_A_NOTE),
    seo_review: JSON.stringify(FORCED_REVIEW),
    revision_round: 2,
    ...fields,
  });
}

async function reload(id: string): Promise<ArticleRow> {
  return (await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]))[0];
}

/** Claim the queued article the way the worker does, and run its stage, keeping the events it reports. */
async function runNext(
  platformId: string,
  stub: (call: StubbedCall) => Promise<string> = unexpectedCall,
  execute: StageExecutor = executeStage,
): Promise<void> {
  const claimed = await claimNext([platformId]);
  assert.ok(claimed, 'a queued article to claim');
  await withModelStub(stub, () => runStage(claimed, execute, { trackEvent: (event) => events.push(event) }));
}

/** The structured lines the pipeline logged with this message while `run` ran. */
async function loggedLines(message: string, run: () => Promise<void>): Promise<Array<Record<string, unknown>>> {
  const captured = captureConsole(['log']);
  try {
    await run();
  } finally {
    captured.restore();
  }
  return captured.lines
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.message === message);
}

async function unexpectedCall(call: StubbedCall): Promise<string> {
  throw new Error(`no model call expected, got: ${call.prompt.slice(0, 80)}`);
}

async function latestSummary(articleId: string, agent: string): Promise<string> {
  const [session] = await q<{ summary: string }>(
    'SELECT summary FROM agent_sessions WHERE article_id = $1 AND agent = $2 ORDER BY started_at DESC LIMIT 1',
    [articleId, agent],
  );
  return session.summary;
}

interface BoardRow {
  id: string;
  assembly_rewrite_round: number;
  assembly_send_back_reason: string | null;
}

async function boardRow(platformId: string, id: string): Promise<{ row: BoardRow; maxRounds: number }> {
  const { body } = await call<{ articles: BoardRow[]; max_assembly_rewrite_rounds: number }>(app, platformId, '/api/articles');
  const row = body.articles.find((article) => article.id === id);
  assert.ok(row, 'the article is on the board');
  return { row, maxRounds: body.max_assembly_rewrite_rounds };
}

test('a picks table assembly rejects goes back to the writer, and passes after the rewrite', { skip }, async () => {
  const article = await insertPreview();

  const sendBackLines = await loggedLines('assembly sent back', () => runNext('peakodds'));
  const reported = { article_id: article.id, platform_id: 'peakodds', round: 1, max_rounds: 2, problem_count: 1 };
  assert.deepEqual(
    sendBackLines.map(({ level, scope, article_id, platform_id, round, max_rounds, problem_count }) => ({
      level, scope, article_id, platform_id, round, max_rounds, problem_count,
    })),
    [{ level: 'info', scope: 'pipeline', ...reported }],
  );
  assert.deepEqual(events, [
    {
      name: AGENT_EVENTS.assemblySentBack,
      distinctId: article.id,
      properties: { ...reported, failed_rules: ['picks table'] },
    },
  ]);
  const sentBack = await reload(article.id);
  assert.equal(sentBack.stage, 'edit');
  assert.equal(sentBack.status, 'queued', sentBack.error ?? '');
  assert.equal(sentBack.error, null);
  assert.equal(sentBack.assembly_rewrite_round, 1);
  assert.equal(sentBack.revision_round, 2, 'the SEO rounds are counted apart');
  const assemblyIssue = sentBack.seo_review?.issues.find((issue) => issue.issue.startsWith(ISSUE_PREFIX.assembly));
  assert.equal(assemblyIssue?.issue, `${ISSUE_PREFIX.assembly}picks table row 1 has 5 cells, not 4`);
  assert.equal(assemblyIssue?.severity, 'high');
  assert.match(assemblyIssue?.fix ?? '', /^Rebuild the picks table/);
  assert.ok(
    sentBack.seo_review?.issues.some((issue) => issue.issue === FORCED_REVIEW.issues[0].issue),
    'the review the editor already had keeps its own issues',
  );
  assert.equal(
    await latestSummary(article.id, 'assembler'),
    'assembly failed -> sent back to writer (round 1 of 2): picks table row 1 has 5 cells, not 4',
  );
  const board = await boardRow('peakodds', article.id);
  assert.equal(board.row.assembly_rewrite_round, 1);
  assert.equal(board.row.assembly_send_back_reason, 'picks table row 1 has 5 cells, not 4');
  assert.equal(board.maxRounds, 2);

  const editorPrompts: string[] = [];
  await runNext('peakodds', async (request) => {
    editorPrompts.push(request.prompt);
    return preview(FIXED_ROW);
  });
  const edited = await reload(article.id);
  assert.equal(edited.stage, 'seo_review');
  assert.equal(edited.draft_md, preview(FIXED_ROW));
  assert.match(editorPrompts[0], /- \[high\] Assembly - picks table row 1 has 5 cells, not 4\n {2}Fix: Rebuild the picks table/);

  await runNext('peakodds', async () =>
    JSON.stringify({
      claims: [],
      dimensions: { evidence: 70, position: 70, structure: 70, citability: 70, links: 70 },
      score: 70,
      pass: false,
      issues: [],
      position: { takesStance: true, stance: 'Swans at the line.', recommendsEverythingEqually: false, picks: [], notes: '' },
      summary: 'Still thin.',
    }),
  );
  const reviewed = await reload(article.id);
  assert.equal(reviewed.stage, 'assemble', 'a failing review with its SEO rounds spent does not loop back to edit');
  assert.equal(reviewed.seo_review?.forcedThrough, true);
  assert.equal(
    (await boardRow('peakodds', article.id)).row.assembly_send_back_reason,
    'picks table row 1 has 5 cells, not 4',
    'the reason stays on the card until assembly has checked the rewrite',
  );

  assert.equal(events.length, 1, 'the edit and the review in between report nothing');

  await runNext('peakodds');
  const assembled = await reload(article.id);
  assert.equal(assembled.stage, 'image', assembled.error ?? '');
  assert.equal(assembled.status, 'queued');
  assert.equal(assembled.assembly_rewrite_round, 1);
  assert.ok(!assembled.seo_review?.issues.some((issue) => issue.issue.startsWith(ISSUE_PREFIX.assembly)));
  assert.equal((await boardRow('peakodds', article.id)).row.assembly_send_back_reason, null);
  assert.deepEqual(events.slice(1), [
    {
      name: AGENT_EVENTS.articleAssembledAfterSendBack,
      distinctId: article.id,
      properties: { article_id: article.id, platform_id: 'peakodds', send_back_rounds: 1 },
    },
  ]);

  // An operator cancelling it and retrying assemble keeps the send-back count.
  assert.equal((await cancelArticle(article.id)).ok, true);
  assert.equal((await retryFromStage(article.id, 'assemble')).ok, true);
  await runNext('peakodds');
  const reassembled = await reload(article.id);
  assert.equal(reassembled.stage, 'image', reassembled.error ?? '');
  assert.equal(reassembled.assembly_rewrite_round, 1);
  assert.equal(events.length, 2, 'assembling the same article again reports nothing more');
});

test('an article that assembles first time reports no send-back event', { skip }, async () => {
  const article = await insertPreview({ draft_md: preview(FIXED_ROW) });

  await runNext('peakodds');
  const assembled = await reload(article.id);
  assert.equal(assembled.stage, 'image', assembled.error ?? '');
  assert.deepEqual(events, []);
});

test('a send-back whose result is dropped because the article moved on reports nothing', { skip }, async () => {
  const article = await insertPreview();
  const takenOver: StageExecutor = async (...args) => {
    const outcome = await executeStage(...args);
    await q(`UPDATE articles SET claimed_by = 'another-worker' WHERE id = $1`, [article.id]);
    return outcome;
  };

  const sendBackLines = await loggedLines('assembly sent back', () => runNext('peakodds', unexpectedCall, takenOver));
  assert.equal((await reload(article.id)).stage, 'assemble', 'the move to edit did not land');
  assert.deepEqual(events, []);
  assert.deepEqual(sendBackLines, []);
});

test('once the rewrite rounds are spent the stage fails for a person, saying how many ran', { skip }, async () => {
  const article = await insertPreview({ assembly_rewrite_round: 2 });

  await runNext('peakodds');
  const failed = await reload(article.id);
  assert.equal(failed.stage, 'assemble');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failure_class, 'content');
  assert.ok(failed.error?.startsWith(`${ASSEMBLY_VALIDATION_FAILED_MESSAGE}:\n- picks table row 1 has 5 cells, not 4`), failed.error ?? '');
  assert.match(failed.error ?? '', /\n2 rewrite rounds with the writer did not fix it\.$/);
  assert.equal(failed.assembly_rewrite_round, 2);
  assert.deepEqual(events, [], 'spent rounds are no send-back');
});

test('a SleekDrops article assembly rejects goes back to the writer the same way', { skip }, async () => {
  const article = await insertArticle({
    platform_id: 'sleekdrops',
    category: 'Darts',
    stage: 'assemble',
    status: 'queued',
    lease_expires_at: null,
    outline: JSON.stringify({ ...BRIEF, seoTitle: 'Cordless stick vacuums compared', slug: `vacuums-${randomUUID().slice(0, 8)}` }),
    draft_md: 'Cordless stick vacuums trade run time for weight.\n\n## Run time\n\nChoice measured 61 minutes in eco mode.',
  });

  await runNext('sleekdrops');
  const sentBack = await reload(article.id);
  assert.equal(sentBack.stage, 'edit', sentBack.error ?? '');
  assert.equal(sentBack.status, 'queued');
  assert.equal(sentBack.assembly_rewrite_round, 1);
  assert.match(await latestSummary(article.id, 'assembler'), /^assembly failed -> sent back to writer \(round 1 of 2\): frontmatter\.category: "Darts"/);
});

test('the rewrite rounds are a per-platform setting, and with none the stage fails at once, saying so', { skip }, async () => {
  const refused = await call<{ error: string }>(app, 'peakodds', '/api/settings', {
    method: 'PUT',
    body: { [MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING]: 7 },
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, 'max_assembly_rewrite_rounds: Number must be less than or equal to 5');

  const saved = await call<Record<string, unknown>>(app, 'peakodds', '/api/settings', {
    method: 'PUT',
    body: { [MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING]: 0 },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body[MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING], 0);
  const sleekdrops = await call<Record<string, unknown>>(app, 'sleekdrops', '/api/settings');
  assert.equal(sleekdrops.body[MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING], 2, 'another platform keeps its default');
  assert.equal(saved.body.max_revision_rounds, 2, 'the SEO round limit is shown with its default beside it');

  try {
    const article = await insertPreview();
    await runNext('peakodds');
    const failed = await reload(article.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.assembly_rewrite_round, 0);
    assert.ok(failed.error?.startsWith(ASSEMBLY_VALIDATION_FAILED_MESSAGE));
    assert.match(failed.error ?? '', /\nNo rewrite round with the writer ran: max_assembly_rewrite_rounds is 0\.$/);
  } finally {
    await setSetting('peakodds', MAX_ASSEMBLY_REWRITE_ROUNDS_SETTING, 2);
  }
});
