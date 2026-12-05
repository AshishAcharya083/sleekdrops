// Marks expiry scopes that have passed since the page was built. A scope is
// any element with data-event-starts-at="<ISO 8601 UTC>"; once expired it
// carries data-expired and its [data-expiry-notice] elements are shown.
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
  }
}
