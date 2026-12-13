// Whether an agent db test has a Postgres to run against, and the reason its
// suite skips when it does not. Importing this connects to nothing and
// migrates nothing, so a test that builds a database of its own can use it.
//
// Only a Postgres on this machine is ever used. Database tests create and
// drop databases and write and delete rows, and a sandbox can hold a
// DATABASE_URL naming a shared database (Hera's build sandboxes export their
// environment's), so a server anywhere else is refused from the connection
// string alone, before anything connects to it.
import pg from 'pg';

export const SKIP_REASON = 'no reachable DATABASE_URL - start Postgres to run these';

/** The loopback names a test database may be reached at. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const LOCAL_ONLY =
  "database tests create and drop databases, so they run only against a Postgres on this machine, like CI's service or a sandbox's own";

/**
 * The host a connection string reaches, read the way pg reads one: a string
 * starting with / is a socket directory, a socket: URL names one in its path,
 * the last `host` query parameter wins over the URL's own host unless it is
 * empty, and no host at all - an empty string included - falls back to
 * PGHOST, else localhost. Undefined when it is not a URL pg could read.
 */
export function databaseHost(connectionString: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const named = namedHost(connectionString);
  if (named === undefined) return undefined;
  return named || env.PGHOST || 'localhost';
}

/** The host the string itself names: '' for none, undefined when it cannot be read. Mirrors pg-connection-string. */
function namedHost(connectionString: string): string | undefined {
  if (connectionString === '') return '';
  if (connectionString.startsWith('/')) return connectionString.split(' ')[0];
  // pg encodes spaces and stray % signs before it parses.
  const text = / |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i.test(connectionString)
    ? encodeURI(connectionString).replace(/%25(\d\d)/g, '%$1')
    : connectionString;
  let url: URL;
  let hostless = false;
  try {
    url = new URL(text, 'postgres://base');
  } catch {
    // Credentials with no host (user:pass@/db?host=/run/postgresql) only parse with one put in.
    try {
      url = new URL(text.replace('@/', '@___DUMMY___/'), 'postgres://base');
      hostless = true;
    } catch {
      return undefined;
    }
  }
  try {
    if (url.protocol === 'socket:') return decodeURI(url.pathname);
    // pg copies every query parameter into its config in order, so a repeated
    // host is the last one, and an empty last one leaves the URL's own host.
    return url.searchParams.getAll('host').at(-1) || decodeURIComponent(hostless ? '' : url.hostname);
  } catch {
    // A percent escape that decodes to nothing.
    return undefined;
  }
}

/** Whether `host` is this machine: a loopback name, or a Unix socket directory. */
export function isLocalDatabaseHost(host: string): boolean {
  return host.startsWith('/') || LOOPBACK_HOSTS.has(host.toLowerCase());
}

/**
 * Why a db test must not use the server `connectionString` names, or false
 * when that server is on this machine. Decided from the string alone, so a
 * suite can stand down before anything connects; the reason names the host,
 * never the URL, which carries the password.
 */
export function remoteDatabaseSkip(connectionString: string, env: NodeJS.ProcessEnv = process.env): string | false {
  const host = databaseHost(connectionString, env);
  if (host === undefined) return `not using DATABASE_URL, which pg cannot read as a connection URL - ${LOCAL_ONLY}`;
  return isLocalDatabaseHost(host) ? false : `not using ${host} - ${LOCAL_ONLY}`;
}

/** Whether Postgres answers at `connectionString`; empty means pg's PG* defaults, as the agent's pool does. */
export async function probeDatabase(connectionString: string): Promise<boolean> {
  const probe = new pg.Pool(connectionString ? { connectionString, max: 1 } : { max: 1 });
  try {
    await probe.query('SELECT 1');
    return true;
  } catch {
    return false;
  } finally {
    await probe.end();
  }
}

/**
 * Why a db test on the agent's own pool must stand down, or false once the
 * pool's server has answered. A server off this machine is refused before
 * the pool ever connects to it.
 */
export async function poolSkip(pool: pg.Pool): Promise<string | false> {
  const remote = remoteDatabaseSkip(pool.options.connectionString ?? '');
  if (remote) return remote;
  const answered = await pool.query('SELECT 1').then(
    () => true,
    () => false,
  );
  return answered ? false : SKIP_REASON;
}
