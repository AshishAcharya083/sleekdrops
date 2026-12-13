import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FEEDBACK_IDENTITY_UNCONFIGURED_ERROR,
  hmacHex,
  OperatorSignatureError,
  signOperator,
} from './operatorSignature.js';

test('the signature is the lowercase hex HMAC-SHA256 of the id', () => {
  // The published HMAC-SHA256 example vector.
  assert.equal(
    hmacHex('key', 'The quick brown fox jumps over the lazy dog'),
    'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
  );
});

test('an operator id is signed with the secret exactly as sent', () => {
  assert.deepEqual(
    signOperator(
      { operator_id: '3f2a9c4e-8b1d-4e6f-9a2b-7c5d1e0f4a3b' },
      { secret: 'test-feedback-identity-secret' },
    ),
    {
      operator_id: '3f2a9c4e-8b1d-4e6f-9a2b-7c5d1e0f4a3b',
      signature: 'd6477ca370ce4622948f2111089de48807ad12158c70fdcc7070d3f401de888d',
    },
  );
});

test('signing is refused with a 503 when the environment has no secret', () => {
  assert.throws(
    () => signOperator({ operator_id: 'op-abc' }, { secret: '' }),
    (err: unknown) =>
      err instanceof OperatorSignatureError &&
      err.name === 'OperatorSignatureError' &&
      err.status === 503 &&
      err.message === FEEDBACK_IDENTITY_UNCONFIGURED_ERROR,
  );
});
