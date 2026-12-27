import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentDigest } from './digest.js';

test('contentDigest is the same for the same content whatever its key order, and differs for other content', () => {
  const digest = contentDigest({ price: 100, page: 'https://a.example/p', nested: { b: 1, a: 2 } });
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(contentDigest({ nested: { a: 2, b: 1 }, page: 'https://a.example/p', price: 100 }), digest);
  assert.notEqual(contentDigest({ price: 101, page: 'https://a.example/p', nested: { b: 1, a: 2 } }), digest);
});

test('contentDigest cuts the digest to the length asked for', () => {
  assert.equal(contentDigest(['a', 1], 8), contentDigest(['a', 1]).slice(0, 8));
});
