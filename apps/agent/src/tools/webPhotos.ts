// Photos from the web that could be an article's hero: a product's from its own
// pages and from people who photographed theirs, an everyday scene from the free
// photo libraries. The pictures that are never used are left out, and the rest
// downloaded and cut to the frame the site shows them in. Which of them suits
// the article is the image agent's call.
import { toJpeg, type JpegFit } from '../distribution/render/jpeg.js';
import { BOT_USER_AGENT } from '../lib/botUserAgent.js';
import { KIB_BYTES } from '../lib/byteUnits.js';
import { errorText } from '../lib/errorText.js';
import { hostLabel } from '../lib/hostLabel.js';
import { httpStatusErrorOf } from '../lib/httpStatusError.js';
import { isTimeout } from '../lib/isTimeout.js';
import { plural } from '../lib/plural.js';
import { SECOND_MS } from '../lib/timeUnits.js';
import { unreachableError } from '../lib/unreachableError.js';
import { imageFingerprint, MAX_HERO_IMAGE_BYTES, sniffImageMime } from './heroImages.js';
import { checkPublicAddress, fetchPublic, hasPublicHost, NotPublicAddressError, type PublicAddressDeps } from './publicAddress.js';
import { productReader } from './webpage.js';
import { imageSearch, type ImageHit, type ImageSearchOptions, type ImageSite, webSearch } from './webSearch.js';

/** What a search is after: a product, anywhere on the web, or an everyday scene, in the free photo libraries. */
export const PHOTO_SUBJECTS = ['product', 'scene'] as const;
export type PhotoSubject = (typeof PHOTO_SUBJECTS)[number];

export function isPhotoSubject(value: unknown): value is PhotoSubject {
  return typeof value === 'string' && (PHOTO_SUBJECTS as readonly string[]).includes(value);
}

export interface PhotoSearch {
  query: string;
  of: PhotoSubject;
}

export interface WebPhoto extends ImageHit {
  /** The photo as the site will show it. */
  jpeg: Buffer;
  fingerprint: string;
}

/** The steps of a sweep that can fail: finding a product's pages, reading one, an image search and a photo download. */
export const PHOTO_SWEEP_STEPS = ['web_search', 'page_read', 'image_search', 'photo_download'] as const;
export type PhotoSweepStep = (typeof PHOTO_SWEEP_STEPS)[number];

export function isPhotoSweepStep(value: unknown): value is PhotoSweepStep {
  return typeof value === 'string' && (PHOTO_SWEEP_STEPS as readonly string[]).includes(value);
}

/** One step of a sweep that failed, and its scrubbed error text. */
export interface PhotoSweepFailure {
  step: PhotoSweepStep;
  error: string;
}

export interface PhotoSweep {
  photos: WebPhoto[];
  /** What the sweep came to, for whoever reads why an article has no photo. */
  outcome: string;
  /** Every step that failed, searches first and then downloads, in the order they did; empty when none did. */
  failures: PhotoSweepFailure[];
}

export interface WebPhotoDeps extends PublicAddressDeps {
  searchImages?: typeof imageSearch;
  searchPages?: typeof webSearch;
  productReader?: typeof productReader;
}

const HERO_ASPECT = 16 / 9;
const HERO_FRAME: JpegFit = {
  minAspect: HERO_ASPECT,
  maxAspect: HERO_ASPECT,
  maxWidth: 1920,
  maxBytes: 600 * KIB_BYTES,
  // The site loads the whole file on every card that shows the article.
  goodBytes: 300 * KIB_BYTES,
  extendPlainBackground: true,
};
/** Narrower than this a hero is blurred across the top of an article. */
const MIN_HERO_WIDTH = 1000;
/** A crop that leaves less of a photo than this, as it does of an upright one, usually cuts off the subject. */
const MIN_KEPT = 0.5;

const HITS_PER_SEARCH = 20;
/** All that the libraries answer with: the photos of one product can be far down among those of others. */
const HITS_PER_LIBRARY_LOOKUP = 40;
const PICTURES_PER_PAGE = 4;
/** With this many of a product nothing else is searched. */
const ENOUGH_PRODUCT_PICTURES = 6;
const MAX_DOWNLOADS = 36;
const DOWNLOADS_AT_ONCE = 6;
const DOWNLOAD_TIMEOUT_MS = 15 * SECOND_MS;
/** As many as one look can compare. With these nothing more is downloaded. */
const MAX_PHOTOS = 12;

interface PhotoLibrary extends ImageSite {
  /**
   * Where the library keeps its free photos. Its other addresses are drawings,
   * video stills, photographers' portraits and, on plus.unsplash.com, photos it sells.
   */
  freePhoto: RegExp;
  /** The query that asks for one at the width of a hero. */
  atHeroWidth: string;
}

const PHOTO_LIBRARIES: readonly PhotoLibrary[] = [
  {
    site: 'unsplash.com',
    engine: 'unsplash',
    freePhoto: /^https:\/\/images\.unsplash\.com\/photo-/,
    atHeroWidth: `fm=jpg&q=85&fit=max&w=${HERO_FRAME.maxWidth}`,
  },
  {
    site: 'pexels.com',
    engine: 'pexels',
    freePhoto: /^https:\/\/images\.pexels\.com\/photos\//,
    atHeroWidth: `auto=compress&cs=tinysrgb&w=${HERO_FRAME.maxWidth}`,
  },
];

/** Names in the host of a picture that is never used, or of the page it is on. */
const NEVER_USED: ReadonlySet<string> = new Set([
  // Amazon forbids its affiliates to copy a product picture.
  'amazon',
  'images-amazon',
  'media-amazon',
  'ssl-images-amazon',
  // Agencies that sell each use of a photo. Adobe Stock serves its own from ftcdn.net.
  '123rf',
  'aap',
  'afp',
  'agefotostock',
  'alamy',
  'apimages',
  'bigstockphoto',
  'depositphotos',
  'dreamstime',
  'freepik',
  'ftcdn',
  'gettyimages',
  'imago-images',
  'istockphoto',
  'reuters',
  'shutterstock',
  'stocksy',
  'vecteezy',
  'vectorstock',
  // Networks and marketplaces, where a picture is usually a copy and nobody can tell whose.
  'alicdn',
  'aliexpress',
  'cdninstagram',
  'ebay',
  'ebayimg',
  'facebook',
  'fbcdn',
  'fbsbx',
  'instagram',
  'pinimg',
  'pinterest',
  'redd',
  'reddit',
  'tiktok',
  'twimg',
  'youtube',
  'ytimg',
]);

const isOn = (url: URL, site: string): boolean => url.hostname === site || url.hostname.endsWith(`.${site}`);

/** The names an address's host is made of, such as "shop", "acme" and "com". */
const hostNames = (address: string): string[] => hostLabel(new URL(address)).split('.');

const isNeverUsed = (address: string): boolean => hostNames(address).some((name) => NEVER_USED.has(name));

/** The hit at the address its photo is downloaded from, or nothing when it is not one to use. */
function usable(hit: ImageHit, of: PhotoSubject): ImageHit[] {
  if (isNeverUsed(hit.url) || isNeverUsed(hit.page)) return [];
  const image = new URL(hit.url);
  // A page can give any address as its picture's, even one inside the agent's own network.
  if (!hasPublicHost(image)) return [];
  const library = PHOTO_LIBRARIES.find(({ site }) => isOn(image, site));
  // Not every engine keeps to the sites it is asked for.
  if (!library) return of === 'scene' ? [] : [hit];
  return library.freePhoto.test(hit.url) ? [{ ...hit, url: `${image.origin}${image.pathname}?${library.atHeroWidth}` }] : [];
}

/** The first of every list, then the second of every list, and so on, so each search is heard. */
function inTurns<T>(lists: readonly T[][]): T[] {
  const longest = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, place) => lists.flatMap((list) => list.slice(place, place + 1))).flat();
}

function firstOfEach<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(key(item)) && seen.add(key(item)));
}

/** Takes one step of a sweep, described by `what`. A step that fails finds nothing, and the sweep's outcome says why. */
type Attempt = <T>(step: PhotoSweepStep, what: string, take: () => Promise<T[]>) => Promise<T[]>;

/** The words of a text as an address spells them: in lower case, without accents or apostrophes. */
const wordsOf = (text: string): string[] =>
  text.normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Whether a page is on the site of the product's maker. One of the names in its
 * host has to be how the product's name begins, with the whole first word at
 * least: dyson for "Dyson V15 Detect", frankgreen for "Frank Green Ceramic Cup".
 * A host that adds a word of its own is as often a fan's or a reviewer's:
 * appleinsider.com is not Apple's. A single letter names nobody: "m" is any
 * shop's site for phones, not M-Audio's.
 */
function isMakers(page: string, product: string): boolean {
  const words = wordsOf(product);
  const [brand = ''] = words;
  const productName = words.join('');
  return hostNames(page)
    .map((name) => name.replaceAll('-', ''))
    .some((name) => name.length >= Math.max(brand.length, 2) && productName.startsWith(name));
}

/**
 * Whether an image is on the maker's site, or half of the product's words are
 * in its title and addresses. An engine that takes the agent for a robot can
 * answer with twenty pictures of something else, as Bing does.
 */
function isOfProduct({ description, page, url }: ImageHit, product: string): boolean {
  // A single letter or digit turns up in an address by chance.
  const words = wordsOf(product).filter((word) => word.length > 1);
  const about = wordsOf(`${description} ${page} ${url}`).join(' ');
  return isMakers(page, product) || words.filter((word) => about.includes(word)).length >= Math.max(words.length / 2, 1);
}

/**
 * Whether a library's photo is called by the product's name. Every word has to
 * be there, because the model before it often differs by one digit. Only the
 * brand in front may be missing: people write "Switch 2" and "iPhone 17".
 */
function isNamedAfter({ description }: ImageHit, product: string): boolean {
  const named = new Set(wordsOf(description));
  const [brand, ...model] = wordsOf(product);
  return model.every((word) => named.has(word)) && (model.length > 1 || named.has(brand));
}

/**
 * The pictures on a product's own pages: its maker's first, then those of the
 * shops that sell it, as an ordinary web search ranks them. A review describes
 * the product as well, but its photos are the reviewer's. Pages are read one
 * after another, because many shops share a host that limits a visitor to all
 * of them together.
 */
async function picturesOnProductPages(
  query: string,
  attempt: Attempt,
  deps: WebPhotoDeps,
): Promise<ImageHit[]> {
  const { searchPages = webSearch, productReader: reader = productReader } = deps;
  if (!reader()) return [];
  const results = await attempt('web_search', `the web search for "${query}"`, () => searchPages(query));
  const pages = results
    .map(({ url }) => url)
    .filter((url) => !isNeverUsed(url))
    .toSorted((a, b) => Number(isMakers(b, query)) - Number(isMakers(a, query)));
  const pictures: ImageHit[] = [];
  for (const page of pages) {
    // Asked for again before every page: it is gone once two reads in a row fail.
    const readProduct = reader();
    if (!readProduct || pictures.length >= ENOUGH_PRODUCT_PICTURES) break;
    pictures.push(
      ...(await attempt('page_read', `reading ${page}`, async () => {
        await checkPublicAddress(new URL(page), deps);
        const product = await readProduct(page);
        if (!product || !(product.sold || isMakers(page, query))) return [];
        return product.images.slice(0, PICTURES_PER_PAGE).map((url) => ({ url, description: product.name, page }));
      })),
    );
  }
  return pictures;
}

/**
 * What one search finds. A scene comes from the photo libraries. A product comes
 * from its own pages and from the libraries in turns, a clean picture of it and
 * one that somebody took of theirs, and from anywhere when those are few.
 */
async function picturesFor({ query, of }: PhotoSearch, attempt: Attempt, deps: WebPhotoDeps): Promise<ImageHit[]> {
  const searchImages = (where: string, options: ImageSearchOptions) =>
    attempt('image_search', `the image search for "${query}"${where}`, () => (deps.searchImages ?? imageSearch)(query, options));
  const inLibraries = (maxResults: number) => searchImages(' in the photo libraries', { maxResults, sites: PHOTO_LIBRARIES });
  if (of === 'scene') return inLibraries(HITS_PER_SEARCH);

  const own = await picturesOnProductPages(query, attempt, deps);
  const taken = (await inLibraries(HITS_PER_LIBRARY_LOOKUP)).filter((photo) => isNamedAfter(photo, query));
  const pictures = inTurns([own, taken]);
  if (pictures.length >= ENOUGH_PRODUCT_PICTURES) return pictures;
  const anywhere = await searchImages('', { maxResults: HITS_PER_SEARCH, fits: (image) => isOfProduct(image, query) });
  return [...pictures, ...anywhere];
}

/** What an address answers with, read only until it is more than a hero may have. */
async function read(url: string, deps: PublicAddressDeps): Promise<{ status: number; data: Buffer | null }> {
  const { response: res } = await fetchPublic(
    new URL(url),
    {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      headers: { 'User-Agent': BOT_USER_AGENT, Accept: 'image/jpeg,image/png,image/webp' },
    },
    deps,
  );
  if (!res.ok || !res.body) return { status: res.status, data: null };
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    bytes += chunk.length;
    if (bytes > MAX_HERO_IMAGE_BYTES) break;
  }
  return { status: res.status, data: Buffer.concat(chunks) };
}

/** The image at an address. The model reads why one failed as well, so an error names the site but never quotes it. */
async function download(url: string, deps: PublicAddressDeps): Promise<Buffer> {
  const site = hostLabel(new URL(url));
  const { status, data } = await read(url, deps).catch((err: unknown) => {
    if (err instanceof NotPublicAddressError) throw err;
    if (!isTimeout(err)) throw unreachableError(site, err);
    throw new Error(`${site} photo download did not finish within ${DOWNLOAD_TIMEOUT_MS / SECOND_MS}s`, { cause: err });
  });
  if (!data) throw httpStatusErrorOf(site, 'photo download', status, '');
  if (data.length > MAX_HERO_IMAGE_BYTES) throw new Error(`${site} photo download is larger than a hero may be`);
  if (!sniffImageMime(data)) throw new Error(`${site} photo download is not a JPEG, PNG or WebP`);
  return data;
}

/** The photo cut to the hero frame, or null when it is too small to fill one or too much of it would be cut off. */
async function heroPhoto(hit: ImageHit, deps: PublicAddressDeps): Promise<WebPhoto | null> {
  const { data: jpeg, width, kept } = await toJpeg(await download(hit.url, deps), HERO_FRAME);
  return width < MIN_HERO_WIDTH || kept < MIN_KEPT ? null : { ...hit, jpeg, fingerprint: imageFingerprint(jpeg) };
}

/**
 * The photos these searches find, the best of each search first. What fails is
 * left out, and so is every photo that `isTaken` knows.
 */
export async function findWebPhotos(
  searches: readonly PhotoSearch[],
  isTaken: (fingerprint: string) => boolean,
  deps: WebPhotoDeps = {},
): Promise<PhotoSweep> {
  const failedSteps: Array<PhotoSweepFailure & { what: string }> = [];
  const attempt: Attempt = async (step, what, take) => {
    try {
      return await take();
    } catch (err) {
      failedSteps.push({ step, what, error: errorText(err) });
      return [];
    }
  };

  const found: ImageHit[][] = [];
  // One after another: the engine behind image search shuts out a caller that asks several times at once.
  for (const search of searches) found.push(await picturesFor(search, attempt, deps));

  const candidates = firstOfEach(inTurns(found.map((hits, i) => hits.flatMap((hit) => usable(hit, searches[i].of)))), ({ url }) => url);
  let photos: WebPhoto[] = [];
  const unusable: unknown[] = [];
  for (let i = 0; i < Math.min(candidates.length, MAX_DOWNLOADS) && photos.length < MAX_PHOTOS; i += DOWNLOADS_AT_ONCE) {
    const batch = candidates.slice(i, i + DOWNLOADS_AT_ONCE).map((hit) => heroPhoto(hit, deps));
    for (const download of await Promise.allSettled(batch)) {
      if (download.status === 'rejected') unusable.push(download.reason);
      else if (download.value && !isTaken(download.value.fingerprint)) photos.push(download.value);
    }
    photos = firstOfEach(photos, ({ fingerprint }) => fingerprint).slice(0, MAX_PHOTOS);
  }
  const failedDownloads = unusable.map((reason): PhotoSweepFailure => ({ step: 'photo_download', error: errorText(reason) }));

  return {
    photos,
    outcome: [
      `${plural(found.flat().length, 'image')} found, ${photos.length} good enough to look at`,
      ...failedSteps.map(({ what, error }) => `${what} failed: ${error}`),
      ...(failedDownloads.length > 0
        ? [`${plural(failedDownloads.length, 'image')} could not be used, the first because: ${failedDownloads[0].error}`]
        : []),
    ].join('; '),
    failures: [...failedSteps.map(({ step, error }) => ({ step, error })), ...failedDownloads],
  };
}
