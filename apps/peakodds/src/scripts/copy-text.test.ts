import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENTS } from '../lib/analytics-events.ts';
import { FakeDocument, FakeElement, asParentNode, fakeClipboard, fakeTimers } from '../lib/browser-fakes.ts';
import { COPIED_RESET_MS } from '../lib/copy-state.ts';
import { wireCopyButtons, type CopyTextDeps } from './copy-text.ts';

interface Coupon {
  readonly page: FakeElement;
  readonly document: FakeDocument;
  readonly button: FakeElement;
  readonly code: FakeElement;
  readonly status: FakeElement;
}

const PROMO_BUTTON = { 'data-copy-kind': 'promo', 'data-offer-slug': 'sportsbet-au', 'data-offer-placement': 'home' };

/** A coupon as the offer card renders it: the code, then the CopyButton's hidden button and empty live status. */
function coupon(buttonAttributes: Record<string, string> = PROMO_BUTTON): Coupon {
  const document = new FakeDocument();
  const code = new FakeElement(document, { 'data-copy-source': '' });
  const button = new FakeElement(document, { 'data-copy-text': 'PGANG26', hidden: '', ...buttonAttributes });
  const status = new FakeElement(document, { 'data-copy-status': '' });
  const page = new FakeElement(document, {}, [new FakeElement(document, { 'data-copy-scope': '' }, [code, button, status])]);
  return { page, document, button, code, status };
}

function deps(clipboard: CopyTextDeps['clipboard']) {
  const timers = fakeTimers();
  const tracked: [string, Record<string, unknown>][] = [];
  const trackEvent: CopyTextDeps['trackEvent'] = (name, properties) => void tracked.push([name, { ...properties }]);
  return { timers, tracked, deps: { clipboard, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, trackEvent } };
}

/** Lets the click's clipboard write and what follows it finish: every queued promise callback runs first. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

test('wiring reveals the Copy button that a page without scripts keeps hidden', () => {
  const { page, button, status } = coupon();
  assert.equal(button.hidden, true);
  wireCopyButtons(asParentNode(page), deps(fakeClipboard()).deps);
  assert.equal(button.hidden, false);
  assert.equal(button.dataset.copyState, 'idle');
  assert.equal(status.textContent, '');
});

test('a click copies the code, says Copied in the live status, then reads Copy again after two seconds', async () => {
  const { page, button, status, document } = coupon();
  const clipboard = fakeClipboard();
  const run = deps(clipboard);
  wireCopyButtons(asParentNode(page), run.deps);

  button.click();
  await settled();
  assert.deepEqual(clipboard.written, ['PGANG26']);
  assert.equal(button.dataset.copyState, 'copied');
  assert.equal(status.textContent, 'Copied');
  assert.equal(document.selected, null);

  run.timers.advance(COPIED_RESET_MS);
  assert.equal(button.dataset.copyState, 'idle');
  assert.equal(status.dataset.copyState, 'idle');
  assert.equal(status.textContent, '');
});

test('a click copies the text the button holds at the time of the click, as a calculator updates its link', async () => {
  const { page, button } = coupon({ 'data-copy-kind': 'text' });
  const clipboard = fakeClipboard();
  wireCopyButtons(asParentNode(page), deps(clipboard).deps);

  button.dataset.copyText = 'https://puntergang.com/au/bet-calculator?t=multi';
  button.click();
  await settled();
  assert.deepEqual(clipboard.written, ['https://puntergang.com/au/bet-calculator?t=multi']);
});

test('a refused clipboard selects the code and says to copy it by hand', async () => {
  const { page, button, status, code, document } = coupon();
  const run = deps(fakeClipboard({ refuses: true }));
  wireCopyButtons(asParentNode(page), run.deps);

  button.click();
  await settled();
  assert.equal(document.selected, code);
  assert.equal(button.dataset.copyState, 'fallback');
  assert.equal(status.textContent, 'Selected - copy it by hand');

  run.timers.advance(COPIED_RESET_MS);
  assert.equal(status.textContent, '');
});

test('a browser with no clipboard falls back to selecting the code', async () => {
  const { page, button, code, document } = coupon();
  wireCopyButtons(asParentNode(page), deps(null).deps);
  button.click();
  await settled();
  assert.equal(document.selected, code);
  assert.equal(button.dataset.copyState, 'fallback');
});

test('copying a promo code reports promo_copy with its offer, whether the clipboard took it or not', async () => {
  for (const clipboard of [fakeClipboard(), fakeClipboard({ refuses: true })]) {
    const { page, button } = coupon();
    const run = deps(clipboard);
    wireCopyButtons(asParentNode(page), run.deps);
    button.click();
    await settled();
    assert.deepEqual(run.tracked, [[EVENTS.promoCopy, { slug: 'sportsbet-au', placement: 'home' }]]);
  }
});

test('copying text that is not a promo code reports nothing', async () => {
  const { page, button } = coupon({ 'data-copy-kind': 'text' });
  const clipboard = fakeClipboard();
  const run = deps(clipboard);
  wireCopyButtons(asParentNode(page), run.deps);
  button.click();
  await settled();
  assert.deepEqual(clipboard.written, ['PGANG26']);
  assert.deepEqual(run.tracked, []);
});

const LINK_BUTTON = {
  'data-copy-kind': 'link',
  'data-post-slug': 'boxing-day-test-preview',
  'data-post-type': 'preview',
  'data-post-edition': 'global',
};

test("copying a post's share link reports post_link_copied with how it was copied, never the URL", async () => {
  const cases = [
    { clipboard: fakeClipboard(), method: 'clipboard' },
    { clipboard: fakeClipboard({ refuses: true }), method: 'manual' },
    { clipboard: null, method: 'manual' },
  ] as const;
  for (const { clipboard, method } of cases) {
    const { page, button } = coupon(LINK_BUTTON);
    button.dataset.copyText = 'https://puntergang.com/global/boxing-day-test-preview';
    const run = deps(clipboard);
    wireCopyButtons(asParentNode(page), run.deps);
    button.click();
    await settled();
    assert.deepEqual(
      run.tracked,
      [[EVENTS.postLinkCopied, { slug: 'boxing-day-test-preview', post_type: 'preview', edition: 'global', method }]],
      method,
    );
  }
});

test('a share link missing its post hooks, or naming an unknown post type or edition, reports nothing', async () => {
  for (const broken of [{ 'data-post-slug': '' }, { 'data-post-type': 'review' }, { 'data-post-edition': 'uk' }]) {
    const { page, button } = coupon({ ...LINK_BUTTON, ...broken });
    const run = deps(fakeClipboard());
    wireCopyButtons(asParentNode(page), run.deps);
    button.click();
    await settled();
    assert.deepEqual(run.tracked, [], JSON.stringify(broken));
  }
});

test('wiring the page twice copies once per click', async () => {
  const { page, button } = coupon();
  const clipboard = fakeClipboard();
  const run = deps(clipboard);
  wireCopyButtons(asParentNode(page), run.deps);
  wireCopyButtons(asParentNode(page), run.deps);
  button.click();
  await settled();
  assert.deepEqual(clipboard.written, ['PGANG26']);
  assert.equal(run.tracked.length, 1);
});

test('a button with nothing to copy, or no status to speak through, stays hidden', () => {
  const empty = coupon({ 'data-copy-text': '' });
  wireCopyButtons(asParentNode(empty.page), deps(fakeClipboard()).deps);
  assert.equal(empty.button.hidden, true);

  const document = new FakeDocument();
  const loose = new FakeElement(document, { 'data-copy-text': 'PGANG26', 'data-copy-kind': 'text', hidden: '' });
  wireCopyButtons(asParentNode(new FakeElement(document, {}, [loose])), deps(fakeClipboard()).deps);
  assert.equal(loose.hidden, true);
});
