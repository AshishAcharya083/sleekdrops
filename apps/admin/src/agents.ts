/**
 * The agents whose model the Settings tab can override, and the names the
 * panel calls them by.
 *
 * Every agent here runs a prompt, so it has a model worth overriding.
 * `assembler` and `publisher` run deterministic code; `image_agent` is pinned
 * to Gemini for vision and hero generation. An override on any of the three
 * would either do nothing or break the stage, so none of them is offered.
 */
export const AGENTS = [
  'topic_scout',
  'researcher',
  'keyword_strategist',
  'angle_editor',
  'outliner',
  'writer',
  'seo_reviewer',
  'editor',
] as const;

export type PromptAgent = (typeof AGENTS)[number];

export const AGENT_LABELS: Record<PromptAgent, string> = {
  topic_scout: 'Topic scout',
  researcher: 'Researcher',
  keyword_strategist: 'Keyword strategist',
  angle_editor: 'Angle editor',
  outliner: 'Outliner',
  writer: 'Writer',
  seo_reviewer: 'SEO reviewer',
  editor: 'Editor',
};

/** "No overrides", "1 override" or "3 overrides": the per-agent models set. */
export function overrideSummary(models: Readonly<Record<string, string>> | undefined): string {
  const count = AGENTS.filter((agent) => (models?.[agent] ?? '') !== '').length;
  if (count === 0) return 'No overrides';
  return count === 1 ? '1 override' : `${count} overrides`;
}
