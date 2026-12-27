// The verification tools as a model meets them: called over MCP, answered in text.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWebAccess } from '../tools/webAccess.js';
import { fakeWebAccess, found, type WebAccessCall, type WebAccessReply } from '../tools/webAccessFake.js';
import { newWebUse, summaryWithWebUse, withWebUse } from '../tools/webUse.js';
import { verificationServer } from './searchTools.js';

const now = () => Date.parse('2026-12-26T00:05:00Z');

type Transport = Parameters<ReturnType<typeof verificationServer>['instance']['connect']>[0];

/** The tools of one run, with web access answering as given. */
function serverWhere(answer: (call: WebAccessCall) => WebAccessReply): ReturnType<typeof verificationServer> {
  const { fetch } = fakeWebAccess(answer);
  return verificationServer({ webAccess: createWebAccess({ url: 'https://web-access.example', token: 'a-token', fetch, now }), now });
}

/** The text one tool call answers with, sent the way the Claude engine sends it. */
function answerFrom(server: ReturnType<typeof verificationServer>, tool: string, args: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const transport: Transport = {
      start: async () => {},
      close: async () => {},
      send: async (message) => {
        const { result } = message as unknown as { result: { content: Array<{ text: string }> } };
        resolve(result.content[0].text);
      },
    };
    server.instance
      .connect(transport)
      .then(() => transport.onmessage?.({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }))
      .catch(reject);
  });
}

const answerTo = (tool: string, args: Record<string, string>, reply: WebAccessReply) =>
  answerFrom(serverWhere(() => reply), tool, args);

test("what a model looks up counts as its run's, wherever the call comes from", async () => {
  const url = 'https://league.example/fixture';
  const page = { body: { final_url: url, metadata: { title: 'Fixture' }, content: 'Round 1 starts in March.', fetched_at: '2026-12-25T21:14:03Z' } };
  const answer = ({ path }: WebAccessCall) => (path === '/v1/search' ? found([{ title: 'Fixture', url }]) : page);
  const use = newWebUse();
  const [searching, reading] = withWebUse(use, () => [serverWhere(answer), serverWhere(answer)]);

  await answerFrom(searching, 'web_search', { query: 'afl fixture 2027' });
  await answerFrom(reading, 'read_page', { url });

  assert.equal(summaryWithWebUse('research failed', use), 'research failed; searches: 1 by web access; pages: 1 of 1 read');
});

test('web_search says when a result was published, and nothing where that is not known', async () => {
  const reply = found([
    { title: 'Fixture released', url: 'https://league.example/fixture', snippet: 'Round 1 starts in March.', published_at: '2026-12-22T00:00:00Z' },
    { title: 'Fixture explained', url: 'https://blog.example/fixture', snippet: 'How the draw is made.', published_at: null },
  ]);

  assert.equal(
    await answerTo('web_search', { query: 'afl fixture 2027' }, reply),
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

test('read_page says when the page was published and when it was read', async () => {
  const reply = {
    body: {
      final_url: 'https://odds.example/match',
      metadata: { title: 'Match odds', published_at: '2026-12-25T09:00:00Z' },
      content: 'Home 1.85',
      fetched_at: '2026-12-25T21:14:03Z',
    },
  };

  assert.equal(
    await answerTo('read_page', { url: 'https://odds.example/match' }, reply),
    'Match odds\nhttps://odds.example/match\nPublished: 2026-12-25\nRead at: 2026-12-25T21:14:03.000Z\n\nHome 1.85',
  );
});
