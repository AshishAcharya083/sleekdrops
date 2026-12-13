// Databases of a test's own on the Postgres server DATABASE_URL names, for a
// db test that cannot use the shared, fully migrated one from testDb.ts: an
// upgrade test that starts at an older migration, or one that flips rows other
// suites read. Import it statically, so it reads the server's URL before
// the test points DATABASE_URL at its scratch database.
//
// Only a server on this machine is used - see testProbe.ts. One anywhere else
// is refused before anything connects to it, and the suites skip naming it.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { probeDatabase, remoteDatabaseSkip, SKIP_REASON } from './testProbe.js';

const serverUrl = process.env.DATABASE_URL ?? '';

/**
 * Why the server must not be used, decided from its URL alone; false when it is
 * on this machine. An empty URL is judged too: pg then connects to PGHOST.
 */
const remote = remoteDatabaseSkip(serverUrl);

export const reachable = serverUrl !== '' && remote === false && (await probeDatabase(serverUrl));
export const skip: string | false = reachable ? false : remote || SKIP_REASON;

export interface ScratchDatabase {
  readonly name: string;
  readonly url: string;
  create(): Promise<void>;
  drop(): Promise<void>;
}

/** A uniquely named database on the test server; nothing exists until create(). */
export function scratchDatabase(prefix: string): ScratchDatabase {
  const name = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(remote || !serverUrl ? 'postgres://localhost/unused' : serverUrl);
  url.pathname = `/${name}`;
  return {
    name,
    url: url.href,
    create: () => onServer(`CREATE DATABASE "${name}"`),
    drop: () => onServer(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
  };
}

async function onServer(sql: string): Promise<void> {
  // A suite that forgot to check `reachable` still never reaches another machine.
  if (remote) throw new Error(remote);
  const admin = new pg.Pool({ connectionString: serverUrl, max: 1 });
  try {
    await admin.query(sql);
  } finally {
    await admin.end();
  }
}
