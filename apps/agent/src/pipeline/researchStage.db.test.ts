// The research stage's funnel events, run the way the worker runs it: claimed,
// then runStage, with the researcher replaced through the stage's deps so any
// outcome can be given without a model or the web. research_started goes out as
// the stage begins work, whatever it comes to; research_evidence_accepted only
// once the dossier is saved and the move to the keyword stage committed. A
// database of this file's own, because the suite sets the site's models, which
// every suite on the shared database reads.
import '../lib/testOffline.js';
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_research_stage');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { deleteInsertedArticles, insertArticle } = await import('../db/testFixtures.js');
const { EvidenceGateError, normaliseDossier } = await import('../content/evidence.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { ClaudeUsageHoldError } = await import('../llm/claudeUsage.js');
const { SearchOutageError } = await import('../tools/searchOutage.js');
const { stageTimeoutError } = await import('./stageTimeout.js');
const { researchStage, runStage } = await import('./runner.js');
const { claimNext } = await import('./worker.js');

import type { Research } from '../agents/researcher.js';
import type { AgentEvent } from '../lib/productEvents.js';
import type { ArticleRow } from './types.js';
import type { StageExecutor } from './runner.js';

const SITE = 'peakodds';
/** A model that needs no credential, so the stage can start wherever the suite runs. */
const MODEL = 'gemini-2.5-flash';

const fact = (n: number) => ({
  fact: `Fact ${n}`,
  sourceUrl: `https://www.afl.com.au/news/${n}`,
  tier: 'primary' as const,
  date: '2026-12-20',
  publisher: 'AFL',
});
const DOSSIER = {
  ...normaliseDossier({}),
  facts: [fact(1), fact(2), fact(3)],
  products: [{ name: 'Sherrin KB', brand: 'Sherrin', approxPrice: 'A$150', amazonUrl: null, goSlug: 'sherrin-kb', notes: '' }],
};

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  await setSetting(SITE, 'models', { researcher: MODEL });
});

afterEach(async () => {
  if (reachable) await deleteInsertedArticles();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

type Researcher = (article: ArticleRow) => Promise<Research>;

const STARTED_AT = new Date('2026-12-27T03:00:00.000Z');
/** How long the fake researcher takes, by the stage's clock. */
const RESEARCH_MS = 61_500;

/** Queue an article for research, claim it the way the worker does, and run the stage with this researcher. */
async function runResearchStage(researcher: Researcher) {
  const { id } = await insertArticle({
    platform_id: SITE,
    category: 'AFL',
    post_type: 'preview',
    stage: 'research',
    status: 'queued',
    lease_expires_at: null,
  });
  const claimed = await claimNext([SITE]);
  assert.equal(claimed?.id, id, 'the worker claims the article');
  const execute: StageExecutor = (row, _stage, model, tracker, ctx) => {
    const clock = [STARTED_AT, new Date(STARTED_AT.getTime() + RESEARCH_MS)];
    return researchStage(row, ctx, model!, tracker, {
      runResearcher: (_ctx, article) => researcher(article),
      now: () => clock.shift() ?? assert.fail('the clock was read more than twice'),
    });
  };
  const events: AgentEvent[] = [];
  await runStage(claimed, execute, { sleep: async () => {}, trackEvent: (event) => events.push(event) });
  const [row] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]);
  return { row, events };
}

const idsOf = (row: ArticleRow) => ({ article_id: row.id, platform_id: SITE, edition_id: 'au', post_type: 'preview' });

const startedOf = (row: ArticleRow): AgentEvent => ({
  name: AGENT_EVENTS.researchStarted,
  distinctId: row.id,
  properties: idsOf(row),
});

for (const secondSweep of [false, true]) {
  test(`evidence that clears the gate ${secondSweep ? 'after a second sweep' : 'first time'} is reported once the dossier is saved`, { skip }, async () => {
    const { row, events } = await runResearchStage(async () => ({ dossier: DOSSIER, secondSweep }));

    assert.deepEqual([row.stage, row.status], ['keyword', 'queued']);
    assert.equal(row.research?.facts.length, 3, 'the dossier was saved');
    assert.deepEqual(events, [
      startedOf(row),
      {
        name: AGENT_EVENTS.researchEvidenceAccepted,
        distinctId: row.id,
        properties: { ...idsOf(row), facts: 3, products: 1, second_sweep: secondSweep, duration_ms: RESEARCH_MS },
      },
    ]);
  });
}

test('a run that retries a transient fault and then clears the gate is started and accepted once each', { skip }, async () => {
  let runs = 0;
  const { row, events } = await runResearchStage(async () => {
    runs += 1;
    if (runs === 1) throw new TypeError('fetch failed', { cause: new Error('ECONNRESET') });
    return { dossier: DOSSIER, secondSweep: false };
  });

  assert.equal(runs, 2);
  assert.equal(row.stage, 'keyword');
  assert.deepEqual(
    events.map(({ name }) => name),
    [AGENT_EVENTS.researchStarted, AGENT_EVENTS.researchEvidenceAccepted],
  );
});

// Each in a test of its own: a held article goes back to the queue, where the next claim would find it.
const STOPPED: Array<[string, Researcher, Pick<ArticleRow, 'stage' | 'status'>]> = [
  [
    'is turned down by the evidence gate',
    async () => {
      throw new EvidenceGateError({
        pass: false,
        postType: 'preview',
        counts: {},
        shortfalls: [],
        message: 'Evidence is too thin',
        checkedAt: STARTED_AT.toISOString(),
      });
    },
    { stage: 'research', status: 'failed' },
  ],
  [
    'finds the web search down',
    async () => {
      throw new SearchOutageError([{ query: 'afl round 1 odds', results: [], failed: true }]);
    },
    { stage: 'research', status: 'failed' },
  ],
  [
    'runs out of time',
    async () => {
      throw stageTimeoutError({
        agent: 'researcher',
        stage: 'research',
        budgetSeconds: 600,
        elapsedSeconds: 600,
        lastCall: null,
        timeoutCause: 'budget',
      });
    },
    { stage: 'research', status: 'timed_out' },
  ],
  [
    'waits out the Claude usage hold',
    async () => {
      throw new ClaudeUsageHoldError(new Date(Date.now() + 60 * 60_000), '5-hour limit');
    },
    { stage: 'research', status: 'queued' },
  ],
  [
    'loses its article to another worker',
    async (article) => {
      await q("UPDATE articles SET claimed_by = 'another-worker' WHERE id = $1", [article.id]);
      return { dossier: DOSSIER, secondSweep: false };
    },
    { stage: 'research', status: 'running' },
  ],
];

for (const [what, researcher, left] of STOPPED) {
  test(`a research stage that ${what} reports its start and never accepted evidence`, { skip }, async () => {
    const { row, events } = await runResearchStage(researcher);

    assert.deepEqual({ stage: row.stage, status: row.status }, left);
    assert.deepEqual(events, [startedOf(row)]);
  });
}
