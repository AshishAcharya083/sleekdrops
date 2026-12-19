import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseUrl } from './base-url.ts';

test('a base URL loses its whitespace and trailing slashes, so an appended path has one slash', () => {
  assert.equal(`${baseUrl(' https://ingest.test// ')}/v1/ingest/logs`, 'https://ingest.test/v1/ingest/logs');
  assert.equal(baseUrl('https://ingest.test/eu'), 'https://ingest.test/eu');
  assert.equal(baseUrl('  '), '');
});
