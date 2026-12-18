import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markEndedOffers, markExpired } from './expiry.ts';

/** The few DOM members markExpired and markEndedOffers touch, enough to run them without a browser. */
class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  hidden: boolean;
  readonly children: FakeElement[];

  constructor(attributes: Record<string, string>, children: FakeElement[] = [], hidden = false) {
    for (const [name, value] of Object.entries(attributes)) this.setAttribute(name, value);
    this.children = children;
    this.hidden = hidden;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
      this.dataset[key] = value;
    }
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  querySelectorAll(selector: string): FakeElement[] {
    const attribute = /^\[([a-z-]+)\]$/.exec(selector)?.[1];
    if (!attribute) throw new Error(`The fake only supports [attribute] selectors, not ${selector}`);
    return this.children.flatMap((child) => [
      ...(child.hasAttribute(attribute) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
}

function preview(startsAt: string): { scope: FakeElement; notice: FakeElement } {
  const notice = new FakeElement({ 'data-expiry-notice': '' }, [], true);
  const scope = new FakeElement({ 'data-event-starts-at': startsAt }, [new FakeElement({}, [notice])]);
  return { scope, notice };
}

const asRoot = (element: FakeElement) => element as unknown as ParentNode;

test('a scope whose event has started is marked expired and shows its notices', () => {
  const started = preview('2026-11-14T08:35:00Z');
  const upcoming = preview('2026-11-14T09:00:00Z');
  markExpired(asRoot(new FakeElement({}, [started.scope, upcoming.scope])), new Date('2026-11-14T08:35:00Z'));

  assert.equal(started.scope.hasAttribute('data-expired'), true);
  assert.equal(started.notice.hidden, false);
  assert.equal(upcoming.scope.hasAttribute('data-expired'), false);
  assert.equal(upcoming.notice.hidden, true);
});

test('a scope with an unreadable start time keeps its built state', () => {
  const unreadable = preview('next Saturday');
  markExpired(asRoot(new FakeElement({}, [unreadable.scope])), new Date('2026-11-14T08:35:00Z'));

  assert.equal(unreadable.scope.hasAttribute('data-expired'), false);
  assert.equal(unreadable.notice.hidden, true);
});

const offer = (endsAt: string) => new FakeElement({ 'data-offer-ends-at': endsAt });

test('an offer whose end has passed is marked ended and hidden, and one still running is left alone', () => {
  // Sportsbet's last day was 28 Feb in Sydney, so it ended at 13:00 UTC that day.
  const ended = offer('2027-02-28T13:00:00.000Z');
  const running = offer('2027-03-01T00:00:00.000Z');
  const board = new FakeElement({}, [new FakeElement({}, [ended]), running]);

  markEndedOffers(asRoot(board), new Date('2027-02-28T13:00:00Z'));

  assert.equal(ended.hasAttribute('data-offer-ended'), true);
  assert.equal(ended.hidden, true);
  assert.equal(running.hasAttribute('data-offer-ended'), false);
  assert.equal(running.hidden, false);
});

test('an offer with an unreadable end stays as it was built', () => {
  const unreadable = offer('end of the month');
  markEndedOffers(asRoot(new FakeElement({}, [unreadable])), new Date('2027-02-28T13:00:00Z'));

  assert.equal(unreadable.hasAttribute('data-offer-ended'), false);
  assert.equal(unreadable.hidden, false);
});
