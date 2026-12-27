// POST /api/operator-signature as the panel calls it: behind operator sign-in,
// before the panel has chosen a site, with the operator id in a JSON body.
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, TEST_OPERATOR_AUTH } from './testClient.js';

process.env.DEVTEAM_FEEDBACK_IDENTITY_SECRET = 'test-feedback-identity-secret';

const { SIGN_IN_REQUIRED_ERROR } = await import('../lib/operatorAccess.js');
const { createApp } = await import('./server.js');
const { OPERATOR_SIGNATURE_PATH } = await import('./platform.js');

const app = createApp({ operatorAuth: TEST_OPERATOR_AUTH });
const OPERATOR_ID = '3f2a9c4e-8b1d-4e6f-9a2b-7c5d1e0f4a3b';

test('the operator id is answered with its HMAC-SHA256 under the environment secret', async () => {
  const reply = await call(app, null, OPERATOR_SIGNATURE_PATH, { method: 'POST', body: { operator_id: OPERATOR_ID } });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body, {
    operator_signature: {
      operator_id: OPERATOR_ID,
      signature: 'd6477ca370ce4622948f2111089de48807ad12158c70fdcc7070d3f401de888d',
    },
  });
});

test('a field beside the operator id is ignored and the id signed as usual', async () => {
  const reply = await call<{ operator_signature: { signature: string } }>(app, null, OPERATOR_SIGNATURE_PATH, {
    method: 'POST',
    body: { operator_id: OPERATOR_ID, extra: true },
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.body.operator_signature.signature, 'd6477ca370ce4622948f2111089de48807ad12158c70fdcc7070d3f401de888d');
});

test('a malformed operator id is refused with a 400 naming the field', async () => {
  for (const body of [{}, { operator_id: '' }, { operator_id: 'has spaces' }, { operator_id: 7 }, { operator_id: 'x'.repeat(129) }]) {
    const reply = await call<{ error: string }>(app, null, OPERATOR_SIGNATURE_PATH, { method: 'POST', body });
    assert.equal(reply.status, 400, JSON.stringify(body));
    assert.match(reply.body.error, /^operator_id: /);
  }
});

test('no signature is given without a sign-in', async () => {
  const res = await app.fetch(
    new Request(`http://localhost${OPERATOR_SIGNATURE_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator_id: OPERATOR_ID }),
    }),
  );
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: SIGN_IN_REQUIRED_ERROR });
});
