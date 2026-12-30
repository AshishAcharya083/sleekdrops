// A post's AI art, served from PunterGang's own domain. The agent stores each
// post's art in its image store and names it in the frontmatter heroImage;
// scripts/fetch-content.mjs copies it with copyPostArt to
// public/art/<edition>/<slug>.<ext> before every build and records what it
// copied in POST_ART_MANIFEST_FILE. posts.ts gives a post its art only when
// the copy succeeded, so a post whose download failed keeps its sport glyph
// and the build carries on.
import { httpError, isTimeout, timeoutError } from './http-error.ts';
import { sportInSentence } from './listing.ts';
import type { EditionId } from '../data/editions.ts';

/** The site folder the copied art is served from: '/art/<edition>/<slug>.<ext>'. */
export const POST_ART_DIR = 'art';

/** Where fetch-content.mjs records the copied art, relative to the app root. */
export const POST_ART_MANIFEST_FILE = '.content-cache/post-art.json';

/** How long one download may take before that post falls back to its glyph. */
export const POST_ART_TIMEOUT_MS = 10_000;

/** The largest picture copied; a bigger one is refused rather than slowing every page. */
export const POST_ART_MAX_BYTES = 5 * 1024 * 1024;

/** How many downloads run at once. */
const POST_ART_CONCURRENCY = 6;

const IMAGE_STORE = 'Image store';

/** The words every piece of art's label and alt text start with. */
export const AI_ILLUSTRATION = 'AI illustration';

const AI_ILLUSTRATION_PREFIX = /^\s*AI illustration\s*:\s*/i;

/** The picture types a page can show, by Content-Type, with the extension each is saved under. SVG is left out: it can carry script. */
const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
};

/** What the copy left for one post: the site path it is served at and its size in pixels. */
export interface CopiedArt {
  readonly href: string;
  readonly width: number;
  readonly height: number;
}

/** Every copied picture, by postArtKey. */
export type PostArtManifest = Readonly<Record<string, CopiedArt>>;

/** A post's art as its pages draw it. */
export interface PostArt extends CopiedArt {
  /** The img alt text, always starting 'AI illustration'. */
  readonly alt: string;
}

/** What copyPostArt needs to know of a post. */
export interface ArtSource {
  readonly editionId: EditionId;
  readonly slug: string;
  /** The frontmatter heroImage, or null when the post has none. */
  readonly heroImage: string | null;
}

export interface PostArtDeps {
  readonly fetch?: typeof fetch;
  /** The picture's size in pixels; rejects when the bytes are not a picture it can read. */
  readonly measure: (bytes: Uint8Array) => Promise<{ width: number; height: number }>;
  /** Saves the bytes at a site path such as '/art/au/a-post.jpg'. */
  readonly write: (href: string, bytes: Uint8Array) => Promise<void>;
  /** Where a post whose art was not copied is named. */
  readonly warn: (line: string) => void;
}

/** The manifest key of a post's art: one per edition and slug, like its page. */
export function postArtKey(post: Pick<ArtSource, 'editionId' | 'slug'>): string {
  return `${post.editionId}/${post.slug}`;
}

/**
 * The img alt text for a post's art: its heroAlt labelled as an AI
 * illustration once, however the agent wrote it, or the sport it shows when
 * the post has no heroAlt.
 */
export function postArtAlt(heroAlt: string, sport: string): string {
  const described = heroAlt.replace(AI_ILLUSTRATION_PREFIX, '').trim();
  return described ? `${AI_ILLUSTRATION}: ${described}` : `${AI_ILLUSTRATION} of ${sportInSentence(sport)}`;
}

/**
 * Copies every post's heroImage onto the site, a few at a time, and returns
 * what was copied. A post whose download, check or save fails is named
 * through `warn`, in post order, and left out, so its pages draw the sport
 * glyph.
 */
export async function copyPostArt(posts: readonly ArtSource[], deps: PostArtDeps): Promise<PostArtManifest> {
  const withArt = posts.filter((post): post is ArtSource & { heroImage: string } => post.heroImage !== null);
  const copied: [string, CopiedArt][] = [];
  for (let start = 0; start < withArt.length; start += POST_ART_CONCURRENCY) {
    const batch = withArt.slice(start, start + POST_ART_CONCURRENCY);
    const results = await Promise.allSettled(batch.map((post) => copyOne(post, deps)));
    results.forEach((result, index) => {
      const key = postArtKey(batch[index]);
      if (result.status === 'fulfilled') {
        copied.push([key, result.value]);
        return;
      }
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      deps.warn(`art for ${key} not copied, so it shows the sport glyph: ${reason}`);
    });
  }
  return Object.fromEntries(copied);
}

async function copyOne(post: ArtSource & { heroImage: string }, deps: PostArtDeps): Promise<CopiedArt> {
  const { bytes, extension } = await downloadArt(post.heroImage, deps.fetch ?? fetch);
  const { width, height } = await deps.measure(bytes);
  const href = `/${POST_ART_DIR}/${post.editionId}/${post.slug}.${extension}`;
  await deps.write(href, bytes);
  return { href, width, height };
}

/** The picture at `url`, bounded by POST_ART_TIMEOUT_MS and POST_ART_MAX_BYTES, with the extension its type is saved under. */
async function downloadArt(url: string, fetchArt: typeof fetch): Promise<{ bytes: Uint8Array; extension: string }> {
  const address = URL.parse(url);
  if (address === null || (address.protocol !== 'https:' && address.protocol !== 'http:')) {
    throw new Error(`heroImage '${url}' is not an http or https address`);
  }
  const signal = AbortSignal.timeout(POST_ART_TIMEOUT_MS);
  try {
    const response = await fetchArt(address, { signal });
    if (!response.ok) throw await httpError(IMAGE_STORE, 'art download', response);
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const extension = Object.hasOwn(IMAGE_EXTENSIONS, type) ? IMAGE_EXTENSIONS[type] : undefined;
    if (extension === undefined) {
      await response.body?.cancel();
      throw new Error(`${IMAGE_STORE} art download answered '${type || 'no type'}', not a JPEG, PNG, WebP, AVIF or GIF picture`);
    }
    return { bytes: await cappedBody(response), extension };
  } catch (error) {
    if (isTimeout(error)) throw timeoutError(IMAGE_STORE, 'art download', POST_ART_TIMEOUT_MS, error);
    throw error;
  }
}

/** The response's body, refused once it passes POST_ART_MAX_BYTES, whatever its Content-Length said. */
async function cappedBody(response: Response): Promise<Uint8Array> {
  const tooBig = (): Error => new Error(`${IMAGE_STORE} art download is over the ${POST_ART_MAX_BYTES} byte limit`);
  if (Number(response.headers.get('content-length') ?? 0) > POST_ART_MAX_BYTES) {
    await response.body?.cancel();
    throw tooBig();
  }
  if (response.body === null) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > POST_ART_MAX_BYTES) throw tooBig();
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The manifest fetch-content.mjs wrote, checked entry by entry; an entry that is not a copied picture is dropped. */
export function parsePostArtManifest(value: unknown): PostArtManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, CopiedArt] => isCopiedArt(entry[1])),
  );
}

function isCopiedArt(value: unknown): value is CopiedArt {
  if (typeof value !== 'object' || value === null || !('href' in value && 'width' in value && 'height' in value)) return false;
  const { href, width, height } = value;
  return (
    typeof href === 'string' &&
    href.startsWith(`/${POST_ART_DIR}/`) &&
    isPositiveInteger(width) &&
    isPositiveInteger(height)
  );
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}
