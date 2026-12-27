// The deal rebuild check on a real database: lapsed deals ended before the
// fingerprint, rebuilds coalesced, a failed dispatch tried again, and a second
// agent copy holding off while the first dispatches. A database of this file's
// own, so SleekDrops' deals are only the ones these tests insert.
import '../lib/testOffline.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { withEnv } from '../lib/testEnv.js';
import { fakeGitHub } from '../tools/githubFake.js';

/** Stand-ins for SleekDrops' publish target: config reads the token at import, the target when it dispatches. */
const SITE_ENV = { GITHUB_TOKEN: 'test-token', GITHUB_REPO: 'example/sleekdrops', SITE_URL: 'https://sleekdrops.com' };

const scratch = scratchDatabase('agent_deal_rebuild');
if (reachable) await scratch.create();
const { pool, q, setSetting } = await withEnv(reachable ? { DATABASE_URL: scratch.url, ...SITE_ENV } : {}, () =>
  import('../db/pool.js'),
);
const { migrate } = await import('../db/migrate.js');
const { getDeal, takeDownDeal } = await import('../db/deals.js');
const { insertDeal } = await import('../db/testFixtures.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { loadPlatform } = await import('../platform/registry.js');
const { SLEEKDROPS_PLATFORM_ID } = await import('../platform/sleekdrops/index.js');
const { PEAKODDS_PLATFORM_ID } = await import('../platform/peakodds/index.js');
const { AGENT_EVENTS } = await import('../lib/productEvents.js');
const { recordingLogger } = await import('../lib/recordingLogger.js');
const { HOUR_MS, MINUTE_MS } = await import('../lib/timeUnits.js');
const { DEAL_REBUILD_SETTING, dealRebuildCoverage, dealRebuildTick, rebuildForDeals } = await import(
  './dealRebuild.js'
);

import type { AgentEvent } from '../lib/productEvents.js';
import type { DealRebuildDeps } from './dealRebuild.js';

const inserted: string[] = [];

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

beforeEach(async () => {
  if (!reachable) return;
  for (const id of inserted.splice(0)) await takeDownDeal(SLEEKDROPS_PLATFORM_ID, id, 'operator');
  await setSetting(SLEEKDROPS_PLATFORM_ID, DEAL_REBUILD_SETTING, null);
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

async function liveDeal(fields: Parameters<typeof insertDeal>[1] = {}): Promise<string> {
  const deal = await insertDeal(SLEEKDROPS_PLATFORM_ID, fields);
  inserted.push(deal.id);
  return deal.id;
}

/** Deps whose clock reads `startedAt` plus the minutes last set, recording each dispatch and event. */
function harness(dispatch: (platformId: string) => Promise<void> = async () => {}) {
  const startedAt = Date.now();
  const dispatches: string[] = [];
  const events: AgentEvent[] = [];
  const { log, lines } = recordingLogger();
  let minutes = 0;
  const deps: DealRebuildDeps = {
    now: () => new Date(startedAt + minutes * MINUTE_MS),
    dispatch: async (platformId) => {
      dispatches.push(platformId);
      await dispatch(platformId);
    },
    trackEvent: (event) => events.push(event),
    log,
  };
  return {
    deps,
    dispatches,
    events,
    lines,
    at: (later: number) => {
      minutes = later;
    },
  };
}

test('a changed deal set is rebuilt at once, then at most once every 30 minutes', { skip }, async () => {
  const sleekdrops = await loadPlatform(SLEEKDROPS_PLATFORM_ID);
  const run = harness();
  const first = await liveDeal();

  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'dispatched');
  assert.deepEqual(run.events, [
    {
      name: AGENT_EVENTS.dealRebuildDispatched,
      distinctId: SLEEKDROPS_PLATFORM_ID,
      properties: { platform_id: SLEEKDROPS_PLATFORM_ID, reason: 'added' },
    },
  ]);
  assert.deepEqual(Object.keys((await dealRebuildCoverage(SLEEKDROPS_PLATFORM_ID)).checked_at), [first]);

  run.at(10);
  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'current');
  const second = await liveDeal();
  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'held');

  run.at(30);
  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'dispatched');
  assert.deepEqual(run.dispatches, [SLEEKDROPS_PLATFORM_ID, SLEEKDROPS_PLATFORM_ID]);
  assert.equal(run.events.length, 2);
  assert.deepEqual(Object.keys((await dealRebuildCoverage(SLEEKDROPS_PLATFORM_ID)).checked_at).sort(), [first, second].sort());
});

test('a failed dispatch is logged, records nothing and is tried again on the next tick', { skip }, async () => {
  const sleekdrops = await loadPlatform(SLEEKDROPS_PLATFORM_ID);
  let githubDown = true;
  const run = harness(async () => {
    if (githubDown) throw new Error('GitHub repository_dispatch failed (HTTP 502): ');
  });
  await liveDeal();

  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'dispatch_failed');
  assert.deepEqual(run.events, []);
  const coverage = await dealRebuildCoverage(SLEEKDROPS_PLATFORM_ID);
  assert.deepEqual([coverage.checked_at, coverage.dispatched_at], [{}, null]);
  const failure = run.lines.find((line) => line.message === 'deal rebuild dispatch failed');
  assert.equal(failure?.level, 'error');
  assert.equal(failure?.fields.platform_id, SLEEKDROPS_PLATFORM_ID);
  assert.equal(failure?.fields.reason, 'added');
  assert.equal(failure?.fields.error_class, 'Error');

  githubDown = false;
  run.at(10);
  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'dispatched');
  assert.equal(run.dispatches.length, 2);
  assert.equal(run.events.length, 1);
});

test('expired and stale deals are ended before the fingerprint, so the rebuild leaves them out', { skip }, async () => {
  const sleekdrops = await loadPlatform(SLEEKDROPS_PLATFORM_ID);
  const run = harness();
  const fresh = await liveDeal();
  const expired = await liveDeal({ expires_at: new Date(Date.now() - MINUTE_MS) });
  const stale = await liveDeal({ price_checked_at: new Date(Date.now() - 25 * HOUR_MS) });

  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'dispatched');

  assert.equal((await getDeal(SLEEKDROPS_PLATFORM_ID, expired))?.status, 'ended');
  assert.equal((await getDeal(SLEEKDROPS_PLATFORM_ID, stale))?.status, 'ended');
  assert.equal((await getDeal(SLEEKDROPS_PLATFORM_ID, fresh))?.status, 'live');
  assert.deepEqual(Object.keys((await dealRebuildCoverage(SLEEKDROPS_PLATFORM_ID)).checked_at), [fresh]);
  assert.ok(run.lines.some((line) => line.message === 'lapsed deals ended' && line.fields.deals_ended === 2));
});

test('a deal ending after a rebuild starts the next one, as removed', { skip }, async () => {
  const sleekdrops = await loadPlatform(SLEEKDROPS_PLATFORM_ID);
  const run = harness();
  await liveDeal();
  const leaving = await liveDeal();
  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'dispatched');

  await takeDownDeal(SLEEKDROPS_PLATFORM_ID, leaving, 'operator');
  run.at(30);

  assert.equal(await rebuildForDeals(sleekdrops, run.deps), 'dispatched');
  assert.deepEqual(
    run.events.map((event) => event.properties),
    [
      { platform_id: SLEEKDROPS_PLATFORM_ID, reason: 'added' },
      { platform_id: SLEEKDROPS_PLATFORM_ID, reason: 'removed' },
    ],
  );
});

test('a second agent copy waits for the first to dispatch, then finds the build current', { skip }, async () => {
  const sleekdrops = await loadPlatform(SLEEKDROPS_PLATFORM_ID);
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const run = harness(async () => {
    if (run.dispatches.length > 1) return;
    entered.resolve();
    await released.promise;
  });
  await liveDeal();

  const first = rebuildForDeals(sleekdrops, run.deps);
  await entered.promise;
  let secondSettled = false;
  const second = rebuildForDeals(sleekdrops, run.deps).finally(() => {
    secondSettled = true;
  });
  while (!secondSettled && (await advisoryLockWaiters()) === 0) await nextTurn();
  released.resolve();

  assert.deepEqual(await Promise.all([first, second]), ['dispatched', 'current']);
  assert.equal(run.dispatches.length, 1);
});

test('the tick rebuilds only the platforms that offer deals', { skip }, async () => {
  const run = harness();
  await liveDeal();

  await dealRebuildTick({
    ...run.deps,
    platforms: async () => [await loadPlatform(PEAKODDS_PLATFORM_ID), await loadPlatform(SLEEKDROPS_PLATFORM_ID)],
  });

  assert.deepEqual(run.dispatches, [SLEEKDROPS_PLATFORM_ID]);
});

test("with no dispatch given, the rebuild is the site's own repository dispatch", { skip }, async (t) => {
  const github = fakeGitHub(t);
  const { deps } = harness();
  await liveDeal();

  const outcome = await withEnv(SITE_ENV, async () =>
    rebuildForDeals(await loadPlatform(SLEEKDROPS_PLATFORM_ID), { ...deps, dispatch: undefined }),
  );

  assert.equal(outcome, 'dispatched');
  assert.deepEqual(github.calls, [1]);
});

/** Sessions on this file's database waiting for an advisory lock another holds. */
async function advisoryLockWaiters(): Promise<number> {
  const [row] = await q<{ waiting: number }>(
    `SELECT count(*)::int AS waiting FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
  );
  return row.waiting;
}
