// The PeakOdds analytics events ([peakodds.analytics-events]): every event
// the site sends is named in EVENTS, documented in docs/analytics-events.md,
// and sent through trackEvent - which sends nothing until the reader has
// accepted analytics ([peakodds.consent]).
import type { EditionId } from '../data/editions.ts';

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

/** What the one page view a client start sends carries. A type, not an interface, so it is a property map the SDK accepts. */
export type PageView = {
  readonly url: string | undefined;
  readonly title: string;
};

export const EVENTS = {
  editionChosen: 'edition_chosen',
  analyticsEnabled: 'analytics_enabled',
} as const;

export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

/** Where a reader turned analytics on. */
export type AnalyticsEnabledSource = 'banner' | 'preferences';

/** The properties each event carries. */
export interface EventProperties {
  [EVENTS.editionChosen]: { readonly edition: EditionId };
  [EVENTS.analyticsEnabled]: { readonly source: AnalyticsEnabledSource };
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
