// The explainer rotation: with it on, the articles a site starts itself
// alternate between a match preview and an evergreen explainer, so search
// traffic builds on pages that stay current instead of fading at kick-off.
import { z } from 'zod';
import { getSetting } from '../db/pool.js';
import { PEAKODDS_PLATFORM_ID } from '../platform/peakodds/index.js';

/** The per-platform setting switching the rotation on. */
export const EXPLAINER_ROTATION_SETTING = 'explainer_rotation';

export const explainerRotationSchema = z.boolean();

/** Sites that start with the rotation on; every other site leaves the kind to the topic picker until switched. */
const ROTATION_ON_BY_DEFAULT: ReadonlySet<string> = new Set([PEAKODDS_PLATFORM_ID]);

/** Whether the articles this platform starts itself run an explainer after each preview. */
export async function explainerRotationOn(platformId: string): Promise<boolean> {
  const value = await getSetting<boolean>(platformId, EXPLAINER_ROTATION_SETTING, ROTATION_ON_BY_DEFAULT.has(platformId));
  return value === true;
}
