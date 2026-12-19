import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENTS } from '../lib/analytics-events.ts';
import { FakeDocument, FakeElement, asParentNode } from '../lib/browser-fakes.ts';
import { wireAdvertiseClicks, type AdvertiseClicksDeps } from './advertise-clicks.ts';

const document = new FakeDocument();

function control(click: string, source: string, attributes: Record<string, string> = {}): FakeElement {
  return new FakeElement(document, {
    'data-advertise-click': click,
    'data-advertise-source': source,
    'data-advertise-edition': 'au',
    ...attributes,
  });
}

const page = (...controls: FakeElement[]) => new FakeElement(document, {}, controls);

function recorder() {
  const tracked: [string, Record<string, unknown>][] = [];
  const trackEvent: AdvertiseClicksDeps['trackEvent'] = (name, properties) => void tracked.push([name, { ...properties }]);
  return { tracked, deps: { trackEvent } };
}

test('Email us, Copy address and the footer pill each report their own event with the edition and where it came from', () => {
  const email = control('email', 'contact_card');
  const copy = control('copy', 'contact_card');
  const footer = control('footer', 'footer', { 'data-advertise-edition': 'global' });
  const run = recorder();
  wireAdvertiseClicks(asParentNode(page(email, copy, footer)), run.deps);
  email.click();
  copy.click();
  footer.click();
  assert.deepEqual(run.tracked, [
    [EVENTS.advertiseEmailClick, { edition: 'au', source: 'contact_card' }],
    [EVENTS.advertiseCopy, { edition: 'au', source: 'contact_card' }],
    [EVENTS.advertiseLinkClick, { edition: 'global', source: 'footer' }],
  ]);
});

test('a middle-click on a link reports it, and a right-click or a middle-click on the Copy button reports nothing', () => {
  const footer = control('footer', 'footer');
  const copy = control('copy', 'contact_card');
  const run = recorder();
  wireAdvertiseClicks(asParentNode(page(footer, copy)), run.deps);
  footer.dispatch('auxclick', { button: 1 });
  footer.dispatch('auxclick', { button: 2 });
  copy.dispatch('auxclick', { button: 1 });
  assert.deepEqual(run.tracked, [[EVENTS.advertiseLinkClick, { edition: 'au', source: 'footer' }]]);
});

test('wiring the page twice reports each click once', () => {
  const footer = control('footer', 'footer');
  const run = recorder();
  const root = asParentNode(page(footer));
  wireAdvertiseClicks(root, run.deps);
  wireAdvertiseClicks(root, run.deps);
  footer.click();
  assert.equal(run.tracked.length, 1);
});

test('a control naming an unknown action, source or edition reports nothing', () => {
  const controls = [
    control('call', 'contact_card'),
    control('email', 'sidebar'),
    control('email', 'contact_card', { 'data-advertise-edition': 'nz' }),
    control('toString', 'footer'),
  ];
  const run = recorder();
  wireAdvertiseClicks(asParentNode(page(...controls)), run.deps);
  for (const element of controls) element.click();
  assert.deepEqual(run.tracked, []);
});
