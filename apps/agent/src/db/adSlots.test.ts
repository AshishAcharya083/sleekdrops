// The ad-slot summary over PunterGang's editions at a fixed moment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './noDatabase.js';
import { adSlots, type AdSlotLink } from './adSlots.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';

// 20:00 UTC on 31 Dec: already 1 Jan 2027 in Sydney, still 31 Dec in UTC.
const NOW = new Date('2026-12-31T20:00:00Z');

function link(slug: string, partner_name: string, overrides: Partial<AdSlotLink> = {}): AdSlotLink {
  return { slug, partner_name, edition_id: 'au', placements: ['home'], ends_on: null, ...overrides };
}

const slot = (links: AdSlotLink[], edition: string, placement: string) =>
  adSlots(links, peakoddsSeed.editions, NOW).find(
    (entry) => entry.edition_id === edition && entry.placement === placement,
  );

test('every edition gets one entry per offer space, with its capacity', () => {
  assert.deepEqual(
    adSlots([], peakoddsSeed.editions, NOW).map(({ edition_id, placement, capacity, filled, waiting, partners }) => [
      edition_id,
      placement,
      capacity,
      filled,
      waiting,
      partners.length,
    ]),
    [
      ['au', 'home', 3, 0, 0, 0],
      ['au', 'preview_rail', 1, 0, 0, 0],
      ['au', 'guide_end', 2, 0, 0, 0],
      ['global', 'home', 3, 0, 0, 0],
      ['global', 'preview_rail', 1, 0, 0, 0],
      ['global', 'guide_end', 2, 0, 0, 0],
    ],
  );
});

test('a space fills in partner-name order, then slug, up to its capacity, and counts the rest as waiting', () => {
  // The same links as apps/peakodds/src/lib/offers.test.ts, which shows the
  // slug tie-break: of the two Sportsbet links, sportsbet-au takes the place.
  const links = [
    link('tab-au', 'TAB'),
    link('bet365-au', 'bet365'),
    link('sportsbet-au-2', 'Sportsbet'),
    link('sportsbet-au', 'Sportsbet'),
    link('ladbrokes-au', 'Ladbrokes'),
  ];
  assert.deepEqual(slot(links, 'au', 'home'), {
    placement: 'home',
    edition_id: 'au',
    capacity: 3,
    filled: 3,
    waiting: 2,
    partners: ['bet365', 'Ladbrokes', 'Sportsbet'],
  });
  assert.deepEqual(slot(links.slice(0, 1), 'au', 'home')?.partners, ['TAB']);
});

test("a link shows in its own edition's spaces, or in every edition's when it has none", () => {
  const links = [
    link('tab-au', 'TAB', { placements: ['preview_rail'] }),
    link('bet365', 'bet365', { edition_id: null, placements: ['preview_rail', 'guide_end'] }),
  ];
  assert.deepEqual(slot(links, 'au', 'preview_rail'), {
    placement: 'preview_rail',
    edition_id: 'au',
    capacity: 1,
    filled: 1,
    waiting: 1,
    partners: ['bet365'],
  });
  assert.deepEqual(slot(links, 'global', 'preview_rail')?.partners, ['bet365']);
  assert.deepEqual(slot(links, 'global', 'guide_end')?.partners, ['bet365']);
  assert.deepEqual(slot(links, 'au', 'home')?.partners, []);
});

test("an offer stops counting once its last day is over in the edition's time zone", () => {
  const links = [link('neds', 'Neds', { edition_id: null, ends_on: '2026-12-31' })];
  // Still 31 Dec in UTC, already 1 Jan in Sydney.
  assert.deepEqual(slot(links, 'global', 'home')?.partners, ['Neds']);
  assert.deepEqual(slot(links, 'au', 'home')?.partners, []);
  assert.deepEqual(slot([link('neds', 'Neds', { ends_on: '2027-01-01' })], 'au', 'home')?.partners, ['Neds']);
});
