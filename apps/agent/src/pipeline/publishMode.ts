// How a finished article reaches the site: after a person approves it, on its
// own once the approver agent has, or parked as a draft. Stored per platform
// as the `publish_mode` setting.
import { getSetting } from '../db/pool.js';

export type PublishMode = 'approval' | 'auto' | 'draft';

export const PUBLISH_MODES: readonly PublishMode[] = ['approval', 'auto', 'draft'];

export function isPublishMode(value: unknown): value is PublishMode {
  return typeof value === 'string' && (PUBLISH_MODES as readonly string[]).includes(value);
}

export const PUBLISH_MODE_SETTING = 'publish_mode';

const DEFAULT_PUBLISH_MODE: PublishMode = 'approval';

/** How this platform's finished articles reach its site. A stored value that is no mode waits for a person. */
export async function publishModeOf(platformId: string): Promise<PublishMode> {
  const stored = await getSetting<unknown>(platformId, PUBLISH_MODE_SETTING, DEFAULT_PUBLISH_MODE);
  return isPublishMode(stored) ? stored : DEFAULT_PUBLISH_MODE;
}
