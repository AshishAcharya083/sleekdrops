/** What a card on the board says under its badges, and in which colour. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardReason } from './card-reason.ts';

const HELD = {
  status: 'waiting_approval',
  error: null,
  approval_reason: 'Two prices are not in the research.',
};

test('an article held for a person says why in amber, because nothing failed', () => {
  assert.deepEqual(cardReason(HELD, null), { tone: 'amber', text: 'Two prices are not in the research.' });
});

test('an error is red, and is what the card says when there is more than one thing to say', () => {
  const sentBack = { badge: 'sent back to writer (round 1)', reason: 'row 1 has 5 cells, not 4' };
  assert.deepEqual(cardReason({ ...HELD, status: 'failed', error: 'socket hang up' }, sentBack), { tone: 'red', text: 'socket hang up' });
  assert.deepEqual(cardReason({ ...HELD, status: 'running' }, sentBack), { tone: 'amber', text: 'row 1 has 5 cells, not 4' });
});

test('a card says nothing once the article is no longer held, or when nobody decided on it', () => {
  assert.equal(cardReason({ ...HELD, status: 'done' }, null), null);
  assert.equal(cardReason({ ...HELD, approval_reason: null }, null), null);
  assert.equal(cardReason({ status: 'waiting_approval', error: null }, null), null, 'an agent that does not send the field');
});

test('a reason too long for a card ends in an ellipsis, not in the middle of nowhere', () => {
  const long = 'The page has no research behind it. '.repeat(20);
  for (const article of [{ ...HELD, approval_reason: long }, { ...HELD, status: 'failed', error: long }]) {
    const text = cardReason(article, null)?.text ?? '';
    assert.match(text, /^The page has no research behind it\. .*[a-z]…$/);
    assert.ok(text.length < 200, text);
  }
});
