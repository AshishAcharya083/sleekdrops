import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoArticlesBlocker, dailyPlanNote, type DailyPlan, type DailyPlanState } from './daily-plan.ts';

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

test('a site that starts none of its own says nothing about them', () => {
  assert.equal(note('off', { per_day: 0, published: 0 }), null);
});

test('the board says how many of the day are out and what the next one waits for', () => {
  for (const state of ['running', 'scouting', 'no_topic', 'due'] as const) {
    assert.equal(note(state)?.tone, 'info', state);
    assert.match(note(state)?.text ?? '', /^1 of 3 automated articles published today\. \S/, state);
  }
  assert.match(note('running', { per_day: 1, published: 0 })?.text ?? '', /^0 of 1 automated article published today\./);
  assert.match(note('due', { held: 2 })?.text ?? '', /^1 of 3 automated articles published today, 2 held for you\. /);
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
