// Reports how readers reach the advertising contact. Each control carries
// data-advertise-click (email, copy or footer), data-advertise-source and
// data-advertise-edition: 'Email us' reports advertise_email_click, 'Copy
// address' advertise_copy and the footer pill advertise_link_click, through
// trackEvent, so nothing is sent without analytics consent. No event carries
// the address. Safe to run again.
import { isEditionId } from '../data/editions.ts';
import { EVENTS, isAdvertiseSource, trackEvent, type EventQueue } from '../lib/analytics-events.ts';
import { onLinkFollowed } from '../lib/link-follow.ts';

export interface AdvertiseClicksDeps {
  readonly trackEvent?: EventQueue['track'];
}

const CLICK_EVENTS = {
  email: EVENTS.advertiseEmailClick,
  copy: EVENTS.advertiseCopy,
  footer: EVENTS.advertiseLinkClick,
} as const;

type AdvertiseClick = keyof typeof CLICK_EVENTS;

const isAdvertiseClick = (value: unknown): value is AdvertiseClick => typeof value === 'string' && Object.hasOwn(CLICK_EVENTS, value);

/** The controls that are links; Copy address is a button, so only its click counts. */
const LINK_CLICKS: ReadonlySet<AdvertiseClick> = new Set(['email', 'footer']);

export function wireAdvertiseClicks(root: ParentNode, deps: AdvertiseClicksDeps = {}): void {
  const send = deps.trackEvent ?? trackEvent;
  for (const control of root.querySelectorAll<HTMLElement>('[data-advertise-click]')) wireControl(control, send);
}

function wireControl(control: HTMLElement, send: EventQueue['track']): void {
  const { advertiseClick: click, advertiseSource: source, advertiseEdition: edition } = control.dataset;
  const alreadyWired = control.dataset.advertiseClickWired !== undefined;
  if (!isAdvertiseClick(click) || !isAdvertiseSource(source) || !edition || !isEditionId(edition) || alreadyWired) return;

  const report = () => send(CLICK_EVENTS[click], { edition, source });
  if (LINK_CLICKS.has(click)) onLinkFollowed(control, report);
  else control.addEventListener('click', report);
  control.dataset.advertiseClickWired = '';
}
