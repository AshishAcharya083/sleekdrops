// The taxonomy's whole value is in what it refuses to call transient. A wrong
// 'transient' burns three stage runs and still fails the card; a wrong
// 'genuine' only costs what every failure costs today. These tests hold that
// asymmetry in place, and they name real errors - the ones the pipeline
// actually throws or actually receives - rather than invented ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGateError, NoProductsError } from '../content/evidence.js';
import { MissingConfigError } from '../lib/missingConfigError.js';
import { classifyFailure, FAILURE_CLASSES, isFailureClass, MAX_STAGE_ATTEMPTS, stageRetryDelayMs } from './failures.js';
import { dossierCheck } from '../agents/researcher.js';
import { EngineAnswerCutError } from '../llm/claude.js';
import { extractJson, repromptJson, requireKeys, type ShapeCheck } from '../llm/index.js';
import { assertSearchWorked } from '../tools/searchOutage.js';

const classOf = (err: unknown): string => classifyFailure(err).failureClass;

test('the parse failure that killed a card is transient', () => {
  // The reported one, verbatim: the outliner's reply had balanced braces but
  // malformed content, so JSON.parse threw from inside extractJson.
  const err = new SyntaxError(
    "Expected ',' or ']' after array element in JSON at position 2546 (line 61 column 7)",
  );
  assert.equal(classOf(err), 'transient');
  assert.equal(classifyFailure(err).signal, 'parse');
});

test('a sweep in which no search found anything is an outage, and one with a single result is not a fault', () => {
  const hit = { title: 'A test', url: 'https://example.com/test', content: 'Measured.' };
  let err: unknown;
  try {
    assertSearchWorked([{ query: 'specs', results: [] }, { query: 'owners', results: [] }]);
  } catch (outage) {
    err = outage;
  }
  assert.deepEqual(classifyFailure(err), { failureClass: 'outage', signal: null });
  // Thin results are a finding about the topic, and the evidence check's to judge.
  assert.doesNotThrow(() => assertSearchWorked([{ query: 'specs', results: [] }, { query: 'owners', results: [hit] }]));
  assert.doesNotThrow(() => assertSearchWorked([]), 'nothing was searched for');
});

test("extractJson's own two refusals are transient", () => {
  const truncated = (): unknown => {
    try {
      extractJson('{"summary":"cut off here');
    } catch (err) {
      return err;
    }
  };
  const noJson = (): unknown => {
    try {
      extractJson('I could not complete that request.');
    } catch (err) {
      return err;
    }
  };
  assert.equal(classOf(truncated()), 'transient');
  assert.equal(classOf(noJson()), 'transient');
});

test('a shape complaint is transient - the model can be asked again', async () => {
  // Both producers the stages actually use, through repromptJson the way
  // chatJson runs them: requireKeys on outline/write/seo_review and friends,
  // and the dossier's own check on research, whose complaints share no words
  // with requireKeys'. Classification must not depend on the phrasing.
  const exhausted = async (reply: string, check: ShapeCheck<unknown>): Promise<unknown> => {
    try {
      await repromptJson(async () => reply, 'Produce the value.', check);
    } catch (err) {
      return err;
    }
    assert.fail('an unusable reply must not come back as a value');
  };

  for (const [reply, check] of [
    ['{"facts":[]}', requireKeys<{ facts: unknown; products: unknown }>('facts', 'products')],
    ['[1,2,3]', requireKeys<{ facts: unknown }>('facts')],
    ['{"summary":"A dossier with nothing in it."}', dossierCheck('guide')],
    ['[{"claim":"one fact"}]', dossierCheck('article')],
  ] as const) {
    const err = await exhausted(reply, check);
    const complaint = check(JSON.parse(reply));
    assert.equal((err as Error).message, complaint, 'the operator still reads the complaint itself');
    assert.deepEqual(classifyFailure(err), { failureClass: 'transient', signal: 'shape' }, complaint ?? '');
  }
});

test('a parse failure out of repromptJson is tagged as one', async () => {
  let err: unknown;
  try {
    await repromptJson(async () => '{"summary":"cut off here', 'Produce the value.');
  } catch (caught) {
    err = caught;
  }
  assert.deepEqual(classifyFailure(err), { failureClass: 'transient', signal: 'parse' });
});

test('timeouts, socket faults and throttled providers are transient', () => {
  for (const message of [
    'SearXNG general search failed (HTTP 429): Too Many Requests',
    'Supabase Storage upload of heroes/quiet.png failed (HTTP 503): {"statusCode":"503"}',
    'Connection terminated unexpectedly',
    'HTTP 502 fetching www.choice.com.au',
    'The operation was aborted',
    'Claude engine returned an empty completion',
  ]) {
    assert.equal(classOf(new Error(message)), 'transient', message);
  }

  const socket = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
  assert.equal(classOf(socket), 'transient');

  // What `fetch` actually throws: the reason is only on the cause.
  const fetchFailed = new TypeError('fetch failed', {
    cause: Object.assign(new Error('connect ETIMEDOUT 1.2.3.4:443'), { code: 'ETIMEDOUT' }),
  });
  assert.equal(classOf(fetchFailed), 'transient');

  // The pooler recycling a connection under a publish: the server says why in
  // its SQLSTATE, which node-postgres puts on `code`.
  const recycled = Object.assign(new Error('terminating connection due to administrator command'), {
    code: '57P01',
  });
  assert.equal(classifyFailure(recycled).signal, 'database');
});

test('an engine that hangs or falls over is transient', () => {
  // The deadline messages claude.ts and gemini.ts actually throw. Neither says
  // "timeout" or "aborted", so they only classify correctly if the engine
  // signature names them - and a hung engine is the most retryable fault the
  // pipeline has, well inside the stage budget that would otherwise catch it.
  for (const message of [
    'Claude engine did not answer within 10 minutes',
    'Gemini engine did not answer within 10 minutes',
    'Claude engine failed (error_during_execution)',
    'Claude engine hit its 30-turn budget before answering',
    'Claude engine ended without a result message',
  ]) {
    const verdict = classifyFailure(new Error(message));
    assert.equal(verdict.failureClass, 'transient', message);
    assert.equal(verdict.signal, 'engine', message);
  }
});

test('an answer the engine cut off is transient', () => {
  assert.deepEqual(classifyFailure(new EngineAnswerCutError()), { failureClass: 'transient', signal: 'engine' });
});

test('a dossier too thin to write from is a verdict on the content - another gather reaches the same count', () => {
  const gate = new EvidenceGateError({
    pass: false,
    postType: 'guide',
    message: 'Evidence is too thin to write a guide from: dated price observations 0/3.',
    shortfalls: [],
    counts: {},
    checkedAt: new Date().toISOString(),
  });
  for (const thin of [gate, new NoProductsError('best stick vacuum', 'Transactional', 'article')]) {
    assert.deepEqual(classifyFailure(thin), { failureClass: 'content', signal: null }, thin.message);
  }
});

test('contract failures are genuine, and so is anything unrecognised', () => {
  for (const message of [
    'no affiliate links for a transactional piece: the dossier carried 3 product(s), the draft ' +
      'linked 3 /go/ slug(s), and healing recovered 0 of 3. There is nothing on the page for a ' +
      'reader to click.',
    'the post\'s frontmatter is not valid JSON — refusing to overwrite it',
    'researcher is set to run on claude-opus-5. No Claude credential is configured',
    'publish target for sleekdrops: DATABASE_URL is not set',
    'relation "posts" does not exist',
    'something nobody has seen before',
  ]) {
    assert.equal(classOf(new Error(message)), 'genuine', message);
  }
});

test('missing configuration is genuine - no retry supplies the setting', () => {
  const missing = new MissingConfigError('SEARXNG_URL', 'web search is off until it names the SearXNG service');
  assert.deepEqual(classifyFailure(missing), { failureClass: 'genuine', signal: null });
});

test('a thrown non-Error is genuine rather than a crash', () => {
  assert.equal(classOf('just a string'), 'genuine');
  assert.equal(classOf(undefined), 'genuine');
});

test('only a known failure class is accepted', () => {
  for (const failureClass of FAILURE_CLASSES) assert.equal(isFailureClass(failureClass), true, failureClass);
  for (const value of ['timeout', 'Genuine', '', null, undefined]) assert.equal(isFailureClass(value), false, String(value));
});

test('the retry is bounded and backs off', () => {
  assert.equal(MAX_STAGE_ATTEMPTS, 3, 'at most two retries, per the runner contract');
  assert.deepEqual(
    [1, 2].map(stageRetryDelayMs),
    [2_000, 4_000],
    'each wait doubles, so a throttled provider gets time to clear',
  );
});
