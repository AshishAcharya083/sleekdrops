/**
 * What the panel says about the articles a site starts and publishes on its
 * own. The agent decides where a site stands with today's (agent
 * pipeline/dailyArticles.ts); this puts its answer into one line.
 *
 * Pure and dependency-free so it can be unit-tested (see daily-plan.test.ts).
 */
import type { Settings } from './api.ts';
import { plural } from './format.ts';

/** The most articles a day a site may be set to. Mirrors apps/agent/src/pipeline/dailyArticles.ts (autoArticlesPerDaySchema). */
export const MAX_AUTO_ARTICLES_PER_DAY = 10;

/** Where a site stands with today's automated articles. Mirrors apps/agent/src/pipeline/dailyArticles.ts (DAILY_PLAN_STATES). */
export const DAILY_PLAN_STATES = [
  'off',
  'needs_auto',
  'paused',
  'running',
  'done',
  'waiting',
  'out_of_tries',
  'scouting',
  'no_topic',
  'due',
] as const;

export type DailyPlanState = (typeof DAILY_PLAN_STATES)[number];

export interface DailyPlan {
  state: DailyPlanState;
  per_day: number;
  /** Of the articles started today, how many have gone out. */
  published: number;
  /** And how many the approver held for a person. */
  held: number;
  /** When the next one may start; null when it does not wait on the clock. */
  next_at: string | null;
}

export interface DailyPlanNote {
  /** `warn` when nothing will start until someone changes a setting. */
  tone: 'info' | 'warn';
  text: string;
}

/** The line above the board; null when the site is set to start none. */
export function dailyPlanNote(plan: DailyPlan, showTime: (iso: string | null) => string): DailyPlanNote | null {
  const wanted = plural(plan.per_day, 'automated article');
  const held = plan.held > 0 ? `, ${plan.held} held for you` : '';
  const today = (rest: string): DailyPlanNote => ({
    tone: 'info',
    text: `Today's automated articles: ${plan.published} of ${plan.per_day} out${held}. ${rest}`,
  });
  switch (plan.state) {
    case 'off':
      return null;
    case 'needs_auto':
      return { tone: 'warn', text: `This site is set to ${wanted} a day, but none start until its Publish mode is auto.` };
    case 'paused':
      return {
        tone: 'warn',
        text: `This site is set to ${wanted} a day, but none start while its worker or its topic scout is off.`,
      };
    case 'running':
      return today('One is in progress.');
    case 'done':
      return today(`The next day's articles start from ${showTime(plan.next_at)}.`);
    case 'waiting':
      return today(`The next one starts from ${showTime(plan.next_at)}.`);
    case 'out_of_tries':
      return today(`No other topic is started before ${showTime(plan.next_at)}.`);
    case 'scouting':
      return today('The next topic is picked once the topic search under way finishes.');
    case 'no_topic':
      return today('No suitable topic is waiting, so the topic scout will search again.');
    case 'due':
      return today('The next one is due. It starts within a few minutes, or once a Claude usage pause ends (see Settings).');
    default: {
      const unknownState: never = plan.state;
      throw new Error(`unknown daily plan state ${String(unknownState)}`);
    }
  }
}

/** What keeps a site set to start its own articles from starting any; null when nothing does. */
export function autoArticlesBlocker(
  settings: Pick<Settings, 'auto_articles_per_day' | 'publish_mode' | 'worker_enabled' | 'scout_interval_hours'>,
): string | null {
  if ((settings.auto_articles_per_day ?? 0) <= 0) return null;
  if (settings.publish_mode !== 'auto') return 'None start until Publish mode is auto.';
  if ((settings.scout_interval_hours ?? 24) <= 0) return 'None start while the topic scout is off.';
  // A site that never saved this one runs its worker, and the agent sends no value for it.
  if (settings.worker_enabled === false) return 'None start while the worker is off.';
  return null;
}
