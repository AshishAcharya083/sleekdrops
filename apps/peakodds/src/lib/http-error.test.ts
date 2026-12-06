import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpError } from './http-error.ts';

test('a failed response whose body cannot be read still names the service, the operation and the status', async () => {
  const response = new Response('already read', { status: 503 });
  await response.text();
  const error = await httpError('Supabase', 'posts query', response);
  assert.equal(error.message, 'Supabase posts query failed (HTTP 503)');
});
