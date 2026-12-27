import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_LABELS, AGENTS } from './stages.ts';

test('every agent whose model can be overridden has a readable name, and nothing else does', () => {
  assert.deepEqual(Object.keys(AGENT_LABELS).sort(), [...AGENTS].sort());
  assert.equal(AGENTS.length, 11);
  assert.deepEqual(
    AGENTS.map((agent) => AGENT_LABELS[agent]),
    [
      'Topic scout',
      'Topic picker',
      'Researcher',
      'Keyword strategist',
      'Angle editor',
      'Outliner',
      'Writer',
      'SEO reviewer',
      'Editor',
      'Image agent',
      'Approver',
    ],
  );
});
