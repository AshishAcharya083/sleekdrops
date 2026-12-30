import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addCalendarDays,
  calendarDay,
  errorText,
  formatAsAt,
  formatBytes,
  formatCount,
  formatDayHeading,
  formatDayRange,
  formatKickOff,
  formatMoney,
  formatPercent,
  formatPubDate,
  formatSignedMoney,
  formatSourceAddress,
  formatSourceDate,
  formatYear,
  formatZoneDetail,
  formatZoneName,
  plural,
  roundToCents,
} from './format.ts';

const SYDNEY = { locale: 'en-AU', timeZone: 'Australia/Sydney' };
const UTC = { locale: 'en-GB', timeZone: 'UTC' };

test('a kick-off is a fixed time in the edition zone with the zone named', () => {
  const kickOff = new Date('2026-11-14T08:35:00Z');
  assert.equal(formatKickOff(kickOff, SYDNEY), 'Sat 14 Nov 2026, 19:35 AEDT');
  assert.equal(formatKickOff(new Date('2026-11-15T03:00:00Z'), UTC), 'Sun 15 Nov 2026, 03:00 UTC');
});

test('an as-at time names the zone in effect on that day, either side of daylight saving', () => {
  assert.equal(formatAsAt(new Date('2026-11-14T02:40:00Z'), SYDNEY), 'Sat 14 Nov 2026, 13:40 AEDT');
  assert.equal(formatAsAt(new Date('2026-07-18T09:35:00Z'), SYDNEY).endsWith(', 19:35 AEST'), true);
  assert.equal(formatZoneName(new Date('2026-04-04T15:59:00Z'), SYDNEY), 'AEDT');
  assert.equal(formatZoneName(new Date('2026-04-04T16:01:00Z'), SYDNEY), 'AEST');
  assert.equal(formatZoneName(new Date('2026-07-18T09:35:00Z'), UTC), 'UTC');
});

test('a time on either side of midnight lands on the edition day, not the UTC day', () => {
  assert.equal(formatKickOff(new Date('2026-11-14T22:30:00Z'), SYDNEY), 'Sun 15 Nov 2026, 09:30 AEDT');
  assert.equal(formatKickOff(new Date('2026-11-14T22:30:00Z'), UTC), 'Sat 14 Nov 2026, 22:30 UTC');
});

test('a published day is shown as the same calendar day in every zone', () => {
  assert.equal(formatPubDate('2026-11-14', SYDNEY), '14 Nov 2026');
  assert.equal(formatPubDate('2026-01-01', UTC), '1 Jan 2026');
  assert.throws(() => formatPubDate('2026-02-30', SYDNEY), RangeError);
  assert.throws(() => formatPubDate('14/11/2026', SYDNEY), RangeError);
});

test('a source date is shown at the precision the source gave', () => {
  assert.equal(formatSourceDate('2026-11-28', SYDNEY), '28 Nov 2026');
  assert.equal(formatSourceDate('2026-02', SYDNEY), 'Feb 2026');
  assert.equal(formatSourceDate('2026-01', UTC), 'Jan 2026');
  assert.equal(formatSourceDate('2026', UTC), '2026');
});

test('a source address drops www, the query, the fragment and a trailing slash', () => {
  assert.equal(
    formatSourceAddress('https://www.cricket.com.au/big-bash/playing-conditions/?utm_source=x#surge'),
    'cricket.com.au/big-bash/playing-conditions',
  );
  assert.equal(formatSourceAddress('http://espncricinfo.com/'), 'espncricinfo.com');
  assert.equal(formatSourceAddress('https://wwwfoo.example/a'), 'wwwfoo.example/a');
});

test('a day range writes a shared month and year once', () => {
  assert.equal(
    formatDayRange(new Date('2026-11-27T09:00:00Z'), new Date('2026-11-29T05:00:00Z'), SYDNEY),
    'Fri 27 – Sun 29 Nov 2026',
  );
  assert.equal(
    formatDayRange(new Date('2026-10-30T09:00:00Z'), new Date('2026-11-01T05:00:00Z'), SYDNEY),
    'Fri 30 Oct – Sun 1 Nov 2026',
  );
  assert.equal(
    formatDayRange(new Date('2027-12-31T09:00:00Z'), new Date('2028-01-02T05:00:00Z'), SYDNEY),
    'Fri 31 Dec 2027 – Sun 2 Jan 2028',
  );
  assert.equal(
    formatDayRange(new Date('2026-11-27T22:00:00Z'), new Date('2026-11-28T08:00:00Z'), SYDNEY),
    'Sat 28 Nov 2026',
  );
});

test('a day range in the current year leaves the year out, and one in another year keeps it', () => {
  const now = new Date('2026-11-29T17:00:00Z');
  assert.equal(
    formatDayRange(new Date('2026-10-30T09:00:00Z'), new Date('2026-11-01T05:00:00Z'), SYDNEY, now),
    'Fri 30 Oct – Sun 1 Nov',
  );
  assert.equal(
    formatDayRange(new Date('2027-03-12T09:00:00Z'), new Date('2027-03-14T05:00:00Z'), SYDNEY, now),
    'Fri 12 – Sun 14 Mar 2027',
  );
  assert.equal(
    formatDayRange(new Date('2026-12-31T09:00:00Z'), new Date('2027-01-02T05:00:00Z'), SYDNEY, now),
    'Thu 31 Dec 2026 – Sat 2 Jan 2027',
  );
});

test('a day heading is the full weekday, the date, the short date and the key of the edition day', () => {
  assert.deepEqual(formatDayHeading(new Date('2026-11-18T14:00:00Z'), SYDNEY), {
    weekday: 'Thursday',
    date: '19 Nov 2026',
    shortDate: '19 Nov',
    key: '2026-11-19',
  });
});

test('a calendar day is the day the instant falls on in the zone', () => {
  // 10:30 on Friday in Sydney is still Thursday in UTC.
  assert.equal(calendarDay(new Date('2026-11-19T23:30:00Z'), SYDNEY), '2026-11-20');
  assert.equal(calendarDay(new Date('2026-11-19T23:30:00Z'), UTC), '2026-11-19');
  assert.equal(calendarDay(new Date('2027-01-01T00:00:00Z'), UTC), '2027-01-01');
});

test('a calendar day moves by whole days across the end of a month and a year', () => {
  assert.equal(addCalendarDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addCalendarDays('2027-03-01', -1), '2027-02-28');
  assert.equal(addCalendarDays('2028-02-28', 1), '2028-02-29');
});

test('the full zone names its city and offset in effect that day, and UTC is just UTC', () => {
  assert.equal(formatZoneDetail(new Date('2026-11-29T00:00:00Z'), SYDNEY), 'AEDT, Sydney time (UTC+11)');
  assert.equal(formatZoneDetail(new Date('2026-07-18T00:00:00Z'), SYDNEY), 'AEST, Sydney time (UTC+10)');
  assert.equal(formatZoneDetail(new Date('2026-11-29T00:00:00Z'), UTC), 'UTC');
});

test('a day range that ends before it starts is refused', () => {
  assert.throws(
    () => formatDayRange(new Date('2026-11-29T00:00:00Z'), new Date('2026-11-27T00:00:00Z'), SYDNEY),
    RangeError,
  );
});

test('an invalid date is refused rather than printed as Invalid Date', () => {
  assert.throws(() => formatAsAt(new Date('not a date'), SYDNEY), RangeError);
});

test('the copyright year is the year in the edition zone', () => {
  assert.equal(formatYear(new Date('2026-12-31T14:00:00Z'), SYDNEY), '2027');
  assert.equal(formatYear(new Date('2026-12-31T14:00:00Z'), UTC), '2026');
});

test('a count names its noun in the singular only for one', () => {
  assert.equal(plural(1, 'guide'), '1 guide');
  assert.equal(plural(14, 'expired preview'), '14 expired previews');
  assert.equal(plural(0, 'guide'), '0 guides');
  assert.equal(plural(2, 'match', 'matches'), '2 matches');
  assert.equal(plural(1680, 'combination'), '1,680 combinations', 'thousands are grouped');
  assert.equal(plural(0.5, 'run', 'runs', '0.5'), '0.5 runs', 'a figure that is not whole is shown as given');
  assert.equal(plural(1, 'run', 'runs', '1'), '1 run');
  assert.throws(() => plural(0.5, 'run'), RangeError, 'a count must be whole unless its figure is given');
});

test('money is shown to the cent in dollars on AU and pounds on Global', () => {
  assert.equal(formatMoney(10, 'au'), '$10.00');
  assert.equal(formatMoney(1234.5, 'au'), '$1,234.50');
  assert.equal(formatMoney(1234.5, 'global'), '£1,234.50');
  assert.equal(formatMoney(328.125, 'global'), '£328.13');
  assert.equal(formatMoney(0, 'global'), '£0.00');
});

test('a loss keeps its sign, and an amount that rounds to nothing has none', () => {
  assert.equal(formatMoney(-5, 'au'), '-$5.00');
  assert.equal(formatMoney(-5, 'global'), '-£5.00');
  assert.equal(formatMoney(-0.004, 'au'), '$0.00');
  assert.throws(() => formatMoney(Number.NaN, 'au'), RangeError);
});

test('a signed amount shows + on a gain and no sign on one that rounds to nothing', () => {
  assert.equal(formatSignedMoney(1.9, 'au'), '+$1.90');
  assert.equal(formatSignedMoney(-0.34, 'global'), '-£0.34');
  assert.equal(formatSignedMoney(0.004, 'au'), '$0.00');
});

test('an amount rounds to the nearest cent, halves away from zero', () => {
  assert.equal(roundToCents(0.125), 0.13);
  assert.equal(roundToCents(24.775), 24.78);
  assert.equal(roundToCents(0.124), 0.12);
  assert.equal(roundToCents(-0.125), -0.13);
  assert.equal(roundToCents(-5.225000000000001), -5.23);
  assert.equal(roundToCents(3.8338e21), 3.8338e21);
});

test('a half cent stored just under the half by binary floating point still rounds up', () => {
  assert.equal(roundToCents(1.005), 1.01);
  assert.equal(roundToCents(1.575), 1.58);
  assert.equal(roundToCents(-1.005), -1.01);
  assert.equal(roundToCents(1234567.005), 1234567.01);
  assert.equal(roundToCents(24.79 - 30), -5.21);
  assert.equal(formatMoney(1.005, 'global'), '£1.01');
});

test('zero and an amount that rounds to nothing come back as 0, never -0', () => {
  assert.ok(Object.is(roundToCents(0), 0));
  assert.ok(Object.is(roundToCents(-0), 0));
  assert.ok(Object.is(roundToCents(-0.004), 0));
});

test('a percentage is shown to at most two places', () => {
  assert.equal(formatPercent(37.5), '37.5%');
  assert.equal(formatPercent(200 / 3), '66.67%');
  assert.equal(formatPercent(10), '10%');
  assert.throws(() => formatPercent(Number.POSITIVE_INFINITY), RangeError);
});

test('a percent with fixed decimals always shows two places and never reads as the 1% it is under', () => {
  assert.equal(formatPercent((5 / 840) * 100, { fixedDecimals: true }), '0.60%');
  assert.equal(formatPercent(0.5, { fixedDecimals: true }), '0.50%');
  assert.equal(formatPercent(0.996, { fixedDecimals: true }), '0.99%');
  assert.equal(formatPercent(1, { fixedDecimals: true }), '1.00%');
  assert.equal(formatPercent(200 / 3, { fixedDecimals: true }), '66.67%');
});

test('a whole number is grouped in thousands', () => {
  assert.equal(formatCount(1_000_000), '1,000,000');
  assert.equal(formatCount(15), '15');
  assert.throws(() => formatCount(2.5), RangeError);
});

test('a byte size reads in the largest whole unit, to one place in megabytes', () => {
  assert.equal(formatBytes(5 * 1024 * 1024), '5 MB');
  assert.equal(formatBytes(1.5 * 1024 * 1024), '1.5 MB');
  assert.equal(formatBytes(200 * 1024), '200 KB');
  assert.equal(formatBytes(1), '1 byte');
  assert.throws(() => formatBytes(-1), RangeError);
});

test('a caught value reads as its message, or itself, and never as nothing', () => {
  assert.equal(errorText(new Error('the store refused')), 'the store refused');
  assert.equal(errorText('a thrown string'), 'a thrown string');
  assert.equal(errorText(new Error('')), 'an error with no message');
});
