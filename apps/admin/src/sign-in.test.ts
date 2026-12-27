import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  authRefusalForStatus,
  operatorScreen,
  readSignInCallback,
  SIGN_IN_CALLBACK_PATH,
  SIGN_IN_NO_CODE_MESSAGE,
  signInFailureText,
  type OperatorAuthState,
} from './sign-in.ts';

const EMAIL = 'operator@example.test';

test('Supabase sends the operator back to one fixed path on the panel', () => {
  assert.equal(SIGN_IN_CALLBACK_PATH, '/auth/callback');
});

test('the callback carries the code to exchange', () => {
  assert.deepEqual(readSignInCallback({ pathname: SIGN_IN_CALLBACK_PATH, search: '?code=abc-123' }), {
    kind: 'code',
    code: 'abc-123',
  });
});

test('any other page is not the callback, even with a code in its query', () => {
  assert.equal(readSignInCallback({ pathname: '/', search: '?code=abc' }), null);
  assert.equal(readSignInCallback({ pathname: '/channels/meta-callback', search: '?code=abc&state=xyz' }), null);
  assert.equal(readSignInCallback({ pathname: `${SIGN_IN_CALLBACK_PATH}/extra`, search: '?code=abc' }), null);
});

test('a closed or refused Google dialog reads as cancelled, not as a failure', () => {
  assert.deepEqual(
    readSignInCallback({ pathname: SIGN_IN_CALLBACK_PATH, search: '?error=access_denied&error_description=denied' }),
    { kind: 'cancelled' },
  );
});

test('an error Supabase sends back is shown in its own words', () => {
  assert.deepEqual(
    readSignInCallback({
      pathname: SIGN_IN_CALLBACK_PATH,
      search: '?error=server_error&error_description=Unable+to+exchange+external+code',
    }),
    { kind: 'failed', message: 'Unable to exchange external code' },
  );
  assert.deepEqual(readSignInCallback({ pathname: SIGN_IN_CALLBACK_PATH, search: '?error=server_error' }), {
    kind: 'failed',
    message: 'server_error',
  });
});

test('a callback with neither a code nor an error fails instead of signing anyone in', () => {
  assert.deepEqual(readSignInCallback({ pathname: SIGN_IN_CALLBACK_PATH, search: '' }), {
    kind: 'failed',
    message: SIGN_IN_NO_CODE_MESSAGE,
  });
});

const state = (patch: Partial<OperatorAuthState>): OperatorAuthState => ({
  configured: true,
  session: { email: EMAIL },
  check: { kind: 'pending' },
  signInError: null,
  ...patch,
});

test('without Supabase settings from the agent the panel shows only that sign-in is not configured', () => {
  assert.deepEqual(operatorScreen(state({ configured: false })), { kind: 'not_configured' });
  assert.deepEqual(operatorScreen(state({ configured: false, check: { kind: 'allowed', email: EMAIL } })), {
    kind: 'not_configured',
  });
});

test('with no session only the sign-in screen shows, with why the last sign-in did not finish', () => {
  assert.deepEqual(operatorScreen(state({ session: null })), { kind: 'sign_in', error: null });
  assert.deepEqual(operatorScreen(state({ session: null, signInError: 'Your sign-in ended. Sign in again.' })), {
    kind: 'sign_in',
    error: 'Your sign-in ended. Sign in again.',
  });
  // A stale allowed check never opens the panel once the session is gone.
  assert.deepEqual(operatorScreen(state({ session: null, check: { kind: 'allowed', email: EMAIL } })), {
    kind: 'sign_in',
    error: null,
  });
});

test('the panel waits while the session is restored and while the agent checks it', () => {
  assert.deepEqual(operatorScreen(state({ session: undefined })), { kind: 'loading' });
  assert.deepEqual(operatorScreen(state({ check: { kind: 'pending' } })), { kind: 'loading' });
});

test('an account the agent refuses sees the not-allowed screen naming its Google email', () => {
  assert.deepEqual(operatorScreen(state({ check: { kind: 'not_allowed' } })), { kind: 'not_allowed', email: EMAIL });
});

test('a check that could not finish says so for the signed-in email, without opening the panel', () => {
  assert.deepEqual(operatorScreen(state({ check: { kind: 'failed', message: 'API unreachable' } })), {
    kind: 'check_failed',
    email: EMAIL,
    message: 'API unreachable',
  });
});

test('only an account the agent let in sees the panel, under the email the agent confirmed', () => {
  assert.deepEqual(operatorScreen(state({ check: { kind: 'allowed', email: EMAIL } })), { kind: 'panel', email: EMAIL });
});

test("the agent's 401 ends the sign-in and its 403 refuses the account; nothing else does", () => {
  assert.equal(authRefusalForStatus(401), 'signed_out');
  assert.equal(authRefusalForStatus(403), 'not_allowed');
  for (const status of [200, 400, 404, 409, 500, 503]) assert.equal(authRefusalForStatus(status), null, String(status));
});

test("a sign-in Google or Supabase did not finish is told in the provider's words, or plainly without any", () => {
  assert.equal(signInFailureText(new Error('invalid flow state, no valid flow state found')),
    'Sign-in did not finish: invalid flow state, no valid flow state found');
  assert.equal(signInFailureText('Unable to exchange external code'), 'Sign-in did not finish: Unable to exchange external code');
  assert.equal(signInFailureText(new Error('  ')), 'Sign-in did not finish. Try again.');
  assert.equal(signInFailureText({ unexpected: true }), 'Sign-in did not finish. Try again.');
});
