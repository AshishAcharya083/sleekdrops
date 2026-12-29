// The SEO review's own edit loop: how many times a failing review sends the
// draft to the editor before it is pushed through to assembly anyway.
import { z } from 'zod';
import { getSetting } from '../db/pool.js';

/** The per-platform setting bounding the seo_review -> edit loop. */
export const MAX_REVISION_ROUNDS_SETTING = 'max_revision_rounds';

const DEFAULT_MAX_REVISION_ROUNDS = 2;

/** What an operator may set it to: no edit rounds at all, up to five. */
export const maxRevisionRoundsSchema = z.number().int().min(0).max(5);

/**
 * How many edit rounds a failing SEO review gets on this platform. A value
 * stored before saves were checked, out of range or not a number, falls back
 * to the default rather than letting the loop run past five or forever.
 */
export async function maxRevisionRounds(platformId: string): Promise<number> {
  const stored = await getSetting<unknown>(platformId, MAX_REVISION_ROUNDS_SETTING, DEFAULT_MAX_REVISION_ROUNDS);
  const parsed = maxRevisionRoundsSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_MAX_REVISION_ROUNDS;
}
