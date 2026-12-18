// The ad-slot summary: how full each offer space of each edition of a betting
// site is today, and which partners it is showing. PunterGang's build fills
// the same spaces in the same order (apps/peakodds/src/lib/offers.ts), so the
// summary names the partners a reader sees.
import { editionToday } from '../agents/context.js';
import type { Edition, Platform } from '../platform/types.js';
import {
  BETTING_LINK_ENDS_ON_SQL,
  bettingLinkRowSql,
  OFFER_PLACEMENT_CAPACITY,
  OFFER_PLACEMENTS,
  type BettingLink,
  type OfferPlacement,
} from './bettingLinks.js';
import { q } from './pool.js';

/** What the summary reads of a betting link. */
export type AdSlotLink = Pick<BettingLink, 'slug' | 'partner_name' | 'edition_id' | 'placements' | 'ends_on'>;

/** One offer space of one edition. */
export interface AdSlot {
  placement: OfferPlacement;
  edition_id: string;
  capacity: number;
  /** Places taken: the live links, up to the capacity. */
  filled: number;
  /** Live links the space has no room for. */
  waiting: number;
  /** The partners showing, in the order the space shows them. */
  partners: string[];
}

/**
 * The summary for `editions` at `now`, one entry per edition and space in
 * edition order, then OFFER_PLACEMENTS order. A link is live in an edition
 * when it carries the placement, is for that edition or for every edition,
 * and its last day is not before the edition's today. A space shows its live
 * links by partner name, then slug.
 */
export function adSlots(
  links: readonly AdSlotLink[],
  editions: readonly Pick<Edition, 'id' | 'timeZone'>[],
  now: Date,
): AdSlot[] {
  return editions.flatMap((edition) => {
    const today = editionToday(edition, now);
    const inEdition = links.filter(
      (link) => (link.edition_id === null || link.edition_id === edition.id) && (link.ends_on === null || link.ends_on >= today),
    );
    return OFFER_PLACEMENTS.map((placement) => {
      const capacity = OFFER_PLACEMENT_CAPACITY[placement];
      const live = inEdition.filter((link) => link.placements.includes(placement)).sort(byPartnerThenSlug);
      return {
        placement,
        edition_id: edition.id,
        capacity,
        filled: Math.min(live.length, capacity),
        waiting: Math.max(0, live.length - capacity),
        partners: live.slice(0, capacity).map((link) => link.partner_name),
      };
    });
  });
}

// Mirrors apps/peakodds/src/lib/offers.ts (the order a space shows its offers).
function byPartnerThenSlug(a: AdSlotLink, b: AdSlotLink): number {
  return a.partner_name.localeCompare(b.partner_name, 'en') || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
}

/** The site's summary today, from its betting links that carry an offer space. */
export async function listAdSlots(platform: Pick<Platform, 'id' | 'editions'>, now: Date = new Date()): Promise<AdSlot[]> {
  const links = await q<AdSlotLink>(
    `SELECT slug, partner_name, edition_id, placements, ${BETTING_LINK_ENDS_ON_SQL} AS ends_on
       FROM affiliate_links
      WHERE platform_id = $1 AND ${bettingLinkRowSql()} AND cardinality(placements) > 0`,
    [platform.id],
  );
  return adSlots(links, platform.editions, now);
}
