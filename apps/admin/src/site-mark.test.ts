import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteMark } from './site-mark.ts';

test('PunterGang shows its logo and SleekDrops its mark', () => {
  assert.match(siteMark('peakodds') ?? '', /\/brand\/puntergang-logo\.svg$/);
  assert.match(siteMark('sleekdrops') ?? '', /\/brand\/sleekdrops-mark\.svg$/);
});

test('a site with no mark of its own gets none, even for an Object property name', () => {
  assert.equal(siteMark('newsite'), null);
  assert.equal(siteMark('constructor'), null);
});
