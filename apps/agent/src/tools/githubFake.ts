// Test support: a stand-in for GitHub, answering every outbound request in
// place of fetch for one test. The publish stage's one network call is the
// site-rebuild dispatch from tools/github.ts, made deep inside the stage, so
// the fake stands at the network boundary rather than in a deps parameter.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

/** GitHub's reply to a repository dispatch it accepted. */
export const dispatched = (): Response => new Response(null, { status: 204 });

export interface GitHubFake {
  /** One entry per request GitHub received, numbered from 1. */
  readonly calls: number[];
}

/**
 * Answer each request this test makes with `answer(callNumber)`, and put the
 * previous fetch back once the test ends. A request to anywhere but GitHub's
 * API fails the test.
 */
export function fakeGitHub(t: TestContext, answer: (call: number) => Response = dispatched): GitHubFake {
  const previous = globalThis.fetch;
  const calls: number[] = [];
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    assert.match(String(args[0]), /^https:\/\/api\.github\.com\//, 'the publish stage calls GitHub and nothing else');
    calls.push(calls.length + 1);
    return answer(calls.length);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = previous;
  });
  return { calls };
}
