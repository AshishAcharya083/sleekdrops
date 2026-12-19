import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOCUSABLE, nextFocusIndex } from './dialog-focus.ts';

test('Tab moves to the next control and wraps from the last to the first', () => {
  assert.equal(nextFocusIndex(3, 0, false), 1);
  assert.equal(nextFocusIndex(3, 1, false), 2);
  assert.equal(nextFocusIndex(3, 2, false), 0);
});

test('Shift+Tab moves to the previous control and wraps from the first to the last', () => {
  assert.equal(nextFocusIndex(3, 2, true), 1);
  assert.equal(nextFocusIndex(3, 1, true), 0);
  assert.equal(nextFocusIndex(3, 0, true), 2);
});

test('focus on none of the controls enters at the first on Tab and the last on Shift+Tab', () => {
  assert.equal(nextFocusIndex(4, -1, false), 0);
  assert.equal(nextFocusIndex(4, -1, true), 3);
  assert.equal(nextFocusIndex(4, 7, false), 0, 'an index past the end is treated as outside');
});

test('a single control keeps focus on itself', () => {
  assert.equal(nextFocusIndex(1, 0, false), 0);
  assert.equal(nextFocusIndex(1, 0, true), 0);
  assert.equal(nextFocusIndex(1, -1, true), 0);
});

test('an overlay with nothing focusable gives no index to move to', () => {
  assert.equal(nextFocusIndex(0, -1, false), -1);
  assert.equal(nextFocusIndex(0, 0, true), -1);
});

test('the focusable selector covers the controls an overlay holds and skips tabindex -1', () => {
  for (const part of ['a[href]', 'button', 'input', 'select', 'textarea', 'summary', '[tabindex]']) {
    assert.ok(FOCUSABLE.includes(part), part);
  }
  assert.match(FOCUSABLE, /\[tabindex\]:not\(\[tabindex="-1"\]\)/);
});
