import '../lib/testOffline.js';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { recordingLogger } from '../lib/recordingLogger.js';
import { MINUTE_MS } from '../lib/timeUnits.js';
import { createWebAccess, isSearchCategory, isSearchPeriod, SEARCH_CATEGORIES, SEARCH_PERIODS, type WebAccessDeps } from './webAccess.js';
import { failed, fakeWebAccess, found, paceReached, unreachable, type WebAccessReply } from './webAccessFake.js';

const URL_AND_TOKEN = { url: 'https://web-access.example', token: 'a-token-only-the-tests-know' };

const EXAMPLE_PAGE = {
  url: 'https://example.com/',
  final_url: 'https://www.example.com/home',
  metadata: { title: 'Example Domain' },
  content: 'This domain is for use in documentation examples.',
  next_offset: null,
  warnings: [],
};

function clientAnswering(reply: WebAccessReply | (() => WebAccessReply), deps: WebAccessDeps = {}) {
  const service = fakeWebAccess(() => (typeof reply === 'function' ? reply() : reply));
  const { log, lines } = recordingLogger();
  return { client: createWebAccess({ ...URL_AND_TOKEN, fetch: service.fetch, log, ...deps }), service, lines };
}

test('a search is a POST with the bearer token that asks for the live web only', async () => {
  const results = [{ title: 'WH-1000XM6', url: 'https://sony.com/xm6', snippet: '30 hours with ANC on.' }];
  const { client, service } = clientAnswering(found(results));

  assert.deepEqual(await client.search('sony xm6 battery', 'general', 10), { results });
  assert.deepEqual(service.calls, [
    {
      method: 'POST',
      path: '/v1/search',
      authorization: `Bearer ${URL_AND_TOKEN.token}`,
      contentType: 'application/json',
      body: { query: 'sony xm6 battery', limit: 10, category: 'general', scope: 'web' },
    },
  ]);
});

test('a search kept to a period says which', async () => {
  const { client, service } = clientAnswering(found([]));

  await client.search('AFL news this week', 'general', 10, 'week');

  assert.deepEqual(service.calls[0].body, {
    query: 'AFL news this week',
    limit: 10,
    category: 'general',
    scope: 'web',
    freshness: 'week',
  });
});

test('a search kept to sites names them', async () => {
  const { client, service } = clientAnswering(found([]));

  await client.search('dog on tiles', 'images', 20, undefined, ['unsplash.com', 'pexels.com']);

  assert.deepEqual(service.calls[0].body, {
    query: 'dog on tiles',
    limit: 20,
    category: 'images',
    scope: 'web',
    include_domains: ['unsplash.com', 'pexels.com'],
  });
});

test('without a token no Authorization header is sent', async () => {
  const { client, service } = clientAnswering(found([]), { token: '' });

  await client.search('anything', 'general', 6);

  assert.equal(service.calls[0].authorization, null);
});

test('a search category is one of the listed ones', () => {
  assert.ok(SEARCH_CATEGORIES.every(isSearchCategory));
  assert.ok(!['news', '', null].some(isSearchCategory));
});

test('a search period is one of the listed ones', () => {
  assert.ok(SEARCH_PERIODS.every(isSearchPeriod));
  assert.ok(!['day', 'this week', '', null].some(isSearchPeriod));
});

test('without an address the client is neither configured nor ready', () => {
  const client = createWebAccess();

  assert.equal(client.configured, false);
  assert.equal(client.ready(), false);
});

test('a reached pace limit is a wait, in whichever unit the service names it', async () => {
  for (const [wait, retryInMs] of [
    ['0 seconds', 1_000],
    ['1 second', 1_000],
    ['57 seconds', 57_000],
    ['3 minutes', 180_000],
    ['2 hours', 7_200_000],
  ] as const) {
    const { client } = clientAnswering(paceReached(wait));
    const answer = await client.search('anything', 'general', 6);
    assert.ok('retryInMs' in answer);
    assert.equal(answer.retryInMs, retryInMs);
    assert.match(answer.problem, /The search limit is reached/);
  }
});

test('a reached pace limit is logged once, however many searches meet it', async () => {
  const { client, lines } = clientAnswering(paceReached('40 seconds'));

  await Promise.all(['one', 'two', 'three'].map((query) => client.search(query, 'general', 10)));

  assert.deepEqual(lines, [{ level: 'info', message: 'web access pace reached', fields: { retry_in_seconds: 40 } }]);
});

test('a search that matched nothing is an answer with no results, and one without a list is a failure', async () => {
  assert.deepEqual(await clientAnswering(found([])).client.search('zxqv', 'general', 10), { results: [] });
  await assert.rejects(clientAnswering({ body: { answers: [] } }).client.search('zxqv', 'general', 10), {
    message: 'web access general search answered without a results list',
  });
});

test('a search the service could not make fails in its own words, with the status it answered', async () => {
  const { client } = clientAnswering(failed(502, 'blocked', 'Every search provider failed. searxng: CAPTCHA'));

  await assert.rejects(client.search('anything', 'images', 6), {
    name: 'HttpStatusError',
    message: 'web access images search failed (HTTP 502): Every search provider failed. searxng: CAPTCHA',
  });
});

test('a long reason from the service is cut short wherever it is quoted', async () => {
  const reason = `Every search provider failed. ${'searxng: CAPTCHA; '.repeat(40)}`;
  const { client } = clientAnswering(failed(502, 'blocked', reason));

  await assert.rejects(client.search('anything', 'general', 6), (err: Error) => {
    assert.ok(err.message.length < 400, err.message);
    assert.match(err.message, /^web access general search failed \(HTTP 502\): Every search provider failed\. .*…$/);
    return true;
  });
  const answer = await client.readPage('https://example.com/', 12_000);
  assert.ok('unreadable' in answer);
  assert.ok(answer.unreadable.length < 400, answer.unreadable);
  assert.match(answer.unreadable, /^web access could not read the page: Every search provider failed\. .*…$/);
});

test('a limit that names no wait is a failure, so nobody waits for nothing', async () => {
  const { client } = clientAnswering(failed(503, 'rate_limited', 'Every search provider failed. searxng: too many requests'));

  await assert.rejects(client.search('anything', 'general', 6), /too many requests/);
});

test('a page comes back with the address it ended at, its title and its text', async () => {
  const { client, service } = clientAnswering({ body: EXAMPLE_PAGE });

  assert.deepEqual(await client.readPage('https://example.com/', 12_000), {
    page: {
      url: 'https://www.example.com/home',
      title: 'Example Domain',
      content: 'This domain is for use in documentation examples.',
      truncated: false,
      warnings: [],
    },
  });
  assert.deepEqual(service.calls, [
    {
      method: 'POST',
      path: '/v1/fetch',
      authorization: `Bearer ${URL_AND_TOKEN.token}`,
      contentType: 'application/json',
      body: { url: 'https://example.com/', max_chars: 12_000, format: 'markdown' },
    },
  ]);
});

test('a page with more to read is marked truncated, and one without a title has an empty one', async () => {
  const { client } = clientAnswering({ body: { ...EXAMPLE_PAGE, metadata: { title: null }, next_offset: 11_950 } });

  const answer = await client.readPage('https://example.com/', 12_000);

  assert.ok('page' in answer);
  assert.equal(answer.page.truncated, true);
  assert.equal(answer.page.title, '');
});

test('a page with no text is a page that could not be read, though the service answers 200', async () => {
  const { client } = clientAnswering({ body: { ...EXAMPLE_PAGE, content: '\n' } });

  assert.deepEqual(await client.readPage('https://example.com/', 12_000), {
    unreadable: 'web access could not read the page: the page has no readable text',
  });
});

test('what the service says about the page itself is an answer', async () => {
  for (const [status, kind] of [
    [400, 'bad_request'],
    [403, 'forbidden_target'],
    [404, 'not_found'],
    [422, 'empty'],
    [422, 'too_large'],
    [422, 'unreadable'],
    [502, 'blocked'],
    [503, 'rate_limited'],
  ] as const) {
    const { client } = clientAnswering(failed(status, kind, `the page is ${kind}`));
    assert.deepEqual(await client.readPage('https://example.com/', 12_000), {
      unreadable: `web access could not read the page: the page is ${kind}`,
    });
  }
});

test('trouble that need not be the page is a failure', async () => {
  for (const [status, kind] of [
    [422, 'unsupported'],
    [502, 'auth'],
    [502, 'invalid_response'],
    [502, 'network'],
    [502, 'transient'],
    [504, 'timeout'],
  ] as const) {
    const { client } = clientAnswering(failed(status, kind, `trouble: ${kind}`));
    await assert.rejects(client.readPage('https://example.com/', 12_000), {
      message: `web access page read failed (HTTP ${status}): trouble: ${kind}`,
    });
  }
});

test('a product comes back with its name and the pictures that have a web address', async () => {
  const product = {
    name: 'Huski Beer Cooler 2.0',
    url: 'https://www.huskicoolers.com.au/products/huski-beer-cooler-2',
    images: ['https://cdn.shopify.com/cooler-1.jpg', 'data:image/png;base64,AAAA', 'https://cdn.shopify.com/cooler-2.jpg'],
    price: '49.99',
  };
  const { client, service } = clientAnswering({ body: { url: product.url, final_url: product.url, product } });

  assert.deepEqual(await client.readProduct(product.url), {
    name: 'Huski Beer Cooler 2.0',
    images: ['https://cdn.shopify.com/cooler-1.jpg', 'https://cdn.shopify.com/cooler-2.jpg'],
    sold: true,
  });
  assert.deepEqual(
    service.calls.map(({ path, body }) => [path, body]),
    [['/v1/product', { url: product.url }]],
  );
});

test('a page that gives no price for the product does not sell it', async () => {
  const review = { name: 'Huski Beer Cooler 2.0', images: ['https://reviews.example/tested.jpg'], price: null };
  const { client } = clientAnswering({ body: { product: review } });
  assert.equal((await client.readProduct('https://reviews.example/best-coolers'))?.sold, false);
});

test('a page about no product is an answer, and a page that turns the service away is a failure', async () => {
  const none = clientAnswering(failed(422, 'empty', 'This page has no product data')).client;
  assert.equal(await none.readProduct('https://example.com/'), null);

  const refused = clientAnswering(failed(503, 'rate_limited', 'example.com asked this server to slow down.')).client;
  await assert.rejects(refused.readProduct('https://example.com/'), {
    message: 'web access product read failed (HTTP 503): example.com asked this server to slow down.',
  });

  const odd = clientAnswering({ body: { product: null } }).client;
  await assert.rejects(odd.readProduct('https://example.com/'), { message: 'web access product read answered without a product' });
});

test('two failures in a row set the service aside for five minutes, with one line in the log', async () => {
  let clock = 1_000;
  let reply = unreachable();
  const { client, lines } = clientAnswering(() => reply, { now: () => clock });

  for (const attempt of [1, 2, 3]) {
    await assert.rejects(client.search(`attempt ${attempt}`, 'general', 6), {
      message: 'web access could not be reached: connect ECONNREFUSED',
    });
  }
  assert.equal(client.ready(), false);
  assert.deepEqual(lines, [
    {
      level: 'warn',
      message: 'web access set aside after repeated failures',
      fields: { set_aside_minutes: 5, error: 'web access could not be reached: connect ECONNREFUSED' },
    },
  ]);

  clock += 5 * MINUTE_MS;
  assert.equal(client.ready(), true);
  reply = found([]);
  await client.search('back again', 'general', 6);
  assert.equal(client.ready(), true);
  assert.deepEqual(lines.slice(1), [{ level: 'info', message: 'web access answers again', fields: {} }]);
});

test('a service still failing after its five minutes is set aside again at once', async () => {
  let clock = 1_000;
  const { client } = clientAnswering(unreachable(), { now: () => clock });
  await assert.rejects(client.search('one', 'general', 6));
  await assert.rejects(client.search('two', 'general', 6));

  clock += 5 * MINUTE_MS;
  await assert.rejects(client.search('three', 'general', 6));

  assert.equal(client.ready(), false);
});

test('a single failure between answers leaves the service in use', async () => {
  const replies = [unreachable(), found([]), unreachable()];
  const { client, lines } = clientAnswering(() => replies.shift() ?? found([]));

  await assert.rejects(client.search('one', 'general', 6));
  await client.search('two', 'general', 6);
  await assert.rejects(client.search('three', 'general', 6));

  assert.equal(client.ready(), true);
  assert.deepEqual(lines, []);
});

test('failures while the service answers others do not set it aside', async () => {
  let clock = 1_000;
  const slowPages = Promise.withResolvers<WebAccessReply>();
  const service = fakeWebAccess(({ path }) => (path === '/v1/fetch' ? slowPages.promise : found([])));
  const client = createWebAccess({ ...URL_AND_TOKEN, fetch: service.fetch, now: () => clock });

  const reads = ['https://example.com/a', 'https://example.com/b'].map((url) => client.readPage(url, 12_000));
  clock += MINUTE_MS;
  await client.search('meanwhile', 'general', 10);
  slowPages.resolve(failed(504, 'timeout', 'the page did not load in time'));

  for (const read of reads) await assert.rejects(read, /did not load in time/);
  assert.equal(client.ready(), true);
});

test('pages that run out of time count towards setting the service aside, and a missing page does not', async () => {
  const slow = clientAnswering(failed(504, 'timeout', 'the page did not load in time')).client;
  const gone = clientAnswering(failed(404, 'not_found', 'the page does not exist (HTTP 404)')).client;

  for (const url of ['https://example.com/a', 'https://example.com/b']) {
    await assert.rejects(slow.readPage(url, 12_000));
    await gone.readPage(url, 12_000);
  }

  assert.equal(slow.ready(), false);
  assert.equal(gone.ready(), true);
});

test('an answer that is not the documented one is a failure that says what was asked and what came back', async () => {
  for (const [reply, message] of [
    [{ status: 502, text: 'Bad Gateway' }, 'web access page read failed (HTTP 502): Bad Gateway'],
    [{ status: 200, text: '<html>Sign in</html>' }, 'web access page read answered with something other than JSON'],
    [{ status: 404, body: { detail: 'Not Found' } }, 'web access page read failed (HTTP 404): {"detail":"Not Found"}'],
  ] as const) {
    const { client } = clientAnswering(reply);
    await assert.rejects(client.readPage('https://example.com/', 12_000), { message });
  }
});

test('a request the service does not accept is a failure that says why, and does not count against the service', async () => {
  const { client } = clientAnswering({ status: 422, body: { detail: [{ msg: 'String should have at most 1000 characters' }] } });

  await assert.rejects(client.search('one', 'general', 6), /at most 1000 characters/);
  await assert.rejects(client.readPage('https://example.com/', 12_000), /at most 1000 characters/);

  assert.equal(client.ready(), true);
});

test('a refused token sets the service aside, and the token is in neither the error nor the log', async () => {
  const { client, lines } = clientAnswering(failed(401, 'unauthorized', 'Send the API token as: Authorization: Bearer <token>'));

  for (const query of ['one', 'two']) {
    await assert.rejects(client.search(query, 'general', 6), (err: Error) => {
      assert.match(err.message, /^web access general search failed \(HTTP 401\)/);
      assert.ok(!err.message.includes(URL_AND_TOKEN.token));
      return true;
    });
  }

  assert.equal(client.ready(), false);
  assert.ok(!JSON.stringify(lines).includes(URL_AND_TOKEN.token));
});

test('a token no header can carry is never sent and never quoted', async () => {
  const { client, service, lines } = clientAnswering(found([]), { token: 'first-half\nsecond-half' });

  for (const query of ['one', 'two']) {
    await assert.rejects(client.search(query, 'general', 6), {
      message: 'WEB_ACCESS_TOKEN has a space, a line break or another character a header cannot carry',
    });
  }

  assert.equal(service.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(lines), /first-half|second-half/);
});

/** Two searches at `url`, both refused with `message`: nothing is sent, and the service is set aside. */
async function assertNeverCalled(url: string, message: string): Promise<string> {
  const { client, service, lines } = clientAnswering(found([]), { url });
  for (const query of ['one', 'two']) await assert.rejects(client.search(query, 'general', 6), { message }, url);
  assert.equal(service.calls.length, 0, url);
  assert.equal(client.ready(), false, url);
  return JSON.stringify(lines);
}

test('a token never travels over plain http, except to this machine', async () => {
  for (const url of [
    'http://web-access.example',
    'HTTP://web-access.example',
    'http:/web-access.example',
    'http:web-access.example',
    'http://localhost.web-access.example',
    'http://127.0.0.10',
  ]) {
    const logged = await assertNeverCalled(
      url,
      'WEB_ACCESS_URL is a plain http address, and WEB_ACCESS_TOKEN is sent only over https or to this machine',
    );
    assert.ok(!logged.includes(URL_AND_TOKEN.token), url);
  }

  for (const url of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080']) {
    const { client, service } = clientAnswering(found([]), { url });
    await client.search('one', 'general', 6);
    assert.equal(service.calls[0].authorization, `Bearer ${URL_AND_TOKEN.token}`, url);
  }
});

test('an address with a user name or a password in it is never called and never quoted', async () => {
  for (const url of ['https://reader:made-up-password@web-access.example', 'http://localhost@web-access.example']) {
    const logged = await assertNeverCalled(
      url,
      'WEB_ACCESS_URL has a user name or a password in it, and the service takes only WEB_ACCESS_TOKEN',
    );
    assert.doesNotMatch(logged, /made-up-password|web-access\.example/);
  }
});

test('a service that never finishes its answer is given up on, 30 seconds for a search and 65 for a page', async () => {
  const stalls: typeof fetch = async () =>
    new Response(new ReadableStream({ start: (body) => body.enqueue(new TextEncoder().encode('{"results": [')) }));
  const client = createWebAccess({ ...URL_AND_TOKEN, fetch: stalls });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const search = assert.rejects(client.search('anything', 'general', 10), { message: 'web access did not answer within 30s' });
    const page = assert.rejects(client.readPage('https://example.com/', 12_000), { message: 'web access did not answer within 65s' });
    mock.timers.tick(30_000);
    await search;
    mock.timers.tick(35_000);
    await page;
  } finally {
    mock.timers.reset();
  }
});

test('every call carries a time limit, and running out of it says which limit', async () => {
  const signals: Array<AbortSignal | null | undefined> = [];
  const timesOut: typeof fetch = async (_input, init) => {
    signals.push(init?.signal);
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  const client = createWebAccess({ ...URL_AND_TOKEN, fetch: timesOut });

  await assert.rejects(client.search('anything', 'general', 10), { message: 'web access did not answer within 30s' });
  await assert.rejects(client.readPage('https://example.com/', 12_000), { message: 'web access did not answer within 65s' });
  assert.ok(signals.length === 2 && signals.every((signal) => signal instanceof AbortSignal));
});

test('a redirect is not followed, so the token goes nowhere else', async () => {
  let redirect: RequestInit['redirect'];
  const moved: typeof fetch = async (_input, init) => {
    redirect = init?.redirect;
    return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } });
  };
  const client = createWebAccess({ ...URL_AND_TOKEN, fetch: moved });

  await assert.rejects(client.search('anything', 'general', 10), { message: 'web access general search failed (HTTP 302)' });
  assert.equal(redirect, 'manual');
});
