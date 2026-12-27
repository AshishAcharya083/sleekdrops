// Hides deals that have ended since the page was built. A deal is any element
// with data-deal-stale-after and data-deal-slug, and data-deal-expires-at unless
// it has no end date (ISO 8601 instants, from src/data/deals.ts). Once either time has passed it carries
// data-deal-ended, and then:
//   - a card ([data-deal-card]) is hidden;
//   - its buy controls ([data-deal-buy]) are hidden and its ended notices
//     ([data-deal-ended-notice]) shown;
//   - anything that only makes sense while that deal is on
//     ([data-deal-follows="<slug>"]) is hidden.
// A list of cards ([data-deal-list]) left with none showing hides its items
// ([data-deal-list-items]) and shows its empty state ([data-deal-list-empty]),
// or hides itself when it has none.
import { hasDealEnded } from '../lib/deal-expiry.ts';

export function markEndedDeals(root: ParentNode, now: Date): void {
  const endedSlugs = new Set<string>();
  for (const deal of root.querySelectorAll<HTMLElement>('[data-deal-stale-after]')) {
    const { dealExpiresAt, dealStaleAfter } = deal.dataset;
    const ends = {
      expiresAt: dealExpiresAt === undefined ? null : new Date(dealExpiresAt),
      staleAfter: new Date(dealStaleAfter ?? ''),
    };
    if (!hasDealEnded(ends, now)) continue;
    deal.setAttribute('data-deal-ended', '');
    if (deal.dataset.dealSlug) endedSlugs.add(deal.dataset.dealSlug);
    if (deal.hasAttribute('data-deal-card')) deal.hidden = true;
    for (const buy of deal.querySelectorAll<HTMLElement>('[data-deal-buy]')) buy.hidden = true;
    for (const notice of deal.querySelectorAll<HTMLElement>('[data-deal-ended-notice]')) notice.hidden = false;
  }
  for (const follower of root.querySelectorAll<HTMLElement>('[data-deal-follows]')) {
    if (endedSlugs.has(follower.dataset.dealFollows ?? '')) follower.hidden = true;
  }
  for (const list of root.querySelectorAll<HTMLElement>('[data-deal-list]')) settleDealList(list);
}

function settleDealList(list: HTMLElement): void {
  const cards = [...list.querySelectorAll<HTMLElement>('[data-deal-card]')];
  if (cards.length === 0 || cards.some((card) => !card.hidden)) return;
  const emptyStates = [...list.querySelectorAll<HTMLElement>('[data-deal-list-empty]')];
  if (emptyStates.length === 0) {
    list.hidden = true;
    return;
  }
  for (const items of list.querySelectorAll<HTMLElement>('[data-deal-list-items]')) items.hidden = true;
  for (const empty of emptyStates) empty.hidden = false;
}
