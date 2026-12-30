// Starting a platform's site rebuild, for every writer whose change a site's
// build reads: the admin routes, the deal rebuild tick and the post art
// backfill. The write has already happened when a rebuild is asked for, so a
// failed dispatch is reported in the reply rather than thrown.
import { errorText } from '../lib/errorText.js';
import { publishTargetFor } from '../platform/publishTarget.js';
import { dispatchContentUpdated } from '../tools/github.js';

/** Whether a rebuild was started, and why not when it was not. */
export interface SiteRebuild {
  dispatched: boolean;
  dispatch_error: string | null;
}

/** Start the platform's site rebuild; rejects when it could not be started. */
export async function dispatchSiteRebuild(platformId: string): Promise<void> {
  await dispatchContentUpdated(await publishTargetFor(platformId));
}

/** Start the platform's site rebuild and say how that went. Never rejects. */
export async function requestSiteRebuild(
  platformId: string,
  dispatch: (platformId: string) => Promise<void> = dispatchSiteRebuild,
): Promise<SiteRebuild> {
  try {
    await dispatch(platformId);
    return { dispatched: true, dispatch_error: null };
  } catch (err) {
    return { dispatched: false, dispatch_error: errorText(err) };
  }
}
