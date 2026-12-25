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

test('an image that cannot fit the size limit at any quality is refused, not sent oversized', async () => {
  await assert.rejects(toJpeg(await image(800, 800, 'png'), { ...FIT, maxBytes: 200 }), JpegTooLargeError);
});

test('bytes that are not an image are refused', async () => {
  await assert.rejects(toJpeg(Buffer.from('not an image'), FIT));
});
