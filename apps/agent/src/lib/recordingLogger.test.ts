import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordingLogger } from './recordingLogger.js';

test('a recorded line keeps its fields as the printed line shows them, an Error as its message', () => {
  const { log, lines } = recordingLogger();

  log.warn('could not connect', { slug: 'a-post', error: new Error('connect ECONNREFUSED 10.0.0.5:5432'), gone: undefined });

  assert.deepEqual(lines, [
    {
      level: 'warn',
      message: 'could not connect',
      fields: { slug: 'a-post', error: 'connect ECONNREFUSED 10.0.0.5:5432' },
    },
  ]);
});
