// SleekDrops agent platform entrypoint: wait for db → migrate → recover → serve + work,
// and on SIGTERM/SIGINT hand held work back to the queue before exiting.
import { constants } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { databaseConnectionHint, isDatabaseConnectionError, waitForDatabase } from './db/pool.js';
import { startInsightsCollector, stopInsightsCollector } from './distribution/insights.js';
import { registerProvider } from './distribution/providers.js';
import { facebookProvider } from './distribution/providers/facebook.js';
import { instagramProvider } from './distribution/providers/instagram.js';
import { startDistributionWorker, stopDistributionWorker } from './distribution/worker.js';
import { startScheduler } from './pipeline/scheduler.js';
import { startScoutWorker, stopScoutWorker } from './pipeline/scout.js';
import {
  recoverStranded,
  releaseHeldClaims,
  startWorker,
  stopWorker,
  workerId,
} from './pipeline/worker.js';
import { startServer } from './api/server.js';
import { createLogger } from './lib/log.js';
import { saveRefreshedCodexLogins, sweepStaleCodexRuns } from './llm/codex.js';
import { beginTelemetryCheck, confirmTelemetryDelivery, shutdownTelemetry } from './lib/telemetry.js';
import { importLegacyPeakoddsPosts } from './platform/peakodds/legacyPostImport.js';
import { seedPlatforms } from './platform/profiles.js';

const log = createLogger('boot');

/**
 * Cloud Run sends SIGTERM and kills the container 10 seconds later - on every
 * redeploy, every scale-in and every instance it recycles. Whatever is still
 * running then is gone; what matters is that the claims it held are not left
 * to lapse, because an unreleased claim is five minutes of a card nobody can
 * pick up, and the next instance boots straight past it.
 */
const SHUTDOWN_DEADLINE_MS = 9_000;
/** How long a worker poll already in flight gets to finish before claims are released anyway. */
const POLL_DRAIN_MS = 4_000;
/** Kept back from the deadline for process.exit itself once telemetry has flushed. */
const EXIT_MARGIN_MS = 250;
/**
 * The flush a signal during boot gets: boot has logged a few lines at most,
 * and a container being stopped before it served anything should stop now.
 */
const BOOT_SHUTDOWN_FLUSH_MS = 500;

let shuttingDown = false;
let working = false;
let stopScheduler: (() => void) | undefined;

async function releaseClaims(): Promise<void> {
  try {
    const released = await releaseHeldClaims();
    console.log(`[agent] released ${released} claimed article(s) back to the queue`);
  } catch (err) {
    // The leases still lapse on their own, and the next reaper re-queues them.
    console.error('[agent] could not release claims at shutdown:', err);
  }
}

/** Flush pending telemetry for at most `flushMs`, then exit. */
async function exitAfterFlush(code: number, flushMs: number): Promise<never> {
  await shutdownTelemetry(flushMs);
  process.exit(code);
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadlineAt = Date.now() + SHUTDOWN_DEADLINE_MS;
  // Still booting: main() starts nothing once shuttingDown is set, so nothing
  // is claimed and there is nothing to hand back.
  if (!working) await exitAfterFlush(128 + constants.signals[signal], BOOT_SHUTDOWN_FLUSH_MS);
  console.log(`[agent] ${signal} received: ${workerId} is releasing its claims and exiting`);
  setTimeout(() => {
    console.error('[agent] shutdown did not finish inside its deadline; exiting anyway');
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS).unref();

  stopScheduler?.();
  stopScoutWorker();
  stopDistributionWorker();
  stopInsightsCollector();
  const polls = stopWorker();
  const drained = await Promise.race([polls.then(() => true), delay(POLL_DRAIN_MS, false)]);
  await releaseClaims();
  // A poll that outlived the drain window can still land a claim after the
  // release above; it is this process's, so wait for it and hand it back too.
  if (!drained) {
    await polls;
    await releaseClaims();
  }
  // A Codex run still going is cut off by the exit. Its ChatGPT login is saved
  // every few seconds as the CLI refreshes it; this saves a refresh made since.
  await saveRefreshedCodexLogins();
  await exitAfterFlush(0, deadlineAt - Date.now() - EXIT_MARGIN_MS);
}

async function main(): Promise<void> {
  // Before anything queries: a database that comes up seconds after the app is
  // normal in a container, and used to kill the process on the first refusal.
  await waitForDatabase();
  await migrate();
  await seedPlatforms();
  // A legacy source that cannot be copied from must not stop the agent: the
  // next boot tries again.
  await importLegacyPeakoddsPosts().catch((err: unknown) => {
    log.warn('legacy PeakOdds post import failed', { error: err });
  });
  await recoverStranded();
  // A process killed mid-run leaves its Codex run directory, login included.
  const swept = await sweepStaleCodexRuns().catch(() => 0);
  if (swept > 0) log.info('removed run directories left behind by a stopped Codex run', { count: swept });
  // A signal during boot is exiting the process as soon as its telemetry has
  // flushed; serving or claiming work in that window would leave claims held.
  if (shuttingDown) return;
  const checkingTelemetry = beginTelemetryCheck();
  const port = await startServer();
  // A hosted deploy goes live only with telemetry that reaches Hera Analytics:
  // the health check answers 503 until this passes, and a failure exits before
  // any work is claimed, so the deploy fails instead.
  if (checkingTelemetry) {
    const delivered = await confirmTelemetryDelivery({
      baseUrl: `http://127.0.0.1:${port}`,
      adminToken: config.adminToken,
    });
    if (!delivered) await exitAfterFlush(1, SHUTDOWN_DEADLINE_MS - EXIT_MARGIN_MS);
    if (shuttingDown) return;
  }
  startWorker();
  startScoutWorker();
  stopScheduler = startScheduler();
  // Bound here rather than by an import side effect: the registry is what the
  // distribution worker's claim filter reads, so which adapters exist is a
  // decision this file makes out loud.
  registerProvider(facebookProvider);
  registerProvider(instagramProvider);
  startDistributionWorker();
  // Its own interval, so a network that is slow to answer for insights cannot
  // hold up the queue that is trying to post.
  startInsightsCollector();
  working = true;
}

// Bound before boot, not after it: in the container this process is PID 1,
// and the kernel ignores a signal PID 1 has no handler for - so a SIGTERM
// during a slow database wait would otherwise be ignored until the SIGKILL.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void shutdown(signal));
}

main().catch((err) => {
  if (isDatabaseConnectionError(err)) console.error(`[agent] ${databaseConnectionHint(err)}`);
  console.error('[agent] fatal:', err);
  void exitAfterFlush(1, SHUTDOWN_DEADLINE_MS - EXIT_MARGIN_MS);
});
