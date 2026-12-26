// The one way the agent tells a date the calendar has from one it has not, such
// as 2026-06-31. PunterGang's build stops on one of those.

const DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

/** Whether this is a year, a month or a day that exists, written YYYY, YYYY-MM or YYYY-MM-DD: what a source may be dated. */
export function isCalendarDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [match[1], match[2] ?? '01', match[3] ?? '01'].map(Number);
  // A day its month does not have lands in another month, and so does a thirteenth month.
  return new Date(Date.UTC(year, month - 1, day)).getUTCMonth() === month - 1;
}

/** Whether this is a day that exists, written YYYY-MM-DD. */
export function isCalendarDay(value: string): boolean {
  return value.length === 'YYYY-MM-DD'.length && isCalendarDate(value);
}
