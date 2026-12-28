/**
 * The Deals tab's words: each deal's status pill, who took it down, its price
 * proof, the take-down outcome and the daily target's limits.
 *
 * Pure on purpose: it is unit-tested in isolation (see deals.test.ts).
 */
import type { Deal, DealsSettings, DealTakeDownReply } from './api';
import type { NoticeTone, ToneBadgeValue } from './components';
import { formatOfferPrice } from './offers.ts';
import { editionToday, fmtCalendarDay, fmtEventTime, siteDealUrl, type EditionInfo, type PlatformInfo } from './platform.ts';

// Mirrors apps/agent/src/db/deals.ts (DEAL_STATUSES); both sides' tests pin the
// same literal list (apps/agent/src/api/deals.db.test.ts and deals.test.ts).
/** A deal's stored status. */
export const DEAL_STATUSES = ['live', 'taken_down', 'ended'] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

// Mirrors apps/agent/src/db/deals.ts (dealsDailyTargetSchema); both sides'
// tests pin 0 and 20 as accepted and 21 as refused.
export const MIN_DEALS_DAILY_TARGET = 0;
export const MAX_DEALS_DAILY_TARGET = 20;

// Mirrors apps/agent/src/content/dealAdmin.ts (MAX_DEALS_LIST_LIMIT); both
// sides' tests pin 200 as the largest limit the list accepts.
/** The most deals one list reply carries: the tab asks for all of them. */
export const DEALS_LIST_LIMIT = 200;

const STATUS_BADGES: Readonly<Record<DealStatus, ToneBadgeValue>> = {
  live: { tone: 'green', glyph: '●', label: 'Live' },
  taken_down: { tone: 'red', glyph: '⊘', label: 'Taken down' },
  ended: { tone: 'gray', label: 'Ended' },
};

const HIDDEN_AS_STALE: ToneBadgeValue = {
  tone: 'amber',
  glyph: '◷',
  label: 'Hidden as stale',
  title: 'Not price-checked in the last 24 hours, so the site leaves it out',
};

const PAST_ITS_END: ToneBadgeValue = {
  tone: 'amber',
  glyph: '◷',
  label: 'Past its end',
  title: 'Its end date has passed, so the site leaves it out',
};

const isPastItsEnd = (deal: Pick<Deal, 'expires_at'>, now: Date): boolean =>
  deal.expires_at !== null && Date.parse(deal.expires_at) <= now.getTime();

/** The pill a deal wears: its stored status, except a live deal the site is not showing, and why. */
export function dealStatusBadge(deal: Pick<Deal, 'status' | 'is_live' | 'expires_at'>, now: Date): ToneBadgeValue {
  if (deal.status !== 'live' || deal.is_live) return STATUS_BADGES[deal.status];
  return isPastItsEnd(deal, now) ? PAST_ITS_END : HIDDEN_AS_STALE;
}

/** The deal's page on the live site while the site shows it, or null, so the slug renders as text. */
export function liveDealPageUrl(platform: Pick<PlatformInfo, 'site_url'>, deal: Pick<Deal, 'slug' | 'is_live'>): string | null {
  return deal.is_live ? siteDealUrl(platform, deal.slug) : null;
}

// Mirrors apps/agent/src/db/deals.ts (DEAL_TAKE_DOWN_REASONS); both sides'
// tests pin the same literal list, so a reason the agent adds fails those
// tests until it has a label here. The panel itself shows it as stored.
/** Why a deal was taken down. */
export const DEAL_TAKE_DOWN_REASONS = [
  'operator',
  'price_rose',
  'out_of_stock',
  'sale_ended',
  'page_gone',
  'page_refused',
  'retailer_not_allowed',
  'category_not_allowed',
] as const;
export type DealTakeDownReason = (typeof DEAL_TAKE_DOWN_REASONS)[number];

export const TAKE_DOWN_REASON_LABELS: Readonly<Record<DealTakeDownReason, string>> = {
  operator: 'By an operator',
  price_rose: 'Automatically: the price rose',
  out_of_stock: 'Automatically: out of stock',
  sale_ended: 'Automatically: the sale ended',
  page_gone: 'Automatically: the product page is gone',
  page_refused: 'Automatically: the retailer refused the page',
  retailer_not_allowed: 'Automatically: retailer not allowed',
  category_not_allowed: 'Automatically: category not allowed',
};

const isDealTakeDownReason = (value: string): value is DealTakeDownReason =>
  (DEAL_TAKE_DOWN_REASONS as readonly string[]).includes(value);

/** Who took a deal down and why; a reason this panel has no label for yet is shown as stored rather than hidden. */
export function takeDownReasonText(deal: Pick<Deal, 'status' | 'taken_down_reason'>): string | null {
  if (deal.status !== 'taken_down' || deal.taken_down_reason === null) return null;
  const reason = deal.taken_down_reason;
  return isDealTakeDownReason(reason) ? TAKE_DOWN_REASON_LABELS[reason] : `Reason: ${reason}`;
}

/** Only a deal still live can be taken down; the agent leaves an ended or taken-down one as it is. */
export const canTakeDown = (deal: Pick<Deal, 'status'>): boolean => deal.status === 'live';

/** A price in AUD cents as the site prints it, such as 'A$199' or 'A$12.50'. */
export function dealPrice(cents: number): string {
  return formatOfferPrice(cents / 100, 'AUD') ?? `${cents / 100}`;
}

type DayEdition = Pick<EditionInfo, 'time_zone' | 'locale'>;

/** The day an instant falls on in the edition's zone, such as '27 Nov 2026'. */
function dealDay(iso: string, edition: DayEdition): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return fmtCalendarDay(editionToday(edition, date), edition);
}

const UTC_EDITION: DayEdition = { time_zone: 'UTC', locale: 'en-AU' };

/**
 * The deal's was-price as the site may show it, with the days the agent's own
 * price checks saw it, or that none is shown.
 */
export function wasPriceProof(
  deal: Pick<Deal, 'was_price_cents' | 'was_price_from' | 'was_price_to'>,
  edition: DayEdition | null,
): string {
  if (deal.was_price_cents === null) return 'No was-price shown';
  const price = `Was ${dealPrice(deal.was_price_cents)}`;
  const zone = edition ?? UTC_EDITION;
  const from = deal.was_price_from ? dealDay(deal.was_price_from, zone) : null;
  const to = deal.was_price_to ? dealDay(deal.was_price_to, zone) : null;
  if (from && to) return `${price}, ${from} to ${to}`;
  if (from) return `${price}, from ${from}`;
  if (to) return `${price}, until ${to}`;
  return price;
}

/** When the deal's price was last read off the retailer's page, zone named. */
export const lastCheckedText = (deal: Pick<Deal, 'price_checked_at'>, edition: DayEdition | null): string =>
  fmtEventTime(deal.price_checked_at, edition);

/** What the tab says once a deal is taken down: done, or done but not yet off the site. */
export function takeDownNotice(reply: Pick<DealTakeDownReply, 'deal' | 'rebuild'>): { tone: NoticeTone; text: string } {
  const title = reply.deal.title;
  if (reply.rebuild.dispatched) return { tone: 'ok', text: `Taken down ${title} - site rebuild requested.` };
  return {
    tone: 'warn',
    text: `Taken down ${title}, but the site has not rebuilt, so it still shows the deal: ${reply.rebuild.dispatch_error ?? 'unknown'}.`,
  };
}

/** Why the daily target as typed cannot be saved, or undefined when it can. */
export function dailyTargetError(value: string): string | undefined {
  const target = Number(value);
  if (value.trim() === '' || !Number.isInteger(target) || target < MIN_DEALS_DAILY_TARGET || target > MAX_DEALS_DAILY_TARGET) {
    return `Enter a whole number from ${MIN_DEALS_DAILY_TARGET} to ${MAX_DEALS_DAILY_TARGET}`;
  }
  return undefined;
}

/** The settings form as the operator edits it: the daily target as typed. */
export interface DealsSettingsForm {
  enabled: boolean;
  daily_target: string;
}

export const dealsSettingsForm = (settings: DealsSettings): DealsSettingsForm => ({
  enabled: settings.enabled,
  daily_target: String(settings.daily_target),
});

/** The PUT body of a form dailyTargetError has passed. */
export const dealsSettingsBody = (form: DealsSettingsForm): DealsSettings => ({
  enabled: form.enabled,
  daily_target: Number(form.daily_target),
});

/** Whether the form holds an edit the agent has not saved. */
export const isDealsSettingsDirty = (form: DealsSettingsForm, saved: DealsSettings): boolean =>
  form.enabled !== saved.enabled || form.daily_target.trim() !== String(saved.daily_target);
