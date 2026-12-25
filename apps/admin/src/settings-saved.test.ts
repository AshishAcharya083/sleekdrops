import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Settings } from './api.ts';
import { scrubProps } from './scrub.ts';
import { settingsSavedProps } from './settings-saved.ts';

const SAVED: Settings = {
  models: { writer: 'claude-opus-5' },
  publish_mode: 'auto',
  max_revision_rounds: 2,
  max_assembly_rewrite_rounds: 1,
  worker_enabled: true,
  llm: { prose_engine: 'claude', claude_auth: 'subscription' },
  llm_credentials: {
    gemini_api_key: { set: false, source: null },
    claude_token: { set: true, source: 'admin-settings' },
    anthropic_api_key: { set: false, source: null },
    codex_auth: { set: false, source: null },
    openai_api_key: { set: false, source: null },
  },
  scout_interval_hours: 24,
  daily_auto_topic: true,
  explainer_rotation: true,
};

test('a save reports its settings as enums, counts and set flags, every one surviving the scrub', () => {
  const props = settingsSavedProps(SAVED);
  assert.deepEqual(props, {
    publish_mode: 'auto',
    worker_enabled: true,
    scout_interval_hours: 24,
    daily_auto_topic: true,
    explainer_rotation: true,
    max_revision_rounds: 2,
    max_assembly_rewrite_rounds: 1,
    prose_engine: 'claude',
    claude_auth: 'subscription',
    codex_auth_mode: undefined,
    models_configured: 1,
    gemini_key_set: false,
    claude_token_set: true,
    anthropic_key_set: false,
    codex_login_set: false,
    openai_key_set: false,
  });
  const { codex_auth_mode: _unset, ...sent } = props;
  assert.deepEqual(scrubProps(props), sent);
});

test('a site that never set daily publishing reports it off', () => {
  const { daily_auto_topic: _never, ...saved } = SAVED;
  assert.equal(settingsSavedProps(saved).daily_auto_topic, false);
  assert.equal(settingsSavedProps({ ...SAVED, daily_auto_topic: false }).daily_auto_topic, false);
});

test('a site that never set the explainer rotation reports it off', () => {
  const { explainer_rotation: _never, ...saved } = SAVED;
  assert.equal(settingsSavedProps(saved).explainer_rotation, false);
});
