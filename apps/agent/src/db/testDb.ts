// The database every agent .db.test.ts runs against: whether it answers, the
// reason a suite skips when it does not, and the schema migrated before the
// first test. Import it dynamically, after the test has set the environment
// its subject reads, like the pool itself. A server off this machine is
// refused before anything connects to it - see testProbe.ts.
import { config } from '../config.js';
import { migrate } from './migrate.js';
import { probeDatabase, remoteDatabaseSkip, SKIP_REASON } from './testProbe.js';

/** Why the server must not be used, decided from its URL alone; false when it is on this machine. */
const remote = remoteDatabaseSkip(config.databaseUrl);

export const reachable = remote === false && (await probeDatabase(config.databaseUrl));

export const skip: string | false = reachable ? false : remote || SKIP_REASON;

if (reachable) await migrate();

/**
 * Why a test that drives a stage to its missing-credential failure must stand
 * down, or false. A Claude or Codex credential that would sign `platformId`'s
 * stages in - saved in admin Settings, or in the environment - turns that
 * failure into a live, paid model call.
 */
export async function liveModelSkip(platformId = 'sleekdrops'): Promise<string | false> {
  if (!reachable) return skip;
  const { engineConfigured } = await import('../llm/index.js');
  const { clearSettingsCaches } = await import('../lib/settingsCache.js');
  try {
    for (const engine of ['claude', 'codex'] as const) {
      if (await engineConfigured(engine, platformId)) {
        return `a ${engine} credential is saved in this database or set in the environment - this test must not reach a live model`;
      }
    }
    return false;
  } finally {
    // The check read the platform's engine settings; the test reads them fresh.
    clearSettingsCaches();
  }
}
