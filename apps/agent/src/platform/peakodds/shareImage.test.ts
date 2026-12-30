// PunterGang's share image address, pinned by the same literals as the site's
// shareImageHref in apps/peakodds/src/lib/share-image.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { puntergangShareImage } from './shareImage.js';
import { pageShareImage, sharesOwnImage } from '../shareImages.js';

const SITE = 'https://puntergang.example';

test("a post's share image is /share/<edition>/<slug>.png on the site's own origin", () => {
  assert.equal(
    puntergangShareImage({ siteUrl: SITE, edition: 'au' }, 'harbour-city-v-ridgeway-united'),
    `${SITE}/share/au/harbour-city-v-ridgeway-united.png`,
  );
  assert.equal(
    puntergangShareImage({ siteUrl: SITE, edition: 'global' }, 'harbour-city-v-ridgeway-united'),
    `${SITE}/share/global/harbour-city-v-ridgeway-united.png`,
  );
  assert.equal(puntergangShareImage({ siteUrl: SITE }, 'harbour-city-v-ridgeway-united'), null);
});

test('only PunterGang shares a picture of its own; SleekDrops shares the hero', () => {
  assert.equal(sharesOwnImage('peakodds'), true);
  assert.equal(sharesOwnImage('sleekdrops'), false);
  assert.equal(pageShareImage('sleekdrops', { siteUrl: 'https://sleekdrops.com' }, 'quiet-commutes'), null);
  assert.equal(pageShareImage('peakodds', { siteUrl: SITE, edition: 'au' }, 'x'), `${SITE}/share/au/x.png`);
});
