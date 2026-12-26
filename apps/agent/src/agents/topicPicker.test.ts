// What the topic picker is told about the topics it chooses between. The whole
// prompt is pinned in prompts.snapshot.test.ts; this file covers the lines that
// depend on which topics are on offer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sleekdropsSeed } from '../platform/sleekdrops/index.js';
import { promptContextFromSeed } from './context.js';
import { type PickableTopic, topicPickerRequest } from './topicPicker.js';

const { platform } = promptContextFromSeed(sleekdropsSeed, 'au');
const NOW = new Date('2026-12-26T01:00:00Z');

const guide = (fields: Partial<PickableTopic>): PickableTopic => ({
  id: 'topic',
  title: 'Best cordless stick vacuums',
  post_type: 'guide',
  category: 'Home',
  edition_id: 'au',
  angle: null,
  why_trending: null,
  keywords: [],
  sources: [],
  event_starts_at: null,
  created_at: NOW,
  ...fields,
});

const promptFor = (topics: PickableTopic[]): string =>
  topicPickerRequest(platform, { topics, published: [], inProgress: [], failures: [], now: NOW }).prompt ?? '';

test('a category the evidence check asks less of gets its own line, only while a topic in it is on offer', () => {
  const needs = (prompt: string): string[] => prompt.split('\n').filter((line) => /^- guide[^:]*:/.test(line));

  assert.equal(needs(promptFor([guide({})])).length, 1);

  const [usual, eased, ...rest] = needs(promptFor([guide({}), guide({ category: 'Health' })]));
  assert.deepEqual(rest, []);
  assert.match(usual, /^- guide: .*facts from owner reviews \(3\)/);
  assert.match(eased, /^- guide in Health: .*facts from owner reviews \(1\)/);
});

test('the post types that compare products are held to finding some', () => {
  const prompt = promptFor([guide({}), guide({ post_type: 'article' })]);
  assert.match(prompt, /^- guide: products a reader can buy \(3\), /m);
  assert.match(prompt, /^- article: facts from a primary source/m);
});

test('an address on no real site is not shown as where a topic was found', () => {
  const prompt = promptFor([guide({ sources: ['http:///url?opi=1', 'https://www.choice.com.au/vacuums'] })]);
  assert.match(prompt, /Found on: choice\.com\.au$/m);
});
