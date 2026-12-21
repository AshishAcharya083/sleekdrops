import { test } from 'node:test';
import assert from 'node:assert/strict';

import { adSlotSpaces, adSlotWaiting, openSpacesBadge } from './ad-slots.ts';

test('a space reads as the places taken of the places it has', () => {
  assert.equal(adSlotSpaces({ filled: 1, capacity: 2 }), '1 of 2');
  assert.equal(adSlotSpaces({ filled: 0, capacity: 3 }), '0 of 3');
});

test('a space says how many live links wait for a place, and nothing when none do', () => {
  assert.equal(adSlotWaiting({ waiting: 1 }), '1 waiting for a place');
  assert.equal(adSlotWaiting({ waiting: 3 }), '3 waiting for a place');
  assert.equal(adSlotWaiting({ waiting: 0 }), null);
});

test("a full space says Full; an open one shows what the site's Advertising setting puts there", () => {
  assert.deepEqual(openSpacesBadge({ filled: 3, capacity: 3 }, 'house'), { tone: 'green', label: 'Full' });
  assert.deepEqual(openSpacesBadge({ filled: 1, capacity: 1 }, 'hide'), { tone: 'green', label: 'Full' });
  assert.deepEqual(openSpacesBadge({ filled: 1, capacity: 2 }, 'house'), { tone: 'amber', label: 'Your brand here' });
  assert.deepEqual(openSpacesBadge({ filled: 0, capacity: 3 }, 'hide'), { tone: 'neutral', label: 'Hidden' });
});
