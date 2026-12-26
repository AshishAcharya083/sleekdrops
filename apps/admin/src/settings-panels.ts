/**
 * Which Settings panels hold edits not saved yet, so each panel's heading can
 * say so - a collapsed panel included. A panel is compared on the values its
 * controls show, so a select moved away and back reads as unchanged.
 */
import type { LlmCredentialKey, Settings } from './api';
import { plural } from './format.ts';
import { AGENTS } from './stages.ts';

export const SETTINGS_PANELS = ['writing', 'claude', 'codex', 'gemini', 'pipeline', 'distribution', 'models'] as const;

export type SettingsPanel = (typeof SETTINGS_PANELS)[number];

/** Credentials typed on the page and not saved yet: '' clears one, an absent key leaves it. */
export type PendingCredentials = Partial<Record<LlmCredentialKey, string>>;

const PANEL_CREDENTIALS: Record<SettingsPanel, readonly LlmCredentialKey[]> = {
  writing: [],
  claude: ['claude_token', 'anthropic_api_key'],
  codex: ['codex_auth', 'openai_api_key'],
  gemini: ['gemini_api_key'],
  pipeline: [],
  distribution: [],
  models: [],
};

/** The per-network placement settings present, e.g. `facebook_link_placement`. */
export function networkPlacementKeys(settings: Settings): Array<`${string}_link_placement`> {
  return Object.keys(settings)
    .filter(
      (key): key is `${string}_link_placement` =>
        key.endsWith('_link_placement') && key !== 'distribution_link_placement',
    )
    .sort();
}

/** The Distribution summary: whether anything is queued and posted at all. */
export function distributionBadge(enabled: boolean): { tone: 'green' | 'gray'; label: string } {
  return enabled ? { tone: 'green', label: 'On' } : { tone: 'gray', label: 'Off' };
}

/** The Model per agent summary: "No overrides", "1 override" or "3 overrides". */
export function overrideSummary(models: Readonly<Record<string, string>> | undefined): string {
  const count = AGENTS.filter((agent) => (models?.[agent] ?? '') !== '').length;
  return count === 0 ? 'No overrides' : plural(count, 'override');
}

/** What a panel's controls show for `settings`, in a form two of which compare as JSON. */
function shownValues(panel: SettingsPanel, settings: Settings): unknown[] {
  const llm = settings.llm ?? {};
  switch (panel) {
    case 'writing':
      return [llm.prose_engine ?? 'claude'];
    case 'claude':
      return [llm.claude_auth ?? '', llm.claude_model ?? ''];
    case 'codex':
      return [llm.codex_auth_mode ?? '', llm.codex_model ?? ''];
    case 'gemini':
      return [llm.gemini_model ?? '', llm.image_model ?? ''];
    case 'pipeline':
      return [
        settings.scout_interval_hours ?? 24,
        settings.publish_mode,
        settings.auto_articles_per_day ?? 0,
        settings.explainer_rotation === true,
        settings.max_revision_rounds,
        settings.max_assembly_rewrite_rounds,
        settings.worker_enabled,
      ];
    case 'distribution':
      return [
        settings.distribution_enabled ?? false,
        ...['distribution_link_placement' as const, ...networkPlacementKeys(settings)].map((key) => [
          key,
          settings[key] ?? 'first_comment',
        ]),
      ];
    case 'models':
      return Object.entries(settings.models ?? {})
        .filter(([, model]) => model !== '')
        .sort(([a], [b]) => a.localeCompare(b));
    default: {
      const unknownPanel: never = panel;
      throw new Error(`unknown settings panel ${String(unknownPanel)}`);
    }
  }
}

export function isPanelDirty(
  panel: SettingsPanel,
  draft: Settings,
  saved: Settings,
  pending: PendingCredentials,
): boolean {
  if (PANEL_CREDENTIALS[panel].some((key) => pending[key] !== undefined)) return true;
  return JSON.stringify(shownValues(panel, draft)) !== JSON.stringify(shownValues(panel, saved));
}
