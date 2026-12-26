/**
 * What a Settings save reports as Settings Saved: the shape of the saved
 * settings - enums, counts and set/not-set flags - and never a credential
 * value. Pure, so settings-saved.test.ts pins it.
 */
import type { Settings } from './api.ts';
import type { EventProps } from './scrub.ts';

export function settingsSavedProps(saved: Settings): EventProps {
  const status = saved.llm_credentials;
  return {
    publish_mode: saved.publish_mode,
    worker_enabled: saved.worker_enabled,
    scout_interval_hours: saved.scout_interval_hours,
    auto_articles_per_day: saved.auto_articles_per_day ?? 0,
    explainer_rotation: saved.explainer_rotation === true,
    max_revision_rounds: saved.max_revision_rounds,
    max_assembly_rewrite_rounds: saved.max_assembly_rewrite_rounds,
    prose_engine: saved.llm?.prose_engine,
    claude_auth: saved.llm?.claude_auth,
    codex_auth_mode: saved.llm?.codex_auth_mode,
    models_configured: Object.keys(saved.models ?? {}).length,
    gemini_key_set: Boolean(status?.gemini_api_key?.set),
    claude_token_set: Boolean(status?.claude_token?.set),
    anthropic_key_set: Boolean(status?.anthropic_api_key?.set),
    codex_login_set: Boolean(status?.codex_auth?.set),
    openai_key_set: Boolean(status?.openai_api_key?.set),
  };
}
