import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partnerTile, postArtwork, sportGlyph, sportMastheadArtwork } from './artwork.ts';
import { sportSlug } from './listing.ts';
import { SITE_SPORTS } from '../data/site.ts';

const POST = { sport: 'Cricket', slug: 'heat-v-strikers-round-1' };

function viewBox(svg: string): string | undefined {
  return /viewBox="([^"]+)"/.exec(svg)?.[1];
}

function glyph(svg: string): string | undefined {
  return /data-glyph="([^"]+)"/.exec(svg)?.[1];
}

function tilt(svg: string): number {
  return Number(/class="art-glyph" transform="rotate\((-?\d+) /.exec(svg)?.[1]);
}

test('every site sport gets its own ball glyph, and any other sport the star ball', () => {
  const glyphs = SITE_SPORTS.map((sport) => postArtwork({ sport, slug: 'a-post' }));
  assert.deepEqual(glyphs.map(glyph), SITE_SPORTS.map(sportSlug));
  const balls = glyphs.map((svg) => svg.slice(svg.indexOf('class="art-glyph"')));
  assert.equal(new Set(balls).size, SITE_SPORTS.length);
  assert.equal(glyph(postArtwork({ sport: 'Darts', slug: 'a-post' })), 'other');
  assert.equal(glyph(postArtwork({ sport: 'constructor', slug: 'a-post' })), 'other');
});

test('the same post always gets the same artwork, and the slug picks its sticker tilt', () => {
  assert.equal(postArtwork(POST), postArtwork({ ...POST }));
  assert.equal(postArtwork(POST, 'wide'), postArtwork({ ...POST }, 'wide'));
  const tilts = new Set(Array.from({ length: 40 }, (_, index) => tilt(postArtwork({ ...POST, slug: `post-${index}` }))));
  assert.deepEqual([...tilts].sort((a, b) => a - b), [-12, -10, -8, -5, -3]);
  assert.equal(tilt(postArtwork(POST)), tilt(postArtwork(POST, 'wide')));
});

test('the hover wiggle turns a group inside the tilted one, so it cannot move the resting tilt', () => {
  for (const svg of [postArtwork(POST), postArtwork(POST, 'wide'), sportMastheadArtwork('Cricket')]) {
    assert.match(svg, /<g class="art-glyph" transform="rotate\([^"]+\)"><g class="art-wiggle">/);
  }
});

test('post artwork comes at card 5:3 and wide 21:8 proportions', () => {
  assert.equal(viewBox(postArtwork(POST)), '0 0 400 240');
  assert.equal(viewBox(postArtwork(POST, 'wide')), '0 0 840 320');
  assert.match(postArtwork(POST), /<circle class="art-disc" cx="200" cy="120" r="72"/);
  assert.match(postArtwork(POST, 'wide'), /<circle class="art-disc" cx="620" cy="160" r="104"/);
});

test('artwork is a flat glyph only: no contours, images, text or colours of its own', () => {
  for (const svg of [...SITE_SPORTS, 'Darts'].flatMap((sport) => [
    postArtwork({ sport, slug: 'a-post' }),
    postArtwork({ sport, slug: 'a-post' }, 'wide'),
    sportMastheadArtwork(sport),
  ])) {
    assert.doesNotMatch(svg, /<image|<foreignObject|<text|href=|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    assert.doesNotMatch(svg, /art-(?:ln|ix|tick|pip|l)\b|data-summit/);
    assert.match(svg, /^<svg [^>]*aria-hidden="true"/);
  }
});

test('a sport masthead rings its glyph in the sport fill and leaves the frame unfilled', () => {
  const svg = sportMastheadArtwork('Rugby Union');
  assert.equal(svg, sportMastheadArtwork('Rugby Union'));
  assert.equal(viewBox(svg), '0 0 840 320');
  assert.equal(glyph(svg), 'rugby-union');
  assert.match(svg, /^<svg [^>]*style="--sport-fill: var\(--sport-rugby-union\)"/);
  assert.match(svg, /<circle class="art-ring" cx="620" cy="160" r="150"/);
  assert.match(sportMastheadArtwork('Darts'), /style="--sport-fill: var\(--sport-other\)"/);
  assert.doesNotMatch(postArtwork(POST), /style=/);
});

test('a sport glyph is its ball alone, the same as in its post artwork, with no disc, tilt or fill', () => {
  const cricket = sportGlyph('Cricket');
  assert.equal(glyph(cricket), 'cricket');
  assert.equal(viewBox(cricket), '0 0 64 64');
  assert.doesNotMatch(cricket, /art-disc|art-shadow|art-glyph|style=/);
  const ball = cricket.slice(cricket.indexOf('<g class="art-wiggle">') + '<g class="art-wiggle">'.length, -'</g></svg>'.length);
  assert.ok(ball.length > 0 && postArtwork(POST).includes(ball));
  assert.equal(sportGlyph('Cricket'), cricket);
  assert.equal(glyph(sportGlyph('Darts')), 'other');
});

test('a partner tile shows the name\'s initial on a fill that stays the same for the same name', () => {
  assert.deepEqual(partnerTile('Sportsbet'), partnerTile('Sportsbet'));
  assert.deepEqual(partnerTile(' sportsbet '), partnerTile('Sportsbet'));
  assert.equal(partnerTile('Ladbrokes').initial, 'L');
  assert.equal(partnerTile('ébet').initial, 'É');
  assert.equal(partnerTile('“TAB”').initial, 'T');
  const fills = new Set(['Sportsbet', 'Ladbrokes', 'TAB', 'Neds', 'Betr', 'PointsBet', 'Unibet', 'bet365'].map((name) => partnerTile(name).fill));
  assert.ok(fills.size > 1, 'every partner got the same fill');
  for (const fill of fills) assert.match(fill, /^--tile-[1-6]$/);
  assert.throws(() => partnerTile(' - '), /no letter or digit/);
});
