// The Claude subscription's usage as the admin panel reads it: on GET
// /api/settings, and from "Check usage now". A database of this file's own,
// because the subscription token saved here would make every other suite's
// model check stand down. The usage probe is answered by a stand-in for
// fetch, and the only tokens anywhere in this file are made up.
import '../lib/testOffline.js';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';
import { call, TEST_ADMIN_TOKEN } from './testClient.js';

const scratch = scratchDatabase('agent_claude_usage_api');
if (reachable) {
  await scratch.create();
  process.env.DATABASE_URL = scratch.url;
}
process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN;

const { pool, q } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const { USAGE_PROBE } = await import('../llm/claudeUsage.js');
const { createApp } = await import('./server.js');

import type { ClaudeUsageView } from '../llm/claudeUsage.js';

const TOKEN = 'sk-ant-oat01-test-only-not-a-real-token';
const API_KEY = 'sk-ant-api03-test-only-not-a-real-key';
const app = createApp();
const realFetch = globalThis.fetch;
const sent: string[] = [];

if (reachable) {
  await migrate();
  await seedPlatforms();
}

after(async () => {
  globalThis.fetch = realFetch;
  await pool.end();
  if (reachable) await scratch.drop();
});

/** The token at its five-hour limit until `reset`, 62% into its week. */
function atLimit(reset: Date): Response {
  const seconds = String(Math.floor(reset.getTime() / 1000));
  return new Response('{}', {
    status: 429,
    headers: {
      'anthropic-ratelimit-unified-5h-status': 'rejected',
      'anthropic-ratelimit-unified-5h-utilization': '1',
      'anthropic-ratelimit-unified-5h-reset': seconds,
      'anthropic-ratelimit-unified-7d-status': 'allowed',
      'anthropic-ratelimit-unified-7d-utilization': '62',
      'anthropic-ratelimit-unified-7d-reset': String(Math.floor(reset.getTime() / 1000) + 86_400),
    },
  });
}

let reset = new Date();

beforeEach(async () => {
  if (!reachable) return;
  reset = new Date(Math.ceil((Date.now() + 2 * 3_600_000) / 1000) * 1000);
  sent.length = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    sent.push(String(url));
    if (String(url) === USAGE_PROBE.url) return atLimit(reset);
    throw new TypeError(`fetch failed: this test makes no call to ${String(url)}`);
  }) as typeof fetch;
  await q("DELETE FROM shared_settings WHERE key IN ('claude_usage', 'llm_credentials')");
  await q("DELETE FROM settings WHERE key = 'llm'");
  clearSettingsCaches();
  await call(app, 'sleekdrops', '/api/settings', {
    method: 'PUT',
    body: { llm: { claude_token: TOKEN, anthropic_api_key: API_KEY } },
  });
  await call(app, 'peakodds', '/api/settings', { method: 'PUT', body: { llm: { claude_auth: 'api_key' } } });
});

interface SettingsReply {
  claude_usage: ClaudeUsageView | null;
}

test('Check usage now reads the token once and shows the reading and the hold, never the token', { skip }, async () => {
  const before = await call<SettingsReply>(app, 'sleekdrops', '/api/settings');
  assert.equal(before.status, 200);
  assert.equal(before.body.claude_usage?.read_at, null, 'nothing read yet');
  assert.equal(before.body.claude_usage?.hold_until, null);
  assert.deepEqual(sent, [], 'reading the settings never probes');

  const checked = await call<{ claude_usage: ClaudeUsageView }>(app, 'sleekdrops', '/api/settings/claude-usage/check', {
    method: 'POST',
  });
  assert.equal(checked.status, 200);
  assert.deepEqual(sent, [USAGE_PROBE.url]);
  const usage = checked.body.claude_usage;
  assert.deepEqual(usage.five_hour, { utilization: 1, status: 'rejected', resets_at: reset.toISOString() });
  assert.equal(usage.seven_day?.utilization, 0.62);
  assert.equal(usage.read_from, 'probe');
  assert.equal(usage.hold_until, reset.toISOString());
  assert.equal(usage.hold_reason, 'the 5-hour window is at its limit');
  assert.equal(usage.hold_at, 0.95);

  const after = await call<SettingsReply>(app, 'sleekdrops', '/api/settings');
  assert.deepEqual(after.body.claude_usage, usage);
  for (const reply of [checked, after]) {
    assert.doesNotMatch(JSON.stringify(reply.body), /sk-ant/, 'no reply carries any part of a credential');
  }
});

test('a site on an API key has no usage to show or check', { skip }, async () => {
  const settings = await call<SettingsReply>(app, 'peakodds', '/api/settings');
  assert.equal(settings.body.claude_usage, null);
  const checked = await call<{ error: string }>(app, 'peakodds', '/api/settings/claude-usage/check', { method: 'POST' });
  assert.equal(checked.status, 409);
  assert.match(checked.body.error, /no usage to check/);
  assert.deepEqual(sent, [], 'an API key is never probed');
});

test('Check usage now is admin-token protected like every other route', { skip }, async () => {
  const res = await app.fetch(
    new Request('http://localhost/api/settings/claude-usage/check', {
      method: 'POST',
      headers: { 'X-Platform': 'sleekdrops' },
    }),
  );
  assert.equal(res.status, 401);
  assert.deepEqual(sent, []);
});
