// A fact a writing stage found, from the moment record_fact files it to the
// number the published Sources list gives it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';
import type { ResearchDossier } from '../pipeline/types.js';
import { type FoundFact, FoundFactLedger, withFoundFacts } from './foundFacts.js';
import { dossierSources } from './sources.js';

const SHOPPING = { id: 'sleekdrops', monetisation: 'amazon' } as const;
const PUNTERGANG = { id: PEAKODDS_PLATFORM_ID, monetisation: 'betting' } as const;

const SPEC_PAGE = 'https://www.sony.com.au/headphones/wh-1000xm6';
const LAB_PAGE = 'https://www.rtings.com/headphones/reviews/sony/wh-1000xm6';
const NEW_PAGE = 'https://www.sony.com.au/support/wh-1000xm6/battery';

const research = {
  summary: 'Sony WH-1000XM6.',
  facts: [{ fact: 'The XM6 weighs 254 g.', sourceUrl: SPEC_PAGE, tier: 'primary', date: '2026', publisher: 'Sony' }],
  claims: [
    {
      subject: 'Sony WH-1000XM6',
      metric: 'Battery life',
      measuredValue: '31 hours',
      measuredBy: 'RTINGS',
      conditions: 'ANC on',
      measuredOn: '2026-06-01',
      measuredSourceUrl: LAB_PAGE,
      withdrawnValue: null,
    },
  ],
} as unknown as ResearchDossier;

const found = (overrides: Partial<FoundFact> = {}): FoundFact => ({
  fact: 'Sony rates the XM6 at 30 hours with noise cancelling on.',
  sourceUrl: NEW_PAGE,
  publisher: 'Sony',
  date: '2026-11',
  tier: 'primary',
  ...overrides,
});

const read = (...urls: string[]) => new Set(urls);

test('a fact from a new page is numbered after every source, and each new page after the last', () => {
  const ledger = new FoundFactLedger(research, SHOPPING, 'write');
  const OTHER_PAGE = 'https://www.sony.com.au/support/wh-1000xm6/charging';

  const first = ledger.record(found(), read(NEW_PAGE, OTHER_PAGE));
  const sameAgain = ledger.record(found({ fact: 'A 3-minute charge gives 3 hours.' }), read(NEW_PAGE, OTHER_PAGE));
  const second = ledger.record(found({ sourceUrl: OTHER_PAGE, fact: 'USB-C charging only.' }), read(NEW_PAGE, OTHER_PAGE));

  assert.equal(first.reply, 'Recorded in the research as source [3]: cite the fact as [3].');
  assert.equal(sameAgain.reply, 'Recorded in the research as source [3]: cite the fact as [3].');
  assert.equal(second.reply, 'Recorded in the research as source [4]: cite the fact as [4].');
});

test('on a site that cites in plain words, the reply asks for the source by name and gives no number', () => {
  const ledger = new FoundFactLedger(research, PUNTERGANG, 'write');

  const recording = ledger.record(found({ publisher: 'OddsChecker' }), read(NEW_PAGE));

  assert.equal(
    recording.reply,
    'Recorded in the research. Write no citation marker: name the source in words where the reader needs it (OddsChecker).',
  );
});

test('found facts join the end of the research once each, and the Sources list numbers them as record_fact said', () => {
  const ledger = new FoundFactLedger(research, SHOPPING, 'write');
  const told = ledger.record(found(), read(NEW_PAGE)).reply;
  ledger.record(found({ fact: '  Sony rates the XM6 at 30 hours   with noise cancelling on. ' }), read(NEW_PAGE));

  const merged = withFoundFacts(research, ledger.outcome().facts);
  const mergedAgain = withFoundFacts(merged, ledger.outcome().facts);

  assert.deepEqual(merged.facts.slice(0, 1), research.facts, 'the research\'s own facts keep their place');
  assert.deepEqual(merged.facts.slice(1), [
    {
      fact: 'Sony rates the XM6 at 30 hours with noise cancelling on.',
      sourceUrl: NEW_PAGE,
      tier: 'primary',
      date: '2026-11',
      publisher: 'Sony',
      foundBy: 'write',
    },
  ]);
  assert.deepEqual(mergedAgain, merged, 'a fact already in the research is not added again');
  assert.deepEqual(
    dossierSources(merged, false).map((source) => source.url),
    [SPEC_PAGE, LAB_PAGE, NEW_PAGE],
    'the claim-only page keeps the number the draft may already cite it by',
  );
  assert.match(told, /source \[3\]/);
});
