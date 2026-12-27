/**
 * Small formatting helpers used across components. Centralised so date
 * strings stay consistent: long form in article body, short in card meta.
 */

const longDate = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});

const shortDate = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
});

/**
 * Content dates are calendar days stored as midnight UTC, so they are printed
 * in UTC: a build in any other zone would otherwise print the day before.
 */
const CONTENT_TIME_ZONE = 'UTC';

const mediumDate = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: CONTENT_TIME_ZONE,
});

const isoDayParts = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: CONTENT_TIME_ZONE,
});

/** Month and year only - a forward-looking date we should not imply is a deadline. */
const monthYear = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
});

/** The publication's own zone: times a reader in Australia acts on are printed in it. */
const SITE_TIME_ZONE = 'Australia/Sydney';

const sydneyTime = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: SITE_TIME_ZONE,
  timeZoneName: 'short',
});

const sydneyDay = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: SITE_TIME_ZONE,
});

export function formatLong(date: Date): string {
  return longDate.format(date);
}

export function formatShort(date: Date): string {
  return shortDate.format(date);
}

export function formatMedium(date: Date): string {
  return mediumDate.format(date);
}

/** "2025-03-03": the day formatMedium prints, as a `<time datetime>` value. */
export function formatIsoDay(date: Date): string {
  const parts = Object.fromEntries(isoDayParts.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function formatMonth(date: Date): string {
  return monthYear.format(date);
}

/** A moment in Sydney with its zone: "27 Dec, 5:05 pm AEDT", or "AEST" outside daylight saving. */
export function formatSydneyTime(date: Date): string {
  return sydneyTime.format(date);
}

/** The calendar day a moment falls on in Sydney: "27 Dec 2026". */
export function formatSydneyDay(date: Date): string {
  return sydneyDay.format(date);
}

export function isoDate(date: Date): string {
  return date.toISOString();
}

/**
 * A price in its ISO 4217 currency, with the code's symbol: "A$139", "A$139.50".
 * Whole amounts drop the cents, as the site's own price copy does.
 */
export function formatPrice(amount: number, currency: string): string {
  const cents = Number.isInteger(amount) ? 0 : 2;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: cents,
    maximumFractionDigits: cents,
  }).format(amount);
}

/** An ISO 4217 code's name in the plural: "AUD" as "Australian dollars". */
export function currencyName(currency: string): string {
  const parts = new Intl.NumberFormat('en-AU', { style: 'currency', currency, currencyDisplay: 'name' }).formatToParts(2);
  return parts.find((part) => part.type === 'currency')?.value ?? currency;
}

/** A name's possessive: "JB Hi-Fi's", and "Sample Electronics'" for a name ending in s. */
export function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

/** "1 review", "3 reviews"; `many` defaults to `one` + "s" and covers irregular plurals. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * URL-safe slug from arbitrary user-facing text — used for tag URLs.
 * "Smart home" → "smart-home", "WFH 🚀" → "wfh".
 */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Italicise the last word of a headline so the editorial display style
 * ("…desk you should *actually* buy") renders consistently from data.
 * Returns HTML-escaped output with one `<em>` wrap.
 */
export function emphasiseLastWord(title: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const trailingDot = title.endsWith('.') ? '.' : '';
  const trimmed = trailingDot ? title.slice(0, -1) : title;
  const lastSpace = trimmed.lastIndexOf(' ');
  if (lastSpace < 0) return escape(title);
  const head = trimmed.slice(0, lastSpace);
  const tail = trimmed.slice(lastSpace + 1);
  return `${escape(head)} <em>${escape(tail)}</em>${trailingDot}`;
}
