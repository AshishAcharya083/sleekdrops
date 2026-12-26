// The queries are covered in dailyArticles.db.test.ts and autopilot.db.test.ts.
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRotationTurn, ROTATION_TURNS } from './dailyTopics.js';

test('only a side of the rotation is a turn', () => {
  for (const turn of ROTATION_TURNS) assert.equal(isRotationTurn(turn), true, turn);
  for (const value of ['guide', 'Preview', '', null, undefined]) assert.equal(isRotationTurn(value), false, String(value));
});
