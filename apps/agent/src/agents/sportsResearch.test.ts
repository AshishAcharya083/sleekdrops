import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEvidence, EvidenceGateError, normaliseDossier } from '../content/evidence.js';
import { UsageTracker } from '../llm/index.js';
import { withModelStub, type StubbedCall } from '../llm/modelStub.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { promptContextFromSeed } from './context.js';
import { runResearcher } from './researcher.js';
import type { ArticleRow } from '../pipeline/types.js';

const ctx = promptContextFromSeed(peakoddsSeed, 'global');
const preview = {
  title: 'United Cup group winner', post_type: 'preview', category: 'Tennis', event_starts_at: null,
} as ArticleRow;
const price = {
  product: 'United Cup, Group A, United States', value: 1.85, currency: 'unknown',
  retailer: 'Sports News', sourceUrl: 'https://news.example/tennis', dateChecked: '2025-12-13',
  observedAt: '2025-12-13T11:32:00+11:00',
};
const dossier = {
  summary: 'United Cup groups and dates',
  facts: ['primary', 'primary', 'primary', 'primary', 'expert', 'expert'].map((tier, n) => ({
    fact: `Fixture detail ${n}`, tier, sourceUrl: `https://example.org/${n}`,
  })),
  keywords: { primary: 'United Cup groups' },
  competitorNotes: 'The other previews list dates but leave out how the deciding doubles works in each group.',
  products: [], failureModes: [], whoShouldNotBuy: [], ownerComplaints: [], testedClaims: [], priceObservations: [],
};

test('preview odds must carry a unitless decimal, a permitted source and a real observation time', () => {
  for (const invalid of [
    { value: 'Not open' }, { value: 'No published price' }, { value: '$45' }, { value: 45, currency: 'AUD' },
    { value: '+150' }, { value: '3/2' }, { value: 1 }, { value: 1.234 },
    { observedAt: '2025-02-30T11:32Z', dateChecked: '2025-02-30' }, { observedAt: '2025-12-13T24:00Z' },
    { observedAt: undefined }, { observedAt: '13 December 2025, AEDT' }, { observedAt: '2025-12-13T11:32' },
    { observedAt: '2999-12-13T11:32Z', dateChecked: '2999-12-13' }, { dateChecked: '2025-12-14' },
    { sourceUrl: '' }, { sourceUrl: 'https://www.sportsbet.com.au/tennis' }, { product: '' },
  ]) {
    const result = normaliseDossier({ priceObservations: [{ ...price, ...invalid }] }, ctx.platform);
    assert.deepEqual(result.priceObservations, [], JSON.stringify(invalid));
  }
  const mixed = normaliseDossier({ ...dossier, priceObservations: [price, { ...price, value: '-150' }] }, ctx.platform);
  assert.deepEqual(mixed.priceObservations, [price]);
  assert.ok(checkEvidence(mixed, 'preview').pass);
});

function exercise(article: ArticleRow, first: unknown, second: unknown, calls: StubbedCall[], searches: string[][]) {
  return withModelStub(async (call) => {
    calls.push(call);
    if (call.prompt.startsWith('Plan web research')) return '{}';
    return JSON.stringify(call.prompt.startsWith('Synthesize') ? first : second);
  }, () => runResearcher(ctx, article, null, 'test', new UsageTracker(), {
    search: async (queries) => { searches.push(queries); return []; },
  }).then(({ dossier }) => dossier));
}

test('without an event start on the topic, a preview still needs odds and gets one targeted search', async () => {
  const calls: StubbedCall[] = [];
  const searches: string[][] = [];
  const result = await exercise(preview, dossier, { priceObservations: [price] }, calls, searches);
  assert.deepEqual(result.priceObservations, [price]);
  assert.equal(result.sufficiency?.pass, true);
  assert.equal(searches.length, 2);
  assert.ok(searches[1].every((q) => q.includes('odds')));
  assert.doesNotMatch(JSON.stringify(searches), /RRP|jb hi-fi|gsmarena|owner reviews/i);
  assert.equal(calls.length, 3);
  for (const call of calls.slice(1)) {
    assert.match(call.prompt, /"observedAt": string/);
    assert.match(call.prompt, /Exclude other events/);
    assert.doesNotMatch(call.prompt, /manufacturer|retailer listing|protocol-publishing|RRP|GSMArena/);
  }
});

test('an empty or unusable second sweep stops before writing and explains the missing price', async () => {
  const calls: StubbedCall[] = [];
  const searches: string[][] = [];
  await assert.rejects(exercise(preview, dossier, { priceObservations: [
    { ...price, observedAt: undefined }, { ...price, sourceUrl: 'https://bet365.com/line' },
  ] }, calls, searches), (error: unknown) => {
    assert.ok(error instanceof EvidenceGateError);
    assert.match(error.message, /sourced decimal odds with an observation time 0\/1/);
    assert.match(error.message, /retry research when prices are published/);
    assert.doesNotMatch(error.message, /retailer|specs|launch window/);
    return true;
  });
  assert.equal(searches.length, 2);
});

test('sports articles need no price, and a shortfall in expert facts sends the second search to sports sources', async () => {
  const searches: string[][] = [];
  const article = { ...preview, post_type: 'article' };
  const result = await exercise(article, { ...dossier, facts: dossier.facts.slice(0, 4) },
    { facts: dossier.facts.slice(4) }, [], searches);
  assert.equal(result.sufficiency?.pass, true);
  assert.deepEqual(result.priceObservations, []);
  assert.equal(searches.length, 2);
  assert.match(searches[1].join(' '), /sports analysis/);
  assert.doesNotMatch(searches[1].join(' '), /gsmarena|dxomark|odds/);
});

test('a scheduled preview keeps its verified start while a missing odds time gets a targeted search', async () => {
  const calls: StubbedCall[] = [];
  const searches: string[][] = [];
  const eventStart = {
    startsAt: '2027-01-01T12:00:00+11:00',
    sourceUrl: 'https://league.example/schedule',
    observedAt: price.observedAt,
  };
  const scheduled = { ...preview, event_starts_at: new Date(eventStart.startsAt) };
  const first = { ...dossier, eventStart, priceObservations: [{ ...price, observedAt: undefined }] };
  const result = await exercise(scheduled, first, { priceObservations: [price] }, calls, searches);
  assert.deepEqual(result.eventStart, eventStart);
  assert.deepEqual(result.priceObservations, [price]);
  assert.equal(calls.length, 3);
  assert.match(calls[2].prompt, /second, targeted sweep/);
  assert.ok(searches[1].every((q) => q.includes('odds')));
});
