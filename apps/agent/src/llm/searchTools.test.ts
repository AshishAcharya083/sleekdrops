// The verification tools as a model meets them: called over MCP, answered in text.
import '../lib/testOffline.js';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from '../lib/testEnv.js';
import { fakeWebAccess, found } from '../tools/webAccessFake.js';

const { verificationServer } = await withEnv(
  { WEB_ACCESS_URL: 'https://web-access.example', WEB_ACCESS_TOKEN: 'a-token' },
  () => import('./searchTools.js'),
);

type Transport = Parameters<ReturnType<typeof verificationServer>['instance']['connect']>[0];

/** The text one tool call answers with, sent the way the Claude engine sends it. */
function answerTo(tool: string, args: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const transport: Transport = {
      start: async () => {},
      close: async () => {},
      send: async (message) => {
        const { result } = message as unknown as { result: { content: Array<{ text: string }> } };
        resolve(result.content[0].text);
      },
    };
    verificationServer()
      .instance.connect(transport)
      .then(() => transport.onmessage?.({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }))
      .catch(reject);
  });
}

test('web_search says when a result was published, and nothing where that is not known', async (t) => {
  t.after(() => mock.restoreAll());
  const service = fakeWebAccess(() =>
    found([
      { title: 'Fixture released', url: 'https://league.example/fixture', snippet: 'Round 1 starts in March.', published_at: '2026-12-22T00:00:00Z' },
      { title: 'Fixture explained', url: 'https://blog.example/fixture', snippet: 'How the draw is made.', published_at: null },
    ]),
  );
  mock.method(globalThis, 'fetch', service.fetch);

  assert.equal(
    await answerTo('web_search', { query: 'afl fixture 2027' }),
    [
      'Results for "afl fixture 2027":',
      '',
      '1. Fixture released',
      '   https://league.example/fixture',
      '   Published: 2026-12-22',
      '   Round 1 starts in March.',
      '',
      '2. Fixture explained',
      '   https://blog.example/fixture',
      '   How the draw is made.',
    ].join('\n'),
  );
});

test('read_page says when the page was published and when it was read', async (t) => {
  t.after(() => mock.restoreAll());
  const service = fakeWebAccess(() => ({
    body: {
      final_url: 'https://odds.example/match',
      metadata: { title: 'Match odds', published_at: '2026-12-25T09:00:00Z' },
      content: 'Home 1.85',
      fetched_at: '2026-12-25T21:14:03Z',
    },
  }));
  mock.method(globalThis, 'fetch', service.fetch);

  assert.equal(
    await answerTo('read_page', { url: 'https://odds.example/match' }),
    'Match odds\nhttps://odds.example/match\nPublished: 2026-12-25\nRead at: 2026-12-25T21:14:03Z\n\nHome 1.85',
  );
});
