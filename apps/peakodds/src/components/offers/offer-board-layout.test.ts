/**
 * The Offers board's layout. The site has no layout harness (the board was
 * measured in Chromium at 1280, 834 and 390px), so these guard the hook and
 * the phone-only rule that keep open space from stacking down the page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentStyles, cssRule, mediaBlock, readSource } from '../../lib/source-test.ts';

const source = readSource('../components/offers/OfferBoard.astro');
const styles = componentStyles(source);
const OPEN_AFTER_FIRST = ".slots:is([data-layout='home'], [data-layout='guide_end']) > .slot[data-offer-open] ~ .slot[data-offer-open]";

test("only a 'Your brand here' slot carries the open-space hook", () => {
  assert.match(source, /<li class="slot" data-offer-slot data-offer-open=\{slot\.kind === 'open' \? '' : undefined\}/);
});

test("on phones the home and guide-end boards show their first 'Your brand here' card and drop the rest for screen readers too", () => {
  const phone = mediaBlock(styles, 640, 'data-offer-open');
  assert.match(cssRule(phone, OPEN_AFTER_FIRST), /display:\s*none/);
});

test('tablets and desktops keep every open space', () => {
  const phone = mediaBlock(styles, 640, 'data-offer-open');
  assert.equal(styles.split('data-offer-open').length, phone.split('data-offer-open').length, 'the open-space hook is styled only inside the phone block');
});
