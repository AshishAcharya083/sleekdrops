import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markEndedDeals } from './deal-expiry.ts';

/** The few DOM members markEndedDeals touches, enough to run it without a browser. */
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

const asRoot = (element: FakeElement) => element as unknown as ParentNode;

function card(slug: string, expiresAt: string, staleAfter: string): FakeElement {
  return new FakeElement({
    'data-deal-card': '',
    'data-deal-slug': slug,
    'data-deal-expires-at': expiresAt,
    'data-deal-stale-after': staleAfter,
  });
}

const LATER = '2026-12-31T00:00:00Z';

test('a card whose deal expired or went stale since the build is hidden, and one still on stays', () => {
  const expired = card('expired', '2026-12-27T08:00:00Z', LATER);
  const stale = card('stale', LATER, '2026-12-27T07:00:00Z');
  const open = card('open', LATER, '2026-12-28T01:00:00Z');
  markEndedDeals(asRoot(new FakeElement({}, [expired, stale, open])), new Date('2026-12-27T08:00:00Z'));

  assert.equal(expired.hidden, true);
  assert.equal(expired.hasAttribute('data-deal-ended'), true);
  assert.equal(stale.hidden, true);
  assert.equal(open.hidden, false);
  assert.equal(open.hasAttribute('data-deal-ended'), false);
});

test('a list left with no deal showing swaps its items for its empty state', () => {
  const items = new FakeElement({ 'data-deal-list-items': '' }, [card('gone', '2026-12-27T08:00:00Z', LATER)]);
  const empty = new FakeElement({ 'data-deal-list-empty': '' }, [], true);
  const list = new FakeElement({ 'data-deal-list': '' }, [items, empty]);
  markEndedDeals(asRoot(new FakeElement({}, [list])), new Date('2026-12-27T09:00:00Z'));

  assert.equal(items.hidden, true);
  assert.equal(empty.hidden, false);
  assert.equal(list.hidden, false);
});

test('a list with no empty state of its own is hidden once its last deal ends, and kept while one is on', () => {
  const emptied = new FakeElement({ 'data-deal-list': '' }, [card('gone', '2026-12-27T08:00:00Z', LATER)]);
  const kept = new FakeElement({ 'data-deal-list': '' }, [
    card('gone-too', '2026-12-27T08:00:00Z', LATER),
    card('open', LATER, LATER),
  ]);
  markEndedDeals(asRoot(new FakeElement({}, [emptied, kept])), new Date('2026-12-27T09:00:00Z'));

  assert.equal(emptied.hidden, true);
  assert.equal(kept.hidden, false);
});

test("an ended deal page swaps its buy button for the ended notice and hides what follows the deal", () => {
  const buy = new FakeElement({ 'data-deal-buy': '' });
  const notice = new FakeElement({ 'data-deal-ended-notice': '' }, [], true);
  const offer = new FakeElement(
    { 'data-deal-slug': 'vacuum', 'data-deal-expires-at': LATER, 'data-deal-stale-after': '2026-12-27T07:00:00Z' },
    [buy, notice],
  );
  const follower = new FakeElement({ 'data-deal-follows': 'vacuum' });
  const otherFollower = new FakeElement({ 'data-deal-follows': 'kettle' });
  markEndedDeals(asRoot(new FakeElement({}, [offer, follower, otherFollower])), new Date('2026-12-27T07:00:00Z'));

  assert.equal(offer.hidden, false);
  assert.equal(buy.hidden, true);
  assert.equal(notice.hidden, false);
  assert.equal(follower.hidden, true);
  assert.equal(otherFollower.hidden, false);
});

test('a card with no end date is hidden only once it goes stale', () => {
  const noEnd = (slug: string, staleAfter: string) =>
    new FakeElement({ 'data-deal-card': '', 'data-deal-slug': slug, 'data-deal-stale-after': staleAfter });
  const fresh = noEnd('fresh', '2026-12-28T01:00:00Z');
  const stale = noEnd('stale', '2026-12-27T07:00:00Z');
  markEndedDeals(asRoot(new FakeElement({}, [fresh, stale])), new Date('2026-12-27T08:00:00Z'));

  assert.equal(fresh.hidden, false);
  assert.equal(stale.hidden, true);
});

test('a deal whose times cannot be read is treated as ended', () => {
  const unreadable = card('unreadable', 'soon', LATER);
  markEndedDeals(asRoot(new FakeElement({}, [unreadable])), new Date('2026-12-27T07:00:00Z'));
  assert.equal(unreadable.hidden, true);
});
