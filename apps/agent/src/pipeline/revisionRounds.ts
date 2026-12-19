// The SEO review's own edit loop: how many times a failing review sends the
// draft to the editor before it is pushed through to assembly anyway.
import { getSetting } from '../db/pool.js';

/** The per-platform setting bounding the seo_review -> edit loop. */
export const MAX_REVISION_ROUNDS_SETTING = 'max_revision_rounds';

const DEFAULT_MAX_REVISION_ROUNDS = 2;

/** How many edit rounds a failing SEO review gets on this platform. */
export function maxRevisionRounds(platformId: string): Promise<number> {
  return getSetting<number>(platformId, MAX_REVISION_ROUNDS_SETTING, DEFAULT_MAX_REVISION_ROUNDS);
}
