// A topic search reports its outcome: a finished run is one `scout run
// finished` line and one scout_run_completed event, counted from what it got
// from the web; a failed run is one error line with its stack and no event; a
// run that meets the Claude usage hold goes back to the queue and reports no
// outcome at all.
//
// Its own database because the topic search pins its model for a whole site.
import '../lib/testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';

const scratch = scratchDatabase('agent_scout_outcome');
if (reachable) await scratch.create();

// The pool takes its address as it loads, and everything imported below connects through it.
const { pool, q, setSetting } = await withEnv({ DATABASE_URL: scratch.url }, () => import('../db/pool.js'));
const { migrate } = await import('../db/migrate.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { recordingLogger } = await import('../lib/recordingLogger.js');
const { ClaudeUsageHoldError } = await import('../llm/claudeUsage.js');
const { withModelStub } = await import('../llm/modelStub.js');
const { createWebAccess } = await import('../tools/webAccess.js');
const { fakeWebAccess, found } = await import('../tools/webAccessFake.js');
const { claimNextScoutRun, enqueueScoutRun, runClaimedScout } = await import('./scout.js');

import type { AgentEvent } from '../lib/productEvents.js';
import type { ModelStub } from '../llm/modelStub.js';

const SITE = 'sleekdrops';
const EDITION = 'au';

if (reachable) {
  await migrate();
  await setSetting(SITE, 'models', { topic_scout: 'gemini-2.5-flash' });
}

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/**
 * A search kept to "this week" or "this month" finds nothing, so it is asked
 * again without the period; one without a period finds a page.
 */
const web = fakeWebAccess(({ body }) =>
  body.freshness ? found([]) : found([{ title: 'Air fryers', url: 'https://lab.example/air-fryers' }]),
);
const webAccess = createWebAccess({ url: 'https://web-access.example', token: 'a-token', fetch: web.fetch });

/** One queued run of this site's scout, claimed and run to its outcome with `answer` as the model. */
async function scout(answer: ModelStub) {
  const id = await enqueueScoutRun(SITE, EDITION);
  const run = await claimNextScoutRun(SITE);
  assert.equal(run?.id, id);
  const events: AgentEvent[] = [];
  const { log, lines } = recordingLogger();
  const clock = [1_000, 1_250];
  const callsBefore = web.calls.length;
  await withModelStub(answer, () =>
    runClaimedScout(run!, {
      trackEvent: (event) => events.push(event),
      log,
      now: () => clock.shift() ?? 9_999,
      search: { webAccess },
    }),
  );
  const [row] = await q<{ status: string }>('SELECT status FROM scout_runs WHERE id = $1', [id]);
  return { id, status: row.status, events, lines, calls: web.calls.slice(callsBefore) };
}

const TOPIC = {
  title: 'Air fryers that are quiet enough for a flat',
  category: 'Home',
  postType: 'guide',
  angle: 'a',
  keywords: ['k'],
  whyTrending: 'w',
  sources: ['https://lab.example/air-fryers'],
};

test('a finished run sends scout_run_completed once, with its counts and no text', { skip }, async () => {
  const { id, status, events, lines, calls } = await scout(async () => JSON.stringify({ topics: [TOPIC] }));

  assert.equal(status, 'done');
  const periodCalls = calls.filter((call) => call.body.freshness).length;
  assert.ok(periodCalls > 0, 'the site asks for this week or this month somewhere');
  assert.deepEqual(events, [
    {
      name: AGENT_EVENTS.scoutRunCompleted,
      distinctId: SITE,
      properties: {
        scout_run_id: id,
        platform_id: SITE,
        edition_id: EDITION,
        topics_found: 1,
        duration_ms: 250,
        searches_web_access: calls.length - periodCalls,
        searches_searxng: 0,
        recent_period_searches: periodCalls,
        recent_period_fallbacks: periodCalls,
      },
    },
  ]);
  assert.deepEqual(
    lines.filter((line) => line.message === 'scout run finished'),
    [
      {
        level: 'info',
        message: 'scout run finished',
        fields: {
          operation: 'scout_run',
          scout_run_id: id,
          platform_id: SITE,
          edition_id: EDITION,
          outcome: 'ok',
          duration_ms: 250,
          topics_found: 1,
        },
      },
    ],
  );
});

test('a failed run sends no event and is one error line with its class and stack', { skip }, async () => {
  const { id, status, events, lines } = await scout(async () => {
    throw new TypeError('the model answered with an error');
  });

  assert.equal(status, 'failed');
  assert.deepEqual(events, []);
  const failed = lines.filter((line) => line.level === 'error');
  assert.equal(failed.length, 1);
  const { stack, ...fields } = failed[0].fields;
  assert.equal(failed[0].message, 'scout run failed');
  assert.deepEqual(fields, {
    operation: 'scout_run',
    scout_run_id: id,
    platform_id: SITE,
    edition_id: EDITION,
    outcome: 'failed',
    duration_ms: 250,
    error: 'the model answered with an error',
    error_class: 'TypeError',
  });
  assert.match(String(stack), /^TypeError: the model answered with an error\n\s+at /);
});

test('a run that meets the Claude usage hold goes back to the queue and sends nothing', { skip }, async () => {
  const { status, events, lines } = await scout(async () => {
    throw new ClaudeUsageHoldError(new Date('2026-12-27T06:00:00Z'), null);
  });

  assert.equal(status, 'queued');
  assert.deepEqual(events, []);
  assert.deepEqual(
    lines.map((line) => line.message).filter((message) => message.startsWith('scout run')),
    [],
  );
  await q("UPDATE scout_runs SET status = 'done' WHERE status = 'queued'");
});
