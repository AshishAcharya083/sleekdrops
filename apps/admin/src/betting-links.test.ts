/**
 * The Betting links form's rules. The agent is the authority, but these are
 * what the operator sees while typing, so they refuse the same examples
 * apps/agent/src/db/bettingLinks.db.test.ts sends the API.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  bettingLinkCreateBody,
  bettingLinkErrors,
  bettingLinkForm,
  bettingLinkUpdateBody,
  destinationHost,
  editionLabel,
  emptyBettingLinkForm,
  type BettingLinkForm,
} from './betting-links.ts';

const EDITIONS = [
  { id: 'au', name: 'Australia', time_zone: 'Australia/Sydney', locale: 'en-AU', currency: 'AUD' },
  { id: 'global', name: 'Global', time_zone: 'UTC', locale: 'en-GB', currency: null },
];

function form(overrides: Partial<BettingLinkForm> = {}): BettingLinkForm {
  return {
    slug: 'sportsbet-au',
    partner_name: 'Sportsbet',
    default_url: 'https://www.sportsbet.com.au/join',
    edition_id: 'au',
    ...overrides,
  };
}

test('a complete betting link has nothing to fix', () => {
  assert.deepEqual(bettingLinkErrors(form(), EDITIONS, 'add'), {});
});

test('a new link starts on the first edition with every other field empty', () => {
  assert.deepEqual(emptyBettingLinkForm(EDITIONS), { slug: '', partner_name: '', default_url: '', edition_id: 'au' });
  assert.deepEqual(bettingLinkErrors(emptyBettingLinkForm(EDITIONS), EDITIONS, 'add'), {
    slug: 'Use 2 to 80 characters.',
    partner_name: 'Name the betting app.',
    default_url: 'Paste where the link should send readers.',
  });
});

// The same slug examples apps/agent/src/db/bettingLinks.test.ts pins.
test('a slug the site serves as /go/<slug> can be added', () => {
  for (const slug of ['sportsbet', 'tab-au', 'bet365-global', 'ab']) {
    assert.equal(bettingLinkErrors(form({ slug }), EDITIONS, 'add').slug, undefined, slug);
  }
  assert.equal(bettingLinkErrors(form({ slug: 'a'.repeat(80) }), EDITIONS, 'add').slug, undefined);
});

test('a slug the site cannot serve as /go/<slug> is refused while adding', () => {
  for (const slug of ['Sportsbet', 'bet_365', '-tab', 'tab-', 'tab--au']) {
    assert.equal(
      bettingLinkErrors(form({ slug }), EDITIONS, 'add').slug,
      'Use lowercase letters and digits joined by single hyphens.',
      slug,
    );
  }
  assert.equal(bettingLinkErrors(form({ slug: 'a' }), EDITIONS, 'add').slug, 'Use 2 to 80 characters.');
  assert.equal(bettingLinkErrors(form({ slug: 'a'.repeat(81) }), EDITIONS, 'add').slug, 'Use 2 to 80 characters.');
});

test('an edit never checks the slug, which it cannot change', () => {
  assert.deepEqual(bettingLinkErrors(form({ slug: 'Legacy_Slug' }), EDITIONS, 'edit'), {});
});

test('the partner name is required once trimmed, up to 80 characters', () => {
  assert.equal(bettingLinkErrors(form({ partner_name: '   ' }), EDITIONS, 'add').partner_name, 'Name the betting app.');
  assert.equal(
    bettingLinkErrors(form({ partner_name: 'x'.repeat(81) }), EDITIONS, 'add').partner_name,
    'Keep it to 80 characters.',
  );
});

test('the destination must be an https address of the betting app itself', () => {
  const urlError = (default_url: string) => bettingLinkErrors(form({ default_url }), EDITIONS, 'add').default_url;
  assert.equal(urlError('sportsbet.com.au'), 'Paste the full https:// address of the betting app’s page.');
  assert.equal(urlError('javascript:alert(1)'), 'The address must start with https://.');
  assert.equal(urlError('http://www.tab.com.au/'), 'The address must start with https://.');
  assert.equal(urlError('https://peakodds.example/go/tab-au'), 'Paste the betting app’s own address, not another /go/ link.');
  assert.equal(urlError('https://www.tab.com.au/?tag=abc-22'), 'Remove the tag= parameter from the address.');
});

test("an edition the site does not have can't be chosen", () => {
  assert.equal(bettingLinkErrors(form({ edition_id: 'nz' }), EDITIONS, 'add').edition_id, 'Choose an edition.');
  assert.equal(bettingLinkErrors(form({ edition_id: '' }), EDITIONS, 'edit').edition_id, 'Choose an edition.');
});

test('the create body is trimmed, and the edit body leaves the slug to the path', () => {
  const typed = form({ slug: ' tab-au ', partner_name: ' TAB ', default_url: ' https://www.tab.com.au/ ' });
  assert.deepEqual(bettingLinkCreateBody(typed), {
    slug: 'tab-au',
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: 'au',
  });
  assert.deepEqual(bettingLinkUpdateBody(typed), {
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: 'au',
  });
});

test('editing starts from the stored link', () => {
  const link = {
    slug: 'tab-au',
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: null,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
  };
  assert.deepEqual(bettingLinkForm(link), {
    slug: 'tab-au',
    partner_name: 'TAB',
    default_url: 'https://www.tab.com.au/',
    edition_id: '',
  });
});

test('the table shows the destination host and the edition by name', () => {
  assert.equal(destinationHost('https://www.sportsbet.com.au/join?btag=1'), 'sportsbet.com.au');
  assert.equal(destinationHost('not a url'), 'not a url');
  assert.equal(editionLabel(EDITIONS, 'global'), 'Global');
  assert.equal(editionLabel(EDITIONS, 'retired'), 'retired');
  assert.equal(editionLabel(EDITIONS, null), 'All editions');
});
