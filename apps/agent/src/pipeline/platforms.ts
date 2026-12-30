// Which platforms the background pipeline is working for right now.
//
// Every platform runs on its own: its own scout cadence, its own share of the
// workers, and its own pause switch. `worker_enabled` is that switch - off, the
// platform neither scouts nor has stages claimed, and every other platform
// carries on as before. A missing row means on, as it always has.
import { z } from 'zod';
import { getSetting } from '../db/pool.js';
import { errorLogFields } from '../lib/errorText.js';
import type { Logger } from '../lib/log.js';
import { listPlatforms } from '../platform/registry.js';
import type { Platform } from '../platform/types.js';

/** The per-platform pause switch. */
export const WORKER_ENABLED_SETTING = 'worker_enabled';

/** What it may be saved as: a boolean, so every reader agrees on off. */
export const workerEnabledSchema = z.boolean();

export async function isPlatformPaused(platformId: string): Promise<boolean> {
  return !(await getSetting<boolean>(platformId, WORKER_ENABLED_SETTING, true));
}

/** Every platform that is not paused, in registry order; with `include`, only those it keeps, such as the ones with a capability. */
export async function activePlatforms(include: (platform: Platform) => boolean = () => true): Promise<Platform[]> {
  const platforms = (await listPlatforms()).filter(include);
  const paused = await Promise.all(platforms.map((platform) => isPlatformPaused(platform.id)));
  return platforms.filter((_, i) => !paused[i]);
}

/** How a background tick visits its platforms. */
export interface PlatformTick {
  /** What the tick is called on its log lines, such as 'post art backfill'. */
  name: string;
  log: Logger;
  /** Which platforms the tick works for, such as those with a capability; every one unless given. */
  include?: (platform: Platform) => boolean;
  /** Where the platforms come from: the active ones unless given, as by a test. */
  platforms?: () => Promise<Platform[]>;
}

/**
 * Run `work` for each platform the tick visits, side by side. Never rejects:
 * a platform's failure is one error line and the others carry on, and a
 * failure to list the platforms is one error line too.
 */
export async function forEachActivePlatform(
  tick: PlatformTick,
  work: (platform: Platform) => Promise<unknown>,
): Promise<void> {
  try {
    const platforms = tick.platforms
      ? (await tick.platforms()).filter(tick.include ?? (() => true))
      : await activePlatforms(tick.include);
    await Promise.all(
      platforms.map((platform) =>
        work(platform).catch((err: unknown) =>
          tick.log.error(`${tick.name} failed`, { platform_id: platform.id, ...errorLogFields(err) }),
        ),
      ),
    );
  } catch (err) {
    tick.log.error(`${tick.name} tick failed`, { ...errorLogFields(err) });
  }
}
