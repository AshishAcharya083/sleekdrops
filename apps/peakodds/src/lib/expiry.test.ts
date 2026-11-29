import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isEventExpired } from './expiry.ts';

const KICK_OFF = new Date('2026-11-14T08:35:00Z');

test('an event expires at the moment it starts, not a moment before', () => {
  assert.equal(isEventExpired(KICK_OFF, new Date('2026-11-14T08:34:59.999Z')), false);
  assert.equal(isEventExpired(KICK_OFF, KICK_OFF), true);
  assert.equal(isEventExpired(KICK_OFF, new Date('2026-11-15T00:00:00Z')), true);
});

test('a post with no event never expires', () => {
  assert.equal(isEventExpired(null, new Date('2100-01-01T00:00:00Z')), false);
});
