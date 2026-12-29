// The SEO review's own edit loop: how many times a failing review sends the
// draft to the editor before it is pushed through to assembly anyway.
import { z } from 'zod';
import { getSetting } from '../db/pool.js';
import { excerpt } from '../lib/excerpt.js';
import { createLogger, type Logger } from '../lib/log.js';

/** The per-platform setting bounding the seo_review -> edit loop. */
export const MAX_REVISION_ROUNDS_SETTING = 'max_revision_rounds';

const DEFAULT_MAX_REVISION_ROUNDS = 2;
const REJECTED_VALUE_MAX_CHARS = 40;

const defaultLog = createLogger('revision-rounds');

export interface RevisionRoundsDeps {
  getSetting?: typeof getSetting;
  log?: Logger;
}

/** What an operator may set it to: no edit rounds at all, up to five. */
export const maxRevisionRoundsSchema = z.number().int().min(0).max(5);

/**
 * How many edit rounds a failing SEO review gets on this platform. A value
 * stored before saves were checked, out of range or not a number, falls back
 * to the default rather than letting the loop run past five or forever, and
 * says so, so an operator can see their setting is being ignored.
 */
export async function maxRevisionRounds(platformId: string, deps: RevisionRoundsDeps = {}): Promise<number> {
  const read = deps.getSetting ?? getSetting;
  const log = deps.log ?? defaultLog;
  const stored = await read<unknown>(platformId, MAX_REVISION_ROUNDS_SETTING, DEFAULT_MAX_REVISION_ROUNDS);
  const parsed = maxRevisionRoundsSchema.safeParse(stored);
  if (parsed.success) return parsed.data;
  log.warn('stored max revision rounds is invalid, using the default', {
    operation: 'max_revision_rounds',
    outcome: 'fallback',
    platform_id: platformId,
    setting: MAX_REVISION_ROUNDS_SETTING,
    rejected_value: excerpt(JSON.stringify(stored), REJECTED_VALUE_MAX_CHARS),
    default_applied: DEFAULT_MAX_REVISION_ROUNDS,
  });
  return DEFAULT_MAX_REVISION_ROUNDS;
}
