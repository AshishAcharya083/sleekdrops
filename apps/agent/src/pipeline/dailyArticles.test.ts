// The day's plan, from numbers alone: how many articles are open, what stands
// in the way of the next one, and when it may start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOUR_MS } from '../lib/timeUnits.js';
import {
  autoArticlesPerDaySchema,
  DAILY_PLAN_STATES,
  type DailyPlanState,
  dailyPlan,
  type DailySettings,
  type DaySoFar,
  HELD_PER_ARTICLE,
  isDailyPlanState,
  START_GAP_HOURS,
  TRIES_PER_ARTICLE,
} from './dailyArticles.js';

const MIDNIGHT = new Date('2026-12-26T13:00:00Z');
const at = (hours: number): Date => new Date(MIDNIGHT.getTime() + hours * HOUR_MS);

const ON: DailySettings = { perDay: 1, publishMode: 'auto', switchedOn: true };

/** A quiet day, `hour` hours in, with topics waiting. */
const day = (hour: number, fields: Partial<DaySoFar> = {}): DaySoFar => ({
  now: at(hour),
  startsAt: MIDNIGHT,
  endsAt: at(24),
  published: 0,
  held: 0,
  tries: 0,
  inProgress: false,
  lastEventAt: null,
  retryId: null,
  searchWasDown: false,
  scouting: false,
  topics: 5,
  ...fields,
});

const stateOf = (settings: Partial<DailySettings>, soFar: DaySoFar): DailyPlanState =>
  dailyPlan({ ...ON, ...settings }, soFar).state;

test('a site starts articles only when it is set to, publishes on its own, and is running', () => {
  assert.equal(stateOf({}, day(0)), 'due');
  assert.equal(stateOf({ perDay: 0 }, day(0)), 'off');
  assert.equal(stateOf({ publishMode: 'approval' }, day(0)), 'needs_auto');
  assert.equal(stateOf({ publishMode: 'draft' }, day(0)), 'needs_auto');
  assert.equal(stateOf({ switchedOn: false }, day(0)), 'paused');
});

test("the day's articles are spread over it, one opening after another", () => {
  const three = { ...ON, perDay: 3 };
  assert.equal(dailyPlan(three, day(1)).state, 'due');
  assert.deepEqual(dailyPlan(three, day(1, { published: 1 })), {
    state: 'waiting',
    per_day: 3,
    published: 1,
    held: 0,
    next_at: at(8).toISOString(),
  });
  assert.equal(dailyPlan(three, day(8, { published: 1 })).state, 'due', 'the second opens a third of the way in');
  assert.equal(dailyPlan(three, day(17, { published: 1 })).state, 'due', 'a slot missed earlier is caught up');
  assert.deepEqual(dailyPlan(three, day(20, { published: 3 })), {
    state: 'done',
    per_day: 3,
    published: 3,
    held: 0,
    next_at: at(24).toISOString(),
  });
});

test('one article at a time', () => {
  assert.equal(stateOf({ perDay: 10 }, day(12, { inProgress: true })), 'running');
});

test('a day with failures keeps trying other topics until its tries are used', () => {
  const failed = (tries: number, sinceLast: number): DaySoFar => day(12, { tries, lastEventAt: at(12 - sinceLast) });
  assert.equal(stateOf({}, failed(1, START_GAP_HOURS)), 'due', 'the next topic, an hour after the last one failed');
  assert.deepEqual(dailyPlan(ON, failed(1, 0.25)), {
    state: 'waiting',
    per_day: 1,
    published: 0,
    held: 0,
    next_at: at(12 - 0.25 + START_GAP_HOURS).toISOString(),
  });
  const spent = dailyPlan(ON, failed(TRIES_PER_ARTICLE, 5));
  assert.equal(spent.state, 'out_of_tries');
  assert.equal(spent.next_at, at(24).toISOString(), 'a new day brings new tries');
  assert.equal(stateOf({ perDay: 2 }, failed(TRIES_PER_ARTICLE, 5)), 'due', 'the second article has tries of its own');
});

test('an article held for a person is replaced, until enough of them wait', () => {
  const held = (count: number): DaySoFar => day(12, { held: count, tries: count });
  assert.equal(stateOf({}, held(HELD_PER_ARTICLE - 1)), 'due');
  const waiting = dailyPlan(ON, held(HELD_PER_ARTICLE));
  assert.deepEqual([waiting.state, waiting.held], ['out_of_tries', HELD_PER_ARTICLE]);
  assert.equal(stateOf({ perDay: 2 }, held(HELD_PER_ARTICLE)), 'due', 'the second article is not held back by the first');
});

// [repo.mirrored-code]: apps/admin/src/failure.test.ts (RUN_AGAIN_BY_ITSELF) pins the same hour.
test('an article that stopped for a passing reason goes first, whatever has gone out', () => {
  const stopped = { retryId: 'an-article', lastEventAt: at(9) };
  assert.equal(stateOf({}, day(12, { ...stopped, published: 1, tries: 2, topics: 0 })), 'due');
  const early = dailyPlan(ON, day(9.5, stopped));
  assert.deepEqual([early.state, early.next_at], ['waiting', at(10).toISOString()], 'after the same gap as any other start');
});

// [repo.mirrored-code]: apps/admin/src/failure.test.ts (RUN_AGAIN_AFTER_OUTAGE) pins the same hours.
test('an article the web search stopped waits longer, and nothing starts in its place', () => {
  const stopped = { retryId: 'an-article', searchWasDown: true, lastEventAt: at(9), tries: 1 };
  assert.deepEqual(dailyPlan(ON, day(10, stopped)), {
    state: 'waiting',
    per_day: 1,
    published: 0,
    held: 0,
    next_at: at(12).toISOString(),
  });
  assert.equal(stateOf({}, day(12, stopped)), 'due');
});

test('a pick waits for a topic search, and says when there is nothing to pick', () => {
  assert.equal(stateOf({}, day(12, { scouting: true })), 'scouting');
  assert.equal(stateOf({}, day(12, { topics: 0 })), 'no_topic');
});

// [repo.mirrored-code]: the same literals as apps/admin/src/daily-plan.test.ts (DAILY_PLAN_STATES).
test('the panel has a line for each state a plan can be in', () => {
  assert.deepEqual(DAILY_PLAN_STATES, [
    'off',
    'needs_auto',
    'paused',
    'running',
    'done',
    'waiting',
    'out_of_tries',
    'scouting',
    'no_topic',
    'due',
  ]);
  for (const state of DAILY_PLAN_STATES) assert.equal(isDailyPlanState(state), true, state);
  for (const value of ['late', 'Due', '', null, undefined]) assert.equal(isDailyPlanState(value), false, String(value));
});

// [repo.mirrored-code]: the same literal as apps/admin/src/daily-plan.test.ts (MAX_AUTO_ARTICLES_PER_DAY).
test('the setting is a whole number from none to ten', () => {
  for (const accepted of [0, 1, 10]) assert.ok(autoArticlesPerDaySchema.safeParse(accepted).success, String(accepted));
  for (const refused of [-1, 11, 1.5, '2', true, null]) {
    assert.ok(!autoArticlesPerDaySchema.safeParse(refused).success, String(refused));
  }
});
