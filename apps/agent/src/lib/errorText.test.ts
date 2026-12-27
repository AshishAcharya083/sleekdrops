import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorLogFields } from './errorText.js';
import { formatLogLine } from './log.js';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl';
const ANTHROPIC_TOKEN = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz';

class EngineExitError extends Error {
  override name = 'EngineExitError';
}

test('errorLogFields redacts a credential in the error, its stack and the line it is logged on', () => {
  const err = new EngineExitError(`codex exited: {"access_token": "${JWT}"} using ${ANTHROPIC_TOKEN}`);

  const fields = errorLogFields(err);
  const line = formatLogLine('error', 'runner', 'stage failed', { ...fields });

  assert.ok(fields.error instanceof EngineExitError);
  assert.equal(fields.error_class, 'EngineExitError');
  for (const text of [line, (fields.error as Error).message, fields.error.stack ?? '', fields.stack ?? '']) {
    assert.ok(!text.includes(JWT), text);
    assert.ok(!text.includes(ANTHROPIC_TOKEN), text);
  }
  assert.match(JSON.parse(line).error as string, /\[redacted\]/);
  assert.ok(err.message.includes(ANTHROPIC_TOKEN), 'the caught error itself is left as it was');
});

test('errorLogFields keeps a Postgres error recognisable after scrubbing it', () => {
  const err = Object.assign(new Error(`invalid input: "${ANTHROPIC_TOKEN}"`), { severity: 'ERROR', code: '22P02' });

  const { error } = errorLogFields(err);

  assert.ok(error instanceof Error);
  assert.ok(!error.message.includes(ANTHROPIC_TOKEN));
  assert.equal((error as Error & { code?: string }).code, '22P02');
  assert.equal((error as Error & { severity?: string }).severity, 'ERROR');
});

test('errorLogFields hands back an error with nothing to scrub as it is', () => {
  const err = new Error('connection refused');

  assert.equal(errorLogFields(err).error, err);
});

test('errorLogFields scrubs a thrown non-Error value into text', () => {
  assert.deepEqual(errorLogFields(`token ${ANTHROPIC_TOKEN}`), { error: 'token [redacted Anthropic credential]' });
});
