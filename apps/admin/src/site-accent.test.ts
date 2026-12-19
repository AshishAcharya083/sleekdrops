import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteAccent } from './site-accent.ts';

test('SleekDrops wears cherry and PunterGang wears flare', () => {
  assert.equal(siteAccent('sleekdrops'), 'cherry');
  assert.equal(siteAccent('peakodds'), 'flare');
});

test('a site with no accent of its own falls back to ink', () => {
  assert.equal(siteAccent('newsite'), 'ink');
  assert.equal(siteAccent(''), 'ink');
});

test('before any site is chosen the shell is ink', () => {
  assert.equal(siteAccent(null), 'ink');
  assert.equal(siteAccent(undefined), 'ink');
});

test('an id that is an Object property name is not mistaken for a site', () => {
  assert.equal(siteAccent('constructor'), 'ink');
  assert.equal(siteAccent('toString'), 'ink');
});
