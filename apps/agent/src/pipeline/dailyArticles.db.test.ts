// A site starting its own articles, one scheduler look at a time, on a real
// database: which topic it takes, when it takes the next one, what it does
// after a failure, and when it searches for more topics.
//
// A database of this file's own, because the suite rewrites a site's settings
// and its edition's clock, which every suite on the shared database reads. It
// is always about noon in that edition, so a few hours either way are today.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { call, TEST_OPERATOR_AUTH } from '../api/testClient.js';

const scratch = scratchDatabase('agent_daily_articles');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(
  reachable ? { DATABASE_URL: scratch.url } : {},
  () => import('../db/pool.js'),
);
const { createApp } = await import('../api/server.js');
const { migrate } = await import('../db/migrate.js');
const { insertArticle, insertPost } = await import('../db/testFixtures.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { recordingLogger } = await import('../lib/recordingLogger.js');
const { HOUR_MS } = await import('../lib/timeUnits.js');
const { ClaudeUsageHoldError } = await import('../llm/claudeUsage.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { TOPIC_PICKER_AGENT } = await import('../agents/topicPicker.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { clearPlatformCache, loadPlatform } = await import('../platform/registry.js');
const { AUTO_ARTICLES_PER_DAY_SETTING, HELD_PER_ARTICLE, MAX_ARTICLE_ATTEMPTS, SEARCH_GAP_HOURS, TRIES_PER_ARTICLE } =
  await import('./dailyArticles.js');
const { EXPLAINER_ROTATION_SETTING } = await import('./explainerRotation.js');
const { scheduleArticle, scheduleScout } = await import('./scheduler.js');

import type { AgentEvent } from '../lib/productEvents.js';
import type { ModelStub } from '../llm/modelStub.js';
import type { DailyPlan } from './dailyArticles.js';
import type { ArticleRow } from './types.js';

const SITE = 'sleekdrops';
const EDITION = 'au';
const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });
/** A model that needs no credential, so the stub answers wherever the suite runs. */
const MODEL = 'gemini-2.5-flash';

/** The zone whose clock reads about noon now. The sign of an Etc zone counts hours behind UTC. */
function noonZone(): string {
  const ahead = 12 - new Date().getUTCHours();
  return ahead === 0 ? 'UTC' : `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
}

if (reachable) {
  await migrate();
  await seedPlatforms();
}

/** The finished topic search the suggestions come from. */
let search: string;

beforeEach(async () => {
  if (!reachable) return;
  for (const table of ['agent_sessions', 'articles', 'topics', 'scout_runs', 'posts', 'settings']) {
    await q(`DELETE FROM ${table}`);
  }
  await q('UPDATE editions SET time_zone = $2 WHERE platform_id = $1', [SITE, noonZone()]);
  clearPlatformCache();
  await setSetting(SITE, 'publish_mode', 'auto');
  await setSetting(SITE, AUTO_ARTICLES_PER_DAY_SETTING, 1);
  await setSetting(SITE, 'models', { [TOPIC_PICKER_AGENT]: MODEL });
  search = await searched('done', 2);
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** A topic search in this state, begun `hoursAgo`. */
async function searched(status: string, hoursAgo: number): Promise<string> {
  const [run] = await q<{ id: string }>(
    `INSERT INTO scout_runs (platform_id, edition_id, status, started_at)
     VALUES ($1, $2, $3, now() - make_interval(mins => $4)) RETURNING id`,
    [SITE, EDITION, status, hoursAgo * 60],
  );
  return run.id;
}

interface Suggestion {
  postType?: string;
  /** Hours until its event; null when it has none. */
  eventIn?: number | null;
  ageHours?: number;
  /** Null for a topic an operator wrote. */
  from?: string | null;
}

async function suggest(
  title: string,
  { postType = 'article', eventIn = null, ageHours = 1, from = search }: Suggestion = {},
): Promise<string> {
  const [topic] = await q<{ id: string }>(
    `INSERT INTO topics (platform_id, edition_id, scout_run_id, title, norm_title, category, post_type,
                         created_at, event_starts_at)
     VALUES ($1, $2, $3, $4, $4, 'Tech', $5, now() - make_interval(hours => $6),
             now() + make_interval(hours => $7))
     RETURNING id`,
    [SITE, EDITION, from, title, postType, ageHours, eventIn],
  );
  return topic.id;
}

/** The picker's answer: the topic with this title, looked up in the list it was sent. */
const picking = (title: string, reason = 'Tested by three labs.'): ModelStub => async ({ prompt }) => {
  const [, number] = new RegExp(`^\\[(\\d+)\\] ${title}$`, 'm').exec(prompt) ?? [];
  assert.ok(number, `"${title}" is offered:\n${prompt}`);
  return JSON.stringify({ choice: Number(number), reason });
};

/**
 * One look at the clock: the article it started, the events it sent and the
 * lines it logged. Without a picker, none may be asked.
 */
async function tick(picker?: ModelStub) {
  const events: AgentEvent[] = [];
  const { log, lines } = recordingLogger();
  const platform = await loadPlatform(SITE);
  // The scheduler takes a picker that throws for one that is down, so it has to be counted.
  let asked = 0;
  const id = await withModelStub(
    async (call) => {
      asked += 1;
      if (!picker) throw new Error('nobody should have asked');
      return picker(call);
    },
    () => scheduleArticle(platform, { trackEvent: (event) => events.push(event), log }),
  );
  if (!picker) assert.equal(asked, 0, 'the topic picker was asked');
  return { article: id === null ? null : await article(id), events, lines };
}

/** The title of what one look at the clock started, or null. */
async function started(picker?: ModelStub): Promise<string | null> {
  return (await tick(picker)).article?.title ?? null;
}

async function article(id: string): Promise<ArticleRow> {
  return (await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [id]))[0];
}

/** An article the site started itself `hoursAgo`, which came to this. */
async function ownArticle(
  hoursAgo: number,
  fields: Partial<Record<keyof ArticleRow | 'failure_class', unknown>> = {},
): Promise<string> {
  const { id } = await insertArticle({ platform_id: SITE, daily_auto: true, lease_expires_at: null, ...fields });
  await q(
    `UPDATE articles SET created_at = now() - make_interval(mins => $2), updated_at = now() - make_interval(mins => $2)
     WHERE id = $1`,
    [id, hoursAgo * 60],
  );
  return id;
}

const PUBLISHED = { stage: 'done', status: 'done', pub_date: new Date() };
const THIN = { stage: 'research', status: 'failed', failure_class: 'content', error: 'Evidence is too thin to write from.' };
const HELD = { stage: 'publish', status: 'waiting_approval' };
const ENGINE_FAULT = { stage: 'write', status: 'failed', failure_class: 'transient', error: 'socket hang up' };
const SEARCH_DOWN = { stage: 'research', status: 'failed', failure_class: 'outage', error: '9 of 9 web searches brought nothing back' };

const plan = async () => (await call<{ daily_plan: DailyPlan }>(app, SITE, '/api/articles')).body.daily_plan;
const planState = async () => (await plan()).state;

// ── Whether, and from what ──────────────────────────────────────────────────

test('a site starts an article only when it is set to, publishes on its own, and is switched on', { skip }, async () => {
  await suggest('Stick vacuums');
  const off: Array<[string, unknown, unknown]> = [
    [AUTO_ARTICLES_PER_DAY_SETTING, 0, 1],
    ['publish_mode', 'approval', 'auto'],
    ['publish_mode', 'draft', 'auto'],
    ['worker_enabled', false, true],
    ['scout_interval_hours', 0, 24],
  ];
  for (const [key, blocks, allows] of off) {
    await setSetting(SITE, key, blocks);
    const { article: none, events } = await tick();
    assert.equal(none, null, `${key} ${JSON.stringify(blocks)}`);
    assert.deepEqual(events, [], 'nothing started, nothing reported');
    await setSetting(SITE, key, allows);
  }
  assert.equal(await started(), 'Stick vacuums');
});

test('the article carries its topic, and the topic is spent', { skip }, async () => {
  const topic = await suggest('Stick vacuums', { postType: 'guide' });
  await q("UPDATE topics SET hero_image_url = 'https://images.example/vacuum.jpg', hero_alt = 'A vacuum' WHERE id = $1", [topic]);

  const { article: row, events } = await tick();
  assert.ok(row);
  assert.deepEqual(
    [row.topic_id, row.title, row.post_type, row.stage, row.status, row.daily_auto, row.hero_image_url, row.hero_alt],
    [topic, 'Stick vacuums', 'guide', 'research', 'queued', true, 'https://images.example/vacuum.jpg', 'A vacuum'],
  );
  assert.deepEqual(await q('SELECT status FROM topics WHERE id = $1', [topic]), [{ status: 'approved' }]);
  assert.deepEqual(events, [
    {
      name: AGENT_EVENTS.dailyArticleScheduled,
      distinctId: SITE,
      properties: { platform_id: SITE, article_id: row.id, edition_id: EDITION, post_type: 'guide', picked_by: 'order' },
    },
    {
      name: AGENT_EVENTS.topicApproved,
      distinctId: SITE,
      properties: {
        topic_id: topic,
        article_id: row.id,
        platform_id: SITE,
        edition_id: EDITION,
        post_type: 'guide',
        scout_run_id: search,
        approved_by: 'autopilot',
        from: 'suggested',
      },
    },
  ]);
  assert.deepEqual(await q('SELECT 1 FROM agent_sessions'), [], 'with one topic there is nothing to ask');
});

test('looks that overlap start one article between them', { skip }, async () => {
  for (const title of ['Stick vacuums', 'Air fryers', 'Dash cams']) await suggest(title);
  const looks = await Promise.all([tick(picking('Air fryers')), tick(picking('Dash cams')), tick(picking('Stick vacuums'))]);
  assert.equal(looks.filter((look) => look.article !== null).length, 1);
  assert.deepEqual(
    looks.flatMap((look) => look.events).map((event) => event.name),
    [AGENT_EVENTS.dailyArticleScheduled, AGENT_EVENTS.topicApproved],
    'one topic approved, once',
  );
  assert.equal((await q("SELECT 1 FROM topics WHERE status = 'approved'")).length, 1);
});

test('only a fresh topic from a finished search is taken, and a preview only near its event', { skip }, async () => {
  const unfinished = await searched('failed', 3);
  await suggest('A week and a day old', { ageHours: 8 * 24 });
  await suggest("An operator's own", { from: null });
  await suggest('From a search that failed', { from: unfinished });
  await suggest('Kick-off is too close', { postType: 'preview', eventIn: 7 });
  await suggest('Kick-off is months away', { postType: 'preview', eventIn: 68 * 24 });
  await suggest('No kick-off time', { postType: 'preview' });
  assert.equal(await started(), null);
  assert.equal(await planState(), 'no_topic');
  assert.equal((await q("SELECT 1 FROM topics WHERE status <> 'suggested'")).length, 0, 'left for the operator');

  // How near the event is decides for a preview, not how old the suggestion is.
  await suggest('Kick-off in two days', { postType: 'preview', eventIn: 48, ageHours: 20 * 24 });
  assert.equal(await started(), 'Kick-off in two days');
});

// ── The picker ──────────────────────────────────────────────────────────────

test("the picker's choice is written, and its run is kept with its reason", { skip }, async () => {
  await suggest('Stick vacuums');
  await suggest('Air fryers', { ageHours: 30 });

  const { article: row, events } = await tick(picking('Air fryers', 'Choice timed eleven of them in May.'));
  assert.equal(row?.title, 'Air fryers');
  assert.equal((events[0].properties as { picked_by: string }).picked_by, 'agent');
  const [session] = await q(
    'SELECT article_id, agent, model, status, kind, summary, error, llm_calls FROM agent_sessions',
  );
  assert.deepEqual(session, {
    article_id: row?.id,
    agent: TOPIC_PICKER_AGENT,
    model: MODEL,
    status: 'done',
    kind: 'pipeline',
    summary: 'picked from 2 topics: Choice timed eleven of them in May.',
    error: null,
    llm_calls: 1,
  });
});

test('the picker is shown what the site has covered and what its research could not support', { skip }, async () => {
  await suggest('Stick vacuums');
  await suggest('Air fryers');
  await insertPost(q, { platform_id: SITE, edition_id: EDITION, slug: 'dash-cams', title: 'Dash cams tested' });
  await insertPost(q, { platform_id: SITE, edition_id: EDITION, slug: 'unfinished', title: 'An unfinished draft', status: 'draft' });
  await insertPost(q, { platform_id: 'peakodds', edition_id: EDITION, slug: 'derby', title: "Another site's derby" });
  await ownArticle(30, { ...HELD, title: 'Robot mowers' });
  await ownArticle(40, { ...THIN, title: 'A phone nobody has tested', error: 'Evidence is too thin to write from.\nprimary: 1 of 4' });
  await ownArticle(45, { ...THIN, title: 'A story too long to tell', error: `Evidence is too thin: ${'none '.repeat(99)}` });
  await ownArticle(50, { ...THIN, title: 'Researched during an outage', failure_class: 'transient', error: 'socket hang up', attempt: MAX_ARTICLE_ATTEMPTS });

  let prompt = '';
  await tick(async (call) => {
    prompt = call.prompt;
    return JSON.stringify({ choice: 1, reason: 'Tested.' });
  });
  assert.match(prompt, /^- \d{4}-\d{2}-\d{2} "Dash cams tested" \(/m);
  assert.match(prompt, /^- "Robot mowers"$/m);
  assert.match(prompt, /^- "A phone nobody has tested" \(guide\): Evidence is too thin to write from\.$/m);
  assert.match(prompt, /^- "A story too long to tell" \(guide\): Evidence is too thin: (none )+\w*…$/m);
  assert.doesNotMatch(prompt, /An unfinished draft|Another site's derby|Researched during an outage/);
});

test('a picker that cannot answer costs the day nothing: the first topic in line is taken', { skip }, async () => {
  await suggest('Suggested yesterday', { ageHours: 24 });
  await suggest('Suggested just now', { ageHours: 0 });
  await suggest('Match in two days', { postType: 'preview', eventIn: 48 });

  const { article: row, events, lines } = await tick(async () => {
    throw new Error('the engine is down');
  });
  assert.equal(row?.title, 'Match in two days', 'the soonest event, ahead of the newest suggestion');
  assert.equal((events[0].properties as { picked_by: string }).picked_by, 'order');
  assert.deepEqual(
    lines.filter((line) => line.level === 'warn').map((line) => [line.message, line.fields]),
    [['topic picker failed, taking the first topic in line', { platform_id: SITE, error: 'the engine is down' }]],
  );
  const [session] = await q('SELECT article_id, status, error FROM agent_sessions');
  assert.deepEqual(session, { article_id: row?.id, status: 'failed', error: 'the engine is down' });
});

test('a topic a person decided on while the picker was thinking is left to them', { skip }, async () => {
  await suggest('Stick vacuums');
  const topic = await suggest('Air fryers');
  const { article: none, events } = await tick(async (call) => {
    await q("UPDATE topics SET status = 'rejected' WHERE id = $1", [topic]);
    return picking('Air fryers')(call);
  });
  assert.equal(none, null);
  assert.deepEqual(events, []);
  assert.deepEqual(await q('SELECT status FROM topics WHERE id = $1', [topic]), [{ status: 'rejected' }]);
  const sessions = await q('SELECT article_id, agent, status FROM agent_sessions');
  assert.deepEqual(sessions, [{ article_id: null, agent: TOPIC_PICKER_AGENT, status: 'done' }], 'its run was paid for');
});

test('nothing is started while the Claude usage limit is on, and no topic is spent', { skip }, async () => {
  await suggest('Stick vacuums');
  await suggest('Air fryers');
  const { article: none } = await tick(async () => {
    throw new ClaudeUsageHoldError(new Date(Date.now() + 3_600_000), null);
  });
  assert.equal(none, null);
  assert.equal((await q("SELECT 1 FROM topics WHERE status = 'suggested'")).length, 2);
});

// ── The rest of the day ─────────────────────────────────────────────────────

test("once today's articles are out, the next one waits for tomorrow", { skip }, async () => {
  await suggest('Stick vacuums');
  await ownArticle(5, PUBLISHED);
  assert.equal(await started(), null);
  const { next_at: tomorrow, ...today } = await plan();
  assert.deepEqual(today, { state: 'done', per_day: 1, published: 1, held: 0 });
  assert.ok(tomorrow && new Date(tomorrow) > new Date(), 'the panel is told when');

  await setSetting(SITE, AUTO_ARTICLES_PER_DAY_SETTING, 2);
  assert.equal(await started(), 'Stick vacuums', 'the second one opens at noon');
});

test("yesterday's articles and an operator's own leave today's to be started", { skip }, async () => {
  await suggest('Stick vacuums');
  await ownArticle(14, PUBLISHED);
  // Started last week and published again just now.
  await ownArticle(7 * 24, { ...PUBLISHED, updated_at: new Date() });
  await ownArticle(3, { ...PUBLISHED, daily_auto: false });
  assert.equal(await started(), 'Stick vacuums');
});

test('one is in progress at a time', { skip }, async () => {
  await setSetting(SITE, AUTO_ARTICLES_PER_DAY_SETTING, 10);
  await suggest('Stick vacuums');
  const running = await ownArticle(3, { stage: 'write', status: 'queued' });
  assert.equal(await started(), null);
  assert.equal(await planState(), 'running');
  await q("UPDATE articles SET status = 'cancelled' WHERE id = $1", [running]);
  assert.equal(await started(), 'Stick vacuums');
});

test('a topic its evidence stopped is replaced by the next one, an hour later, until the tries are used', { skip }, async () => {
  await suggest('Stick vacuums');
  await ownArticle(0.5, THIN);
  assert.equal(await started(), null, 'the gap since the last failure');
  assert.equal(await planState(), 'waiting');
  await q("UPDATE articles SET created_at = created_at - interval '1 hour', updated_at = updated_at - interval '1 hour'");
  assert.equal(await started(), 'Stick vacuums');

  await q('DELETE FROM articles');
  await suggest('Air fryers');
  for (let tries = 0; tries < TRIES_PER_ARTICLE; tries++) await ownArticle(2 + tries, THIN);
  assert.equal(await started(), null);
  assert.equal(await planState(), 'out_of_tries');
});

test('every run counts as a try, and only the runs of today', { skip }, async () => {
  await suggest('Stick vacuums');
  await ownArticle(5, { ...THIN, attempt: TRIES_PER_ARTICLE });
  assert.equal(await started(), null);
  assert.equal(await planState(), 'out_of_tries');

  await q('DELETE FROM articles');
  await ownArticle(14, { ...THIN, attempt: TRIES_PER_ARTICLE });
  assert.equal(await started(), 'Stick vacuums');
});

test('the gap counts from when an article failed, not from when it was started', { skip }, async () => {
  await suggest('Stick vacuums');
  const failed = await ownArticle(5, THIN);
  await q("UPDATE articles SET updated_at = now() - interval '10 minutes' WHERE id = $1", [failed]);
  assert.equal(await started(), null);
  assert.equal(await planState(), 'waiting');
});

test('an article held for a person is replaced, until enough of them wait', { skip }, async () => {
  await suggest('Stick vacuums');
  await ownArticle(2, HELD);
  assert.equal(await started(), 'Stick vacuums');

  await q('DELETE FROM articles');
  await suggest('Air fryers');
  for (let held = 0; held < HELD_PER_ARTICLE; held++) await ownArticle(2 + held, HELD);
  assert.equal(await started(), null);
  assert.equal(await planState(), 'out_of_tries');

  await q("UPDATE articles SET created_at = created_at - interval '14 hours'");
  assert.equal(await started(picking('Air fryers')), 'Air fryers', 'what waits from yesterday stops nothing');
});

test('an article stopped by something other than its content runs again before a new topic', { skip }, async () => {
  await suggest('Stick vacuums');
  const stopped = await ownArticle(2, ENGINE_FAULT);
  const { article: again, events, lines } = await tick();
  assert.deepEqual(
    [again?.id, again?.stage, again?.status, again?.attempt, again?.error],
    [stopped, 'write', 'queued', 2, null],
  );
  assert.deepEqual(events, [], 'the same article, already reported');
  assert.deepEqual(
    lines.map((line) => [line.message, line.fields]),
    [['daily article tried again', { platform_id: SITE, article_id: stopped, stage: 'write', attempt: 2 }]],
  );
});

test('a run that timed out, and one that found no credential, are both tried again', { skip }, async () => {
  for (const stop of [
    { stage: 'write', status: 'timed_out', failure_class: null },
    { stage: 'research', status: 'failed', failure_class: 'genuine', error: 'Claude engine not configured' },
  ]) {
    await q('DELETE FROM articles');
    const stopped = await ownArticle(2, stop);
    assert.equal((await tick()).article?.id, stopped, JSON.stringify(stop));
  }
});

// [repo.mirrored-code]: apps/admin/src/failure.test.ts (RUN_AGAIN_BY_ITSELF) pins the same number of attempts.
test('an article is given up on after its third attempt, and another topic takes its place', { skip }, async () => {
  await suggest('Stick vacuums');
  const second = await ownArticle(2, { ...ENGINE_FAULT, attempt: 2 });
  assert.equal((await tick()).article?.id, second);

  await q('DELETE FROM articles');
  await ownArticle(2, { ...ENGINE_FAULT, attempt: 3 });
  assert.equal(await started(), 'Stick vacuums');
});

test('an article the web search stopped keeps its topic until the search is back', { skip }, async () => {
  await suggest('Stick vacuums');
  const stopped = await ownArticle(SEARCH_GAP_HOURS - 0.5, SEARCH_DOWN);
  assert.equal(await started(), null, 'the search is given time to come back');
  assert.equal(await planState(), 'waiting');

  const stoppedAgain = `UPDATE articles SET status = 'failed', failure_class = 'outage',
    created_at = now() - make_interval(hours => $1), updated_at = now() - make_interval(hours => $1)`;
  for (let runs = 0; runs <= MAX_ARTICLE_ATTEMPTS; runs++) {
    await q(stoppedAgain, [SEARCH_GAP_HOURS]);
    const { article: again } = await tick();
    assert.deepEqual([again?.id, again?.status, again?.attempt], [stopped, 'queued', 1], 'the same attempt, made again');
  }

  await q(`${stoppedAgain}, attempt = $2`, [SEARCH_GAP_HOURS, MAX_ARTICLE_ATTEMPTS]);
  assert.equal((await tick()).article?.id, stopped, 'its last attempt has not been made yet');
});

// [repo.mirrored-code]: apps/admin/src/failure.test.ts (RUN_AGAIN_AFTER_OUTAGE) pins the same day.
test('an article the web search stopped is given up on after a day', { skip }, async () => {
  await suggest('Stick vacuums');
  const recent = await ownArticle(23, SEARCH_DOWN);
  assert.equal((await tick()).article?.id, recent);

  await q('DELETE FROM articles');
  await ownArticle(25, SEARCH_DOWN);
  assert.equal(await started(), 'Stick vacuums');
});

test('a stopped preview is not run again once no stage may start before its event', { skip }, async () => {
  await suggest('Stick vacuums');
  await ownArticle(2, { ...ENGINE_FAULT, post_type: 'preview', event_starts_at: new Date(Date.now() + 5 * HOUR_MS) });
  assert.equal(await started(), 'Stick vacuums');
});

test('an article that went out before its publish stage failed is finished, not replaced', { skip }, async () => {
  await suggest('Stick vacuums');
  const live = await ownArticle(2, {
    stage: 'publish',
    status: 'failed',
    failure_class: 'genuine',
    error: 'the rebuild target refused the dispatch',
    pub_date: new Date(),
    draft_md: 'The body.',
    frontmatter: JSON.stringify({ title: 'Live already' }),
  });
  const { article: again } = await tick();
  assert.deepEqual([again?.id, again?.stage, again?.status], [live, 'publish', 'queued']);
});

// ── The explainer rotation ──────────────────────────────────────────────────

test('with the rotation on, an explainer follows each preview that went out', { skip }, async () => {
  await setSetting(SITE, EXPLAINER_ROTATION_SETTING, true);
  await suggest('Match in two days', { postType: 'preview', eventIn: 48 });
  await suggest('How the market works', { postType: 'guide' });

  assert.equal(await started(), 'Match in two days', 'nothing out yet: a preview, and no need to ask');
  await q("UPDATE articles SET status = 'done', stage = 'done', pub_date = now(), created_at = created_at - interval '1 day'");
  await suggest('Match in three days', { postType: 'preview', eventIn: 72 });
  assert.equal(await started(), 'How the market works');
});

test('the kind that is due gives way for the day once one of it was started and did not go out', { skip }, async () => {
  await setSetting(SITE, EXPLAINER_ROTATION_SETTING, true);
  for (const stop of [THIN, HELD]) {
    await q('DELETE FROM articles');
    await q('DELETE FROM topics');
    await suggest('Match in two days', { postType: 'preview', eventIn: 48 });
    await suggest('How the market works', { postType: 'guide' });
    const preview = await ownArticle(2, { ...stop, post_type: 'preview' });
    assert.equal(await started(picking('How the market works')), 'How the market works', 'both are offered');

    // The next day a preview is due again.
    await q("DELETE FROM articles WHERE id <> $1", [preview]);
    await q("UPDATE articles SET created_at = created_at - interval '1 day', updated_at = updated_at - interval '1 day'");
    await suggest('How odds move', { postType: 'guide' });
    assert.equal(await started(), 'Match in two days');
  }
});

test('the kind that is due stays due when it was one of the other kind that did not go out', { skip }, async () => {
  await setSetting(SITE, EXPLAINER_ROTATION_SETTING, true);
  await suggest('Match in two days', { postType: 'preview', eventIn: 48 });
  await suggest('How the market works', { postType: 'guide' });
  await ownArticle(2, { ...THIN, post_type: 'guide' });
  assert.equal(await started(), 'Match in two days');
});

test('no day is skipped for want of the kind that is due', { skip }, async () => {
  await setSetting(SITE, EXPLAINER_ROTATION_SETTING, true);
  await suggest('How the market works', { postType: 'guide' });
  assert.equal(await started(), 'How the market works', 'a preview is due and none waits');

  await q('DELETE FROM articles');
  await ownArticle(30, { ...PUBLISHED, post_type: 'preview' });
  await suggest('Match in two days', { postType: 'preview', eventIn: 48 });
  assert.equal(await started(), 'Match in two days', 'an explainer is due and none waits');
});

test('with the rotation off, every kind is offered each time', { skip }, async () => {
  await ownArticle(30, { ...PUBLISHED, post_type: 'preview' });
  await suggest('How the market works', { postType: 'guide' });
  await suggest('Match in two days', { postType: 'preview', eventIn: 48 });
  assert.equal(await started(picking('Match in two days')), 'Match in two days');
});

// ── Searching for topics ────────────────────────────────────────────────────

const searchesQueued = async (): Promise<number> => (await scheduleScout(await loadPlatform(SITE))).length;

test('a site with nothing left to pick searches again without waiting for its usual turn', { skip }, async () => {
  await q('DELETE FROM scout_runs');
  await searched('done', 7);
  assert.equal(await searchesQueued(), 1);
});

test('a site with a topic to pick, or that starts no articles, keeps its own interval', { skip }, async () => {
  await q('DELETE FROM scout_runs');
  search = await searched('done', 7);
  await suggest('Stick vacuums');
  assert.equal(await searchesQueued(), 0, 'a topic waits');

  await q('DELETE FROM topics');
  await setSetting(SITE, AUTO_ARTICLES_PER_DAY_SETTING, 0);
  assert.equal(await searchesQueued(), 0, 'a person picks here');
});

test('suggestions nobody took cannot stop a daily site from searching', { skip }, async () => {
  await q('DELETE FROM scout_runs');
  await setSetting(SITE, 'max_pending_suggestions', 1);
  await suggest('Three days old', { ageHours: 72, from: null });
  assert.equal(await searchesQueued(), 1);
});

test('the pick waits for a topic search that is under way, but not for one that hangs', { skip }, async () => {
  await suggest('Stick vacuums');
  const running = await searched('running', 0.25);
  assert.equal(await started(), null);
  assert.equal(await planState(), 'scouting');
  await q("UPDATE scout_runs SET started_at = now() - interval '2 hours' WHERE id = $1", [running]);
  assert.equal(await started(), 'Stick vacuums');
});
