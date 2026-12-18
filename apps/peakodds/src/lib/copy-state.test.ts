import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeTimers } from './browser-fakes.ts';
import { COPIED_RESET_MS, COPY_STATUS_TEXT, createCopyControl, type CopyState } from './copy-state.ts';

function recordedControl() {
  const timers = fakeTimers();
  const states: CopyState[] = [];
  const control = createCopyControl((state) => states.push(state), timers);
  return { timers, states, control };
}

test('a copy shows Copied for two seconds, then reads Copy again', () => {
  const { timers, states, control } = recordedControl();
  control.settle('copied');
  timers.advance(COPIED_RESET_MS - 1);
  assert.deepEqual(states, ['copied']);
  timers.advance(1);
  assert.deepEqual(states, ['copied', 'idle']);
  assert.equal(COPIED_RESET_MS, 2_000);
});

test('a refused copy shows the fallback, then returns to idle on the same timer', () => {
  const { timers, states, control } = recordedControl();
  control.settle('fallback');
  timers.advance(COPIED_RESET_MS);
  assert.deepEqual(states, ['fallback', 'idle']);
});

test('a new attempt restarts the wait, so the control never resets early or twice', () => {
  const { timers, states, control } = recordedControl();
  control.settle('copied');
  timers.advance(1_500);
  control.settle('copied');
  timers.advance(1_500);
  assert.deepEqual(states, ['copied', 'copied']);
  timers.advance(500);
  timers.advance(COPIED_RESET_MS);
  assert.deepEqual(states, ['copied', 'copied', 'idle']);
});

test('the live status is empty when idle and says what happened otherwise', () => {
  assert.deepEqual(COPY_STATUS_TEXT, { idle: '', copied: 'Copied', fallback: 'Selected - copy it by hand' });
});
