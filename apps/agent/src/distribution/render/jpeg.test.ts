// The JPEG a photo network is handed: always a JPEG, always inside the aspect
// range and the size limit, whatever shape and format the card or hero was.
// sharp makes the fixtures and reads the result back; only jpeg.ts uses it in
// the agent itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { JpegTooLargeError, toJpeg, type JpegFit } from './jpeg.js';

const FIT: JpegFit = { minAspect: 0.8, maxAspect: 1.91, maxBytes: 8 * 1024 * 1024, maxWidth: 1440 };

async function image(width: number, height: number, format: 'png' | 'webp' | 'jpeg', alpha = false): Promise<Buffer> {
  const channels = alpha ? 4 : 3;
  const background = alpha ? { r: 200, g: 40, b: 30, alpha: 0 } : { r: 200, g: 40, b: 30 };
  return sharp({ create: { width, height, channels, background } }).toFormat(format).toBuffer();
}

async function described(data: Buffer) {
  const meta = await sharp(data).metadata();
  return { format: meta.format, width: meta.width, height: meta.height };
}

test('a PNG or WebP card inside the range comes back as a JPEG of the same frame', async () => {
  for (const format of ['png', 'webp'] as const) {
    const jpeg = await toJpeg(await image(1200, 630, format), FIT);
    assert.deepEqual(await described(jpeg.data), { format: 'jpeg', width: 1200, height: 630 }, format);
    assert.deepEqual({ width: jpeg.width, height: jpeg.height }, { width: 1200, height: 630 });
  }
});

test('an image wider than 1.91:1 is cropped to it, one taller than 4:5 to that', async () => {
  const wide = await described((await toJpeg(await image(1000, 250, 'png'), FIT)).data);
  assert.deepEqual(wide, { format: 'jpeg', width: 477, height: 250 });

  const tall = await described((await toJpeg(await image(400, 1000, 'png'), FIT)).data);
  assert.deepEqual(tall, { format: 'jpeg', width: 400, height: 500 });
});

test('an image wider than the network shows is scaled down, keeping its ratio', async () => {
  const jpeg = await toJpeg(await image(2880, 1620, 'jpeg'), FIT);
  assert.deepEqual(await described(jpeg.data), { format: 'jpeg', width: 1440, height: 810 });
});

test('transparency is set on white rather than black', async () => {
  const jpeg = await toJpeg(await image(100, 100, 'png', true), FIT);
  const { data } = await sharp(jpeg.data).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0] > 240 && data[1] > 240 && data[2] > 240, `corner pixel is ${[...data.subarray(0, 3)]}`);
});

const HERO: JpegFit = { minAspect: 16 / 9, maxAspect: 16 / 9, maxBytes: 600_000, maxWidth: 1920, extendPlainBackground: true };
const RED = { r: 200, g: 40, b: 30 };

/** A red product that reaches from the top edge to the bottom one, centred on a background. */
async function productOn(background: string | { r: number; g: number; b: number; alpha: number }, width: number, height: number): Promise<Buffer> {
  const product = await sharp({ create: { width: Math.round(width / 2), height, channels: 3, background: RED } }).png().toBuffer();
  return sharp({ create: { width, height, channels: 4, background } }).composite([{ input: product, gravity: 'centre' }]).png().toBuffer();
}

/** The average colour of a band down an image, from `from` to `to` of its width. */
async function band(data: Buffer, from: number, to: number): Promise<number[]> {
  const { width, height } = await sharp(data).metadata();
  const stats = await sharp(data)
    .extract({ left: Math.round(width! * from), top: 0, width: Math.round(width! * (to - from)), height: height! })
    .toBuffer()
    .then((cut) => sharp(cut).stats());
  return stats.channels.map(({ mean }) => Math.round(mean));
}

const near = (actual: number[], expected: number[]) =>
  assert.ok(actual.every((level, i) => Math.abs(level - expected[i]) <= 6), `${actual} is not about ${expected}`);

test('a product on a plain background is widened to the frame in that colour, not cut off', async () => {
  for (const [background, colour] of [
    ['#ffffff', [255, 255, 255]],
    ['#dfe3e8', [223, 227, 232]],
    [{ r: 0, g: 0, b: 0, alpha: 0 }, [255, 255, 255]],
  ] as const) {
    const jpeg = await toJpeg(await productOn(background, 1200, 1200), HERO);
    assert.deepEqual(await described(jpeg.data), { format: 'jpeg', width: 1920, height: 1080 });
    near(await band(jpeg.data, 0, 0.3), [...colour]);
    near(await band(jpeg.data, 0.4, 0.6), [RED.r, RED.g, RED.b]);
    near(await band(jpeg.data, 0.7, 1), [...colour]);
  }
});

test('an edge the file itself tints is not carried on into a band beside the product', async () => {
  const tinted = await sharp(await productOn('#ffffff', 1200, 1200))
    .composite([0, 1198].map((left) => ({ input: { create: { width: 2, height: 1200, channels: 3 as const, background: '#f3f3f3' } }, left, top: 0 })))
    .png()
    .toBuffer();
  const { data, info } = await sharp((await toJpeg(tinted, HERO)).data).raw().toBuffer({ resolveWithObject: true });
  const row = Array.from({ length: 460 }, (_, x) => data[(10 * info.width + x) * info.channels]);
  assert.ok(Math.min(...row) >= 253, `the left of the hero is one white, but goes down to ${Math.min(...row)}`);
});

test('the share a crop leaves is told, and a background added cuts nothing off', async () => {
  const kept = async (input: Buffer) => Number((await toJpeg(input, HERO)).kept.toFixed(3));
  assert.equal(await kept(await image(1600, 900, 'png')), 1);
  assert.equal(await kept(await productOn('#ffffff', 1200, 1200)), 1);
  const scene = sharp({ create: { width: 1200, height: 1200, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } } });
  assert.equal(await kept(await scene.png().toBuffer()), 0.563);
});

test('a product wider than the frame on a plain background is given room above and below', async () => {
  const jpeg = await toJpeg(await image(1600, 400, 'png'), HERO);
  assert.deepEqual(await described(jpeg.data), { format: 'jpeg', width: 1600, height: 900 });
});

test('a photo whose background is not plain is cropped, as is every one when not asked to extend', async () => {
  const gradient = Buffer.from(
    '<svg width="1200" height="1200"><defs><linearGradient id="g" x2="0" y2="1"><stop offset="0" stop-color="#fff"/>' +
      '<stop offset="1" stop-color="#555"/></linearGradient></defs><rect width="1200" height="1200" fill="url(#g)"/></svg>',
  );
  const scene = await toJpeg(await sharp(gradient).png().toBuffer(), HERO);
  assert.deepEqual(await described(scene.data), { format: 'jpeg', width: 1200, height: 675 });

  const network = await toJpeg(await productOn('#ffffff', 1200, 1200), { ...HERO, extendPlainBackground: false });
  assert.deepEqual(await described(network.data), { format: 'jpeg', width: 1200, height: 675 });
});

test('quality is given up only until the file is small enough', async () => {
  const photo = await sharp({
    create: { width: 800, height: 600, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 20 } },
  })
    .png()
    .toBuffer();
  const sizeFor = async (goodBytes?: number) => (await toJpeg(photo, { ...FIT, goodBytes })).data.length;

  const best = await sizeFor();
  assert.equal(await sizeFor(best), best);
  const oneStepDown = await sizeFor(best - 1);
  assert.ok(oneStepDown < best, `${oneStepDown} of ${best} bytes`);
  const lowest = await sizeFor(1);
  assert.ok(lowest < oneStepDown, `${lowest} of ${oneStepDown} bytes`);
});

test('an image that cannot fit the size limit at any quality is refused, not sent oversized', async () => {
  await assert.rejects(toJpeg(await image(800, 800, 'png'), { ...FIT, maxBytes: 200 }), JpegTooLargeError);
});

test('bytes that are not an image are refused', async () => {
  await assert.rejects(toJpeg(Buffer.from('not an image'), FIT));
});
