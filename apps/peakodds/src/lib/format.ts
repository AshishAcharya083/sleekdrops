// The site's one display-date formatter ([repo.date-format]), its one
// plural helper ([code.plurals]), its byte size and caught-error text, the short form of a source's address and
// the money and percent formatters every calculator figure is written with.
// Every date is shown in the edition's locale and time zone, and every time
// names its zone: no relative times, no countdowns.
import { getEdition, type Edition, type EditionId } from '../data/editions.ts';

type Zone = Pick<Edition, 'locale' | 'timeZone'>;

interface DayParts {
  weekday: string;
  day: string;
  month: string;
  year: string;
}

/** Any locale that writes Latin digits; calendarDay only reads the numeric parts. */
const CALENDAR_DAY_LOCALE = 'en-AU';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: Zone, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${zone.locale}|${zone.timeZone}|${JSON.stringify(options)}`;
  let cached = formatters.get(key);
  if (!cached) {
    cached = new Intl.DateTimeFormat(zone.locale, { ...options, timeZone: zone.timeZone });
    formatters.set(key, cached);
  }
  return cached;
}

function parts(at: Date, zone: Zone, options: Intl.DateTimeFormatOptions): Record<string, string> {
  if (Number.isNaN(at.getTime())) throw new RangeError('Cannot format an invalid date');
  return Object.fromEntries(
    formatter(zone, options)
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
}

function dayParts(at: Date, zone: Zone): DayParts {
  const { weekday, day, month, year } = parts(at, zone, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return { weekday, day, month, year };
}

/** 'Sat 14 Nov 2026, 19:35 AEDT': weekday, date, 24-hour time and zone name. */
function formatInstant(at: Date, zone: Zone): string {
  const { weekday, day, month, year } = dayParts(at, zone);
  const { hour, minute } = parts(at, zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${weekday} ${day} ${month} ${year}, ${hour}:${minute} ${formatZoneName(at, zone)}`;
}

/** A fixed kick-off with weekday, date, time and zone name: 'Sat 14 Nov 2026, 19:35 AEDT' or 'Sun 15 Nov 2026, 03:00 UTC'. */
export function formatKickOff(at: Date, edition: Zone): string {
  return formatInstant(at, edition);
}

/** When a price was seen, with date, time and zone name: 'Sat 14 Nov 2026, 13:40 AEDT'. */
export function formatAsAt(at: Date, edition: Zone): string {
  return formatInstant(at, edition);
}

/** A 'YYYY-MM-DD' calendar day shown as that same day, never shifted by a zone: '14 Nov 2026'. */
export function formatPubDate(day: string, edition: Zone): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const [year, month, date] = (match ?? []).slice(1).map(Number);
  const at = new Date(Date.UTC(year, month - 1, date));
  if (!match || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== date) {
    throw new RangeError(`'${day}' is not a YYYY-MM-DD calendar day`);
  }
  const shown = dayParts(at, { locale: edition.locale, timeZone: 'UTC' });
  return `${shown.day} ${shown.month} ${shown.year}`;
}

/** A source's date at the precision it was given: '28 Nov 2026', 'Feb 2026' or '2026'. */
export function formatSourceDate(date: string, edition: Zone): string {
  if (/^\d{4}$/.test(date)) return date;
  const month = /^(\d{4})-(\d{2})$/.exec(date);
  if (!month) return formatPubDate(date, edition);
  const shown = dayParts(new Date(Date.UTC(Number(month[1]), Number(month[2]) - 1, 1)), {
    locale: edition.locale,
    timeZone: 'UTC',
  });
  return `${shown.month} ${shown.year}`;
}

/** A web address as a reader scans it: host and path, without 'www.', query or fragment. 'cricket.com.au/big-bash/rules'. */
export function formatSourceAddress(url: string): string {
  const { hostname, pathname } = new URL(url);
  return `${hostname.replace(/^www\./, '')}${pathname.replace(/\/+$/, '')}`;
}

/**
 * The calendar days from..to as seen in the edition's zone, month and year
 * written once when shared: 'Fri 27 – Sun 29 Nov 2026', 'Fri 30 Oct – Sun 1 Nov 2026',
 * 'Fri 31 Dec 2027 – Sun 2 Jan 2028', or 'Sat 28 Nov 2026' when both fall on the same day.
 * Given `now`, a range inside now's year leaves the year out: 'Fri 27 – Sun 29 Nov'.
 */
export function formatDayRange(from: Date, to: Date, edition: Zone, now?: Date): string {
  if (to.getTime() < from.getTime()) throw new RangeError('A day range cannot end before it starts');
  const start = dayParts(from, edition);
  const end = dayParts(to, edition);
  if (start.year !== end.year) {
    return `${start.weekday} ${start.day} ${start.month} ${start.year} – ${end.weekday} ${end.day} ${end.month} ${end.year}`;
  }
  const year = now && dayParts(now, edition).year === end.year ? '' : ` ${end.year}`;
  const endText = `${end.weekday} ${end.day} ${end.month}${year}`;
  if (start.month !== end.month) return `${start.weekday} ${start.day} ${start.month} – ${endText}`;
  if (start.day !== end.day) return `${start.weekday} ${start.day} – ${endText}`;
  return endText;
}

export interface DayHeading {
  readonly weekday: string;
  readonly date: string;
  readonly shortDate: string;
  /** '2026-11-19', as calendarDay gives it. */
  readonly key: string;
}

/** A day's heading in the edition's zone: 'Thursday', '19 Nov 2026', the short date '19 Nov' and its calendarDay key. */
export function formatDayHeading(at: Date, edition: Zone): DayHeading {
  const { weekday, day, month, year } = parts(at, edition, {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return { weekday, date: `${day} ${month} ${year}`, shortDate: `${day} ${month}`, key: calendarDay(at, edition) };
}

/** The calendar day of an instant in a time zone, as 'YYYY-MM-DD': a key to compare days by, never display text. */
export function calendarDay(at: Date, zone: Pick<Edition, 'timeZone'>): string {
  const { year, month, day } = parts(at, { locale: CALENDAR_DAY_LOCALE, timeZone: zone.timeZone }, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return `${year}-${month}-${day}`;
}

/** The calendar day `days` after (or, when negative, before) the 'YYYY-MM-DD' `day`, as calendarDay writes it. */
export function addCalendarDays(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, date + days));
  return calendarDay(shifted, { timeZone: 'UTC' });
}

/** The short zone name in effect at that instant: 'AEDT' or 'AEST' for Australia/Sydney, 'UTC' for UTC. */
export function formatZoneName(at: Date, edition: Zone): string {
  return parts(at, edition, { timeZoneName: 'short' }).timeZoneName;
}

/** The zone named in full, with its city and offset at that instant: 'AEDT, Sydney time (UTC+11)'; UTC is just 'UTC'. */
export function formatZoneDetail(at: Date, edition: Zone): string {
  const name = formatZoneName(at, edition);
  if (edition.timeZone === 'UTC') return name;
  const city = edition.timeZone.slice(edition.timeZone.lastIndexOf('/') + 1).replaceAll('_', ' ');
  const offset = parts(at, edition, { timeZoneName: 'shortOffset' }).timeZoneName.replace(/^GMT/, 'UTC');
  return `${name}, ${city} time (${offset})`;
}

/** The year in the edition's zone, for a copyright line: '2026'. */
export function formatYear(at: Date, edition: Zone): string {
  return parts(at, edition, { year: 'numeric' }).year;
}

/**
 * A count and its noun, thousands grouped; many defaults to one + 's'. '14 expired previews', '1 guide', '1,680 combinations'.
 * A figure that need not be whole passes its own formatted text as shown: plural(0.5, 'run', 'runs', '0.5') is '0.5 runs'.
 */
export function plural(n: number, one: string, many = `${one}s`, shown = formatCount(n)): string {
  return `${shown} ${n === 1 ? one : many}`;
}

/**
 * An amount of money to the cent, in the edition's currency: '$1,234.50' on
 * the AU edition, '£1,234.50' on Global. A loss keeps its sign: '-$5.00'.
 */
export function formatMoney(amount: number, edition: EditionId): string {
  if (!Number.isFinite(amount)) throw new RangeError(`${amount} is not an amount of money`);
  const rounded = roundToCents(amount);
  const sign = rounded < 0 ? '-' : '';
  const shown = moneyFormatter(edition).format(Math.abs(rounded));
  return `${sign}${MONEY_SYMBOL[edition]}${shown}`;
}

/** A result either way with its sign written out: '+$1.90', '-$0.34' or '$0.00'. */
export function formatSignedMoney(amount: number, edition: EditionId): string {
  const text = formatMoney(amount, edition);
  return roundToCents(amount) > 0 ? `+${text}` : text;
}

/**
 * An amount rounded to the nearest cent or penny, halves away from zero, as
 * a bookmaker or exchange settles it: 1.005 is 1.01 and -0.125 is -0.13,
 * and nothing rounds to -0.
 */
export function roundToCents(amount: number): number {
  // 1.005 is stored as 1.00499999…, so the cents are read at 15 significant
  // digits, dropping that binary error before the half is judged.
  const cents = Math.round(Number((Math.abs(amount) * 100).toPrecision(15)));
  return cents === 0 ? 0 : (Math.sign(amount) * cents) / 100;
}

/**
 * A value already in percent units. By default to at most two places: 37.5 is
 * '37.5%', 66.666 is '66.67%'. With fixedDecimals always two places, so a
 * flexi under the 1% TAB minimum reads '0.60%'; a value under 1 then never
 * rounds up to read '1.00%'.
 */
export function formatPercent(value: number, options: { readonly fixedDecimals?: boolean } = {}): string {
  if (!Number.isFinite(value)) throw new RangeError(`${value} is not a percentage`);
  if (!options.fixedDecimals) return `${Number(value.toFixed(2))}%`;
  const rounded = Math.round(value * 100) / 100;
  return `${(value < 1 ? Math.min(rounded, 0.99) : rounded).toFixed(2)}%`;
}

/** A whole number with thousands grouped, as a limit reads in a message: 1000000 is '1,000,000'. */
export function formatCount(value: number): string {
  if (!Number.isInteger(value)) throw new RangeError(`${value} is not a whole number`);
  return COUNT_FORMATTER.format(value);
}

export const KIB_BYTES = 1024;
export const MIB_BYTES = 1024 * KIB_BYTES;

/** A size as a limit reads in a message: '5 MB', '1.5 MB', '200 KB', '512 bytes'. */
export function formatBytes(bytes: number): string {
  if (!Number.isInteger(bytes) || bytes < 0) throw new RangeError(`${bytes} is not a byte count`);
  if (bytes >= MIB_BYTES) return `${Number((bytes / MIB_BYTES).toFixed(1))} MB`;
  if (bytes >= KIB_BYTES) return `${Math.round(bytes / KIB_BYTES)} KB`;
  return plural(bytes, 'byte');
}

/** A caught value as text: the Error's message, else the value itself, never empty. */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.trim() === '' ? 'an error with no message' : text;
}

const COUNT_FORMATTER = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const MONEY_SYMBOL: Readonly<Record<EditionId, string>> = { au: '$', global: '£' };
const moneyFormatters = new Map<EditionId, Intl.NumberFormat>();

function moneyFormatter(edition: EditionId): Intl.NumberFormat {
  let cached = moneyFormatters.get(edition);
  if (!cached) {
    cached = new Intl.NumberFormat(getEdition(edition).locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    moneyFormatters.set(edition, cached);
  }
  return cached;
}
