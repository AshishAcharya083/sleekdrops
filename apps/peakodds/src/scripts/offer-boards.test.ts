import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENTS } from '../lib/analytics-events.ts';
import { FakeDocument, FakeElement, asParentNode } from '../lib/browser-fakes.ts';
import { markExpired } from './expiry.ts';
import { settleOfferBoards, wireOfferClicks, type OfferBoardsDeps } from './offer-boards.ts';

const document = new FakeDocument();

/** A slot holding an offer card, marked as markEndedOffers leaves an ended one. */
function offerSlot(options: { readonly ended?: boolean; readonly span?: boolean } = {}): FakeElement {
  const card = new FakeElement(document, {
    'data-offer-ends-at': '2027-01-31T12:59:59.999Z',
    ...(options.ended ? { 'data-offer-ended': '', hidden: '' } : {}),
  });
  return new FakeElement(document, { 'data-offer-slot': '', ...(options.span ? { 'data-span': 'full' } : {}) }, [card]);
}

const adSpaceSlot = () => new FakeElement(document, { 'data-offer-slot': '', 'data-offer-open': '' }, [new FakeElement(document, { 'aria-labelledby': 'ad-h' })]);

function board(layout: string, slots: FakeElement[]): FakeElement {
  const heading = new FakeElement(document, {});
  return new FakeElement(document, { 'data-offer-board': layout }, [heading, new FakeElement(document, {}, slots)]);
}

const page = (...boards: FakeElement[]) => new FakeElement(document, {}, boards);
const spans = (slots: FakeElement[]) => slots.map((slot) => slot.dataset.span);

test('an ended offer\'s slot is hidden and the lone card left in a two-column row spans it', () => {
  const slots = [offerSlot(), offerSlot({ ended: true }), offerSlot()];
  const home = board('home', [...slots, adSpaceSlot()]);
  const all = home.querySelectorAll('[data-offer-slot]');
  settleOfferBoards(asParentNode(page(home)));
  assert.deepEqual(all.map((slot) => slot.hidden), [false, true, false, false]);
  assert.deepEqual(spans(all), [undefined, undefined, undefined, 'full']);
  assert.equal(home.hidden, false);
});

test('a span written at build moves off a slot that no longer sits alone', () => {
  const slots = [offerSlot(), offerSlot({ ended: true }), offerSlot({ span: true })];
  const guide = board('guide_end', slots);
  settleOfferBoards(asParentNode(page(guide)));
  assert.deepEqual(spans(slots), [undefined, undefined, undefined]);
});

test('a board whose offers have all ended and has no ad space hides, heading included', () => {
  const rail = board('rail', [offerSlot({ ended: true })]);
  const guide = board('guide_end', [offerSlot({ ended: true }), offerSlot({ ended: true })]);
  settleOfferBoards(asParentNode(page(rail, guide)));
  assert.equal(rail.hidden, true);
  assert.equal(guide.hidden, true);
});

test('an open ad space keeps its board showing after every offer has ended', () => {
  const home = board('home', [offerSlot({ ended: true }), adSpaceSlot()]);
  settleOfferBoards(asParentNode(page(home)));
  assert.equal(home.hidden, false);
  assert.deepEqual(spans(home.querySelectorAll('[data-offer-slot]')), [undefined, 'full']);
});

test('an ended offer leaves every open space showing in its place, so phones keep showing the first one', () => {
  const open = [adSpaceSlot(), adSpaceSlot()];
  const home = board('home', [offerSlot({ ended: true }), ...open]);
  settleOfferBoards(asParentNode(page(home)));
  const visible = home.querySelectorAll('[data-offer-slot]').filter((slot) => !slot.hidden);
  assert.deepEqual(visible, open);
  assert.equal(home.hidden, false);
});

test('settling twice leaves the boards as settling once did', () => {
  const slots = [offerSlot(), offerSlot({ ended: true }), offerSlot()];
  const home = board('home', slots);
  settleOfferBoards(asParentNode(page(home)));
  settleOfferBoards(asParentNode(page(home)));
  assert.deepEqual(slots.map((slot) => slot.hidden), [false, true, false]);
  assert.deepEqual(spans(slots), [undefined, undefined, undefined]);
});

test('a board naming no known layout is refused', () => {
  assert.throws(() => settleOfferBoards(asParentNode(page(board('sidebar', [offerSlot()])))), /not an offer layout/);
});

/** A match preview starting at `startsAt`, its rail holding `lead` (The range, when it has picks) then the rail board. */
function preview(startsAt: string, lead: FakeElement[]) {
  const rail = new FakeElement(document, { 'data-offer-host': '' }, [...lead, board('rail', [offerSlot()])]);
  const scope = new FakeElement(document, { 'data-event-starts-at': startsAt }, [rail]);
  return { scope, rail };
}

const STARTED = new Date('2026-12-19T08:15:00Z');

test('a preview that starts after the build drops its rail offer and keeps The range', () => {
  const range = new FakeElement(document, {});
  const { scope, rail } = preview('2026-12-19T08:15:00Z', [range]);
  markExpired(asParentNode(page(scope)), STARTED);
  settleOfferBoards(asParentNode(page(scope)));
  assert.equal(rail.querySelector('[data-offer-board]')?.hidden, true);
  assert.equal(range.hidden, false);
  assert.equal(rail.hidden, false);
});

test('a preview that starts after the build removes a rail that held only its offer', () => {
  const { scope, rail } = preview('2026-12-19T08:15:00Z', []);
  markExpired(asParentNode(page(scope)), STARTED);
  settleOfferBoards(asParentNode(page(scope)));
  assert.equal(rail.hidden, true);
});

test('a preview still to start keeps its rail offer', () => {
  const { scope, rail } = preview('2026-12-19T09:00:00Z', []);
  markExpired(asParentNode(page(scope)), STARTED);
  settleOfferBoards(asParentNode(page(scope)));
  assert.equal(rail.querySelector('[data-offer-board]')?.hidden, false);
  assert.equal(rail.hidden, false);
});

function offerLink(attributes: Record<string, string> = {}): FakeElement {
  return new FakeElement(document, {
    'data-offer-link': '',
    'data-offer-slug': 'sportsbet-au',
    'data-offer-placement': 'home',
    'data-offer-edition': 'au',
    ...attributes,
  });
}

function recorder() {
  const tracked: [string, Record<string, unknown>][] = [];
  const trackEvent: OfferBoardsDeps['trackEvent'] = (name, properties) => void tracked.push([name, { ...properties }]);
  return { tracked, deps: { trackEvent } };
}

const OFFER_CLICK = [EVENTS.offerClick, { slug: 'sportsbet-au', placement: 'home', edition: 'au' }];

test('following a partner link with a click or a middle-click reports offer_click with its offer', () => {
  const link = offerLink();
  const run = recorder();
  wireOfferClicks(asParentNode(page(link)), run.deps);
  link.click();
  link.dispatch('auxclick', { button: 1 });
  assert.deepEqual(run.tracked, [OFFER_CLICK, OFFER_CLICK]);
});

test('a right-click opens no tab and reports nothing', () => {
  const link = offerLink();
  const run = recorder();
  wireOfferClicks(asParentNode(page(link)), run.deps);
  link.dispatch('auxclick', { button: 2 });
  assert.deepEqual(run.tracked, []);
});

test('wiring the page twice reports each click once', () => {
  const link = offerLink();
  const run = recorder();
  const root = asParentNode(page(link));
  wireOfferClicks(root, run.deps);
  wireOfferClicks(root, run.deps);
  link.click();
  assert.deepEqual(run.tracked, [OFFER_CLICK]);
});

test('a link missing its offer or naming an unknown edition reports nothing', () => {
  const links = [offerLink({ 'data-offer-slug': '' }), offerLink({ 'data-offer-edition': 'nz' })];
  const run = recorder();
  wireOfferClicks(asParentNode(page(...links)), run.deps);
  for (const link of links) link.click();
  assert.deepEqual(run.tracked, []);
});
