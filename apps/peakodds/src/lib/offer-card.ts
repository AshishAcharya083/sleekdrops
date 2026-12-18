// The words and layout decisions an offer card and its board make besides the
// offer's own ([peakodds.offer-cards]): the fine print, the partner link's and
// the Copy control's accessible names, and which slot spans a two-column row.
import type { Edition } from '../data/editions.ts';
import { OFFER_AGE_NOTICES } from '../data/footers.ts';
import { formatPubDate } from './format.ts';

/** The three ways a board of offers is laid out: the edition home, a preview's rail, the end of a guide. */
export const OFFER_LAYOUTS = ['home', 'rail', 'guide_end'] as const;

export type OfferLayout = (typeof OFFER_LAYOUTS)[number];

export function isOfferLayout(value: string): value is OfferLayout {
  return (OFFER_LAYOUTS as readonly string[]).includes(value);
}

/** The part of an offer its fine print is made from. */
export interface OfferTerms {
  /** The T&Cs line, shown exactly as stored. */
  readonly terms: string;
  /** The offer's last day as 'YYYY-MM-DD', or null when it runs until removed. */
  readonly endsOn: string | null;
}

/** The fine print split where the card keeps 'Ends <day>' on one line. */
export interface FineprintParts {
  /** '18+ · <terms>'. */
  readonly lead: string;
  /** 'Ends 31 Jan 2027', or null for an offer with no last day. */
  readonly ends: string | null;
}

/** What joins the parts of the fine print. */
export const FINEPRINT_SEPARATOR = ' · ';

/** The age limit an offer carries in the edition: '18+'. */
export function offerAgeNotice(edition: Edition): string {
  return OFFER_AGE_NOTICES[edition.id].map((part) => part.text).join('');
}

export function fineprintParts(offer: OfferTerms, edition: Edition): FineprintParts {
  return {
    lead: `${offerAgeNotice(edition)}${FINEPRINT_SEPARATOR}${offer.terms}`,
    ends: offer.endsOn === null ? null : `Ends ${formatPubDate(offer.endsOn, edition)}`,
  };
}

/** '18+ · <terms>', then ' · Ends <day>' when the offer has a last day. */
export function fineprint(offer: OfferTerms, edition: Edition): string {
  const { lead, ends } = fineprintParts(offer, edition);
  return ends === null ? lead : `${lead}${FINEPRINT_SEPARATOR}${ends}`;
}

/** The partner link's accessible name: 'Go to Sportsbet, paid link, opens in a new tab'. */
export function partnerLinkLabel(partner: string): string {
  return `Go to ${partner}, paid link, opens in a new tab`;
}

/** The promo code's Copy control's accessible name: 'Copy promo code PGANG26'. */
export function promoCopyLabel(promoCode: string): string {
  return `Copy promo code ${promoCode}`;
}

/**
 * 'full' for the slot that sits alone in the last row of a two-column board:
 * the last of an odd number of slots on the home board or at the end of a
 * guide. The board applies it only at the widths where it shows two columns.
 * The rail shows one card, so nothing there spans.
 */
export function spanFor(layout: OfferLayout, count: number, index: number): 'full' | undefined {
  const aloneInLastRow = count % 2 === 1 && index === count - 1;
  return layout !== 'rail' && aloneInLastRow ? 'full' : undefined;
}
