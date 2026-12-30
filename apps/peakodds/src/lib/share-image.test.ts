import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { postArtwork } from './artwork.ts';
import {
  ART_SHARE_IMAGE_FIT,
  postShareImage,
  SITE_SHARE_IMAGE,
  SHARE_IMAGE_SIZE,
  shareImageAlt,
  shareImageHref,
  shareImageSvg,
  siteShareImageSvg,
  type SiteStyles,
} from './share-image.ts';

const POST = { sport: 'Football', slug: 'harbour-city-v-ridgeway-united', editionId: 'au' } as const;
const STYLES_DIR = new URL('../styles/', import.meta.url);

async function siteStyles(): Promise<SiteStyles> {
  const [tokensCss, globalCss] = await Promise.all([
    readFile(new URL('tokens.css', STYLES_DIR), 'utf8'),
    readFile(new URL('global.css', STYLES_DIR), 'utf8'),
  ]);
  return { tokensCss, globalCss };
}

// The same literals as apps/agent/src/platform/peakodds/shareImage.test.ts, which pins the agent's mirror.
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
  assert.equal(shareImageAlt({ sport: 'Rugby Union', art: null }), 'A flat rugby union illustration on a paper disc, on a dotted background');
  assert.equal(shareImageAlt({ sport: 'AFL', art: null }), 'A flat AFL illustration on a paper disc, on a dotted background');
});

const ART = { href: '/art/au/harbour-city-v-ridgeway-united.png', width: 1600, height: 960, alt: 'AI illustration: a lime-kit striker' };

test("a post with art shares it at the same path, with alt text naming it an AI illustration", () => {
  assert.deepEqual(postShareImage({ ...POST, art: ART }), {
    href: '/share/au/harbour-city-v-ridgeway-united.png',
    alt: 'AI illustration: a lime-kit striker',
  });
  assert.equal(postShareImage({ ...POST, art: null }).alt, 'A flat football illustration on a paper disc, on a dotted background');
});

test('art covers the whole share image, cropped from its middle', async () => {
  // A wide picture: an ink band either side of a paper middle 1200 wide.
  const band = { width: 400, height: 630, channels: 3, background: { r: 0, g: 0, b: 0 } } as const;
  const picture = await sharp({ create: { width: 2000, height: 630, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([
      { input: { create: band }, left: 0, top: 0 },
      { input: { create: band }, left: 1600, top: 0 },
    ])
    .png()
    .toBuffer();

  const { data, info } = await sharp(picture).resize(ART_SHARE_IMAGE_FIT).raw().toBuffer({ resolveWithObject: true });

  assert.deepEqual({ width: info.width, height: info.height }, SHARE_IMAGE_SIZE);
  const pixel = (x: number, y: number) => data[(y * info.width + x) * info.channels];
  assert.equal(pixel(0, 315), 255, 'the left band is cropped away');
  assert.equal(pixel(1199, 315), 255, 'the right band is cropped away');
});

const LOGO = new URL('../../public/brand/puntergang-logo.svg', import.meta.url);

test("the site's share image sits beside the editions' folders, never where a post's could", () => {
  assert.equal(SITE_SHARE_IMAGE.href, '/share/puntergang.png');
  assert.match(SITE_SHARE_IMAGE.alt, /PunterGang ticket logo/);
});

test("the site's share image is the logo mark centred on cream and the halftone, in plain colours", async () => {
  const logo = await readFile(LOGO, 'utf8');
  const svg = siteShareImageSvg(await siteStyles(), logo);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="630" viewBox="0 0 1200 630">/);
  assert.match(svg, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 48 40" x="384" y="135" width="432" height="360">/);
  assert.ok(svg.includes('<path d="M33 7V33"'), 'carries the logo mark');
  assert.match(svg, /\.share-fill\{fill:#fff1c9\}/, 'the page cream');
  assert.doesNotMatch(svg, /var\(|aria-label|role=/);
  assert.equal((svg.match(/<\/svg>/g) ?? []).length, 2, 'the logo and the image each close once');
});

test("a logo with no viewBox fails the render rather than draw a mark of the wrong shape", async () => {
  const styles = await siteStyles();
  assert.throws(() => siteShareImageSvg(styles, '<svg width="48"></svg>'), /no viewBox/);
});
