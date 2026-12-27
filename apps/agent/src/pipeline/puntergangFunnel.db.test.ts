// PunterGang's written-to-published funnel, run the way the worker runs it:
// claimed, then runStage. The write and edit stages run the real executor with
// every model call answered by a stub; the publish stage runs with its
// publisher replaced through the stage's deps, so a PunterGang article can go
// live without its site. puntergang_article_written goes out once a draft is
// committed, puntergang_article_published once the first publish as published
// is, and neither for another platform's article. A database of this file's
// own, because the suite sets the sites' models and publish modes, which every
// suite on the shared database reads.
import '../lib/testOffline.js';
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_puntergang_funnel');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { deleteInsertedArticles, insertArticle } = await import('../db/testFixtures.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { captureConsole } = await import('../lib/captureConsole.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { publishStage, runStage } = await import('./runner.js');
const { claimNext } = await import('./worker.js');

import type { PublishResult } from '../agents/publisher.js';
import type { AgentEvent } from '../lib/productEvents.js';
import type { ModelStub } from '../llm/modelStub.js';
import type { ArticleRow } from './types.js';

const PUNTERGANG = 'peakodds';
const SLEEKDROPS = 'sleekdrops';
/** A model that needs no credential, so the stub answers wherever the suite runs. */
const MODEL = 'gemini-2.5-flash';

const OUTLINE = {
  seoTitle: 'Boxing Day Test betting: what the series score means',
  dek: 'What the series score means for the Boxing Day Test odds.',
  slug: 'boxing-day-test-betting-series-score',
  kind: 'Analysis',
  searchIntent: 'Informational',
  primaryKeyword: 'boxing day test betting',
  secondaryKeywords: [],
  tags: ['cricket', 'betting'],
  wordCountTarget: 600,
  sections: [],
  faq: [],
};
const DRAFT = `Australia lead the series 2-0 going into Melbourne, and the [draw](https://www.oddschecker.com/cricket) is short.

## Bet or pass

A pass: the draw is too short to back at 3.40 on OddsChecker at 14:00 AEDT.`;
/** The words in DRAFT's prose, link addresses left out. */
const DRAFT_WORDS = 32;

const writeAndEdit: ModelStub = async ({ prompt }) => {
  if (prompt.startsWith('Write the complete article')) return DRAFT;
  if (prompt.startsWith('Revise this draft')) return `Meta description: ${OUTLINE.dek}\n\n${DRAFT}`;
  throw new Error(`no stubbed reply for: ${prompt.slice(0, 40)}`);
};

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
  for (const site of [PUNTERGANG, SLEEKDROPS]) await setSetting(site, 'models', { writer: MODEL, editor: MODEL });
});

afterEach(async () => {
  if (reachable) await deleteInsertedArticles();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** Queue an article at `stage`, claim it the way the worker does, and run that stage. */
async function runQueued(
  platformId: string,
  fields: Partial<Record<keyof ArticleRow, unknown>>,
  run: (claimed: ArticleRow, trackEvent: (event: AgentEvent) => void) => Promise<void>,
) {
  const { id } = await insertArticle({
    platform_id: platformId,
    category: 'Cricket',
    post_type: 'article',
    status: 'queued',
    lease_expires_at: null,
    outline: JSON.stringify(OUTLINE),
    ...fields,
  });
  const claimed = await claimNext([platformId]);
  assert.equal(claimed?.id, id, 'the worker claims the article');
  const events: AgentEvent[] = [];
  await run(claimed, (event) => events.push(event));
  const [row] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]);
  return { row, events };
}

/** One stage of the real executor, every model call answered by the stub. */
const withStubbedModels = (claimed: ArticleRow, trackEvent: (event: AgentEvent) => void) =>
  withModelStub(writeAndEdit, () => runStage(claimed, undefined, { sleep: async () => {}, trackEvent }));

/** A publish pass whose publisher writes the post as `postStatus`, without a site. */
const publishedAs =
  (postStatus: PublishResult['postStatus']) => (claimed: ArticleRow, trackEvent: (event: AgentEvent) => void) =>
    runStage(
      claimed,
      (row) => publishStage(row, { runPublisher: async (article) => ({ slug: article.slug!, postStatus, dispatched: true }) }),
      { sleep: async () => {}, trackEvent },
    );

const idsOf = (row: ArticleRow) => ({ article_id: row.id, platform_id: row.platform_id, edition_id: 'au', post_type: 'article' });

test('a PunterGang draft is reported as written once it is committed, beside the facts it found', { skip }, async () => {
  const logged = captureConsole(['log']);
  let written: Awaited<ReturnType<typeof runQueued>>;
  try {
    written = await runQueued(PUNTERGANG, { stage: 'write' }, withStubbedModels);
  } finally {
    logged.restore();
  }
  const { row, events } = written;

  assert.deepEqual([row.stage, row.draft_md], ['seo_review', DRAFT]);
  assert.deepEqual(events, [
    { name: AGENT_EVENTS.puntergangArticleWritten, distinctId: row.id, properties: { ...idsOf(row), words: DRAFT_WORDS } },
  ]);
  const foundFactsLine = logged.lines
    .map((text) => JSON.parse(text) as Record<string, unknown>)
    .find(({ message }) => message === 'found facts recorded');
  assert.deepEqual(
    [foundFactsLine?.article_id, foundFactsLine?.stage, foundFactsLine?.recorded],
    [row.id, 'write', 0],
    'the writer still logs what it found',
  );
});

test('an edit round and another platform’s draft are never reported as written', { skip }, async () => {
  const edited = await runQueued(PUNTERGANG, { stage: 'edit', draft_md: DRAFT }, withStubbedModels);
  const otherSite = await runQueued(SLEEKDROPS, { stage: 'write' }, withStubbedModels);

  assert.equal(edited.row.stage, 'seo_review', 'the edit round was committed');
  assert.equal(otherSite.row.stage, 'seo_review', 'the other draft was committed');
  assert.deepEqual([edited.events, otherSite.events], [[], []]);
});

test('a PunterGang article going live for the first time is reported once, with whether the site started it', { skip }, async () => {
  for (const dailyAuto of [false, true]) {
    const { row, events } = await runQueued(
      PUNTERGANG,
      { stage: 'publish', draft_md: DRAFT, daily_auto: dailyAuto },
      publishedAs('published'),
    );

    assert.deepEqual([row.stage, row.status], ['done', 'done']);
    assert.ok(row.published_at, 'the publish was stamped');
    assert.deepEqual(
      events.filter(({ name }) => name === AGENT_EVENTS.puntergangArticlePublished),
      [{ name: AGENT_EVENTS.puntergangArticlePublished, distinctId: row.id, properties: { ...idsOf(row), daily_auto: dailyAuto } }],
    );
    assert.deepEqual(
      events.filter(({ name }) => name === AGENT_EVENTS.dailyArticlePublished).length,
      dailyAuto ? 1 : 0,
      'a daily article still reports daily_article_published beside it',
    );
  }
});

test('a draft, a republish and another platform’s first publish are never reported as a PunterGang article published', { skip }, async () => {
  const draft = await runQueued(PUNTERGANG, { stage: 'publish', draft_md: DRAFT }, publishedAs('draft'));
  const republish = await runQueued(
    PUNTERGANG,
    { stage: 'publish', draft_md: DRAFT, published_at: new Date('2026-12-20T00:00:00Z') },
    publishedAs('published'),
  );
  const otherSite = await runQueued(SLEEKDROPS, { stage: 'publish', draft_md: DRAFT }, publishedAs('published'));

  for (const { row } of [draft, republish, otherSite]) assert.equal(row.stage, 'done');
  assert.deepEqual([draft.events, republish.events, otherSite.events], [[], [], []]);
});

test('a publish that fails reports nothing', { skip }, async () => {
  const { row, events } = await runQueued(PUNTERGANG, { stage: 'publish', draft_md: DRAFT }, (claimed, trackEvent) =>
    runStage(
      claimed,
      (article) =>
        publishStage(article, {
          runPublisher: async () => {
            throw new Error('the content store refused the post');
          },
        }),
      { sleep: async () => {}, trackEvent },
    ),
  );

  assert.deepEqual([row.stage, row.status], ['publish', 'failed']);
  assert.deepEqual(events, []);
});
