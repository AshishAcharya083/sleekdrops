import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AU_FOOTER,
  COUNTRY_NOTICES,
  FOOTER_NOTICES,
  GLOBAL_FOOTER,
  NOTICE_STRIPS,
  OFFER_AGE_NOTICES,
  RESPONSIBLE_GAMBLING_HELP,
  type NoticeBlock,
  type NoticeInline,
} from './footers.ts';
import { BETTING_COUNTRIES } from './betting-apps.ts';
import { isHelplineNumber } from '../lib/notice-links.ts';

// The same literals as apps/agent/src/platform/peakodds/footers.test.ts, so
// the site's footer and the agent's appended footer cannot drift apart.
const AU_FOOTER_LITERAL = [
  "**18+ only. Chances are you're about to lose.** For free and confidential support call 1800 858 858 or visit gamblinghelponline.org.au.",
  'To block yourself from every licensed Australian online and phone gambling provider, register with [BetStop - the National Self-Exclusion Register](https://www.betstop.gov.au).',
  'Any odds quoted are indicative, in decimal format, as at the time shown, and subject to change. Nothing here is a guarantee of any result.',
].join('\n\n');

const GLOBAL_FOOTER_LITERAL = [
  '**18+ (21+ where local law requires).** Betting is illegal or restricted in some places, check your local law before you bet.',
  [
    'If gambling is causing you or someone close to you harm, free and confidential help is available:',
    '- UK: [GamCare](https://www.gamcare.org.uk), 0808 8020 133',
    '- US: [National Problem Gambling Helpline](https://www.ncpgambling.org/help-treatment/), 1-800-MY-RESET (1-800-697-3738), or [1-800-GAMBLER](https://800gambler.org)',
    '- New Zealand: [Gambling Helpline](https://gamblinghelpline.co.nz), 0800 654 655',
    '- Anywhere else: contact your local gambling support service.',
  ].join('\n'),
  'Any odds quoted are indicative, in decimal format, as at the time shown, and subject to change. Nothing here is a guarantee of any result.',
].join('\n\n');

test('the site footer says word for word what the agent appends to every post', () => {
  assert.equal(AU_FOOTER, AU_FOOTER_LITERAL);
  assert.equal(GLOBAL_FOOTER, GLOBAL_FOOTER_LITERAL);
});

const KEYPAD: Record<string, string> = Object.fromEntries(
  ['ABC', 'DEF', 'GHI', 'JKL', 'MNO', 'PQRS', 'TUV', 'WXYZ'].flatMap((letters, index) =>
    [...letters].map((letter) => [letter, String(index + 2)]),
  ),
);

/** The digits a shown number dials: '1-800-MY-RESET (1-800-697-3738)' dials 18006973738. */
function dialledDigits(shown: string): string {
  return [...shown.split(' (')[0].toUpperCase()].map((character) => KEYPAD[character] ?? character).join('').replace(/\D/g, '');
}

type PhoneLink = Extract<NoticeInline, { kind: 'contact' }>;

function isPhoneLink(part: NoticeInline): part is PhoneLink {
  return part.kind === 'contact' && part.href.startsWith('tel:');
}

function assertDialsShownNumber(part: PhoneLink): void {
  const national = dialledDigits(part.text).replace(/^0/, '');
  assert.ok(part.href.replace(/\D/g, '').endsWith(national), `${part.href} does not dial ${part.text}`);
}

function inlineParts(block: NoticeBlock): readonly NoticeInline[] {
  return block.kind === 'list' ? [...block.lead, ...block.items.flat()] : block.content;
}

test('every helpline number the site links dials the number it shows', () => {
  const helpPages = Object.values(RESPONSIBLE_GAMBLING_HELP).flatMap((help) => [
    ...help.now.flatMap((panel) => [panel.headline, ...panel.detail]),
    ...help.elsewhere.flatMap((place) => [place.service, place.contact]),
  ]);
  const parts = [
    ...Object.values(FOOTER_NOTICES).flat().flatMap(inlineParts),
    ...Object.values(NOTICE_STRIPS).flat(),
    ...helpPages,
  ];
  const phoneLinks = parts.filter(isPhoneLink);
  assert.equal(phoneLinks.length, 16);
  for (const part of phoneLinks) assertDialsShownNumber(part);
});

test('every betting country has its own age, help-line and self-exclusion notice, its age matching the app data', () => {
  assert.deepEqual(Object.keys(COUNTRY_NOTICES).sort(), BETTING_COUNTRIES.map((country) => country.slug).sort());
  for (const country of BETTING_COUNTRIES) {
    const notice = COUNTRY_NOTICES[country.slug];
    assert.deepEqual(notice.age.headline, { kind: 'strong', text: `${country.legalAge}+` }, `${country.slug} age`);
    for (const panel of [notice.help, notice.selfExclusion]) {
      assert.notEqual(panel.service.trim(), '', `${country.slug} has a panel with no service`);
      assert.ok(panel.detail.length > 0, `${country.slug} ${panel.service} says nothing`);
    }
  }
});

test('every country help line the site links dials the number it shows', () => {
  const phoneLinks = Object.values(COUNTRY_NOTICES)
    .flatMap((notice) => [notice.age, notice.help, notice.selfExclusion])
    .flatMap((panel) => [panel.headline, ...panel.detail])
    .filter(isPhoneLink);
  assert.equal(phoneLinks.length, 18);
  for (const part of phoneLinks) assertDialsShownNumber(part);
});

test('every offer in either edition opens its fine print with 18+, and nothing else', () => {
  assert.deepEqual(OFFER_AGE_NOTICES, { au: [{ kind: 'text', text: '18+' }], global: [{ kind: 'text', text: '18+' }] });
});

test('the AU help strip draws only the phone number as a number, not the website', () => {
  const numbers = NOTICE_STRIPS.au.filter((part) => part.kind !== 'text' && part.kind !== 'strong' && isHelplineNumber(part));
  assert.deepEqual(numbers.map((part) => part.text), ['1800 858 858']);
});
