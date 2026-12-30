import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyPostArt,
  parsePostArtManifest,
  POST_ART_MAX_BYTES,
  POST_ART_TIMEOUT_MS,
  postArtAlt,
  type ArtSource,
  type PostArtDeps,
} from './post-art.ts';

const PICTURE = new Uint8Array([1, 2, 3, 4]);

function post(slug: string, heroImage: string | null = `https://store.example/peakodds/${slug}.png`): ArtSource {
  return { editionId: 'au', slug, heroImage };
}

/** A copy run whose downloads `answer` gives, recording what was fetched, saved and warned about. */
function copyRun(answer: (url: string) => Promise<Response>, deps: Partial<PostArtDeps> = {}) {
  const fetched: { url: string; signal: AbortSignal | null | undefined }[] = [];
  const written = new Map<string, Uint8Array>();
  const warnings: string[] = [];
  const run = (posts: readonly ArtSource[]) =>
    copyPostArt(posts, {
      fetch: async (input, init) => {
        fetched.push({ url: String(input), signal: init?.signal });
        return answer(String(input));
      },
      measure: async () => ({ width: 1600, height: 960 }),
      write: async (href, bytes) => {
        written.set(href, bytes);
      },
      warn: (line) => warnings.push(line),
      ...deps,
    });
  return { run, fetched, written, warnings };
}

const picture = (type = 'image/png', body: BodyInit = PICTURE) =>
  new Response(body, { status: 200, headers: { 'content-type': type } });

test("each post's art is copied to /art/<edition>/<slug> with its size, every download bounded by a timeout", async () => {
  const copy = copyRun(async (url) => picture(url.endsWith('b.png') ? 'image/jpeg; charset=binary' : 'image/png'));

  const manifest = await copy.run([post('a'), post('b'), post('no-art', null)]);

  assert.deepEqual(manifest, {
    'au/a': { href: '/art/au/a.png', width: 1600, height: 960 },
    'au/b': { href: '/art/au/b.jpg', width: 1600, height: 960 },
  });
  assert.deepEqual([...copy.written.keys()], ['/art/au/a.png', '/art/au/b.jpg']);
  assert.deepEqual(copy.written.get('/art/au/a.png'), PICTURE);
  assert.deepEqual(copy.fetched.map(({ url }) => url), ['https://store.example/peakodds/a.png', 'https://store.example/peakodds/b.png']);
  assert.ok(copy.fetched.every(({ signal }) => signal instanceof AbortSignal));
  assert.deepEqual(copy.warnings, []);
});

test('a post whose art cannot be copied is named and left out, and the others are still copied', async () => {
  const answers: Record<string, () => Promise<Response>> = {
    missing: async () => new Response('{"error":"not found"}', { status: 404 }),
    page: async () => picture('text/html', '<html>sign in</html>'),
    vector: async () => picture('image/svg+xml', '<svg onload="alert(1)"/>'),
    declared: async () =>
      new Response(PICTURE, { headers: { 'content-type': 'image/png', 'content-length': String(POST_ART_MAX_BYTES + 1) } }),
    streamed: async () => picture('image/png', new Uint8Array(POST_ART_MAX_BYTES + 1)),
    slow: async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
    good: async () => picture(),
  };
  const copy = copyRun(async (url) => answers[url.split('/').at(-1)!.replace('.png', '')]());

  const manifest = await copy.run(['missing', 'page', 'vector', 'declared', 'streamed', 'slow', 'good'].map((slug) => post(slug)));

  assert.deepEqual(Object.keys(manifest), ['au/good']);
  assert.deepEqual(copy.warnings, [
    'art for au/missing not copied, so it shows the sport glyph: Image store art download failed (HTTP 404): {"error":"not found"}',
    "art for au/page not copied, so it shows the sport glyph: Image store art download answered 'text/html', not a JPEG, PNG, WebP, AVIF or GIF picture",
    "art for au/vector not copied, so it shows the sport glyph: Image store art download answered 'image/svg+xml', not a JPEG, PNG, WebP, AVIF or GIF picture",
    `art for au/declared not copied, so it shows the sport glyph: Image store art download is over the ${POST_ART_MAX_BYTES} byte limit`,
    `art for au/streamed not copied, so it shows the sport glyph: Image store art download is over the ${POST_ART_MAX_BYTES} byte limit`,
    `art for au/slow not copied, so it shows the sport glyph: Image store did not answer the art download within ${POST_ART_TIMEOUT_MS} ms`,
  ]);
  assert.deepEqual([...copy.written.keys()], ['/art/au/good.png']);
});

test('bytes that are not a readable picture, or an address that is not on the web, are not copied', async () => {
  const copy = copyRun(async () => picture(), {
    measure: async () => {
      throw new Error('Input buffer contains unsupported image format');
    },
  });

  const manifest = await copy.run([post('broken'), post('local', 'file:///etc/passwd')]);

  assert.deepEqual(manifest, {});
  assert.deepEqual(copy.warnings, [
    'art for au/broken not copied, so it shows the sport glyph: Input buffer contains unsupported image format',
    "art for au/local not copied, so it shows the sport glyph: heroImage 'file:///etc/passwd' is not an http or https address",
  ]);
  assert.equal(copy.fetched.length, 1);
  assert.equal(copy.written.size, 0);
});

test('the alt text names the art an AI illustration once, or names its sport when the post gives none', () => {
  assert.equal(postArtAlt('AI illustration: a batter under an umbrella', 'Cricket'), 'AI illustration: a batter under an umbrella');
  assert.equal(postArtAlt('ai illustration:a batter', 'Cricket'), 'AI illustration: a batter');
  assert.equal(postArtAlt('a batter under an umbrella', 'Cricket'), 'AI illustration: a batter under an umbrella');
  assert.equal(postArtAlt('  ', 'Cricket'), 'AI illustration of cricket');
  assert.equal(postArtAlt('AI illustration: ', 'NRL'), 'AI illustration of NRL');
});

test('a manifest entry that is not a copied picture is dropped', () => {
  const good = { href: '/art/au/a.png', width: 10, height: 6 };
  assert.deepEqual(
    parsePostArtManifest({
      'au/a': good,
      'au/b': { href: 'https://store.example/b.png', width: 10, height: 6 },
      'au/c': { href: '/art/au/c.png', width: 0, height: 6 },
      'au/d': null,
    }),
    { 'au/a': good },
  );
  assert.deepEqual(parsePostArtManifest(['au/a']), {});
});
