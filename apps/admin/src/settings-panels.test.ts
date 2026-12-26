import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Settings } from './api.ts';
import {
  distributionBadge,
  isPanelDirty,
  networkPlacementKeys,
  overrideSummary,
  SETTINGS_PANELS,
} from './settings-panels.ts';

const SAVED: Settings = {
  models: { writer: 'claude-opus-5' },
  publish_mode: 'approval',
  max_revision_rounds: 2,
  max_assembly_rewrite_rounds: 1,
  worker_enabled: true,
  llm: { prose_engine: 'claude' },
  scout_interval_hours: 24,
  distribution_enabled: false,
  facebook_link_placement: 'first_comment',
};

const dirtyPanels = (draft: Settings, pending = {}) =>
  SETTINGS_PANELS.filter((panel) => isPanelDirty(panel, draft, SAVED, pending));

test('a form as loaded holds no unsaved edits', () => {
  assert.deepEqual(dirtyPanels({ ...SAVED }), []);
});

test('each edit marks only the panel it was made in', () => {
  assert.deepEqual(dirtyPanels({ ...SAVED, llm: { prose_engine: 'codex' } }), ['writing']);
  assert.deepEqual(dirtyPanels({ ...SAVED, llm: { ...SAVED.llm, claude_model: 'claude-sonnet-5' } }), ['claude']);
  assert.deepEqual(dirtyPanels({ ...SAVED, llm: { ...SAVED.llm, codex_auth_mode: 'api_key' } }), ['codex']);
  assert.deepEqual(dirtyPanels({ ...SAVED, llm: { ...SAVED.llm, image_model: 'imagen-4.0-generate-001' } }), ['gemini']);
  assert.deepEqual(dirtyPanels({ ...SAVED, max_revision_rounds: 3 }), ['pipeline']);
  assert.deepEqual(dirtyPanels({ ...SAVED, explainer_rotation: true }), ['pipeline']);
  assert.deepEqual(dirtyPanels({ ...SAVED, auto_articles_per_day: 2 }), ['pipeline']);
  assert.deepEqual(dirtyPanels({ ...SAVED, facebook_link_placement: 'in_body' }), ['distribution']);
  assert.deepEqual(dirtyPanels({ ...SAVED, models: {} }), ['models']);
});

test('a credential typed or cleared marks its engine panel', () => {
  assert.deepEqual(dirtyPanels({ ...SAVED }, { claude_token: 'sk-ant-oat' }), ['claude']);
  assert.deepEqual(dirtyPanels({ ...SAVED }, { gemini_api_key: '' }), ['gemini'], 'a clear is an edit too');
  assert.deepEqual(dirtyPanels({ ...SAVED }, { openai_api_key: 'sk-proj' }), ['codex']);
});

test('a value typed and removed again, or a default chosen explicitly, is not an edit', () => {
  assert.deepEqual(dirtyPanels({ ...SAVED, llm: { ...SAVED.llm, claude_model: '' } }), []);
  assert.deepEqual(dirtyPanels({ ...SAVED, distribution_link_placement: 'first_comment' }), []);
  assert.deepEqual(dirtyPanels({ ...SAVED, auto_articles_per_day: 0 }), []);
  assert.deepEqual(dirtyPanels({ ...SAVED, models: { writer: 'claude-opus-5', editor: '' } }), []);
});

test('the per-network placements are found by name, and Distribution reads On or Off', () => {
  assert.deepEqual(networkPlacementKeys({ ...SAVED, distribution_link_placement: 'in_body', x_link_placement: 'in_body' }), [
    'facebook_link_placement',
    'x_link_placement',
  ]);
  assert.deepEqual(distributionBadge(true), { tone: 'green', label: 'On' });
  assert.deepEqual(distributionBadge(false), { tone: 'gray', label: 'Off' });
});

test('the Model per agent summary counts the overrides set', () => {
  assert.equal(overrideSummary(undefined), 'No overrides');
  assert.equal(overrideSummary({}), 'No overrides');
  assert.equal(overrideSummary({ writer: 'claude-opus-5' }), '1 override');
  assert.equal(overrideSummary({ writer: 'claude-opus-5', editor: 'gpt-6.2-sol', researcher: '' }), '2 overrides');
});
