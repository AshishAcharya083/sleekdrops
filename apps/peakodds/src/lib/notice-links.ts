// How a gambling-help link in data/footers.ts is drawn.
import type { NoticeInline } from '../data/footers.ts';

type NoticeLink = Extract<NoticeInline, { kind: 'link' | 'contact' }>;

/** Digits, capitals, spaces, hyphens and brackets, starting with a digit: '0808 8020 133' or '1-800-GAMBLER'. */
const PHONE_NUMBER_TEXT = /^\+?\d[\d A-Z()-]*$/;

/**
 * A helpline number, which stays on one line in mono. That is a tap-to-call
 * contact, or a link whose words are a number, such as '1-800-GAMBLER' linked
 * to its website.
 */
export function isHelplineNumber(part: NoticeLink): boolean {
  return part.href.startsWith('tel:') || PHONE_NUMBER_TEXT.test(part.text);
}
