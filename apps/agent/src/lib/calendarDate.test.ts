import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCalendarDate, isCalendarDay } from './calendarDate.js';

test('a source is dated to the year, the month or the day, when the calendar has it', () => {
  for (const date of ['2026', '2026-06', '2026-06-30', '2028-02-29']) assert.equal(isCalendarDate(date), true, date);
  for (const date of ['2026-06-31', '2026-02-29', '2026-00', '2026-13-01', '2026-00-00', '2026-6-1', '26', 'June 2026', '']) {
    assert.equal(isCalendarDate(date), false, date);
  }
});

test('a day is given in full', () => {
  assert.equal(isCalendarDay('2026-06-30'), true);
  for (const date of ['2026-06-31', '2026-06', '2026']) assert.equal(isCalendarDay(date), false, date);
});
