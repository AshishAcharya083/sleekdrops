// The agent's one image conversion: an image re-encoded as the JPEG a network
// or the site takes ([agent.image-conversion]). This is the only module that
// imports sharp, so its limits and output settings are the same for every
// network that needs a photo rather than a link card, and for every hero.
import sharp from 'sharp';

/** The frame and file a photo has to fit. */
export interface JpegFit {
  /** Narrowest width-to-height ratio taken: 0.8 is 4:5 portrait. */
  minAspect: number;
  /** Widest width-to-height ratio taken: 1.91 is 1.91:1 landscape. */
  maxAspect: number;
  /** The largest file accepted. */
  maxBytes: number;
  /** A file this small is worth giving up quality for, but a photo that cannot get there is still taken. */
  goodBytes?: number;
  /** Wider than this is scaled down: it would only be downsampled where it is shown. */
  maxWidth: number;
  /**
   * Widen or heighten an image whose background is plain, such as a product on
   * white, where cropping it into the range would cut the product off.
   */
  extendPlainBackground?: boolean;
}

export interface Jpeg {
  data: Buffer;
  width: number;
  height: number;
  /** The share of the image left after cropping: 1 when nothing was cut off. */
  kept: number;
}

/**
 * Qualities tried in turn until the file is small enough. 90 first because a
 * network re-encodes what it is given; below 60 the artefacts show in the feed.
 */
const JPEG_QUALITIES = [90, 80, 70, 60] as const;

/** What a transparent image is set on. */
const WHITE = '#ffffff';

/** The image cannot be encoded inside the size limit at any quality we accept. */
export class JpegTooLargeError extends Error {
  constructor(bytes: number, maxBytes: number) {
    super(`the image is ${bytes} bytes as a JPEG at the lowest quality tried; the limit is ${maxBytes}`);
    this.name = 'JpegTooLargeError';
  }
}

interface Size {
  width: number;
  height: number;
}

/** The centred frame of `width` x `height` whose ratio sits inside the fit. */
function cropToAspect({ width, height }: Size, fit: JpegFit): Size {
  const aspect = width / height;
  if (aspect > fit.maxAspect) return { width: Math.floor(height * fit.maxAspect), height };
  if (aspect < fit.minAspect) return { width, height: Math.floor(width / fit.minAspect) };
  return { width, height };
}

/** The smallest frame around `width` x `height` whose ratio sits inside the fit. */
function extendToAspect({ width, height }: Size, fit: JpegFit): Size {
  const aspect = width / height;
  if (aspect > fit.maxAspect) return { width, height: Math.ceil(width / fit.maxAspect) };
  if (aspect < fit.minAspect) return { width: Math.ceil(height * fit.minAspect), height };
  return { width, height };
}

/** How deep an image's edge is: what is read to tell whether its background is plain, of the length of its side. */
const EDGE_SHARE = 0.01;
const edgeDepth = (side: number): number => Math.max(1, Math.round(side * EDGE_SHARE));
/** Levels of 255 a plain background may vary by: the noise of a JPEG on white, not a shadow or a scene. */
const PLAIN_BACKGROUND_SPREAD = 16;

/** Whether the two edges an image would be extended from are one plain colour. */
async function edgesArePlain(image: Buffer, { width, height }: Size, sides: 'left and right' | 'top and bottom'): Promise<boolean> {
  const edges =
    sides === 'left and right'
      ? [0, width - edgeDepth(width)].map((left) => ({ left, top: 0, width: edgeDepth(width), height }))
      : [0, height - edgeDepth(height)].map((top) => ({ left: 0, top, width, height: edgeDepth(height) }));
  const pixels = await Promise.all(
    edges.map((edge) => sharp(image).extract(edge).flatten({ background: WHITE }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })),
  );
  const { channels } = pixels[0].info;
  const lowest = new Array<number>(channels).fill(255);
  const highest = new Array<number>(channels).fill(0);
  for (const { data } of pixels) {
    for (let i = 0; i < data.length; i++) {
      const channel = i % channels;
      if (data[i] < lowest[channel]) lowest[channel] = data[i];
      if (data[i] > highest[channel]) highest[channel] = data[i];
    }
  }
  return highest.every((level, channel) => level - lowest[channel] <= PLAIN_BACKGROUND_SPREAD);
}

/** Whether `image` is brought into the fit by adding background rather than by cropping. */
async function isExtended(image: Buffer, size: Size, fit: JpegFit): Promise<boolean> {
  const aspect = size.width / size.height;
  if (!fit.extendPlainBackground || (aspect >= fit.minAspect && aspect <= fit.maxAspect)) return false;
  return edgesArePlain(image, size, aspect < fit.minAspect ? 'left and right' : 'top and bottom');
}

/**
 * `image` centred in the frame, both scaled to `out`, with its own background
 * carried on to fill what is left. Its outermost pixels are trimmed off there
 * first: many files tint them, and carried on that would show as a band.
 */
function extendTo(image: Buffer, size: Size, frame: Size, out: Size): sharp.Sharp {
  const trimmed = (side: number, framed: number) => (framed > side ? Math.min(edgeDepth(side), Math.floor((side - 1) / 2)) : 0);
  const inset = { left: trimmed(size.width, frame.width), top: trimmed(size.height, frame.height) };
  const inner = { ...inset, width: size.width - 2 * inset.left, height: size.height - 2 * inset.top };
  const scale = out.width / frame.width;
  const width = Math.min(out.width, Math.round(inner.width * scale));
  const height = Math.min(out.height, Math.round(inner.height * scale));
  const left = Math.floor((out.width - width) / 2);
  const top = Math.floor((out.height - height) / 2);
  return sharp(image)
    .extract(inner)
    .resize({ width, height, fit: 'fill' })
    .flatten({ background: WHITE })
    .extend({ left, right: out.width - width - left, top, bottom: out.height - height - top, extendWith: 'copy' });
}

/**
 * `input` as a JPEG inside `fit`: turned upright, centre-cropped or extended
 * into the aspect range, scaled to at most `maxWidth`, set on white where it was
 * transparent, and encoded at the best quality that makes it small enough.
 */
export async function toJpeg(input: Buffer, fit: JpegFit): Promise<Jpeg> {
  const upright = await sharp(input).rotate().toBuffer({ resolveWithObject: true });
  const size: Size = { width: upright.info.width, height: upright.info.height };
  const extended = await isExtended(upright.data, size, fit);
  const frame = extended ? extendToAspect(size, fit) : cropToAspect(size, fit);
  const kept = extended ? 1 : (frame.width * frame.height) / (size.width * size.height);
  const width = Math.min(frame.width, fit.maxWidth);
  const height = Math.round((frame.height * width) / frame.width);
  const framed = extended
    ? extendTo(upright.data, size, frame, { width, height })
    : sharp(upright.data)
        .extract({
          left: Math.floor((size.width - frame.width) / 2),
          top: Math.floor((size.height - frame.height) / 2),
          width: frame.width,
          height: frame.height,
        })
        .resize({ width, height, fit: 'fill' })
        .flatten({ background: WHITE });

  const encode = (quality: number) => framed.clone().jpeg({ quality, mozjpeg: true }).toBuffer();
  const [best, ...lower] = JPEG_QUALITIES;
  let data = await encode(best);
  for (const quality of lower) {
    if (data.length <= (fit.goodBytes ?? fit.maxBytes)) break;
    data = await encode(quality);
  }
  if (data.length > fit.maxBytes) throw new JpegTooLargeError(data.length, fit.maxBytes);
  return { data, width, height, kept };
}
