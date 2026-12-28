// The PeakOdds analytics events ([peakodds.analytics-events]): every event
// the site sends is named in EVENTS, documented in docs/analytics-events.md,
// and sent through trackEvent - which sends nothing until the reader has
// accepted analytics ([peakodds.consent]).
import type { EditionId } from '../data/editions.ts';
import type { BetType } from './bet-calc.ts';
import type { ExoticType } from './flexi-calc.ts';
import type { OfferPlacement } from './offers.ts';
import type { PeakOddsPostType } from './post-types.ts';

/**
 * The app_source every Hera Analytics event from this site carries
 * ([repo.analytics-app-source]): set once on the client as a global property,
 * so automatic events carry it too, and never written at a call site.
 */
export const APP_SOURCE = 'puntergang';

/**
 * The page a page view, log line or feedback report names: the pathname alone,
 * with no origin, query string or fragment, and with trailing slashes trimmed
 * so /au/ and /au count as one page. Undefined for a value that is not a URL.
 *
 * Mirrors apps/sleekdrops/src/lib/visit.ts (normalizePath) for absolute URLs; analytics-events.test.ts
 * and apps/sleekdrops/src/lib/visit.test.ts pin both copies to the same examples.
 */
export function pagePath(href: string): string | undefined {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  const trimmed = url.pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

// Mirrors apps/sleekdrops/src/lib/pii.ts (stripUrlQueries / redactEmails); analytics-events.test.ts
// and apps/sleekdrops/src/lib/pii.test.ts pin both copies to the same examples.
const URL_WITH_TAIL_RE = /(https?:\/\/[^\s?#'")]+)[^\s'")]*/gi;
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

/** Strips the query string and fragment from every URL in free text, keeping its scheme, host and path. */
export function stripUrlQueries(value: string): string {
  return value.replace(URL_WITH_TAIL_RE, '$1');
}

/** Replaces every email-shaped substring with a redaction marker. */
export function redactEmails(value: string): string {
  return value.replace(EMAIL_RE, '[redacted]');
}

const redactText = (value: string): string => redactEmails(stripUrlQueries(value));

/**
 * The error an uncaught error or rejection is reported as: its name, with its
 * message and stack stripped of URL query strings and fragments and of emails.
 * A thrown value that is neither an Error nor a string is named by its type
 * alone, since its contents could be anything.
 */
export function scrubbedError(thrown: unknown): Error {
  const source = thrown instanceof Error ? thrown : undefined;
  const message = source?.message ?? (typeof thrown === 'string' ? thrown : `Non-Error value thrown (${typeof thrown})`);
  const scrubbed = new Error(redactText(message));
  if (source?.name) scrubbed.name = source.name;
  scrubbed.stack = source?.stack ? redactText(source.stack) : undefined;
  return scrubbed;
}

/** What the one page view a client start sends carries. A type, not an interface, so it is a property map the SDK accepts. */
export type PageView = {
  readonly url: string | undefined;
  readonly title: string;
};

export const EVENTS = {
  editionChosen: 'edition_chosen',
  analyticsEnabled: 'analytics_enabled',
  promoCopy: 'promo_copy',
  offerClick: 'offer_click',
  advertiseEmailClick: 'advertise_email_click',
  advertiseCopy: 'advertise_copy',
  advertiseLinkClick: 'advertise_link_click',
  calculatorUsed: 'calculator_used',
  dutchingUsed: 'dutching_used',
  postLinkCopied: 'post_link_copied',
} as const;

export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

/** How a copied link reached the reader: the clipboard took it, or it was selected for them to copy by hand. */
export type CopyMethod = 'clipboard' | 'manual';

/** Where a reader turned analytics on. */
export type AnalyticsEnabledSource = 'banner' | 'preferences';

/** Where a reader reached for the advertising contact: the Advertise page's contact card or the footer pill. */
export const ADVERTISE_SOURCES = ['contact_card', 'footer'] as const;

export type AdvertiseSource = (typeof ADVERTISE_SOURCES)[number];

export function isAdvertiseSource(value: unknown): value is AdvertiseSource {
  return typeof value === 'string' && (ADVERTISE_SOURCES as readonly string[]).includes(value);
}

/** What every advertise event carries; never the contact address. */
type AdvertiseEventProperties = { readonly edition: EditionId; readonly source: AdvertiseSource };

/** The properties each event carries. */
export interface EventProperties {
  [EVENTS.editionChosen]: { readonly edition: EditionId };
  [EVENTS.analyticsEnabled]: { readonly source: AnalyticsEnabledSource };
  /** `placement` is the offer space the code was copied in, such as `home`. */
  [EVENTS.promoCopy]: { readonly slug: string; readonly placement: OfferPlacement };
  /** `placement` is the offer space the link was followed from, such as `home`. */
  [EVENTS.offerClick]: { readonly slug: string; readonly placement: OfferPlacement; readonly edition: EditionId };
  [EVENTS.advertiseEmailClick]: AdvertiseEventProperties;
  [EVENTS.advertiseCopy]: AdvertiseEventProperties;
  [EVENTS.advertiseLinkClick]: AdvertiseEventProperties;
  /**
   * The shape of a bet a calculator worked out, never what was typed: no
   * stake, odds, dividend or result. `calculator` is the page's slug.
   */
  [EVENTS.calculatorUsed]: {
    readonly calculator: string;
    readonly bet_type: BetType | ExoticType;
    readonly selections: number;
    readonly each_way: boolean;
  };
  /** How many selections a dutching calculator split a stake across, never the stake, odds or result. */
  [EVENTS.dutchingUsed]: {
    readonly calculator: string;
    readonly selections: number;
  };
  /** A post's share link copied from its masthead; never the URL itself. */
  [EVENTS.postLinkCopied]: {
    readonly slug: string;
    readonly post_type: PeakOddsPostType;
    readonly edition: EditionId;
    readonly method: CopyMethod;
  };
}

/**
 * Events a Pages Function sends through function-telemetry.ts. They are kept
 * out of EVENTS, so trackEvent - and so the browser - cannot send them, and
 * docs/analytics-events.md lists them under `## Server-side events`.
 */
export const SERVER_EVENTS = {
  goLinkFollowed: 'go_link_followed',
} as const;

export type ServerEventName = (typeof SERVER_EVENTS)[keyof typeof SERVER_EVENTS];

/** The properties each server-side event carries, besides the app_source the sink stamps. */
export interface ServerEventProperties {
  [SERVER_EVENTS.goLinkFollowed]: { readonly slug: string };
}

/** The part of the analytics client that events are sent through. */
export interface EventClient {
  track(name: string, properties: Record<string, unknown>): void;
}

export interface EventQueue {
  /** Sends `name` once a client is running, holds it while one is loading, and drops it otherwise. */
  track<Name extends EventName>(name: Name, properties: EventProperties[Name]): void;
  /** The reader accepted analytics: hold events until the client is running. */
  hold(): void;
  /** The client is running: send what is held, and every later event, through it. */
  deliverTo(client: EventClient): void;
  /** Analytics stopped or never started: drop what is held, and every later event. */
  drop(): void;
}

interface HeldEvent {
  readonly name: EventName;
  readonly properties: Record<string, unknown>;
}

type QueueState =
  | { readonly kind: 'dropping' }
  | { readonly kind: 'holding'; readonly held: HeldEvent[] }
  | { readonly kind: 'sending'; readonly client: EventClient };

export function createEventQueue(): EventQueue {
  let state: QueueState = { kind: 'dropping' };
  return {
    track(name, properties) {
      if (state.kind === 'holding') state.held.push({ name, properties });
      if (state.kind === 'sending') state.client.track(name, properties);
    },
    hold() {
      if (state.kind === 'dropping') state = { kind: 'holding', held: [] };
    },
    deliverTo(client) {
      if (state.kind !== 'holding') return;
      const { held } = state;
      state = { kind: 'sending', client };
      for (const event of held) client.track(event.name, event.properties);
    },
    drop() {
      state = { kind: 'dropping' };
    },
  };
}

/** This page's events, opened and closed with the reader's consent by scripts/analytics.ts. */
export const pageEvents: EventQueue = createEventQueue();

/** Sends an analytics event from this page, if the reader has accepted analytics; otherwise it is dropped. */
export const trackEvent: EventQueue['track'] = pageEvents.track;
