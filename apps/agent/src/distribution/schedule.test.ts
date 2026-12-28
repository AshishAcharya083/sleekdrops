import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextPostingSlot, type PostingWindow } from './schedule.js';

/** The default window: 07:00-21:00 Melbourne, 4 posts a day, 90 minutes apart. */
const MELBOURNE: PostingWindow = {
  time_zone: 'Australia/Melbourne',
  start_hour: 7,
  end_hour: 21,
  daily_limit: 4,
  min_gap_minutes: 90,
};

const at = (iso: string) => new Date(iso);
const slot = (now: string, taken: string[] = [], window: PostingWindow = MELBOURNE) =>
  nextPostingSlot(window, taken.map(at), { now: () => at(now) }).toISOString();

// December in Melbourne is daylight time, UTC+11: 07:00 local is 20:00Z the day before.

test('a post inside the posting hours with nothing before it goes now', () => {
  assert.equal(slot('2026-12-28T01:00:00.000Z'), '2026-12-28T01:00:00.000Z');
});

test('a post before the hours open waits for the opening, and one at the opening goes at once', () => {
  assert.equal(slot('2026-12-27T19:59:00.000Z'), '2026-12-27T20:00:00.000Z');
  assert.equal(slot('2026-12-27T20:00:00.000Z'), '2026-12-27T20:00:00.000Z');
});

test('the last minute before closing is open, and closing time waits for the next morning', () => {
  assert.equal(slot('2026-12-28T09:59:00.000Z'), '2026-12-28T09:59:00.000Z');
  assert.equal(slot('2026-12-28T10:00:00.000Z'), '2026-12-28T20:00:00.000Z');
});

test('a post waits out the minimum gap after the channel’s latest post', () => {
  // 11:00 local posted; 11:30 now; 12:30 is the first moment 90 minutes clear.
  assert.equal(slot('2026-12-28T00:30:00.000Z', ['2026-12-28T00:00:00.000Z']), '2026-12-28T01:30:00.000Z');
});

test('a gap that runs past closing time moves the post to the next morning', () => {
  // 20:00 local posted, so 21:30 would be the slot - after the 21:00 close.
  assert.equal(slot('2026-12-28T09:10:00.000Z', ['2026-12-28T09:00:00.000Z']), '2026-12-28T20:00:00.000Z');
});

test('a day at its daily limit moves the post to the next day’s opening', () => {
  const window = { ...MELBOURNE, daily_limit: 2, min_gap_minutes: 0 };
  const twoToday = ['2026-12-27T21:00:00.000Z', '2026-12-27T23:00:00.000Z'];
  assert.equal(slot('2026-12-28T01:00:00.000Z', twoToday, window), '2026-12-28T20:00:00.000Z');
  assert.equal(slot('2026-12-28T01:00:00.000Z', twoToday.slice(1), window), '2026-12-28T01:00:00.000Z');
});

test('the daily limit counts the local day, not the UTC one', () => {
  // 06:00 local on the 28th is the 27th in UTC, but the same Melbourne day as 08:00.
  const window = { ...MELBOURNE, start_hour: 5, daily_limit: 1, min_gap_minutes: 0 };
  assert.equal(slot('2026-12-27T21:00:00.000Z', ['2026-12-27T19:00:00.000Z'], window), '2026-12-28T18:00:00.000Z');
});

test('a post queued behind one already scheduled for tomorrow goes after it', () => {
  assert.equal(slot('2026-12-28T11:00:00.000Z', ['2026-12-28T20:00:00.000Z']), '2026-12-28T21:30:00.000Z');
});

test('a full day rolls over day after day until one has room', () => {
  const window = { ...MELBOURNE, daily_limit: 1, min_gap_minutes: 0 };
  const today = '2026-12-28T01:00:00.000Z';
  const tomorrow = '2026-12-28T20:00:00.000Z';
  assert.equal(slot('2026-12-28T02:00:00.000Z', [today, tomorrow], window), '2026-12-29T20:00:00.000Z');
});

test('the next morning opens on the local clock when daylight saving starts overnight', () => {
  // Saturday 3 October 2026, 22:00 AEST (UTC+10); clocks go forward at 02:00, so
  // Sunday's 07:00 is AEDT (UTC+11) - an hour earlier in UTC than Saturday's was.
  assert.equal(slot('2026-10-03T12:00:00.000Z'), '2026-10-03T20:00:00.000Z');
});

test('the next morning opens on the local clock when daylight saving ends overnight', () => {
  // Saturday 4 April 2026, 22:00 AEDT; Sunday's 07:00 is back on AEST.
  assert.equal(slot('2026-04-04T11:00:00.000Z'), '2026-04-04T21:00:00.000Z');
});

test('posting hours that run to midnight close at the local midnight', () => {
  const window = { ...MELBOURNE, end_hour: 24 };
  assert.equal(slot('2026-12-28T12:59:00.000Z', [], window), '2026-12-28T12:59:00.000Z');
  assert.equal(slot('2026-12-28T13:00:00.000Z', [], window), '2026-12-28T20:00:00.000Z');
});
