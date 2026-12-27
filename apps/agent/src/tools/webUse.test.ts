// The line a session's summary ends with, so that a thin dossier can be told
// from a search that was answered by the fallback, or by nobody.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureConsole } from '../lib/captureConsole.js';
import { resolvesPublicly } from './publicAddressFake.js';
import { createWebAccess } from './webAccess.js';
import { fakeWebAccess, found, paceReached, unreachable, type WebAccessReply } from './webAccessFake.js';
import { imageSearch, recentWebSearchMany, webSearch, webSearchMany } from './webSearch.js';
import { type FakeSearchAnswer, fakeSearchService } from './webSearchFake.js';
import { fetchPageText } from './webpage.js';
import { newWebUse, noteSearch, summaryWithWebUse, withWebUse } from './webUse.js';

const RESULT = { title: 'Air fryers', url: 'https://lab.example/air-fryers', snippet: 'Eleven models tested.', content: 'Eleven models tested.' };
const FOUND: FakeSearchAnswer = { results: [RESULT] };

/** What a session of a run doing `work` says, with web access answering as given, or not set up when nothing is. */
async function summaryOf(
  work: (deps: ReturnType<typeof services>) => Promise<unknown>,
  webAccessAnswers?: (path: string) => WebAccessReply,
  searxngAnswers?: Record<string, FakeSearchAnswer> | null,
): Promise<string> {
  const use = newWebUse();
  const output = captureConsole(['log', 'warn']);
  try {
    await withWebUse(use, () => work(services(webAccessAnswers, searxngAnswers)));
  } finally {
    output.restore();
  }
  return summaryWithWebUse('research failed', use);
}

/** Both search services, SearXNG not set up when its answers are null. */
function services(webAccessAnswers?: (path: string) => WebAccessReply, searxngAnswers: Record<string, FakeSearchAnswer> | null = {}) {
  const service = fakeWebAccess(({ path }) => webAccessAnswers?.(path) ?? unreachable());
  return {
    webAccess: createWebAccess({ url: webAccessAnswers ? 'https://web-access.example' : '', token: '', fetch: service.fetch }),
    searxngUrl: searxngAnswers ? 'http://searxng:8080' : '',
    fetch: fakeSearchService(searxngAnswers ?? {}).fetch,
  };
}

test('a run that used no web says nothing about it', async () => {
  assert.equal(await summaryOf(async () => undefined), 'research failed');
});

test('searches are counted by the service that answered, whoever asked for them', async () => {
  const summary = await summaryOf(async (deps) => {
    await webSearchMany(['air fryer noise', 'air fryer power use'], 5, deps);
    await webSearch('air fryer decibels', 6, deps);
  }, () => found([RESULT]));

  assert.equal(summary, 'research failed; searches: 3 by web access');
});

test('a search SearXNG had to answer says what kept web access from it', async () => {
  const searxng = { fryer: FOUND, oven: FOUND, kettle: FOUND };
  const sweep = (deps: ReturnType<typeof services>) => webSearchMany(['fryer', 'oven', 'kettle'], 5, deps);

  assert.equal(await summaryOf(sweep, undefined, searxng), 'research failed; searches: 3 by SearXNG (web access not set up)');
  assert.equal(
    await summaryOf(sweep, () => paceReached('40 minutes'), searxng),
    'research failed; searches: 3 by SearXNG (web access at its pace limit)',
  );
  assert.equal(
    await summaryOf(
      async (deps) => {
        for (const query of ['fryer', 'oven', 'kettle']) await webSearch(query, 5, deps);
      },
      unreachable,
      searxng,
    ),
    'research failed; searches: 3 by SearXNG (web access failing, set aside)',
  );
  assert.equal(
    await summaryOf(sweep, () => found([{ ...RESULT, url: 'http:///url?q=x' }]), searxng),
    'research failed; searches: 3 by SearXNG (web access without a usable result)',
    'the service did answer, so it is not said to fail',
  );
});

test('searches nobody answered and searches without results are counted as well', async () => {
  const summary = await summaryOf(
    async (deps) => {
      await webSearchMany(['fryer', 'nothing on this', 'refused'], 5, deps);
      await assert.rejects(imageSearch('refused', 8, deps));
    },
    undefined,
    { fryer: FOUND, refused: { status: 503, body: 'engines are rate limited' } },
  );

  assert.equal(summary, 'research failed; searches: 2 by SearXNG, 2 failed (web access not set up); without results: 1');
});

test('a search nobody answered says what kept web access from it, with SearXNG down or not set up', async () => {
  const sweep = (deps: ReturnType<typeof services>) => webSearchMany(['fryer', 'oven'], 5, deps);
  const down = { status: 503, body: 'engines are rate limited' };

  assert.equal(await summaryOf(sweep, undefined, { fryer: down, oven: down }), 'research failed; searches: 2 failed (web access not set up)');
  assert.equal(await summaryOf(sweep, unreachable, null), 'research failed; searches: 2 failed (web access failing)');
  assert.equal(await summaryOf(sweep, () => paceReached('40 minutes'), null), 'research failed; searches: 2 failed (web access at its pace limit)');
});

test('web access that is asked although it was set aside, for want of another service, is not called set aside', async () => {
  const oneByOne = async (deps: ReturnType<typeof services>) => {
    for (const query of ['fryer', 'oven', 'kettle']) await assert.rejects(webSearch(query, 5, deps));
  };

  assert.equal(await summaryOf(oneByOne, unreachable, null), 'research failed; searches: 3 failed (web access failing)');
});

test('a search given up on before any service was heard from has no reason to give', () => {
  const use = newWebUse();
  withWebUse(use, () => noteSearch(null));

  assert.equal(summaryWithWebUse('research failed', use), 'research failed; searches: 1 failed');
});

test('what kept web access from a search goes unsaid when it answered in the end', async () => {
  let asked = 0;
  const summary = await summaryOf(
    (deps) => recentWebSearchMany(['best fryers this week'], 5, deps),
    () => {
      asked += 1;
      return asked === 1 ? unreachable() : found([RESULT]);
    },
  );

  assert.equal(asked, 2, 'asked for the week, then without it');
  assert.equal(summary, 'research failed; searches: 1 by web access');
});

test('a page counts as read only when it gave some text', async () => {
  const pages: Record<string, () => Response> = {
    '/tested': () => new Response('<p>Measured at 62 dB.</p>', { headers: { 'Content-Type': 'text/html' } }),
    '/needs-a-browser': () => new Response('<div id="root"></div>', { headers: { 'Content-Type': 'text/html' } }),
    '/gone': () => new Response('gone', { status: 404 }),
  };
  const fetch: typeof globalThis.fetch = async (input) => pages[new URL(String(input)).pathname]();
  const summary = await summaryOf(async ({ webAccess }) => {
    for (const path of Object.keys(pages)) {
      await fetchPageText(`https://lab.example${path}`, { webAccess, fetch, resolve: resolvesPublicly }).catch(() => undefined);
    }
  });

  assert.equal(summary, 'research failed; pages: 1 of 3 read');
});

test('runs at the same time each count their own, also when their searches wait for one another', async () => {
  const kettles = ['A', 'B', 'C', 'D', 'E'].map((model) => `kettle ${model}`);
  const searxng = Object.fromEntries(kettles.map((query) => [query, FOUND]));
  const sweep = (deps: ReturnType<typeof services>) => webSearchMany(kettles, 5, deps);

  const summaries = await Promise.all([
    summaryOf(sweep, () => found([])),
    summaryOf(sweep, () => paceReached('40 minutes'), searxng),
    summaryOf(sweep, undefined, searxng),
  ]);

  assert.deepEqual(summaries, [
    'research failed; searches: 5 by web access; without results: 5',
    'research failed; searches: 5 by SearXNG (web access at its pace limit)',
    'research failed; searches: 5 by SearXNG (web access not set up)',
  ]);
});
