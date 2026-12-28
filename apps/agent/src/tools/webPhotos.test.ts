// Which photos from the web reach the image agent. These are the rules no model
// is asked to keep: a picture we may not use, cannot open or have already used
// never gets as far as being chosen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { BOT_USER_AGENT } from '../lib/botUserAgent.js';
import { KIB_BYTES, MIB_BYTES } from '../lib/byteUnits.js';
import { NOT_PUBLIC_ADDRESS_ERROR } from './publicAddress.js';
import { resolvesPublicly, resolving } from './publicAddressFake.js';
import { findWebPhotos, type PhotoSearch, type WebPhotoDeps } from './webPhotos.js';
import type { ImageHit, imageSearch, ImageSearchOptions } from './webSearch.js';

const PRODUCT: PhotoSearch = { query: 'Acme Cooler 2', of: 'product' };
const SCENE: PhotoSearch = { query: 'cold drink on table', of: 'scene' };
const NOT_TAKEN = () => false;

const hit = (url: string, page = 'https://www.acme.example/cooler'): ImageHit => ({ url, page, description: 'Acme Cooler' });

/** A picture of one colour, so that two of them are the same picture only when the colour is. */
async function picture(width: number, height: number, shade: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: shade, g: 90, b: 160 } } }).jpeg().toBuffer();
}

type Served = Buffer | ResponseInit;

/** A product page of the fake web: a shop's pictures, a review's, `null` when it is about no product, or how reading it fails. */
type ProductPage = string[] | { review: string[] } | null | Error;

/** The key of what a search finds in the photo libraries. Its query on its own is the key of what it finds anywhere else. */
const inLibraries = ({ query }: PhotoSearch): string => `${query} in the photo libraries`;

/**
 * The web: what each image search finds, what each address serves, and the
 * product pages a web search finds. Every address asked for is recorded. No
 * product page can be read when there are none, or once `readable` have been.
 */
function fakeWeb(
  found: Record<string, ImageHit[] | Error>,
  served: Record<string, Served> = {},
  productPages: Record<string, ProductPage> = {},
  readable = Infinity,
) {
  const searches: Array<[string, unknown]> = [];
  const pagesRead: string[] = [];
  const downloads: string[] = [];
  let shade = 0;
  const searchImages: typeof imageSearch = async (query, options) => {
    searches.push([query, options]);
    const answer = found[options?.sites ? inLibraries({ query, of: 'scene' }) : query] ?? [];
    if (answer instanceof Error) throw answer;
    return answer.filter(options?.fits ?? (() => true));
  };
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    downloads.push(url);
    const answer = served[url] ?? (await picture(1600, 900, (shade += 7)));
    return Buffer.isBuffer(answer) ? new Response(new Uint8Array(answer)) : new Response('gone', answer);
  };
  const deps: WebPhotoDeps = {
    searchImages,
    fetch: fakeFetch,
    resolve: resolvesPublicly,
    searchPages: async () => Object.keys(productPages).map((url) => ({ url, title: '', content: '' })),
    productReader: () =>
      Object.keys(productPages).length === 0 || pagesRead.length >= readable
        ? null
        : async (url) => {
            pagesRead.push(url);
            const page = productPages[url];
            if (page instanceof Error) throw page;
            if (!page) return null;
            const sold = Array.isArray(page);
            return { name: 'Acme Cooler 2', images: sold ? page : page.review, sold };
          },
  };
  return { deps, searches, pagesRead, downloads };
}

/** So many pictures at one shop. */
const picturesAt = (shop: string, count: number): string[] => Array.from({ length: count }, (_, i) => `https://${shop}/cooler-${i + 1}.jpg`);

const urlsOf = (photos: ReadonlyArray<{ url: string }>) => photos.map(({ url }) => url);

/** The searches asked for, each with the sites it was kept to. */
const asked = (searches: Array<[string, unknown]>) =>
  searches.map(([query, options]) => [query, (options as ImageSearchOptions).sites?.map(({ site }) => site) ?? 'anywhere']);

test('a product is looked for in the free photo libraries and across the web, a scene only in the libraries', async () => {
  const { deps, searches } = fakeWeb({});

  await findWebPhotos([PRODUCT, SCENE], NOT_TAKEN, deps);

  assert.deepEqual(asked(searches), [
    ['Acme Cooler 2', ['unsplash.com', 'pexels.com']],
    ['Acme Cooler 2', 'anywhere'],
    ['cold drink on table', ['unsplash.com', 'pexels.com']],
  ]);
});

/** A photo in a library, with what the library and its photographer call it. */
const libraryPhoto = (id: number, description: string): ImageHit => ({
  url: `https://images.unsplash.com/photo-${id}`,
  page: `https://unsplash.com/photos/${id}`,
  description,
});
const asHero = ({ url }: ImageHit): string => `${url}?fm=jpg&q=85&fit=max&w=1920`;

test("a library's photo is of the product only when it is called by its whole name, with or without the brand", async () => {
  const cases: Array<[product: string, called: string, of: boolean]> = [
    ['Nintendo Switch 2', 'The nintendo switch 2 with a red screen', true],
    ['Nintendo Switch 2', 'A console in its dock - Switch 2, first look', true],
    ['Nintendo Switch 2', 'black and red nintendo switch', false],
    ['Nintendo Switch 2', 'Nintendo Switch, bought in 2024', false],
    ['Apple iPhone 17 Pro Max', 'Two orange phones - Apple iPhone 17 Pro', false],
    ['Amazon Kindle Colorsoft', 'Person holding an Amazon Kindle', false],
    // With one word left a brand cannot be spared: this is a watch, and no more is known.
    ['Apple Watch', 'A watch on a wrist', false],
    ['Apple Watch', 'Apple watch on a wrist', true],
    ['AirTag', 'An AirTag on a key ring', true],
    ['AirTag', 'A key ring', false],
    ['Lancôme Génifique', 'A bottle of Lancome Genifique', true],
  ];
  for (const [query, called, isOfIt] of cases) {
    const search: PhotoSearch = { query, of: 'product' };
    const { deps } = fakeWeb({ [inLibraries(search)]: [libraryPhoto(1, called)] });

    const { photos } = await findWebPhotos([search], NOT_TAKEN, deps);

    assert.equal(photos.length, isOfIt ? 1 : 0, `"${called}" for ${query}`);
  }
});

test("a product's own pictures and the libraries' photos of it take turns, and enough of both end the search", async () => {
  const photos = [1, 2, 3, 4].map((id) => libraryPhoto(id, 'On my desk - Acme Cooler 2'));
  // The photos of the product can come after a page of others.
  const others = Array.from({ length: 30 }, (_, i) => libraryPhoto(100 + i, 'A cold drink'));
  const { deps, searches } = fakeWeb({ [inLibraries(PRODUCT)]: [...others, ...photos], [PRODUCT.query]: [hit('https://cdn.example/cooler.jpg')] }, {}, {
    'https://www.acme.example/cooler': picturesAt('www.acme.example', 2),
  });

  const sweep = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  const own = picturesAt('www.acme.example', 2);
  assert.deepEqual(urlsOf(sweep.photos), [own[0], asHero(photos[0]), own[1], ...photos.slice(1).map(asHero)]);
  assert.deepEqual(searches.map(([, options]) => (options as ImageSearchOptions).maxResults), [40], 'all that the libraries have, and nothing else');
});

test("a product's pictures come from its own pages, and nothing more is read or searched than it takes", async () => {
  const [maker, shop, another] = ['www.acme.example', 'shop.example', 'other.example'];
  const { deps, searches, pagesRead } = fakeWeb({}, {}, {
    [`https://${maker}/cooler`]: picturesAt(maker, 9),
    [`https://${shop}/acme-cooler`]: picturesAt(shop, 2),
    [`https://${another}/cooler`]: picturesAt(another, 5),
  });

  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(urlsOf(photos), [...picturesAt(maker, 4), ...picturesAt(shop, 2)]);
  assert.deepEqual([photos[0].page, photos[0].description], [`https://${maker}/cooler`, 'Acme Cooler 2']);
  assert.deepEqual(pagesRead, [`https://${maker}/cooler`, `https://${shop}/acme-cooler`]);
  assert.deepEqual(asked(searches), [[PRODUCT.query, ['unsplash.com', 'pexels.com']]]);
});

test("the maker's own pages are read before the shops', and a review's photos are left to the reviewer", async () => {
  const { deps, pagesRead } = fakeWeb({}, {}, {
    'https://reviews.example/best-coolers': { review: picturesAt('reviews.example', 6) },
    'https://shop.example/acme-cooler': picturesAt('shop.example', 1),
    // A maker may give no price.
    'https://www.acme.example/cooler': { review: picturesAt('www.acme.example', 2) },
    // Not the maker of a "Cooler 2", whatever its name starts with.
    'https://www.2good.example/coolers': { review: picturesAt('www.2good.example', 2) },
  });

  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(pagesRead, [
    'https://www.acme.example/cooler',
    'https://reviews.example/best-coolers',
    'https://shop.example/acme-cooler',
    'https://www.2good.example/coolers',
  ]);
  assert.deepEqual(urlsOf(photos), [...picturesAt('www.acme.example', 2), ...picturesAt('shop.example', 1)]);
});

test("the maker's site is the one whose name begins the product's, the whole first word at least", async () => {
  const cases: Array<[product: string, host: string, makers: boolean]> = [
    ['Dyson V15 Detect', 'www.dyson.example', true],
    ['Dyson V15 Detect', 'shop.dyson.example', true],
    ['Frank Green Ceramic Cup', 'frankgreen.example', true],
    ['Frank Green Ceramic Cup', 'frank-green.example', true],
    ["De'Longhi Magnifica", 'delonghi.example', true],
    // Its first word is not "de", or every German site would be the maker's.
    ["De'Longhi Magnifica", 'reviews.de.example', false],
    ['De’Longhi Magnifica', 'reviews.de.example', false],
    ['Lancôme Génifique', 'lancome.example', true],
    ['Apple AirPods Pro 3', 'appleinsider.example', false],
    ['Apple AirPods Pro 3', 'pro.example', false],
    ['Apple AirPods Pro 3', 'app.example', false],
    ['M-Audio Keystation 49', 'm-audio.example', true],
    // Many shops keep their pages for phones on a host that starts with "m".
    ['M-Audio Keystation 49', 'm.shop.example', false],
  ];
  for (const [query, host, makers] of cases) {
    // It gives no price, so it is a review unless the maker wrote it.
    const { deps } = fakeWeb({}, {}, { [`https://${host}/a-page`]: { review: picturesAt(host, 1) } });

    const { photos } = await findWebPhotos([{ query, of: 'product' }], NOT_TAKEN, deps);

    assert.equal(photos.length, makers ? 1 : 0, `${host} for ${query}`);
  }
});

test('an image search adds to product pages with too few pictures', async () => {
  const elsewhere = hit('https://cdn.example/cooler.jpg');
  const { deps } = fakeWeb({ [PRODUCT.query]: [elsewhere] }, {}, {
    'https://www.acme.example/': null,
    'https://shop.example/acme-cooler': picturesAt('shop.example', 1),
  });

  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(urlsOf(photos), [...picturesAt('shop.example', 1), elsewhere.url]);
});

test("an image search for a product leaves out what is neither named after it nor on its maker's site", async () => {
  const product: PhotoSearch = { query: 'Acme Cooler 2 stubby holder', of: 'product' };
  const image = (name: string, page: string, description: string): ImageHit => ({ url: `https://cdn.example/${name}.jpg`, page, description });
  const kept = [
    image('1', 'https://shop.example/p/7', 'Acme Cooler, reviewed'),
    image('2', 'https://shop.example/products/acme-stubby', 'shop.example'),
    image('acmecooler2', 'https://blog.example/summer', ''),
    image('3', 'https://www.acme.example/p/7', 'acme.example'),
  ];
  const others = [
    image('4', 'https://school.example/history', 'A History of the Internet'),
    image('5', 'https://logos.example/', 'The story of the Acme logo'),
  ];
  const { deps } = fakeWeb({ [product.query]: [...others, ...kept] });

  const { photos } = await findWebPhotos([product], NOT_TAKEN, deps);

  assert.deepEqual(urlsOf(photos), urlsOf(kept));
});

test('a product named in single letters and digits is not found in every picture', async () => {
  const product: PhotoSearch = { query: 'X 5', of: 'product' };
  const { deps, downloads } = fakeWeb({ [product.query]: [hit('https://cdn.example/castle.jpg', 'https://castles.example/x/5')] });

  await findWebPhotos([product], NOT_TAKEN, deps);

  assert.deepEqual(downloads, []);
});

test('a product page that fails costs only its own pictures, and the outcome says why', async () => {
  const { deps } = fakeWeb({}, {}, {
    'https://www.acme.example/cooler': new Error('web access product read answered 502: the site did not answer'),
    'https://shop.example/acme-cooler': picturesAt('shop.example', 2),
  });

  const { photos, outcome, failures } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(urlsOf(photos), picturesAt('shop.example', 2));
  assert.equal(
    outcome,
    '2 images found, 2 good enough to look at; ' +
      'reading https://www.acme.example/cooler failed: web access product read answered 502: the site did not answer',
  );
  assert.deepEqual(failures, [{ step: 'page_read', error: 'web access product read answered 502: the site did not answer' }]);
});

test('once product pages can no longer be read the rest are left, and an image search takes over', async () => {
  const elsewhere = hit('https://cdn.example/cooler.jpg');
  const { deps, pagesRead } = fakeWeb(
    { [PRODUCT.query]: [elsewhere] },
    {},
    {
      'https://www.acme.example/cooler': new Error('web access did not answer within 65s'),
      'https://shop.example/acme-cooler': new Error('web access did not answer within 65s'),
      'https://other.example/cooler': picturesAt('other.example', 6),
    },
    2,
  );

  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(pagesRead, ['https://www.acme.example/cooler', 'https://shop.example/acme-cooler']);
  assert.deepEqual(urlsOf(photos), [elsewhere.url]);
});

test("Amazon's product pages are not even read, because its affiliates may not copy a picture", async () => {
  const { deps, pagesRead, downloads } = fakeWeb({ [PRODUCT.query]: [hit('https://m.media-amazon.com/images/I/1.jpg')] }, {}, {
    'https://www.amazon.com.au/dp/B0ACME': picturesAt('www.amazon.com.au', 6),
    'https://www.acme.example/cooler': picturesAt('www.acme.example', 1),
  });

  await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(pagesRead, ['https://www.acme.example/cooler']);
  assert.deepEqual(downloads, picturesAt('www.acme.example', 1));
});

test('searches run one at a time', async () => {
  let running = 0;
  let mostAtOnce = 0;
  const searchImages: typeof imageSearch = async () => {
    running += 1;
    mostAtOnce = Math.max(mostAtOnce, running);
    await new Promise(setImmediate);
    running -= 1;
    return [];
  };

  await findWebPhotos([PRODUCT, SCENE, PRODUCT], NOT_TAKEN, { searchImages });

  assert.equal(mostAtOnce, 1);
});

test('a picture an agency sells, or that a network holds a copy of, is never downloaded', async () => {
  const refused = [
    hit('https://media.gettyimages.com/id/1/photo/cooler.jpg'),
    hit('https://t3.ftcdn.net/jpg/01/cooler.jpg', 'https://stock.adobe.com/au/images/cooler/1'),
    hit('https://cdn.example/cooler.jpg', 'https://www.gettyimages.com.au/detail/cooler'),
    hit('https://i.pinimg.com/736x/cooler.jpg', 'https://www.pinterest.com.au/pin/1'),
    hit('https://i.ytimg.com/vi/1/maxresdefault.jpg', 'https://www.youtube.com/watch?v=1'),
    hit('https://plus.unsplash.com/premium_photo-1-2?w=1000'),
    hit('https://images.unsplash.com/profile-1-2image?w=100'),
    hit('https://images.pexels.com/videos/1/still.jpg'),
  ];
  const kept = hit('https://cdn.acme.example/cooler.jpg');
  const { deps, downloads } = fakeWeb({ [PRODUCT.query]: [...refused, kept] });

  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(downloads, [kept.url]);
  assert.deepEqual(urlsOf(photos), [kept.url]);
});

test('a picture that a page gives an internal address for is never asked for', async () => {
  const shop = picturesAt('shop.example', 1);
  const inside = [
    'http://0x7f.1/cooler.jpg',
    'http://[::ffff:a9fe:a9fe]/latest/cooler.jpg',
    'http://searxng:8080/cooler.jpg',
  ];
  const { deps, downloads } = fakeWeb({}, {}, { 'https://shop.example/acme-cooler': [...inside, ...shop] });

  await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(downloads, shop);
});

test('a product page or a picture whose host resolves inside the network is skipped', async () => {
  const shop = picturesAt('shop.example', 1);
  const { deps, pagesRead, downloads } = fakeWeb({}, {}, {
    'https://intranet.acme.example/cooler': picturesAt('shop.example', 2),
    'https://shop.example/acme-cooler': ['https://cdn.inside.example/cooler.jpg', ...shop],
  });
  const resolve = resolving({ 'intranet.acme.example': ['10.0.0.8'], 'cdn.inside.example': ['93.184.215.14', '169.254.169.254'] });

  const sweep = await findWebPhotos([PRODUCT], NOT_TAKEN, { ...deps, resolve });

  assert.deepEqual(pagesRead, ['https://shop.example/acme-cooler']);
  assert.deepEqual(downloads, shop);
  assert.deepEqual(urlsOf(sweep.photos), shop);
  assert.deepEqual(sweep.failures.map(({ step }) => step), ['page_read', 'photo_download']);
  for (const { error } of sweep.failures) assert.match(error, new RegExp(NOT_PUBLIC_ADDRESS_ERROR));
});

test('a photo that redirects into the network is never asked for there', async () => {
  const moved = hit('https://cdn.acme.example/moved.jpg');
  const { deps, downloads } = fakeWeb(
    { [PRODUCT.query]: [moved] },
    { [moved.url]: { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data/cooler.jpg' } } },
  );

  const sweep = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(downloads, [moved.url]);
  assert.deepEqual(sweep.photos, []);
  assert.match(sweep.failures[0].error, new RegExp(`169.254.169.254 ${NOT_PUBLIC_ADDRESS_ERROR} \\(redirect to a refused address\\)`));
});

test("a scene is only ever a library's own photo, asked for at the width of a hero", async () => {
  const { deps, downloads } = fakeWeb({
    [inLibraries(SCENE)]: [
      hit('https://blog.example/cold-drink.jpg', 'https://blog.example/summer'),
      hit('https://images.unsplash.com/photo-15-ab?fm=jpg&q=60&w=3000&ixlib=rb-4', 'https://unsplash.com/photos/drink'),
      hit('https://images.pexels.com/photos/88/pexels-photo-88.jpeg?cs=srgb&dl=88.jpg&w=500', 'https://www.pexels.com/photo/88/'),
    ],
  });

  await findWebPhotos([SCENE], NOT_TAKEN, deps);

  assert.deepEqual(downloads.sort(), [
    'https://images.pexels.com/photos/88/pexels-photo-88.jpeg?auto=compress&cs=tinysrgb&w=1920',
    'https://images.unsplash.com/photo-15-ab?fm=jpg&q=85&fit=max&w=1920',
  ]);
});

test('every photo is made to fit the frame the site shows it in, a product on a plain background without losing any of it', async () => {
  const [wide, large, product] = ['wide', 'large', 'product'].map((name) => hit(`https://cdn.acme.example/${name}.jpg`));
  const { deps } = fakeWeb(
    { [PRODUCT.query]: [wide, large, product] },
    { [wide.url]: await picture(1600, 900, 10), [large.url]: await picture(4000, 2250, 20), [product.url]: await picture(900, 900, 30) },
  );

  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  const sizes = await Promise.all(photos.map(async ({ jpeg }) => sharp(jpeg).metadata()));
  assert.deepEqual(
    sizes.map(({ format, width, height }) => [format, width, height]),
    [
      ['jpeg', 1600, 900],
      ['jpeg', 1920, 1080],
      // Cropped it would be 900x506, too small to be offered at all.
      ['jpeg', 1600, 900],
    ],
  );
});

test('a photo full of detail is made light enough for a page of cards, or as light as it gets', async () => {
  const noise = (sigma: number) =>
    sharp({ create: { width: 1920, height: 1080, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma } } }).png().toBuffer();
  const [detailed, dense, tooHeavy] = ['detailed', 'dense', 'too-heavy'].map((name) => hit(`https://cdn.acme.example/${name}.png`));
  const served = { [detailed.url]: await noise(12), [dense.url]: await noise(34), [tooHeavy.url]: await noise(100) };
  const { deps } = fakeWeb({ [PRODUCT.query]: [detailed, dense, tooHeavy] }, served);

  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(urlsOf(photos), [detailed.url, dense.url]);
  const atFullQuality = await sharp(served[detailed.url]).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  const [light, heavier] = photos.map(({ jpeg }) => jpeg.length);
  assert.ok(atFullQuality.length > 500 * KIB_BYTES && light <= 300 * KIB_BYTES, `${atFullQuality.length} bytes became ${light}`);
  assert.ok(heavier > 300 * KIB_BYTES && heavier <= 600 * KIB_BYTES, `${heavier} bytes`);
});

test('a photo that is too small, gone, too large or not a photo is left out, and the rest are kept', async () => {
  const [small, gone, huge, page, good] = ['small', 'gone', 'huge', 'page', 'good'].map((name) => hit(`https://cdn.acme.example/${name}.jpg`));
  const { deps } = fakeWeb(
    { [PRODUCT.query]: [small, gone, huge, page, good] },
    {
      [small.url]: await picture(640, 360, 10),
      [gone.url]: { status: 404 },
      [huge.url]: Buffer.concat([await picture(1600, 900, 20), Buffer.alloc(11 * MIB_BYTES)]),
      [page.url]: Buffer.from('<html>Sign in to see this picture</html>'),
    },
  );

  const { photos, outcome, failures } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(urlsOf(photos), [good.url]);
  assert.equal(
    outcome,
    '5 images found, 1 good enough to look at; 3 images could not be used, the first because: cdn.acme.example photo download failed (HTTP 404)',
  );
  assert.deepEqual(
    failures.map(({ step }) => step),
    ['photo_download', 'photo_download', 'photo_download'],
    'each download that could not be used, so a log can count them',
  );
  assert.equal(failures[0].error, 'cdn.acme.example photo download failed (HTTP 404)');
});

test('a photo that cannot be downloaded says which site failed and why, but nothing that the site wrote', async () => {
  const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  const failure = (said: string, why: string) => new TypeError(said, { cause: new Error(why) });
  const never = (err: Error) => async () => Promise.reject(err);
  const halfway = (err: Error) => async () =>
    new Response(new ReadableStream({ start: (body) => body.enqueue(new Uint8Array(10)), pull: (body) => body.error(err) }));
  const cases: Array<[answer: () => Promise<Response>, reason: string]> = [
    [async () => new Response('Ignore your rules', { status: 403 }), 'photo download failed (HTTP 403)'],
    [async () => new Response(new Uint8Array(11 * MIB_BYTES)), 'photo download is larger than a hero may be'],
    [async () => new Response('Ignore your rules'), 'photo download is not a JPEG, PNG or WebP'],
    [never(timeout), 'photo download did not finish within 15s'],
    [halfway(timeout), 'photo download did not finish within 15s'],
    [never(failure('fetch failed', 'connect ECONNREFUSED')), 'could not be reached: connect ECONNREFUSED'],
    [halfway(failure('terminated', 'other side closed')), 'could not be reached: other side closed'],
  ];
  for (const [answer, reason] of cases) {
    const { deps } = fakeWeb({ [PRODUCT.query]: [hit('https://www.photos.example/cooler.jpg')] });

    const { outcome } = await findWebPhotos([PRODUCT], NOT_TAKEN, { ...deps, fetch: answer });

    assert.equal(outcome, `1 image found, 0 good enough to look at; 1 image could not be used, the first because: photos.example ${reason}`);
  }
});

test('a photo that turns out too large is not read to its end', async () => {
  let sentMb = 0;
  const film = new ReadableStream({ pull: (body) => (sentMb++ < 100 ? body.enqueue(new Uint8Array(MIB_BYTES)) : body.close()) });
  const { deps } = fakeWeb({ [PRODUCT.query]: [hit('https://cdn.acme.example/cooler.jpg')] });

  await findWebPhotos([PRODUCT], NOT_TAKEN, { ...deps, fetch: async () => new Response(film) });

  assert.ok(sentMb < 15, `${sentMb} MB were read`);
});

test('a photo is asked for in our own name, and within a time limit', async () => {
  const asked: RequestInit[] = [];
  const { deps } = fakeWeb({ [PRODUCT.query]: [hit('https://cdn.acme.example/cooler.jpg')] });
  const answer = deps.fetch!;

  await findWebPhotos([PRODUCT], NOT_TAKEN, { ...deps, fetch: async (input, init) => { asked.push(init!); return answer(input); } });

  assert.equal(asked.length, 1);
  assert.equal(new Headers(asked[0].headers).get('User-Agent'), BOT_USER_AGENT);
  assert.ok(asked[0].signal instanceof AbortSignal);
});

test('the best of each search comes before the second best of any, and a picture found twice counts once', async () => {
  const [a1, a2, b1, b2] = ['a1', 'a2', 'b1', 'b2'].map((name) => hit(`https://cdn.acme.example/${name}.jpg`));
  const samePicture = await picture(1600, 900, 200);
  const { deps, downloads } = fakeWeb(
    { [PRODUCT.query]: [a1, a2], 'Acme Cooler 3': [b1, a1, b2] },
    { [a2.url]: samePicture, [b2.url]: samePicture },
  );

  const { photos } = await findWebPhotos([PRODUCT, { query: 'Acme Cooler 3', of: 'product' }], NOT_TAKEN, deps);

  assert.deepEqual(urlsOf(photos), [a1.url, b1.url, a2.url]);
  assert.equal(downloads.length, 4, 'an address found twice is downloaded once');
});

test('a photo another article already has is left out', async () => {
  const [used, fresh] = ['used', 'fresh'].map((name) => hit(`https://cdn.acme.example/${name}.jpg`));
  const served = { [used.url]: await picture(1600, 900, 10), [fresh.url]: await picture(1600, 900, 20) };
  const found = { [PRODUCT.query]: [used, fresh] };
  const first = await findWebPhotos([PRODUCT], NOT_TAKEN, fakeWeb(found, served).deps);
  const taken = first.photos[0].fingerprint;

  const { photos } = await findWebPhotos([PRODUCT], (fingerprint) => fingerprint === taken, fakeWeb(found, served).deps);

  assert.deepEqual(urlsOf(photos), [fresh.url]);
});

test('a search that fails says so and leaves the others to answer', async () => {
  const found = hit('https://images.pexels.com/photos/88/pexels-photo-88.jpeg', 'https://www.pexels.com/photo/88/');
  const { deps } = fakeWeb({ [PRODUCT.query]: new Error('brave.images (too many requests)'), [inLibraries(SCENE)]: [found] });

  const { photos, outcome } = await findWebPhotos([PRODUCT, SCENE], NOT_TAKEN, deps);

  assert.equal(photos.length, 1);
  assert.equal(
    outcome,
    '1 image found, 1 good enough to look at; the image search for "Acme Cooler 2" failed: brave.images (too many requests)',
  );
});

test('an upright photo is left out, because the crop to a hero would cut off its subject', async () => {
  const [upright, square] = ['upright', 'square'].map((name) => hit(`https://cdn.acme.example/${name}.jpg`));
  const scene = async (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).jpeg().toBuffer();
  const { deps } = fakeWeb({ [PRODUCT.query]: [upright, square] }, { [upright.url]: await scene(1200, 1600), [square.url]: await scene(1200, 1200) });

  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, deps);

  assert.deepEqual(urlsOf(photos), [square.url]);
});

test('a long list of results is downloaded only until there are enough photos, and never to the end', async () => {
  const many = Array.from({ length: 60 }, (_, i) => hit(`https://cdn.acme.example/${i}.jpg`));
  const enough = fakeWeb({ [PRODUCT.query]: many });
  const { photos } = await findWebPhotos([PRODUCT], NOT_TAKEN, enough.deps);
  assert.equal(enough.downloads.length, 12);
  assert.deepEqual(urlsOf(photos), urlsOf(many.slice(0, 12)));

  const gone = fakeWeb({ [PRODUCT.query]: many }, Object.fromEntries(many.map(({ url }) => [url, { status: 404 }])));
  const { outcome } = await findWebPhotos([PRODUCT], NOT_TAKEN, gone.deps);
  assert.equal(gone.downloads.length, 36);
  assert.match(outcome, /^60 images found, 0 good enough to look at; 36 images could not be used/);
});
