import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_LABELS, AGENTS, overrideSummary } from './agents.ts';

test('every agent whose model can be overridden has a readable name, and nothing else does', () => {
  assert.deepEqual(Object.keys(AGENT_LABELS).sort(), [...AGENTS].sort());
  assert.equal(AGENTS.length, 8);
  assert.deepEqual(
    AGENTS.map((agent) => AGENT_LABELS[agent]),
    ['Topic scout', 'Researcher', 'Keyword strategist', 'Angle editor', 'Outliner', 'Writer', 'SEO reviewer', 'Editor'],
  );
});

test('the Model per agent summary counts the overrides set', () => {
  assert.equal(overrideSummary(undefined), 'No overrides');
  assert.equal(overrideSummary({}), 'No overrides');
  assert.equal(overrideSummary({ writer: 'claude-opus-5' }), '1 override');
  assert.equal(overrideSummary({ writer: 'claude-opus-5', editor: 'gpt-6.2-sol', researcher: '' }), '2 overrides');
});
