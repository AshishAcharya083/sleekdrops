// The one expiry rule: a preview expires when its event starts. Pages built
// before kick-off are brought up to date in the browser by scripts/expiry.ts.

/** True when eventStartsAt is set and now >= eventStartsAt. */
export function isEventExpired(eventStartsAt: Date | null, now: Date): boolean {
  return eventStartsAt !== null && now.getTime() >= eventStartsAt.getTime();
}
