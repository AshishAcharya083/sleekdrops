import { test } from 'node:test';
import assert from 'node:assert/strict';

import { identifySigned, UNSIGNED_IDENTITY_MESSAGE, type OperatorIdentityDeps } from './operator-identity.ts';

const OPERATOR_ID = '3f2a9c4e-8b1d-4e6f-9a2b-7c5d1e0f4a3b';
const SIGNATURE = 'd6477ca370ce4622948f2111089de48807ad12158c70fdcc7070d3f401de888d';

/** Deps that record what the identity step did, signing with `sign`. */
function recording(sign: OperatorIdentityDeps['sign']) {
  const calls = { identify: [] as unknown[][], warn: [] as unknown[][], report: [] as unknown[] };
  const deps: OperatorIdentityDeps = {
    sign,
    identify: (...args) => calls.identify.push(args),
    warn: (...args) => calls.warn.push(args),
    report: (error) => calls.report.push(error),
  };
  return { deps, calls };
}

test('the operator is identified with the signature the agent made for their id', async () => {
  const signed: string[] = [];
  const { deps, calls } = recording(async (id) => {
    signed.push(id);
    return SIGNATURE;
  });
  assert.equal(await identifySigned(OPERATOR_ID, deps), true);
  assert.deepEqual(signed, [OPERATOR_ID]);
  assert.deepEqual(calls.identify, [[OPERATOR_ID, undefined, { userSignature: SIGNATURE }]]);
  assert.deepEqual(calls.warn, []);
});

test('a failed signature request writes one warn line and identifies without a signature', async () => {
  const refusal = new Error('operator signing is off');
  const { deps, calls } = recording(async () => {
    throw refusal;
  });
  assert.equal(await identifySigned(OPERATOR_ID, deps), false);
  assert.deepEqual(calls.warn, [[UNSIGNED_IDENTITY_MESSAGE, { operation: 'operator_identify', outcome: 'unsigned' }]]);
  assert.deepEqual(calls.identify, [[OPERATOR_ID]]);
  assert.deepEqual(calls.report, [refusal]);
});
