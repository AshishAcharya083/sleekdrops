// Marks expiry scopes that have passed since the page was built. A scope is
// any element with data-event-starts-at="<ISO 8601 UTC>"; once expired it
// carries data-expired and its [data-expiry-notice] elements are shown. Any
// offer slot ([data-offer-slot]) inside it ends with it: a started preview's
// rail shows no offer. settleOfferBoards then hides the emptied board and rail.
//
// Also hides partner offers that have ended since the page was built. An offer
// is any element with data-offer-ends-at="<ISO 8601 UTC>" (src/lib/offers.ts
// gives the instant); once it has passed the offer carries data-offer-ended
// and is hidden.
import { isEventExpired } from '../lib/expiry.ts';

/** Applies the expiry rule to every expiry scope under root. */
export function markExpired(root: ParentNode, now: Date): void {
  for (const scope of root.querySelectorAll<HTMLElement>('[data-event-starts-at]')) {
    const startsAt = new Date(scope.dataset.eventStartsAt ?? '');
    if (!isEventExpired(startsAt, now)) continue;
    scope.setAttribute('data-expired', '');
    for (const notice of scope.querySelectorAll<HTMLElement>('[data-expiry-notice]')) {
      notice.hidden = false;
    }
    for (const offerSlot of scope.querySelectorAll<HTMLElement>('[data-offer-slot]')) {
      offerSlot.setAttribute('data-offer-ended', '');
      offerSlot.hidden = true;
    }
  }
}

/** Hides every offer under root whose end has passed by now. An unreadable end leaves the offer as built. */
export function markEndedOffers(root: ParentNode, now: Date): void {
  for (const offer of root.querySelectorAll<HTMLElement>('[data-offer-ends-at]')) {
    const endsAt = Date.parse(offer.dataset.offerEndsAt ?? '');
    if (Number.isNaN(endsAt) || now.getTime() < endsAt) continue;
    offer.setAttribute('data-offer-ended', '');
    offer.hidden = true;
  }
}
