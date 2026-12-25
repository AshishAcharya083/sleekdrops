import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, FakeElement } from './browser-fakes.ts';
import { MIDDLE_BUTTON, onLinkFollowed } from './link-follow.ts';

const RIGHT_BUTTON = 2;

test('a click or a middle-click follows the link, and a right-click does not', () => {
  const link = new FakeElement(new FakeDocument());
  let follows = 0;
  onLinkFollowed(link as unknown as HTMLElement, () => void follows++);
  link.click();
  link.dispatch('auxclick', { button: MIDDLE_BUTTON });
  link.dispatch('auxclick', { button: RIGHT_BUTTON });
  assert.equal(follows, 2);
});
