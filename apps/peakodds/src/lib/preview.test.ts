import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PeakOddsPost } from './posts.ts';
import { articleStructuredData, buildPreview, jsonLdText } from './preview.ts';

const KICK_OFF = new Date('2026-11-21T08:35:00Z');

function preview(overrides: Partial<PeakOddsPost> = {}): PeakOddsPost {
  return {
    slug: 'harbour-city-v-ridgeway-united',
    title: 'Harbour City v Ridgeway United: a home streak meets a stubborn defence',
    description: 'Unbeaten at home since August.',
    sport: 'Football',
    postType: 'preview',
    editionId: 'au',
    author: 'PeakOdds Editorial Team',
    tags: [],
    sources: [],
    pubDate: '2026-11-19',
    updatedDate: null,
    eventStartsAt: KICK_OFF,
    oddsAsAt: new Date('2026-11-18T11:40:00Z'),
    body: [
      '| Market | Selection | Indicative odds (decimal) | As at |',
      '| --- | --- | --- | --- |',
      '| Match result | Harbour City | 2.10 | 2026-11-18 22:40 AEDT |',
    ].join('\n'),
    ...overrides,
  };
}

test('a preview is current until the moment before kick-off', () => {
  assert.equal(buildPreview(preview(), new Date(KICK_OFF.getTime() - 1)).expired, false);
});

test('a preview expires at the instant of kick-off', () => {
  assert.equal(buildPreview(preview(), KICK_OFF).expired, true);
});

test('a preview stays expired after kick-off', () => {
  assert.equal(buildPreview(preview(), new Date(KICK_OFF.getTime() + 1)).expired, true);
});

test('a preview with no event start never expires', () => {
  assert.equal(buildPreview(preview({ eventStartsAt: null }), new Date('2099-01-01T00:00:00Z')).expired, false);
});

test('the page model carries the recognised picks, or none when the table falls back', () => {
  assert.equal(buildPreview(preview(), KICK_OFF).picks.length, 1);
  assert.deepEqual(buildPreview(preview({ oddsAsAt: null }), KICK_OFF).picks, []);
});

test('the page model names the start the way the listings do and links the sport\'s own page', () => {
  const model = buildPreview(preview({ sport: 'Rugby Union' }), KICK_OFF);
  assert.equal(model.startLabel, 'Kick-off');
  assert.equal(model.sportInSentence, 'rugby union');
  assert.equal(model.sportSlug, 'rugby-union');
  assert.equal(buildPreview(preview({ sport: 'Basketball' }), KICK_OFF).startLabel, 'Start');
});

test('article structured data comes from the post, with its edition language and PunterGang as publisher', () => {
  const url = 'https://peakodds.example/au/harbour-city-v-ridgeway-united';
  assert.deepEqual(articleStructuredData(preview({ description: '' }), { locale: 'en-AU' }, url), {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: 'Harbour City v Ridgeway United: a home streak meets a stubborn defence',
    description: 'Harbour City v Ridgeway United: a home streak meets a stubborn defence',
    author: { '@type': 'Organization', name: 'PeakOdds Editorial Team' },
    datePublished: '2026-11-19',
    dateModified: '2026-11-19',
    inLanguage: 'en-AU',
    mainEntityOfPage: url,
    publisher: { '@type': 'Organization', name: 'PunterGang' },
  });
  assert.equal(
    articleStructuredData(preview({ updatedDate: '2026-11-20' }), { locale: 'en-GB' }, url).dateModified,
    '2026-11-20',
  );
});

test('structured data text cannot close its script element', () => {
  const text = jsonLdText({ headline: 'Swans </script><script>alert(1)</script>' });
  assert.doesNotMatch(text, /</);
  assert.deepEqual(JSON.parse(text), { headline: 'Swans </script><script>alert(1)</script>' });
});
