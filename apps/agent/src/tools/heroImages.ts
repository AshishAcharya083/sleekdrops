// Operator-supplied hero images — the file an admin drops in the panel when the
// image agent's own pick isn't good enough. This module also names every
// object the agent writes to the shared images bucket: heroes, the image
// agent's included, and the images made for social posts.
//
// Validation is deliberately strict about what earns a URL in a world-readable
// bucket: the declared content type must be one the website renders AND the
// bytes must actually start with that format's magic number, so a mislabeled
// (or hostile) file can't be served from our own domain as a hero image. SVG is
// not on the list precisely because it can carry script.
import { createHash, randomBytes } from 'node:crypto';
import { MIB_BYTES } from '../lib/byteUnits.js';
import { uploadPublicImage } from './storage.js';

export const MAX_HERO_IMAGE_BYTES = 10 * MIB_BYTES;

/** The formats the site's <img> heroes render everywhere — no SVG, no HEIC. */
export const HERO_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type HeroImageMime = (typeof HERO_IMAGE_MIMES)[number];

const EXTENSION: Record<HeroImageMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export interface HeroImageUpload {
  data: Buffer;
  mimeType: HeroImageMime;
}

/** What the image is being attached to — an article in the pipeline, a topic
 *  brief, or a post that is already live on the site. */
export type HeroImageScope = 'article' | 'topic' | 'post';

export type HeroImageCheck =
  | { ok: true; value: HeroImageUpload }
  | { ok: false; error: string };

/** What the first bytes say the file really is, regardless of its label. */
export function sniffImageMime(data: Buffer): HeroImageMime | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    data.length >= 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('latin1') === 'RIFF' &&
    data.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Vet a dropped file. The sniffed format wins over the browser-declared one
 * when both are acceptable — a .jpg that is really a PNG still publishes fine,
 * it just gets the right extension and content type.
 */
export function readHeroImageUpload(declaredType: string, data: Buffer): HeroImageCheck {
  if (data.length === 0) return { ok: false, error: 'the uploaded file is empty' };
  if (data.length > MAX_HERO_IMAGE_BYTES) {
    return {
      ok: false,
      error: `image is ${(data.length / 1024 / 1024).toFixed(1)} MB — the limit is ${MAX_HERO_IMAGE_BYTES / 1024 / 1024} MB`,
    };
  }

  const sniffed = sniffImageMime(data);
  if (!sniffed) {
    const declared = declaredType.split(';')[0].trim().toLowerCase();
    return {
      ok: false,
      error: `unsupported image format${declared ? ` (${declared})` : ''} — use JPEG, PNG or WebP`,
    };
  }
  return { ok: true, value: { data, mimeType: sniffed } };
}

/** True for the formats a hero is stored as - the ones the site renders. */
export function isHeroImageMime(mimeType: string): mimeType is HeroImageMime {
  return (HERO_IMAGE_MIMES as readonly string[]).includes(mimeType);
}

const SAFE_PATH_SEGMENT = /^[a-z0-9-]+$/;

/** The kinds of object the agent writes to the shared images bucket, each in its own top folder. */
export const BUCKET_OBJECT_KINDS = ['heroes', 'social'] as const;
export type BucketObjectKind = (typeof BUCKET_OBJECT_KINDS)[number];

export function isBucketObjectKind(value: unknown): value is BucketObjectKind {
  return typeof value === 'string' && (BUCKET_OBJECT_KINDS as readonly string[]).includes(value);
}

const BUCKET_OBJECT_NOUN: Record<BucketObjectKind, string> = {
  heroes: 'a hero image',
  social: 'a social image',
};

/**
 * The folder one kind of object lives in for one platform. Every site uploads
 * into the one shared bucket with upsert on, so an object outside its
 * platform's folder could replace another site's image for the same slug; an
 * id that is not safe to use as a path segment is refused rather than replaced
 * by a shared default.
 */
function platformFolder(kind: BucketObjectKind, platformId: string): string {
  if (!SAFE_PATH_SEGMENT.test(platformId)) {
    throw new Error(
      `cannot name ${BUCKET_OBJECT_NOUN[kind]} for platform ${JSON.stringify(platformId)}: a platform id must be lowercase letters, digits and hyphens`,
    );
  }
  return `${kind}/${platformId}`;
}

function platformHeroFolder(platformId: string): string {
  return platformFolder('heroes', platformId);
}

/** A slug or channel name cut down to what is safe in an object name. */
function objectNamePart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 80) || 'unknown';
}

/**
 * Object name for an image made to post on one social channel: a social card,
 * or a copy of the hero re-encoded for a network. Unique per upload, like an
 * uploaded hero, because a re-rendered post must never be served the bytes a
 * year-long cache header kept from the last one.
 */
export function socialImageObjectName(
  platformId: string,
  slug: string,
  channel: string,
  mimeType: string,
): string {
  const extension = isHeroImageMime(mimeType) ? EXTENSION[mimeType] : 'png';
  const name = `${objectNamePart(slug)}-${objectNamePart(channel)}-${randomBytes(4).toString('hex')}`;
  return `${platformFolder('social', platformId)}/${name}.${extension}`;
}

/** A short name for an image's exact content: the same photo found for two articles has the same one. */
export function imageFingerprint(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 12);
}

/**
 * Object name for the hero the image stage found or generated. It carries the
 * image's fingerprint: a re-run that settles on another picture gets another
 * URL, because the last one is cached for a year, and a photo already on
 * another article can be told by the URL that article has.
 */
export function pipelineHeroObjectName(platformId: string, slug: string, mimeType: string, data: Buffer): string {
  const extension = isHeroImageMime(mimeType) ? EXTENSION[mimeType] : 'png';
  return `${platformHeroFolder(platformId)}/${slug}-${imageFingerprint(data)}.${extension}`;
}

/**
 * Object name for an uploaded hero. The random suffix matters: uploads are
 * stored with a one-year immutable cache header, so replacing an image has to
 * mean a new URL or browsers (and the CDN) would keep serving the old one.
 * The owner id is sanitised because it arrives from a URL path segment.
 */
export function heroImageObjectName(
  platformId: string,
  scope: HeroImageScope,
  ownerId: string,
  mimeType: HeroImageMime,
): string {
  const folder = platformHeroFolder(platformId);
  const safeId = ownerId.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'unknown';
  return `${folder}/uploads/${scope}-${safeId}-${randomBytes(4).toString('hex')}.${EXTENSION[mimeType]}`;
}

/** Upload a vetted image and return the public URL to store on the row. */
export async function storeHeroImage(
  platformId: string,
  scope: HeroImageScope,
  ownerId: string,
  upload: HeroImageUpload,
): Promise<string> {
  return uploadPublicImage(
    heroImageObjectName(platformId, scope, ownerId, upload.mimeType),
    upload.data,
    upload.mimeType,
  );
}
