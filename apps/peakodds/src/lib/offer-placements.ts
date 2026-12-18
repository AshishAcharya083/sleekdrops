// The offer spaces a betting link can be placed in. Kept apart from
// offers.ts, which reads the build's cache from disk, so the browser scripts
// can check a placement too; offers.ts re-exports all three.
//
// Mirrors apps/agent/src/db/bettingLinks.ts (OFFER_PLACEMENTS): the admin's
// ad-slot summary counts the same spaces in the same order.
// offer-placements.test.ts and the agent's bettingLinks.test.ts pin the same
// literals.

/** The offer spaces: Home offers board, Match preview rail, End of guides. */
export const OFFER_PLACEMENTS = ['home', 'preview_rail', 'guide_end'] as const;

export type OfferPlacement = (typeof OFFER_PLACEMENTS)[number];

export function isOfferPlacement(value: unknown): value is OfferPlacement {
  return typeof value === 'string' && (OFFER_PLACEMENTS as readonly string[]).includes(value);
}
