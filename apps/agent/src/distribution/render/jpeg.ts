// The agent's one image conversion: any image the agent made, re-encoded as a
// JPEG a network will take ([agent.image-conversion]). This is the only module
// that imports sharp, so its limits and output settings are the same for every
// network that needs a photo rather than a link card.
import sharp from 'sharp';

/** The frame and file a network accepts a photo in. */
export interface JpegFit {
  /** Narrowest width-to-height ratio taken: 0.8 is 4:5 portrait. */
  minAspect: number;
  /** Widest width-to-height ratio taken: 1.91 is 1.91:1 landscape. */
  maxAspect: number;
  /** The largest file the network accepts. */
  maxBytes: number;
  /** Wider than this is scaled down: the network would only downsample it. */
  maxWidth: number;
}

export interface Jpeg {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * Qualities tried in turn until the file fits `maxBytes`. 90 first because a
 * network re-encodes what it is given; below 60 the artefacts show in the feed.
 */
const JPEG_QUALITIES = [90, 80, 70, 60] as const;

/** The image cannot be encoded inside the network's size limit at any quality we accept. */
export class JpegTooLargeError extends Error {
  constructor(bytes: number, maxBytes: number) {
    super(`the image is ${bytes} bytes as a JPEG at the lowest quality tried; the limit is ${maxBytes}`);
    this.name = 'JpegTooLargeError';
  }
}

/** The centred frame of `width` x `height` whose ratio sits inside the fit. */
function cropToAspect(width: number, height: number, fit: JpegFit): { width: number; height: number } {
  const aspect = width / height;
  if (aspect > fit.maxAspect) return { width: Math.floor(height * fit.maxAspect), height };
  if (aspect < fit.minAspect) return { width, height: Math.floor(width / fit.minAspect) };
  return { width, height };
}

/**
 * `input` as a JPEG inside `fit`: turned upright, centre-cropped into the aspect
 * range, scaled to at most `maxWidth`, set on white where it was transparent,
 * and encoded at the best quality that fits the size limit.
 */
export async function toJpeg(input: Buffer, fit: JpegFit): Promise<Jpeg> {
  const upright = await sharp(input).rotate().toBuffer({ resolveWithObject: true });
  const frame = cropToAspect(upright.info.width, upright.info.height, fit);
  const width = Math.min(frame.width, fit.maxWidth);
  const height = Math.round((frame.height * width) / frame.width);
  const framed = sharp(upright.data)
    .extract({
      left: Math.floor((upright.info.width - frame.width) / 2),
      top: Math.floor((upright.info.height - frame.height) / 2),
      width: frame.width,
      height: frame.height,
    })
    .resize({ width, height, fit: 'fill' })
    .flatten({ background: '#ffffff' });

  let smallest = Number.POSITIVE_INFINITY;
  for (const quality of JPEG_QUALITIES) {
    const data = await framed.clone().jpeg({ quality, mozjpeg: true }).toBuffer();
    if (data.length <= fit.maxBytes) return { data, width, height };
    smallest = Math.min(smallest, data.length);
  }
  throw new JpegTooLargeError(smallest, fit.maxBytes);
}
