// The agent's one search client. What it promises its callers: results in the
// shapes the stages read, whichever service answers, and a failed search that comes back
// empty rather than failing a stage.
import '../lib/testOffline.js';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { captureConsole } from '../lib/captureConsole.js';
import { MissingConfigError } from '../lib/missingConfigError.js';
import { withEnv } from '../lib/testEnv.js';
import { createWebAccess } from './webAccess.js';
import { fakeWebAccess, found, paceReached, unreachable, type WebAccessCall, type WebAccessReply } from './webAccessFake.js';
import {
  formatSearches,
  formatSerps,
  imageSearch,
  isSearchService,
  isWebAccessTrouble,
  periodNamedIn,
  recentWebSearchMany,
  SEARCH_SERVICES,
  WEB_ACCESS_TROUBLES,
  webSearch,
  webSearchMany,
} from './webSearch.js';
import { type FakeSearchAnswer, fakeSearchService } from './webSearchFake.js';

const SEARXNG = 'http://searxng:8080';
const WEB_ACCESS = { url: 'https://web-access.example', token: 'a-token-only-the-tests-know' };
const ON_NO_SITE = 'http:///url?opi=89978449&q=CAESUgHEIkXX';
const LIBRARIES = [
  { site: 'unsplash.com', engine: 'unsplash' },
  { site: 'pexels.com', engine: 'pexels' },
];

function bothServices(
  answer: (call: WebAccessCall) => WebAccessReply | Promise<WebAccessReply>,
  searxngAnswers: Record<string, FakeSearchAnswer> = {},
  startsAt = '2026-12-26T00:05:00Z',
) {
  let clock = Date.parse(startsAt);
  const waits: number[] = [];
  const now = () => clock;
  const service = fakeWebAccess(answer);
  const searxng = fakeSearchService(searxngAnswers);
  const deps = {
    webAccess: createWebAccess({ ...WEB_ACCESS, fetch: service.fetch, now }),
    searxngUrl: SEARXNG,
    fetch: searxng.fetch,
    now,
    sleep: async (ms: number) => {
      waits.push(ms);
      clock += ms;
    },
  };
  return { deps, service, searxng, waits };
}

function resultFor(name: string) {
  return { title: name, url: `https://${name}.example/`, snippet: `about ${name}` };
}

function hitFor(name: string) {
  return { title: name, url: `https://${name}.example/`, content: `about ${name}` };
}

async function loggedBy(work: () => Promise<unknown>): Promise<Array<Record<string, unknown>>> {
  const output = captureConsole(['log', 'warn']);
  try {
    await work();
  } finally {
    output.restore();
  }
  return output.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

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

test('image results come back as the full image URL, its title and caption, and the page it is on', async () => {
  const service = fakeSearchService({
    'air fryer': {
      results: [
        { url: 'https://shop.example/page', img_src: 'https://cdn.example/fryer.jpg', thumbnail_src: 'https://cdn.example/t.jpg', title: 'Ninja air fryer' },
        { url: 'https://photos.example/1', img_src: 'https://cdn.example/1.jpg', title: 'black round plastic', content: ' Ninja air fryer on my bench ' },
        { url: 'https://photos.example/2', img_src: 'https://cdn.example/2.jpg', title: '', content: 'Only a caption' },
        { url: 'https://photos.example/3', img_src: 'https://cdn.example/3.jpg', title: 'Said twice', content: 'Said twice' },
        { url: 'https://shop.example/inline', img_src: 'data:image/png;base64,AAAA', title: 'Inline image' },
        { url: 'https://shop.example/basket', img_src: '//images.example/basket.png' },
        { url: 'https://shop.example/redirect', img_src: ON_NO_SITE, title: 'On no real site' },
        { url: ON_NO_SITE, img_src: 'https://cdn.example/lost.jpg', title: 'On a page nobody can open' },
        { url: 'https://shop.example/no-image', title: 'No image at all' },
      ],
    },
  });

  const hits = await imageSearch('air fryer', {}, { searxngUrl: SEARXNG, fetch: service.fetch });

  assert.deepEqual(hits, [
    { url: 'https://cdn.example/fryer.jpg', description: 'Ninja air fryer', page: 'https://shop.example/page' },
    { url: 'https://cdn.example/1.jpg', description: 'black round plastic - Ninja air fryer on my bench', page: 'https://photos.example/1' },
    { url: 'https://cdn.example/2.jpg', description: 'Only a caption', page: 'https://photos.example/2' },
    { url: 'https://cdn.example/3.jpg', description: 'Said twice', page: 'https://photos.example/3' },
    { url: 'https://images.example/basket.png', description: '', page: 'https://shop.example/basket' },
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
      { query: 'refused', results: [], failed: true },
      { query: 'slow', results: [], failed: true },
      { query: 'html', results: [], failed: true },
      { query: 'shapeless', results: [], failed: true },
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

  await assert.rejects(webSearch('refused', 6, deps), {
    name: 'HttpStatusError',
    message: 'SearXNG general search failed (HTTP 503): engines are rate limited',
  });
  await assert.rejects(webSearch('slow', 6, deps), { message: 'SearXNG general search did not answer within 15s' });
  await assert.rejects(webSearch('html', 6, deps), { message: 'SearXNG general search answered with something other than JSON' });
});

test('an empty answer from SearXNG is a failed search only when engines did not respond', async () => {
  const service = fakeSearchService({
    refused: { results: [], unresponsive_engines: [['google', 'CAPTCHA'], ['bing', 'too many requests']] },
    partly: { results: [{ url: 'https://partly.example/' }], unresponsive_engines: [['google', 'CAPTCHA']] },
  });
  const deps = { searxngUrl: SEARXNG, fetch: service.fetch };

  await assert.rejects(webSearch('refused', 6, deps), {
    message: 'SearXNG general search found nothing, and these engines failed: google (CAPTCHA), bing (too many requests)',
  });
  assert.equal((await webSearch('partly', 6, deps)).length, 1);
  assert.deepEqual(await webSearch('no such thing', 6, deps), []);
});

test('a result whose address is on no real site is left out, and an answer with nothing else is a failed search', async () => {
  const unusable = { url: ON_NO_SITE, title: 'AFL fixture', content: 'Every round.' };
  const service = fakeSearchService({
    mixed: {
      results: [
        unusable,
        { ...unusable, url: 'http:///2026/12/22/fixture' },
        { ...unusable, url: 'http://go/v1/fixture' },
        { ...unusable, url: 'https://www.afl.com.au\u00a0' },
      ],
    },
    unusable: { results: [unusable, unusable] },
    'unusable, with an engine down': { results: [unusable, unusable], unresponsive_engines: [['bing', 'HTTP connection error']] },
  });
  const deps = { searxngUrl: SEARXNG, fetch: service.fetch };

  assert.deepEqual(await webSearch('mixed', 6, deps), [
    { title: 'AFL fixture', url: 'https://www.afl.com.au', content: 'Every round.' },
  ]);
  await assert.rejects(webSearch('unusable', 6, deps), { message: 'SearXNG general search found nothing usable in 2 results' });
  await assert.rejects(webSearch('unusable, with an engine down', 6, deps), {
    message: 'SearXNG general search found nothing usable in 2 results, and these engines failed: bing (HTTP connection error)',
  });
});

test('an image search whose results hold no image to download is a failed search too', async () => {
  const service = fakeSearchService({ 'air fryer': { results: [{ url: 'https://shop.example/air-fryer', title: 'Air fryer' }] } });

  await assert.rejects(imageSearch('air fryer', {}, { searxngUrl: SEARXNG, fetch: service.fetch }), {
    message: 'SearXNG images search found nothing usable in 1 result',
  });
});

test('a long list of engines that failed an empty search is cut short', async () => {
  const engines = Array.from({ length: 40 }, (_, i): [string, string] => [`engine${i}`, 'access denied']);
  const service = fakeSearchService({ refused: { results: [], unresponsive_engines: engines } });

  await assert.rejects(webSearch('refused', 6, { searxngUrl: SEARXNG, fetch: service.fetch }), (err: Error) => {
    assert.match(err.message, /^SearXNG general search found nothing, and these engines failed: engine0 \(access denied\), .*…$/);
    assert.ok(err.message.length < 400, err.message);
    return true;
  });
});

test('without SEARXNG_URL every search fails closed, naming the setting', async () => {
  const service = fakeSearchService();
  const missing = (err: unknown) => err instanceof MissingConfigError && err.setting === 'SEARXNG_URL' && /SEARXNG_URL/.test(err.message);

  const swept = await webSearchMany(['anything'], 6, { searxngUrl: '', fetch: service.fetch });
  assert.deepEqual(swept.map(({ failed, missing: unset }) => [failed, unset?.setting]), [[true, 'SEARXNG_URL']]);
  await assert.rejects(webSearch('anything', 6, { searxngUrl: '', fetch: service.fetch }), missing);
  await assert.rejects(imageSearch('anything', {}, { searxngUrl: '', fetch: service.fetch }), missing);
  assert.equal(service.requested.length, 0);
});

test('web access answers first, its snippets read as the hits every stage knows', async () => {
  const { deps, service, searxng } = bothServices(() =>
    found([
      { title: 'WH-1000XM6', url: 'https://sony.com/xm6', snippet: '30 hours with ANC on.', source: 'searxng', image_url: null },
      { title: 'no url, so no hit' },
      { url: 'https://rtings.com/xm6', snippet: 'Measured 32 hours.' },
      { title: 'Third', url: 'https://example.com/third', snippet: 'Past the cap.' },
    ]),
  );

  assert.deepEqual(await webSearch('sony xm6 battery', 2, deps), [
    { title: 'WH-1000XM6', url: 'https://sony.com/xm6', content: '30 hours with ANC on.' },
    { title: '', url: 'https://rtings.com/xm6', content: 'Measured 32 hours.' },
  ]);
  assert.deepEqual(
    service.calls.map(({ body }) => body),
    [{ query: 'sony xm6 battery', limit: 10, category: 'general', scope: 'web' }],
  );
  assert.equal(searxng.requested.length, 0);
});

test('web access results on no real site are left out as well, and with nothing else SearXNG is asked', async () => {
  const broken = { ...resultFor('broken'), url: ON_NO_SITE };
  const { deps } = bothServices(({ body }) => found(body.query === 'mixed' ? [broken, resultFor('fixture')] : [broken, broken]), {
    unusable: { results: [{ url: 'https://ladder.example/', title: 'ladder', content: 'about ladder' }] },
  });

  assert.deepEqual(await webSearch('mixed', 6, deps), [hitFor('fixture')]);
  const lines = await loggedBy(async () => assert.deepEqual(await webSearch('unusable', 6, deps), [hitFor('ladder')]));
  assert.equal(lines[0].error, 'web access general search found nothing usable in 2 results');
  await assert.rejects(webSearch('unusable', 6, { ...deps, searxngUrl: '' }), {
    message: 'web access general search found nothing usable in 2 results',
  });
});

test('a result keeps the day it was published, whichever service answers, and a date nobody can use costs only the date', async () => {
  const fromSearxng = (name: string, publishedDate: string) => ({
    url: `https://${name}.example/`,
    title: name,
    content: `about ${name}`,
    publishedDate,
  });
  const { deps } = bothServices(({ body }) =>
    body.query === 'fixture'
      ? found([
          { ...resultFor('dated'), published_at: '2026-12-22T00:00:00Z' },
          { ...resultFor('undated'), published_at: null },
          { ...resultFor('garbled'), published_at: 'two days ago' },
          { ...resultFor('monthly'), published_at: '2026-11' },
          { ...resultFor('still-to-come'), published_at: '2027-03-18T00:00:00Z' },
        ])
      : { status: 502, text: 'Bad Gateway' }, {
    ladder: { results: [fromSearxng('ladder', '2026-12-23T08:30:00'), fromSearxng('final', '2027-09-25T00:00:00')] },
  });

  assert.deepEqual(await webSearch('fixture', 6, deps), [
    { ...hitFor('dated'), published: '2026-12-22' },
    hitFor('undated'),
    hitFor('garbled'),
    { ...hitFor('monthly'), published: '2026-11' },
    hitFor('still-to-come'),
  ]);
  assert.deepEqual(await webSearch('ladder', 6, deps), [{ ...hitFor('ladder'), published: '2026-12-23' }, hitFor('final')]);
});

test('a result can be dated today and, once that day has begun somewhere, tomorrow, but never later', async () => {
  const days = ['2026-12-26', '2026-12-27', '2026-12-28'];
  const kept = async (at: string) => {
    const { deps } = bothServices(() => found(days.map((day) => ({ ...resultFor('fixture'), published_at: day }))), {}, at);
    return (await webSearch('fixture', 6, deps)).map(({ published }) => published);
  };

  assert.deepEqual(await kept('2026-12-26T09:59:59Z'), ['2026-12-26', undefined, undefined]);
  assert.deepEqual(await kept('2026-12-26T10:00:00Z'), ['2026-12-26', '2026-12-27', undefined]);
});

test('an image search takes the images themselves, and skips results that have none to download', async () => {
  const { deps, service } = bothServices(() =>
    found([
      { title: 'Ninja air fryer', snippet: 'On my bench', url: 'https://shop.example/page', image_url: 'https://cdn.example/fryer.jpg' },
      { title: 'No image at all', url: 'https://shop.example/no-image', image_url: null },
      { title: 'Inline image', url: 'https://shop.example/inline', image_url: 'data:image/png;base64,AAAA' },
      { title: 'Basket', url: 'https://shop.example/basket', image_url: 'https://cdn.example/basket.png' },
      { title: 'Past the cap', url: 'https://shop.example/more', image_url: 'https://cdn.example/more.png' },
    ]),
  );

  assert.deepEqual(await imageSearch('air fryer', { maxResults: 2 }, deps), [
    { url: 'https://cdn.example/fryer.jpg', description: 'Ninja air fryer - On my bench', page: 'https://shop.example/page' },
    { url: 'https://cdn.example/basket.png', description: 'Basket', page: 'https://shop.example/basket' },
  ]);
  assert.deepEqual(service.calls[0].body, { query: 'air fryer', limit: 10, category: 'images', scope: 'web' });
});

test('an image that is not one of those asked for is left out, and a service with no other has not answered', async () => {
  const image = (name: string) => ({ title: name, url: `https://${name}.example/`, image_url: `https://${name}.example/1.jpg` });
  const { deps } = bothServices(({ body }) => found(body.query === 'mixed' ? [image('logo'), image('kettle')] : [image('logo'), image('logo')]), {
    logos: { results: ['logo', 'kettle'].map((name) => ({ url: `https://${name}.example/`, img_src: `https://${name}.example/2.jpg`, title: name })) },
  });
  const search = (query: string, over = {}) => imageSearch(query, { fits: ({ description }) => description === 'kettle' }, { ...deps, ...over });

  assert.deepEqual(await search('mixed'), [{ url: 'https://kettle.example/1.jpg', description: 'kettle', page: 'https://kettle.example/' }]);
  assert.deepEqual(await search('logos'), [{ url: 'https://kettle.example/2.jpg', description: 'kettle', page: 'https://kettle.example/' }]);
  await assert.rejects(search('logos', { searxngUrl: '' }), { message: 'web access images search found nothing usable in 2 results' });
});

test("an image search kept to sites asks the sites' own searches, and nothing else once they answer", async () => {
  const photo = { url: 'https://www.pexels.com/photo/88/', img_src: 'https://images.pexels.com/photos/88/88.jpeg', title: 'Dog on tiles' };
  const { deps, service, searxng } = bothServices(() => found([]), { 'dog on tiles': { results: [photo] } });

  const hits = await imageSearch('dog on tiles', { maxResults: 20, sites: LIBRARIES }, deps);

  assert.deepEqual(hits, [{ url: photo.img_src, description: 'Dog on tiles', page: photo.url }]);
  assert.deepEqual(
    searxng.requested.map((request) => Object.fromEntries(request.searchParams)),
    [{ q: 'dog on tiles', engines: 'unsplash,pexels', format: 'json' }],
    'engines on their own: SearXNG asks every engine of a category named beside them',
  );
  assert.equal(service.calls.length, 0);
});

test("when the sites' own searches fail, web access is asked for the same sites", async () => {
  const photo = { url: 'https://unsplash.com/photos/dog', image_url: 'https://images.unsplash.com/photo-1', title: 'Dog on tiles' };
  const { deps, service } = bothServices(() => found([photo]), { 'dog on tiles': { status: 500, body: '' } });

  const hits = await imageSearch('dog on tiles', { maxResults: 20, sites: LIBRARIES }, deps);

  assert.deepEqual(hits, [{ url: photo.image_url, description: 'Dog on tiles', page: photo.url }]);
  assert.deepEqual(service.calls[0].body, {
    query: 'dog on tiles',
    limit: 20,
    category: 'images',
    scope: 'web',
    include_domains: ['unsplash.com', 'pexels.com'],
  });
});

test("SearXNG's general engines are asked last, for the same sites in the words of the query", async () => {
  const { deps, searxng } = bothServices(unreachable, { 'dog on tiles': { status: 500, body: '' } });

  await imageSearch('dog on tiles', { sites: LIBRARIES }, deps);

  assert.deepEqual(
    searxng.requested.map(({ searchParams }) => [searchParams.get('engines'), searchParams.get('categories'), searchParams.get('q')]),
    [
      ['unsplash,pexels', null, 'dog on tiles'],
      [null, 'images', 'dog on tiles (site:unsplash.com OR site:pexels.com)'],
    ],
  );
});

test('a sweep over the pace limit waits for the next minute and still fills every search', async () => {
  const queries = Array.from({ length: 17 }, (_, i) => `query${i}`);
  let room = 5;
  const { deps, service, searxng, waits } = bothServices(({ body }) => {
    if (room === 0) return paceReached('40 seconds');
    room -= 1;
    return found([resultFor(String(body.query))]);
  });
  const sleep = async (ms: number) => {
    await deps.sleep(ms);
    room = 20;
  };

  const searches = await webSearchMany(queries, 6, { ...deps, sleep });

  assert.deepEqual(
    searches,
    queries.map((query) => ({ query, results: [hitFor(query)] })),
  );
  assert.ok(waits.length > 0 && waits.every((ms) => ms === 40_000));
  assert.equal(service.calls.length, queries.length + waits.length);
  assert.equal(searxng.requested.length, 0);
});

test('a wait longer than a sweep has goes to SearXNG at once', async () => {
  const { deps, searxng, waits } = bothServices(() => paceReached('43 minutes'), {
    odds: { results: [{ url: 'https://odds.example/', title: 'odds', content: 'about odds' }] },
  });

  assert.deepEqual(await webSearchMany(['odds'], 6, deps), [{ query: 'odds', results: [hitFor('odds')] }]);
  assert.deepEqual(waits, []);
  assert.equal(searxng.requested.length, 1);
});

test('a pace limit that is never lifted ends at SearXNG', async () => {
  const { deps, service, searxng, waits } = bothServices(() => paceReached('60 seconds'), {
    odds: { results: [{ url: 'https://odds.example/', title: 'odds', content: 'about odds' }] },
  });

  assert.deepEqual(await webSearchMany(['odds'], 6, deps), [{ query: 'odds', results: [hitFor('odds')] }]);
  assert.deepEqual(waits, [60_000]);
  assert.equal(service.calls.length, 2);
  assert.equal(searxng.requested.length, 1);
});

test("a model's own search waits only a moment for the pace", async () => {
  const answers = { price: { results: [{ url: 'https://price.example/', title: 'price', content: 'about price' }] } };
  const long = bothServices(() => paceReached('11 seconds'), answers);
  assert.deepEqual(await webSearch('price', 6, long.deps), [hitFor('price')]);
  assert.deepEqual(long.waits, []);

  const replies = [paceReached('4 seconds'), found([resultFor('price')])];
  const short = bothServices(() => replies.shift() ?? unreachable(), answers);
  assert.deepEqual(await webSearch('price', 6, short.deps), [hitFor('price')]);
  assert.deepEqual(short.waits, [4_000]);
  assert.equal(short.searxng.requested.length, 0);
});

test('with the service switched off SearXNG answers every search, and the service is not asked again', async () => {
  const queries = Array.from({ length: 10 }, (_, i) => `query${i}`);
  const answers = Object.fromEntries(
    queries.map((query) => [query, { results: [{ url: `https://${query}.example/`, title: query, content: `about ${query}` }] }]),
  );
  const { deps, service, searxng } = bothServices(() => unreachable(), answers);

  let searches: unknown;
  const lines = await loggedBy(async () => {
    searches = await webSearchMany(queries, 6, deps);
  });

  assert.deepEqual(
    searches,
    queries.map((query) => ({ query, results: [hitFor(query)] })),
  );
  assert.ok(service.calls.length <= 3, `the service was asked ${service.calls.length} times`);
  assert.equal(searxng.requested.length, queries.length);
  assert.equal(lines.filter(({ message }) => message === 'web access set aside after repeated failures').length, 1);
});

test('a search service is one of the listed ones, and so is what kept web access from a search', () => {
  assert.ok(SEARCH_SERVICES.every(isSearchService));
  assert.ok(!['google', '', null].some(isSearchService));
  assert.ok(WEB_ACCESS_TROUBLES.every(isWebAccessTrouble));
  assert.ok(!['asleep', '', null].some(isWebAccessTrouble));
});

test('the log says how many searches each service answered', async () => {
  const { deps } = bothServices(({ body }) => (body.query === 'broken' ? { status: 502, text: 'Bad Gateway' } : found([])), {
    broken: { status: 503, body: 'engines are rate limited' },
  });

  const lines = await loggedBy(() => webSearchMany(['one', 'broken', 'two'], 6, deps));

  const summary = lines.find(({ message }) => message === 'web searches answered');
  assert.deepEqual([summary?.web_access, summary?.searxng], [2, 0]);
  assert.equal(lines.find(({ message }) => message === 'web_search_failed')?.failed_searches, 1);
  assert.ok(!JSON.stringify(lines).includes(WEB_ACCESS.token));
});

test('a failed sweep never logs the token, even when the answer repeats it', async () => {
  const { deps } = bothServices(({ authorization }) => ({ status: 502, text: `upstream refused ${authorization}` }));

  const lines = await withEnv({ WEB_ACCESS_TOKEN: WEB_ACCESS.token }, () =>
    loggedBy(() => webSearchMany(['one'], 6, { ...deps, searxngUrl: '' })),
  );

  assert.ok(lines.some(({ message }) => message === 'web_search_failed'));
  assert.ok(!JSON.stringify(lines).includes(WEB_ACCESS.token));
});

test('without web access the log counts the searches SearXNG answered, of a sweep, a model and an image search', async () => {
  const service = fakeSearchService({ one: { results: [{ url: 'https://one.example/' }] } });
  const deps = { searxngUrl: SEARXNG, fetch: service.fetch };

  const lines = await loggedBy(async () => {
    await webSearchMany(['one', 'two'], 6, deps);
    await webSearch('three', 6, deps);
    await imageSearch('four', {}, deps);
  });

  assert.deepEqual(
    lines.map(({ message, web_access, searxng, without_results }) => [message, web_access, searxng, without_results]),
    [
      ['web searches answered', 0, 2, 1],
      ['web searches answered', 0, 1, 1],
      ['web searches answered', 0, 1, 1],
    ],
  );
});

test('a search nobody answered is logged, whoever asked for it', async () => {
  const { deps } = bothServices(() => unreachable(), {
    model: { status: 503, body: 'engines are rate limited' },
    image: { status: 503, body: 'engines are rate limited' },
  });

  const lines = await loggedBy(async () => {
    await assert.rejects(webSearch('model', 6, deps), /engines are rate limited/);
    await assert.rejects(imageSearch('image', {}, deps), /engines are rate limited/);
  });

  assert.deepEqual(
    lines.filter(({ message }) => message === 'web_search_failed').map(({ failed_searches, searches }) => [failed_searches, searches]),
    [
      [1, 1],
      [1, 1],
    ],
  );
});

test("a model's own search goes ahead of the sweeps in the queue", async () => {
  const asked: string[] = [];
  const { deps } = bothServices(async ({ body }) => {
    asked.push(String(body.query));
    await nextTurn();
    return found([]);
  });

  await Promise.all([webSearchMany(['a', 'b', 'c', 'd', 'e', 'f'], 6, deps), webSearch('model', 6, deps)]);

  assert.deepEqual(asked, ['a', 'b', 'c', 'model', 'd', 'e', 'f']);
});

test('no more than three searches run at once, across sweeps', async () => {
  let running = 0;
  let most = 0;
  const { deps } = bothServices(async () => {
    running += 1;
    most = Math.max(most, running);
    await nextTurn();
    running -= 1;
    return found([]);
  });
  const queries = Array.from({ length: 8 }, (_, i) => `query${i}`);

  await Promise.all([webSearchMany(queries, 6, deps), webSearchMany(queries, 6, deps)]);

  assert.equal(most, 3);
});

test('searches that never end give their places back', async () => {
  const stuck: typeof fetch = () => new Promise(() => {});
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const hanging = ['one', 'two', 'three'].map((query) =>
      assert.rejects(webSearch(query, 6, { searxngUrl: SEARXNG, fetch: stuck }), { message: 'the general search did not end within 60s' }),
    );
    await nextTurn();
    mock.timers.tick(60_000);
    await Promise.all(hanging);
  } finally {
    mock.timers.reset();
  }

  const service = fakeSearchService({ next: { results: [{ url: 'https://next.example/', title: 'next', content: 'about next' }] } });
  assert.deepEqual(await webSearch('next', 6, { searxngUrl: SEARXNG, fetch: service.fetch }), [hitFor('next')]);
});

test('with web access as the only search service, its own error is what a failed search reports', async () => {
  const { deps, service } = bothServices(() => unreachable());

  for (const query of ['one', 'two', 'three']) {
    await assert.rejects(webSearch(query, 6, { ...deps, searxngUrl: '' }), {
      message: 'web access could not be reached: connect ECONNREFUSED',
    });
  }

  assert.equal(service.calls.length, 3);
});

// [repo.mirrored-code]: apps/admin/src/platform.test.ts (scoutQueriesHint) pins the
// words and periods an admin is told; change both together.
test('a query names a period in its own words, and the shorter one counts', () => {
  const named = {
    'AFL news and fixtures this week': 'week',
    'Premier League fixtures this weekend team news': 'week',
    'what products are trending on social media Right Now Australia': 'week',
    'rugby union test fixtures this month': 'month',
    'best sellers this month and this week': 'week',
    'this weeks best deals Australia': 'week',
    'this weekends sales Australia': 'week',
    'this months best sellers': 'month',
    'NFL week preview injury report': undefined,
    'player award markets favourites this season': undefined,
    'closing line value explained': undefined,
    'who to back outright now': undefined,
  };

  assert.deepEqual(Object.fromEntries(Object.keys(named).map((query) => [query, periodNamedIn(query)])), named);
});

test('a sweep for what is new keeps a query to the period it names, whichever service answers', async () => {
  const queries = ['afl this week', 'gadgets this month', 'overround explained'];
  const { deps, service } = bothServices(({ body }) => found([resultFor(String(body.query).split(' ')[0])]));
  const searxng = fakeSearchService(
    Object.fromEntries(queries.map((query) => [query, { results: [{ url: 'https://fixture.example/' }] }])),
  );

  const searches = await recentWebSearchMany(queries, 6, deps);
  await recentWebSearchMany(queries, 6, { searxngUrl: SEARXNG, fetch: searxng.fetch });

  assert.deepEqual(searches, [
    { query: 'afl this week', results: [hitFor('afl')] },
    { query: 'gadgets this month', results: [hitFor('gadgets')] },
    { query: 'overround explained', results: [hitFor('overround')] },
  ]);
  const periods = [
    ['afl this week', 'week'],
    ['gadgets this month', 'month'],
    ['overround explained', undefined],
  ];
  assert.deepEqual(service.calls.map(({ body }) => [body.query, body.freshness]), periods);
  assert.deepEqual(
    searxng.requested.map(({ searchParams }) => [searchParams.get('q'), searchParams.get('time_range') ?? undefined]),
    periods,
  );
});

test('a period with nothing in it is dropped, and the query is asked again without it', async () => {
  const { deps, service } = bothServices(({ body }) => found(body.freshness ? [] : [resultFor('fixture')]));

  const lines = await loggedBy(async () =>
    assert.deepEqual(await recentWebSearchMany(['afl this week'], 6, deps), [
      { query: 'afl this week', results: [hitFor('fixture')] },
    ]),
  );

  assert.deepEqual(service.calls.map(({ body }) => body.freshness), ['week', undefined]);
  assert.deepEqual(
    lines.map(({ message, period, web_access }) => [message, period, web_access]),
    [
      ['nothing found within the period; asking without it', 'week', undefined],
      ['web searches answered', undefined, 1],
    ],
  );
});

test('a search kept to a period that fails is asked again without it, and only the last answer counts', async () => {
  const onlyWithoutPeriod: typeof fetch = async (input) => {
    const { searchParams } = new URL(String(input));
    return searchParams.has('time_range')
      ? Response.json({ results: [], unresponsive_engines: [['bing', 'CAPTCHA']] })
      : Response.json({ results: [{ url: 'https://fixture.example/', title: 'fixture', content: 'about fixture' }] });
  };

  const lines = await loggedBy(async () =>
    assert.deepEqual(await recentWebSearchMany(['afl this week'], 6, { searxngUrl: SEARXNG, fetch: onlyWithoutPeriod }), [
      { query: 'afl this week', results: [hitFor('fixture')] },
    ]),
  );

  assert.deepEqual(
    lines.map(({ level, message, period, error }) => [level, message, period, error]),
    [
      [
        'warn',
        'search within the period failed; asking without it',
        'week',
        'SearXNG general search found nothing, and these engines failed: bing (CAPTCHA)',
      ],
      ['info', 'web searches answered', undefined, undefined],
    ],
  );
});

test('any other search is never kept to a period, even when its words name one', async () => {
  const { deps, service } = bothServices(() => found([resultFor('fixture')]));

  await webSearchMany(['afl this week'], 6, deps);
  await webSearch('afl this week', 6, deps);
  await imageSearch('afl this week', {}, deps);

  assert.deepEqual(service.calls.map(({ body }) => 'freshness' in body), [false, false, false]);
});

test('a page read beside a snippet reaches the evidence listing', () => {
  const listing = formatSearches([
    {
      query: 'xm6 battery',
      results: [
        { title: 'Read', url: 'https://a.example', content: 'snippet a', page: { text: 'The full page says 30 hours.', readAt: '2026-12-25T21:14:03Z' } },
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
      '  Page text (read at 2026-12-25T21:14:03Z, … where parts are left out): The full page says 30 hours.',
      '- Snippet only',
      '  URL: https://b.example',
      '  snippet b',
    ].join('\n'),
  );
});

test('both evidence listings date a result, and leave an undated one as it was', () => {
  const searches = [
    {
      query: 'afl fixture',
      results: [
        { title: 'Dated', url: 'https://a.example/news', content: 'snippet a', published: '2026-12-22' },
        { title: 'Undated', url: 'https://b.example/page', content: 'snippet b' },
      ],
    },
  ];
  assert.equal(
    formatSearches(searches),
    [
      '### Search: "afl fixture"',
      '- Dated',
      '  URL: https://a.example/news',
      '  Published: 2026-12-22',
      '  snippet a',
      '- Undated',
      '  URL: https://b.example/page',
      '  snippet b',
    ].join('\n'),
  );
  assert.equal(
    formatSerps(searches),
    [
      '### SERP: "afl fixture"',
      '1. Dated',
      '   a.example — https://a.example/news',
      '   Published: 2026-12-22',
      '   snippet a',
      '2. Undated',
      '   b.example — https://b.example/page',
      '   snippet b',
    ].join('\n'),
  );
});
