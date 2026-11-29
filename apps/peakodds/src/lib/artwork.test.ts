import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureTeams, postArtwork, previewArtwork, sportMastheadArtwork } from './artwork.ts';

/** The categories in apps/agent/src/platform/peakodds/index.ts. */
const CATEGORIES = ['AFL', 'NRL', 'Cricket', 'Football', 'Rugby Union', 'Basketball', 'Tennis', 'Golf', 'NFL', 'Combat Sports'];
const FIXTURE = { sport: 'Football', home: 'Harbour City', away: 'Ridgeway United', slug: 'harbour-city-v-ridgeway-united' };

function viewBox(svg: string): string | undefined {
  return /viewBox="([^"]+)"/.exec(svg)?.[1];
}

function summitPips(svg: string): { x: number; y: number }[] {
  return [...svg.matchAll(/<circle [^>]*data-summit="" cx="(-?\d+)" cy="(-?\d+)"/g)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2]),
  }));
}

test('the same preview always gets the same artwork, and another fixture gets its own', () => {
  assert.equal(previewArtwork(FIXTURE), previewArtwork({ ...FIXTURE }));
  assert.notEqual(previewArtwork(FIXTURE), previewArtwork({ ...FIXTURE, away: 'Lakeside Athletic' }));
  assert.notEqual(previewArtwork(FIXTURE), previewArtwork({ ...FIXTURE, slug: 'harbour-city-v-ridgeway-united-round-8' }));
  assert.notEqual(previewArtwork(FIXTURE), previewArtwork({ ...FIXTURE, sport: 'AFL' }));
});

test('preview artwork comes at card 5:3 and wide 21:8 proportions', () => {
  assert.equal(viewBox(previewArtwork(FIXTURE)), '0 0 400 240');
  assert.equal(viewBox(previewArtwork(FIXTURE, 'wide')), '0 0 840 320');
});

test('artwork is contour lines and team codes only: no images, no colours of its own', () => {
  const svg = previewArtwork(FIXTURE);
  assert.doesNotMatch(svg, /<image|<foreignObject|href=|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  assert.deepEqual([...svg.matchAll(/<text class="art-l"[^>]*>([^<]*)</g)].map((match) => match[1]), ['HC', 'RU']);
  assert.equal(summitPips(svg).length, 2);
});

test('a team name cannot inject markup into the artwork', () => {
  const svg = previewArtwork({ ...FIXTURE, home: '<script> & Co', away: 'O\'Neill "Rovers"' });
  assert.doesNotMatch(svg, /<script/);
  assert.match(svg, /<text class="art-l"[^>]*>SC</);
  assert.match(svg, /<text class="art-l"[^>]*>ONR</);
});

test('a post with no fixture gets one unlabelled summit', () => {
  const svg = postArtwork({ sport: 'Golf', title: 'How each-way terms work', slug: 'each-way-terms' });
  assert.equal(summitPips(svg).length, 1);
  assert.doesNotMatch(svg, /<text/);
});

test('the teams are read from a fixture title, without the words that describe it', () => {
  assert.deepEqual(fixtureTeams('Harbour City v Ridgeway United: a home streak meets a stubborn defence'), {
    home: 'Harbour City',
    away: 'Ridgeway United',
  });
  assert.deepEqual(fixtureTeams('Brandt vs Okafor semi-final preview'), { home: 'Brandt', away: 'Okafor' });
  assert.deepEqual(fixtureTeams('AFL round 7: Coastal Rangers v Lakeside Athletic tips'), {
    home: 'Coastal Rangers',
    away: 'Lakeside Athletic',
  });
  assert.equal(fixtureTeams('How decimal odds work'), null);
  assert.equal(fixtureTeams('Six things to know before round 7'), null);
});

test('every sport masthead is its own deterministic terrain with no text', () => {
  const mastheads = [...CATEGORIES, 'Darts'].map(sportMastheadArtwork);
  assert.equal(new Set(mastheads).size, mastheads.length);
  for (const [index, svg] of mastheads.entries()) {
    assert.equal(svg, sportMastheadArtwork([...CATEGORIES, 'Darts'][index]));
    assert.equal(viewBox(svg), '0 0 840 320');
    assert.match(svg, /preserveAspectRatio="xMidYMid slice"/);
    assert.doesNotMatch(svg, /<svg[^>]* (?:width|height)=|<text/);
  }
});

test('every masthead summit sits right of x 494, whatever the sport', () => {
  for (const sport of [...CATEGORIES, 'Darts', 'Snooker', 'Ice Hockey', 'Volleyball']) {
    const pips = summitPips(sportMastheadArtwork(sport));
    assert.equal(pips.length, 1, sport);
    assert.ok(pips[0].x >= 494 && pips[0].x <= 840, `${sport} summit at x ${pips[0].x}`);
    assert.match(sportMastheadArtwork(sport), /<circle [^>]*r="4\.5"/);
  }
});

test('the AFL masthead is the AFL card terrain stretched to the wide frame', () => {
  const card = previewArtwork({ sport: 'AFL', home: null, away: null, slug: 'afl' });
  const [cardPip] = summitPips(card);
  const [mastheadPip] = summitPips(sportMastheadArtwork('AFL'));
  // The card pip is rounded to a whole unit before it is stretched.
  assert.ok(Math.abs(mastheadPip.x - cardPip.x * 2.1) <= 2.1, `x ${mastheadPip.x} vs card ${cardPip.x}`);
  assert.ok(Math.abs(mastheadPip.y - (cardPip.y * 320) / 240) <= 1.4, `y ${mastheadPip.y} vs card ${cardPip.y}`);
  assert.match(sportMastheadArtwork('AFL'), /class="art-tick"[^>]*d="M14 20H26M20 14V26M814 20H826M820 14V26M14 300H26/);
  assert.doesNotMatch(sportMastheadArtwork('AFL'), /<path (?![^>]*vector-effect="non-scaling-stroke")/);
});
