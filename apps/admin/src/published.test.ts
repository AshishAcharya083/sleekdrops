import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deletedNotice, heroNotice, type PublishedNotice } from './published.ts';

const sentence = (notice: PublishedNotice): string => notice.lead + notice.slug + notice.outcome;

test('a delete the rebuild picked up reads as done and counts the links it took with it', () => {
  const notice = deletedNotice('black-friday-tv-deals', { removedLinks: ['a', 'b'], dispatched: true });
  assert.equal(notice.tone, 'ok');
  assert.equal(notice.slug, 'black-friday-tv-deals');
  assert.equal(sentence(notice), 'Deleted black-friday-tv-deals (+ 2 orphaned link(s)) - site rebuild dispatched.');
});

test('a delete with no orphaned links does not mention them', () => {
  assert.equal(
    sentence(deletedNotice('kettle-guide', { removedLinks: [], dispatched: true })),
    'Deleted kettle-guide - site rebuild dispatched.',
  );
});

test('a delete whose rebuild was not dispatched warns and says why', () => {
  const notice = deletedNotice('kettle-guide', { removedLinks: [], dispatched: false, dispatchError: 'GITHUB_REPO is not set' });
  assert.equal(notice.tone, 'warn');
  assert.equal(sentence(notice), 'Deleted kettle-guide - rebuild NOT dispatched: GITHUB_REPO is not set');
  assert.match(sentence(deletedNotice('kettle-guide', { removedLinks: [], dispatched: false })), /NOT dispatched: unknown$/);
});

test('each hero change names what changed and when it goes live', () => {
  const ok = { dispatched: true };
  assert.equal(sentence(heroNotice('attached', 'nbn-check', ok)), 'New hero image saved for nbn-check - site rebuild dispatched (~90s to live).');
  assert.equal(sentence(heroNotice('alt_saved', 'nbn-check', ok)), 'Alt text saved for nbn-check - site rebuild dispatched (~90s to live).');
  assert.equal(sentence(heroNotice('removed', 'nbn-check', ok)), 'Hero image removed for nbn-check - site rebuild dispatched (~90s to live).');
  assert.equal(heroNotice('removed', 'nbn-check', ok).tone, 'ok');
});

test('a hero saved without a rebuild warns that it is only in Supabase', () => {
  const notice = heroNotice('attached', 'sixers-v-stars-preview', {
    dispatched: false,
    dispatchError: 'PEAKODDS_GITHUB_REPO is not set',
  });
  assert.equal(notice.tone, 'warn');
  assert.equal(
    sentence(notice),
    'New hero image saved for sixers-v-stars-preview - saved in Supabase, but the rebuild was NOT dispatched: PEAKODDS_GITHUB_REPO is not set',
  );
});
