/** What a card sent back from assembly tells an operator on the board. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sentBackNote } from './send-back.ts';

const SENT_BACK = {
  stage: 'edit',
  assembly_rewrite_round: 1,
  assembly_send_back_reason: 'picks table row 1 has 5 cells, not 4',
};

test('a card being rewritten after assembly says which round it is on and the first reason', () => {
  assert.deepEqual(sentBackNote(SENT_BACK, 2), {
    badge: 'sent back to writer (round 1 of 2)',
    reason: 'picks table row 1 has 5 cells, not 4',
  });
  assert.equal(sentBackNote({ ...SENT_BACK, stage: 'seo_review', assembly_rewrite_round: 2 }, 2)?.badge, 'sent back to writer (round 2 of 2)');
});

test('without the platform limit the badge still names the round', () => {
  assert.equal(sentBackNote(SENT_BACK)?.badge, 'sent back to writer (round 1)');
});

test('nothing is said once the rewrite is back in assembly, or with no send-back pending', () => {
  assert.equal(sentBackNote({ ...SENT_BACK, stage: 'assemble' }, 2), null);
  assert.equal(sentBackNote({ ...SENT_BACK, assembly_send_back_reason: null }, 2), null);
  assert.equal(sentBackNote({ ...SENT_BACK, assembly_rewrite_round: 0 }, 2), null);
  assert.equal(sentBackNote({ stage: 'edit' }, 2), null, 'an agent that sends neither field');
});
