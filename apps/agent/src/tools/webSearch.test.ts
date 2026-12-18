// The agent's one search client. What it promises its callers: SearXNG's
// results in the shapes the stages read, and a failed search that comes back
// empty rather than failing a stage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureConsole } from '../lib/captureConsole.js';
import { MissingConfigError } from '../lib/missingConfigError.js';
import { formatSearches, imageSearch, readSerp, webSearch, webSearchMany } from './webSearch.js';
import { fakeSearchService } from './webSearchFake.js';

const SEARXNG = 'http://searxng:8080';

test('web results come back as ranked hits, capped, with malformed results skipped', async () => {
  const service = fakeSearchService({
    'sony xm6 battery': {
      results: [
        { url: 'https://sony.com/xm6', title: 'WH-1000XM6', content: '30 hours with ANC on.', engine: 'google' },
        { title: 'no url, so no hit' },
        { url: 'https://rtings.com/xm6', content: 'Measured 32 hours.' },
        { url: 'https://example.com/third', title: 'Third', content: 'Past the cap.' },
      ],
    },
  });

  const hits = await webSearch('sony xm6 battery', 2, { searxngUrl: SEARXNG, fetch: service.fetch });

  assert.deepEqual(hits, [
    { title: 'WH-1000XM6', url: 'https://sony.com/xm6', content: '30 hours with ANC on.' },
    { title: '', url: 'https://rtings.com/xm6', content: 'Measured 32 hours.' },
  ]);
  const [request] = service.requested;
  assert.equal(`${request.origin}${request.pathname}`, 'http://searxng:8080/search');
  assert.equal(request.searchParams.get('q'), 'sony xm6 battery');
  assert.equal(request.searchParams.get('format'), 'json');
  assert.equal(request.searchParams.get('categories'), 'general');
});

test('image results come back as the full image URL and its title', async () => {
  const service = fakeSearchService({
    'air fryer': {
      results: [
        { url: 'https://shop.example/page', img_src: 'https://cdn.example/fryer.jpg', thumbnail_src: 'https://cdn.example/t.jpg', title: 'Ninja air fryer' },
        { url: 'https://shop.example/inline', img_src: 'data:image/png;base64,AAAA', title: 'Inline image' },
        { img_src: '//images.example/basket.png' },
        { url: 'https://shop.example/no-image', title: 'No image at all' },
      ],
    },
  });

  const hits = await imageSearch('air fryer', 8, { searxngUrl: SEARXNG, fetch: service.fetch });

  assert.deepEqual(hits, [
    { url: 'https://cdn.example/fryer.jpg', description: 'Ninja air fryer' },
    { url: 'https://images.example/basket.png', description: '' },
  ]);
  assert.equal(service.requested[0].searchParams.get('categories'), 'images');
});

test('a search that errors, times out or answers without JSON comes back empty for its query only', async () => {
  const service = fakeSearchService({
    ok: { results: [{ url: 'https://ok.example', title: 'Ok', content: 'fine' }] },
    refused: { status: 503, body: 'engines are rate limited' },
    slow: { timeout: true },
    html: { rawBody: '<html>Too many requests</html>' },
    shapeless: { status: 200, body: '{"answers": []}' },
  });
  const output = captureConsole(['warn']);
  try {
    const searches = await webSearchMany(['ok', 'refused', 'slow', 'html', 'shapeless'], 6, {
      searxngUrl: SEARXNG,
      fetch: service.fetch,
    });
    assert.deepEqual(searches, [
      { query: 'ok', results: [{ title: 'Ok', url: 'https://ok.example', content: 'fine' }] },
      { query: 'refused', results: [] },
      { query: 'slow', results: [] },
      { query: 'html', results: [] },
      { query: 'shapeless', results: [] },
    ]);
  } finally {
    output.restore();
  }
  assert.equal(output.lines.length, 1);
  assert.match(output.lines[0], /web_search_failed/);
});

test('a failed search says which service failed and how', async () => {
  const service = fakeSearchService({
    refused: { status: 503, body: 'engines are rate limited' },
    slow: { timeout: true },
    html: { rawBody: '<html>Too many requests</html>' },
  });
  const deps = { searxngUrl: SEARXNG, fetch: service.fetch };

  await assert.rejects(readSerp('refused', 6, deps), {
    name: 'HttpStatusError',
    message: 'SearXNG general search failed (HTTP 503): engines are rate limited',
  });
  await assert.rejects(readSerp('slow', 6, deps), { message: 'SearXNG general search did not answer within 15s' });
  await assert.rejects(readSerp('html', 6, deps), { message: 'SearXNG general search answered with something other than JSON' });
});

test('without SEARXNG_URL every search fails closed, naming the setting', async () => {
  const service = fakeSearchService();
  const missing = (err: unknown) => err instanceof MissingConfigError && err.setting === 'SEARXNG_URL' && /SEARXNG_URL/.test(err.message);

  await assert.rejects(webSearch('anything', 6, { searxngUrl: '', fetch: service.fetch }), missing);
  await assert.rejects(imageSearch('anything', 8, { searxngUrl: '', fetch: service.fetch }), missing);
  assert.equal(service.requested.length, 0);
});

test('a page read beside a snippet reaches the evidence listing', () => {
  const listing = formatSearches([
    {
      query: 'xm6 battery',
      results: [
        { title: 'Read', url: 'https://a.example', content: 'snippet a', pageText: 'The full page says 30 hours.' },
        { title: 'Snippet only', url: 'https://b.example', content: 'snippet b' },
      ],
    },
  ]);
  assert.equal(
    listing,
    [
      '### Search: "xm6 battery"',
      '- Read',
      '  URL: https://a.example',
      '  snippet a',
      '  Page text: The full page says 30 hours.',
      '- Snippet only',
      '  URL: https://b.example',
      '  snippet b',
    ].join('\n'),
  );
});
