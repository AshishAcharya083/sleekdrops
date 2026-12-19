import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOOTER_NOTICES, NOTICE_STRIPS, type NoticeBlock, type NoticeInline } from '../data/footers.ts';
import { isHelplineNumber } from './notice-links.ts';

function inlines(block: NoticeBlock): readonly NoticeInline[] {
  return block.kind === 'list' ? [...block.lead, ...block.items.flat()] : block.content;
}

function helplineNumbers(parts: readonly NoticeInline[]): string[] {
  return parts.flatMap((part) => (part.kind !== 'text' && part.kind !== 'strong' && isHelplineNumber(part) ? [part.text] : []));
}

test('every helpline number in the Global footer notice is drawn as a number, the linked 1-800-GAMBLER included', () => {
  assert.deepEqual(helplineNumbers(FOOTER_NOTICES.global.flatMap(inlines)), [
    '0808 8020 133',
    '1-800-MY-RESET (1-800-697-3738)',
    '1-800-GAMBLER',
    '0800 654 655',
  ]);
});

test('the AU notices draw only the phone number as a number, not the website or the BetStop link', () => {
  assert.deepEqual(helplineNumbers(FOOTER_NOTICES.au.flatMap(inlines)), ['1800 858 858']);
  assert.deepEqual(helplineNumbers(NOTICE_STRIPS.au), ['1800 858 858']);
});

test('a link whose words are a service name stays a word link', () => {
  assert.equal(isHelplineNumber({ kind: 'link', text: 'GamCare', href: 'https://www.gamcare.org.uk' }), false);
  assert.equal(isHelplineNumber({ kind: 'link', text: '18+ help', href: 'https://example.org' }), false);
});
