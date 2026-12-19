// Keeps the offer boards true after the build ([peakodds.offer-cards]). Each
// board is a [data-offer-board="<layout>"] section, heading included, holding
// [data-offer-slot] slots: an offer card or the open ad space. markEndedOffers
// marks a card whose offer has ended [data-offer-ended]; settleOfferBoards then
// hides its slot (or a slot marked itself, as the expiry script marks the
// offers of a preview that has started), recomputes which visible slot spans a
// two-column row, and hides a board left with nothing to show. A
// [data-offer-host] holding boards, such as a preview's rail, hides once none
// of its children is left showing. wireOfferClicks reports offer_click when a
// reader follows a card's [data-offer-link]. Both are safe to run again.
import { isEditionId } from '../data/editions.ts';
import { EVENTS, trackEvent, type EventQueue } from '../lib/analytics-events.ts';
import { isOfferLayout, spanFor } from '../lib/offer-card.ts';
import { isOfferPlacement } from '../lib/offer-placements.ts';

export interface OfferBoardsDeps {
  readonly trackEvent?: EventQueue['track'];
}

/** The middle mouse button, which opens a link in a new tab through auxclick. */
const MIDDLE_BUTTON = 1;

export function settleOfferBoards(root: ParentNode): void {
  for (const board of root.querySelectorAll<HTMLElement>('[data-offer-board]')) settleBoard(board);
  for (const host of root.querySelectorAll<HTMLElement>('[data-offer-host]')) {
    host.hidden = [...host.children].every((child) => child.hasAttribute('hidden'));
  }
}

function settleBoard(board: HTMLElement): void {
  const layout = board.dataset.offerBoard ?? '';
  if (!isOfferLayout(layout)) throw new Error(`[data-offer-board] names '${layout}', not an offer layout`);

  const slots = [...board.querySelectorAll<HTMLElement>('[data-offer-slot]')];
  for (const slot of slots) slot.hidden = slot.hasAttribute('data-offer-ended') || slot.querySelector('[data-offer-ended]') !== null;
  const visible = slots.filter((slot) => !slot.hidden);
  visible.forEach((slot, index) => {
    if (spanFor(layout, visible.length, index) === 'full') slot.dataset.span = 'full';
    else delete slot.dataset.span;
  });
  board.hidden = visible.length === 0;
}

export function wireOfferClicks(root: ParentNode, deps: OfferBoardsDeps = {}): void {
  const send = deps.trackEvent ?? trackEvent;
  for (const link of root.querySelectorAll<HTMLElement>('[data-offer-link]')) wireOfferLink(link, send);
}

function wireOfferLink(link: HTMLElement, send: EventQueue['track']): void {
  const { offerSlug: slug, offerPlacement: placement, offerEdition: edition } = link.dataset;
  const alreadyWired = link.dataset.offerLinkWired !== undefined;
  if (!slug || !isOfferPlacement(placement) || !edition || !isEditionId(edition) || alreadyWired) return;

  const report = () => send(EVENTS.offerClick, { slug, placement, edition });
  link.addEventListener('click', report);
  link.addEventListener('auxclick', (event) => {
    if (event.button === MIDDLE_BUTTON) report();
  });
  link.dataset.offerLinkWired = '';
}
