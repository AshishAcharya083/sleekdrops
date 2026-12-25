/**
 * The Ad slots table on the Betting links tab: how each offer space of each
 * edition reads, from the agent's ad-slot summary (GET /api/betting-links/ad-slots)
 * and the site's Advertising setting for what an open space shows.
 *
 * Pure and dependency-free on purpose: it is unit-tested in isolation (see
 * ad-slots.test.ts).
 */
import type { AdSlot, Advertising } from './api';
import type { ToneBadgeValue } from './components';

/** '1 of 2': the places taken of the places the space has. */
export const adSlotSpaces = (slot: Pick<AdSlot, 'filled' | 'capacity'>): string => `${slot.filled} of ${slot.capacity}`;

/** How many live links have no place in the space, or null when every one has a place. */
export const adSlotWaiting = (slot: Pick<AdSlot, 'waiting'>): string | null =>
  slot.waiting > 0 ? `${slot.waiting} waiting for a place` : null;

/** What the space's open places show readers: nothing when it is full, else what the Advertising setting picks. */
export function openSpacesBadge(
  slot: Pick<AdSlot, 'filled' | 'capacity'>,
  openSpaces: Advertising['open_spaces'],
): ToneBadgeValue {
  if (slot.filled >= slot.capacity) return { tone: 'green', label: 'Full' };
  return openSpaces === 'house' ? { tone: 'amber', label: 'Your brand here' } : { tone: 'neutral', label: 'Hidden' };
}

/** A stable key for a row: one space of one edition. */
export const adSlotKey = (slot: Pick<AdSlot, 'edition_id' | 'placement'>): string => `${slot.edition_id}:${slot.placement}`;
