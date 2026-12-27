import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citationStyleFor, proseCitationMarkers } from './citations.js';
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';
import { SLEEKDROPS_PLATFORM_ID } from '../platform/sleekdrops/index.js';

test('PunterGang cites in plain words and SleekDrops with markers', () => {
  assert.equal(citationStyleFor(PEAKODDS_PLATFORM_ID), 'plain-words');
  assert.equal(citationStyleFor(SLEEKDROPS_PLATFORM_ID), 'markers');
});

test('the markers in a draft are found in its prose, never in a graphic block or a link', () => {
  const body = [
    'The window opens on 1 January.[1] Arsenal have 31 goals.[2][3]',
    '',
    '```graphic',
    '{"type": "stat-tiles", "data": {"tiles": [{"label": "Goals", "value": [7]}]}}',
    '```',
    '',
    'See [the fixtures][4] and [the table](https://example.com).',
  ].join('\n');
  assert.deepEqual(proseCitationMarkers(body), ['[1]', '[2]', '[3]']);
});
