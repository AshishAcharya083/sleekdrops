// What a run got from the web is on its session, whichever way the run ends:
// that line is how an operator tells a thin topic from a search that was down.
//
// Its own database because the topic search pins its model for a whole site.
import '../lib/testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_web_use');
if (reachable) await scratch.create();

// The pool takes its address as it loads, and everything imported below connects through it.
const { pool, q, setSetting } = await withEnv({ DATABASE_URL: scratch.url }, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { insertArticle } = await import('../db/testFixtures.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { createWebAccess } = await import('../tools/webAccess.js');
const { fakeWebAccess, found } = await import('../tools/webAccessFake.js');
const { webSearchMany } = await import('../tools/webSearch.js');
const { runStage } = await import('./runner.js');
const { claimNextScoutRun, enqueueScoutRun, runClaimedScout } = await import('./scout.js');
const { runTestStage } = await import('./testStage.js');

if (reachable) {
  await migrate();
  await setSetting('sleekdrops', 'models', { topic_scout: 'gemini-2.5-flash' });
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

const { fetch } = fakeWebAccess(() => found([{ title: 'Air fryers', url: 'https://lab.example/air-fryers' }]));
const webAccess = createWebAccess({ url: 'https://web-access.example', token: 'a-token', fetch });
const search = (...queries: string[]) => webSearchMany(queries, 5, { webAccess });

async function sessionsOf(column: 'article_id' | 'scout_run_id', id: string) {
  return q<{ status: string; summary: string }>(
    `SELECT status, summary FROM agent_sessions WHERE ${column} = $1 ORDER BY ended_at`,
    [id],
  );
}

test('every attempt of a stage says what it got from the web', { skip }, async () => {
  const article = await insertArticle({ stage: 'publish', status: 'running' });
  let attempt = 0;

  await runStage(
    article,
    async () => {
      attempt += 1;
      if (attempt === 1) {
        await search('air fryer noise', 'air fryer power use');
        throw new TypeError('fetch failed', { cause: new Error('ECONNRESET') });
      }
      await search('air fryer noise');
      return { next: { stage: 'done', status: 'done' }, summary: 'published' };
    },
    { sleep: async () => undefined },
  );

  const sessions = await sessionsOf('article_id', article.id);
  assert.match(sessions[0].summary, /^publish failed \(.+, attempt 1 of 3\) - retrying; searches: 2 by web access$/);
  assert.equal(sessions[1].summary, 'published; searches: 1 by web access', 'counted afresh');
});

test('a test run of a stage says so as well, finished or failed', { skip }, async () => {
  const article = await insertArticle({ stage: 'assemble', status: 'failed' });

  await runTestStage(article, 'assemble', async () => search('air fryer noise'));
  await assert.rejects(
    runTestStage(article, 'assemble', async () => {
      await search('air fryer noise', 'air fryer power use');
      throw new Error('nothing to assemble');
    }),
  );

  assert.deepEqual(await sessionsOf('article_id', article.id), [
    { status: 'done', summary: 'assemble test run - nothing written to the article; searches: 1 by web access' },
    { status: 'failed', summary: 'assemble test failed; searches: 2 by web access' },
  ]);
});

test('so does a topic search, finished or failed', { skip }, async () => {
  const summaryWhen = async (answer: () => Promise<string>) => {
    const id = await enqueueScoutRun('sleekdrops', 'au');
    const run = await claimNextScoutRun('sleekdrops');
    assert.equal(run?.id, id);
    // No search service is set up here, so each of its searches fails.
    await withModelStub(answer, () => runClaimedScout(run!));
    const [session] = await sessionsOf('scout_run_id', id);
    return session;
  };

  const finished = await summaryWhen(async () => JSON.stringify({ topics: [] }));
  assert.equal(finished.status, 'done');
  assert.match(finished.summary, /^found 0 new topic\(s\); searches: \d+ failed \(web access not set up\)$/);

  const failed = await summaryWhen(async () => {
    throw new Error('the model answered with an error');
  });
  assert.equal(failed.status, 'failed');
  assert.match(failed.summary, /^scout failed; searches: \d+ failed \(web access not set up\)$/);

  const topics = Array.from({ length: 8 }, (_, i) => ({
    title: `Best walking pads for a home office under ${i + 3}00 dollars in Australia (2027)`,
    category: 'Home',
    postType: 'guide',
    angle: 'a',
    keywords: ['k'],
    whyTrending: 'w',
    sources: ['https://lab.example/pads'],
  }));
  const cut = await summaryWhen(async () => JSON.stringify({ topics }));
  assert.match(cut.summary, /^found 8 new topic\(s\): Best walking pads .+…; searches: /, 'a list of titles that was cut says so');
});
