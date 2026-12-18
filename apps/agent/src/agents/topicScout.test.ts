import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { promptContextFromSeed } from './context.js';
import { scoutRequest } from './topicScout.js';

for (const edition of peakoddsSeed.editions) {
  test(`${edition.id} previews need a confirmed start and published odds for the same event and market`, () => {
    const ctx = promptContextFromSeed(peakoddsSeed, edition.id);
    const { system, prompt = '' } = scoutRequest(ctx, [], '');
    assert.match(system ?? '', /Verify the event, date, start time and time zone against the official fixture/);
    assert.match(system ?? '', /Never use a bookmaker\s+as a source/);
    assert.match(prompt, /"preview" only when .*odds-comparison or news source/);
    assert.match(prompt, /decimal odds for the same event, market and selection/);
    assert.match(prompt, /"eventStartsAt": string \(ISO 8601 with UTC offset, required for previews/);
    assert.match(prompt, /"article" only if the\s+reporting supports a useful story without picks/);
    assert.match(prompt, /Otherwise skip/);
    assert.doesNotMatch(prompt, /products|robot vacuums|on sale/);
  });
}
