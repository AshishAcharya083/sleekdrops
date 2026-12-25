import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { postArtwork } from './artwork.ts';
import { SHARE_IMAGE_SIZE, shareImageAlt, shareImageHref, shareImageSvg, type SiteStyles } from './share-image.ts';

const POST = { sport: 'Football', slug: 'harbour-city-v-ridgeway-united', editionId: 'au' } as const;
const STYLES_DIR = new URL('../styles/', import.meta.url);

async function siteStyles(): Promise<SiteStyles> {
  const [tokensCss, globalCss] = await Promise.all([
    readFile(new URL('tokens.css', STYLES_DIR), 'utf8'),
    readFile(new URL('global.css', STYLES_DIR), 'utf8'),
  ]);
  return { tokensCss, globalCss };
}

test('a post\'s share image sits under its edition and slug', () => {
  assert.equal(shareImageHref(POST), '/share/au/harbour-city-v-ridgeway-united.png');
  assert.equal(shareImageHref({ ...POST, editionId: 'global' }), '/share/global/harbour-city-v-ridgeway-united.png');
});

test('the share image is the post\'s wide artwork at 1200 x 630, with no text or image of its own', async () => {
  const svg = shareImageSvg(POST, await siteStyles());
  assert.equal(SHARE_IMAGE_SIZE.width, 1200);
  assert.equal(SHARE_IMAGE_SIZE.height, 630);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="630" viewBox="0 0 1200 630">/);
  assert.ok(svg.includes(postArtwork(POST, 'wide').slice('<svg '.length)), 'carries the post\'s wide artwork');
  assert.doesNotMatch(svg, /<(?:text|image|foreignObject)\b/);
  assert.equal(shareImageSvg(POST, await siteStyles()), svg);
});

test('the share image is painted in the tokens.css colours, with no custom property left for a renderer to miss', async () => {
  const svg = shareImageSvg(POST, await siteStyles());
  assert.doesNotMatch(svg, /var\(/);
  assert.match(svg, /\.share-fill\{fill:#c8f03c\}/, 'football is filled lime');
  assert.match(svg, /\.art-disc\{fill: #fffcf2; stroke: #1b1530;\}/, 'the disc is paper with an ink rule');
  assert.match(shareImageSvg({ ...POST, sport: 'Darts' }, await siteStyles()), /\.share-fill\{fill:#fffcf2\}/, 'a sport with no fill takes paper');
});

test('a share image that names a colour tokens.css does not define fails, naming it', () => {
  const styles = { tokensCss: ':root { --color-ink: #000; }', globalCss: '.art-shadow { fill: var(--color-shadow); }' };
  assert.throws(() => shareImageSvg(POST, styles), /does not define --sport-football/);
  assert.throws(() => shareImageSvg(POST, { ...styles, globalCss: '.not-art { fill: red; }' }), /no art-\* rules/);
  assert.throws(() => shareImageSvg(POST, { ...styles, tokensCss: '.x {}' }), /no :root block/);
});

test('the share image\'s alt text names the sport as it reads mid-sentence', () => {
  assert.equal(shareImageAlt({ sport: 'Rugby Union' }), 'A flat rugby union illustration on a paper disc, on a dotted background');
  assert.equal(shareImageAlt({ sport: 'AFL' }), 'A flat AFL illustration on a paper disc, on a dotted background');
});
