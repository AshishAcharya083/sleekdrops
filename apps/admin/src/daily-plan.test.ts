import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  autoArticlesBlocker,
  DAILY_PLAN_STATES,
  dailyPlanNote,
  MAX_AUTO_ARTICLES_PER_DAY,
  type DailyPlan,
  type DailyPlanState,
} from './daily-plan.ts';

const plan = (state: DailyPlanState, over: Partial<DailyPlan> = {}): DailyPlan => ({
  state,
  per_day: 3,
  published: 1,
  held: 0,
  next_at: null,
  ...over,
});

const note = (state: DailyPlanState, over: Partial<DailyPlan> = {}) =>
  dailyPlanNote(plan(state, over), (iso) => `<${iso}>`);

// [repo.mirrored-code]: the same literal as apps/agent/src/pipeline/dailyArticles.test.ts (autoArticlesPerDaySchema).
test('Settings offers as many articles a day as the agent takes', () => {
  assert.equal(MAX_AUTO_ARTICLES_PER_DAY, 10);
});

// [repo.mirrored-code]: the same literals as apps/agent/src/pipeline/dailyArticles.test.ts (DAILY_PLAN_STATES).
test('every state the agent declares has a line, except that a site set to none says nothing', () => {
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
  assert.deepEqual(DAILY_PLAN_STATES.filter((state) => !note(state)?.text), ['off']);
});

test('a site that starts none of its own says nothing about them', () => {
  assert.equal(note('off', { per_day: 0, published: 0 }), null);
});

test('the board says how many of the day are out and what the next one waits for', () => {
  for (const state of ['running', 'scouting', 'no_topic', 'due'] as const) {
    assert.equal(note(state)?.tone, 'info', state);
    assert.match(note(state)?.text ?? '', /^Today's automated articles: 1 of 3 out\. \S/, state);
  }
  assert.match(note('due', { held: 2 })?.text ?? '', /^Today's automated articles: 1 of 3 out, 2 held for you\. /);
});

test('a plan that waits on the clock says until when', () => {
  for (const state of ['waiting', 'done', 'out_of_tries'] as const) {
    assert.match(note(state, { next_at: '2026-12-26T14:00:00Z' })?.text ?? '', /<2026-12-26T14:00:00Z>\.$/, state);
  }
});

test('a setting that stops every article is a warning, not a count', () => {
  for (const state of ['needs_auto', 'paused'] as const) {
    assert.equal(note(state)?.tone, 'warn', state);
    assert.match(note(state)?.text ?? '', /set to 3 automated articles a day, but none start/, state);
  }
});

test('Settings says which of the other controls stops the automated articles', () => {
  const ready = { auto_articles_per_day: 2, publish_mode: 'auto', worker_enabled: true, scout_interval_hours: 24 };
  assert.equal(autoArticlesBlocker(ready), null);
  assert.match(autoArticlesBlocker({ ...ready, publish_mode: 'approval' }) ?? '', /Publish mode is auto/);
  assert.match(autoArticlesBlocker({ ...ready, scout_interval_hours: 0 }) ?? '', /topic scout is off/);
  assert.match(autoArticlesBlocker({ ...ready, worker_enabled: false }) ?? '', /worker is off/);
  assert.equal(autoArticlesBlocker({ ...ready, worker_enabled: undefined }), null, 'never saved, which is on');
  assert.equal(
    autoArticlesBlocker({ ...ready, auto_articles_per_day: 0, publish_mode: 'approval' }),
    null,
    'a site set to none has nothing to unblock',
  );
});
