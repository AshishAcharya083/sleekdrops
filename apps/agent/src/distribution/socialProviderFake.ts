// Test support: a SocialProvider registered under a test's own name. Every
// call the test does not give an answer for fails the test, so a suite says
// exactly which network calls it expects.
import assert from 'node:assert/strict';
import { registerProvider, unregisterProvider } from './providers.js';
import type { SocialProvider } from './types.js';

export type SocialProviderAnswers = Partial<Omit<SocialProvider, 'name'>>;

/** A provider named `name` answering only with `answers`. */
export function fakeSocialProvider(name: string, answers: SocialProviderAnswers = {}): SocialProvider {
  const unexpected = (call: string) => async () => assert.fail(`${name}.${call} was not expected in this test`);
  return {
    name,
    authenticate: unexpected('authenticate'),
    refreshToken: unexpected('refreshToken'),
    post: unexpected('post'),
    fetchInsights: unexpected('fetchInsights'),
    ...answers,
  };
}

/** Register a fake provider for the rest of the file; returns what unregisters it. */
export function registerFakeProvider(name: string, answers: SocialProviderAnswers = {}): () => void {
  registerProvider(fakeSocialProvider(name, answers));
  return () => unregisterProvider(name);
}
