import pg from 'pg';
import { config } from '../config.js';
import { createLogger } from '../lib/log.js';
import { clearSettingsCaches } from '../lib/settingsCache.js';

const log = createLogger('db');

// The Session pooler holds a slot for as long as a client stays open, idle or
// not, so an idle client hands its slot back, and a caller finding the pool
// full queues for a free client rather than failing at once.
const POOL_IDLE_TIMEOUT_MS = 10_000;
const POOL_CONNECT_TIMEOUT_MS = 10_000;

const POOL_LIMITS: pg.PoolConfig = {
  max: config.databasePoolMax,
  idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: POOL_CONNECT_TIMEOUT_MS,
};

/**
 * With no DATABASE_URL the pool is built with no connection details at all, so
 * `pg` resolves them itself from PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE and
 * defaults to localhost:5432 - the standard port every non-laptop environment
 * (preview, CI service container, Cloud Run sidecar) actually listens on.
 * Encoding a literal here instead is how boot ended up dialing the
 * docker-compose host mapping :5544 in environments that never ran compose.
 */
export const pool = new pg.Pool(
  config.databaseUrl ? { connectionString: config.databaseUrl, ...POOL_LIMITS } : POOL_LIMITS,
);

// An idle pooled client whose connection drops (database restart, network
// blip) emits on the pool itself, and an unhandled 'error' event takes the
// whole process down. The next query opens a fresh connection, so noting it is
// all the handling this needs.
pool.on('error', (err) => {
  log.warn('idle database connection dropped', { target: databaseTarget(), error: err });
});

// The pool does not listen on a client a transaction holds. When that
// connection drops, the transaction's next query says so, and that is enough.
pool.on('connect', (client) => {
  client.on('error', () => undefined);
});

/** The host:port the pool dials, so a failure names something operators can check. */
export function databaseTarget(): string {
  if (config.databaseUrl) {
    try {
      const url = new URL(config.databaseUrl);
      return `${url.hostname || 'localhost'}:${url.port || '5432'}`;
    } catch {
      return 'DATABASE_URL (unparseable)';
    }
  }
  return `${process.env.PGHOST || 'localhost'}:${process.env.PGPORT || '5432'}`;
}

/**
 * Where the target came from, so the operator knows which knob to turn. The
 * unset case is the one worth spelling out: `pg` then assembles the whole
 * connection from PG* and its own defaults, and the failures a mismatch there
 * produces - 28000 "no PostgreSQL user name specified in startup packet",
 * `role "root" does not exist`, a SASL "client password must be a string" -
 * never mention DATABASE_URL themselves.
 */
function databaseSource(): string {
  return config.databaseUrl
    ? 'that target comes from DATABASE_URL'
    : 'DATABASE_URL is unset, so that target and its credentials are resolved from ' +
        'PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE and the pg defaults';
}

/**
 * The one sentence an operator can act on when a connection cannot be opened -
 * whether nothing answered at all or the server rejected the handshake.
 * Shared by both entrypoints that connect - the server and `pnpm migrate`.
 */
export function databaseConnectionHint(err: unknown): string {
  const problem = isDatabaseUnreachableError(err)
    ? `no Postgres answering at ${databaseTarget()}`
    : `cannot open a database connection to ${databaseTarget()}`;
  return (
    `${problem} - ${databaseSource()}. Set DATABASE_URL to a reachable Postgres, or correct ` +
    'the PG* variables. Note port 5544 is the docker-compose host mapping from `pnpm db:up`: ' +
    'it is not valid inside a container.'
  );
}

/**
 * Nothing is listening, the host does not resolve, or the route/address family
 * is unusable: either way the target itself is what the operator must fix.
 */
const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
]);

/**
 * Every code the failure carries. A connect error can arrive as an
 * AggregateError - `net` tries every address the host resolves to, and a
 * dual-stack `localhost` is two - whose own `code` is just the FIRST attempt's.
 * In a container with no usable IPv6 that first code is EADDRNOTAVAIL/
 * ENETUNREACH for `::1`, hiding the ECONNREFUSED from `127.0.0.1` underneath:
 * judging the aggregate by its top-level code alone would neither retry a
 * Postgres that is merely starting late nor print the hint naming DATABASE_URL.
 */
function errorCodes(err: unknown): string[] {
  const code = (err as { code?: unknown } | null)?.code;
  const codes = typeof code === 'string' ? [code] : [];
  if (err instanceof AggregateError) {
    for (const nested of err.errors) codes.push(...errorCodes(nested));
  }
  return codes;
}

/** Every message the failure carries, flattened the same way as its codes. */
function errorMessages(err: unknown): string[] {
  const messages = err instanceof Error ? [err.message] : [];
  if (err instanceof AggregateError) {
    for (const nested of err.errors) messages.push(...errorMessages(nested));
  }
  return messages;
}

/**
 * pg-pool's own error when a new connection does not finish its handshake
 * within POOL_CONNECT_TIMEOUT_MS - a blackholed host or a pooler that accepts
 * TCP and then stalls. It carries no code, so it is matched by message. A
 * caller that merely waited too long for a busy pool gets "timeout exceeded
 * when trying to connect" instead, which is not this.
 */
const CONNECT_TIMEOUT_MESSAGE = /^Connection terminated due to connection timeout$/;

export function isDatabaseUnreachableError(err: unknown): boolean {
  if (errorCodes(err).some((code) => UNREACHABLE_CODES.has(code))) return true;
  return errorMessages(err).some((message) => CONNECT_TIMEOUT_MESSAGE.test(message));
}

/**
 * Postgres answered, but refused the connection rather than running any SQL:
 * the connection-exception class (08xxx), invalid authorization (28xxx - both
 * a wrong password and the 28000 an empty startup packet or a missing role
 * produces), an unknown database (3D000), a server not taking connections yet
 * (57P03) and a full connection slot table (53300).
 */
const CONNECTION_SQLSTATES = new Set(['3D000', '53300', '57P03']);
const CONNECTION_SQLSTATE_CLASSES = ['08', '28'];

/**
 * The failure is about opening the connection, not about the SQL that ran - so
 * it is the target and its credentials the operator has to fix, and the hint
 * naming DATABASE_URL belongs on it. This deliberately reaches past
 * ECONNREFUSED: with DATABASE_URL unset, a container whose PG* variables are
 * absent or do not match the sidecar reaches a Postgres that is perfectly
 * reachable and is turned away by it, which is the same unactionable crash
 * unless it is explained the same way. The driver's own pre-handshake
 * complaint - a SASL "client password must be a string" when no password is
 * resolved - carries no code at all, so it is matched by message.
 */
export function isDatabaseConnectionError(err: unknown): boolean {
  if (isDatabaseUnreachableError(err)) return true;
  const rejected = errorCodes(err).some(
    (code) =>
      CONNECTION_SQLSTATES.has(code) || CONNECTION_SQLSTATE_CLASSES.includes(code.slice(0, 2)),
  );
  if (rejected) return true;
  return errorMessages(err).some((message) => /(^SASL:)|password must be a string/i.test(message));
}

/**
 * Worth retrying: the server is absent, still starting up (57P03), or dropped
 * the connection mid-handshake. Auth failures and unknown databases are
 * deliberately excluded - those never fix themselves, so waiting on them only
 * delays the error the operator needs to see.
 */
export function isTransientConnectionError(err: unknown): boolean {
  if (isDatabaseUnreachableError(err)) return true;
  const codes = errorCodes(err);
  if (codes.includes('ECONNRESET') || codes.includes('57P03')) return true;
  return errorMessages(err).some((message) => /the database system is starting up/i.test(message));
}

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 3_000;

/**
 * Block until the database answers `SELECT 1`, or rethrow the last error once
 * `timeoutMs` has passed. Boot order is not something a deployment guarantees:
 * a sidecar Postgres that becomes ready seconds after the app must not be fatal.
 */
export async function waitForDatabase(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let backoffMs = FIRST_RETRY_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('SELECT 1');
      if (attempt > 1) {
        log.info('database reachable', { target: databaseTarget(), attempts: attempt });
      }
      return;
    } catch (err) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0 || !isTransientConnectionError(err)) throw err;
      const retryInMs = Math.min(backoffMs, remainingMs);
      log.warn('database not reachable yet, retrying', {
        target: databaseTarget(),
        attempt,
        retry_in_ms: retryInMs,
        error: err,
      });
      await new Promise((resolve) => setTimeout(resolve, retryInMs));
      backoffMs = Math.min(backoffMs * 2, MAX_RETRY_MS);
    }
  }
}

/** Convenience: run a parameterized query, return rows. */
export async function q<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const res = await pool.query<T>(sql, params);
  return res.rows;
}

/** Get one platform's JSONB settings value (seeded by the migrations). */
export async function getSetting<T>(platformId: string, key: string, fallback: T): Promise<T> {
  const rows = await q<{ value: T }>(
    'SELECT value FROM settings WHERE platform_id = $1 AND key = $2',
    [requirePlatformId(platformId), key],
  );
  return rows.length > 0 ? rows[0].value : fallback;
}

export async function setSetting(platformId: string, key: string, value: unknown): Promise<void> {
  await q(
    `INSERT INTO settings (platform_id, key, value, updated_at) VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (platform_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [requirePlatformId(platformId), key, JSON.stringify(value)],
  );
}

/**
 * Write the fields in `set` of one platform's JSONB object setting, and delete
 * the fields named in `remove`, in one statement, then drop every
 * settings-derived cache. Every other field stays as the row holds it when the
 * write lands, so a writer changing one field never puts back another field
 * someone changed in between. A stored value that is not an object is
 * replaced by the fields given.
 */
export async function mergeSetting(
  platformId: string,
  key: string,
  set: Record<string, unknown>,
  remove: string[],
): Promise<void> {
  await q(
    `INSERT INTO settings (platform_id, key, value, updated_at) VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (platform_id, key) DO UPDATE
       SET value = (CASE WHEN jsonb_typeof(settings.value) = 'object' THEN settings.value ELSE '{}'::jsonb END
                    || $3::jsonb) - $4::text[],
           updated_at = now()`,
    [requirePlatformId(platformId), key, JSON.stringify(set), remove],
  );
  clearSettingsCaches();
}

/** Get a JSONB setting that applies to every platform at once, such as the AI engine credentials. */
export async function getSharedSetting<T>(key: string, fallback: T): Promise<T> {
  const rows = await q<{ value: T }>('SELECT value FROM shared_settings WHERE key = $1', [key]);
  return rows.length > 0 ? rows[0].value : fallback;
}

/**
 * Write the fields in `set` of a JSONB object setting shared by every
 * platform, and delete the fields named in `remove`, in one statement. Every
 * other field stays as the row holds it when the write lands: reading the
 * object, changing it and writing it all back would put back a field another
 * writer changed in between.
 */
export async function mergeSharedSetting(
  key: string,
  set: Record<string, unknown>,
  remove: string[],
): Promise<void> {
  await q(
    `INSERT INTO shared_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE
       SET value = (shared_settings.value || $2::jsonb) - $3::text[], updated_at = now()`,
    [key, JSON.stringify(set), remove],
  );
}

/**
 * Change a JSONB setting shared by every platform under its row lock, creating
 * the row as `{}` first, so two processes changing it at once cannot put back
 * what the other wrote. `change` returns the value it was given to leave the
 * row unwritten. Returns the value before and after.
 */
export async function changeSharedSetting<T>(
  key: string,
  change: (value: T) => T | Promise<T>,
): Promise<{ before: T; after: T }> {
  return withTransaction(async (client) => {
    await client.query(
      `INSERT INTO shared_settings (key, value, updated_at) VALUES ($1, '{}'::jsonb, now())
       ON CONFLICT (key) DO NOTHING`,
      [key],
    );
    const { rows } = await client.query<{ value: T }>(
      'SELECT value FROM shared_settings WHERE key = $1 FOR UPDATE',
      [key],
    );
    const before = rows[0].value;
    const after = await change(before);
    if (after !== before) {
      await client.query('UPDATE shared_settings SET value = $2::jsonb, updated_at = now() WHERE key = $1', [
        key,
        JSON.stringify(after),
      ]);
    }
    return { before, after };
  });
}

function requirePlatformId(platformId: string): string {
  if (typeof platformId !== 'string' || !platformId.trim()) {
    throw new Error('no platform id given - settings are kept per platform');
  }
  return platformId;
}

/** What a statement can run on: the pool, or the client of a transaction that is open. */
export type Queryable = Pick<pg.Pool, 'query'>;

/**
 * Run `fn` on one pooled client inside BEGIN/COMMIT, rolling back and
 * rethrowing when it throws. A client whose ROLLBACK also fails is destroyed
 * rather than returned to the pool mid-transaction.
 */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    client.release();
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
      client.release();
    } catch (rollbackErr) {
      client.release(rollbackErr instanceof Error ? rollbackErr : true);
    }
    throw err;
  }
}

/** Advisory locks taken through lockAdvisoryXact; a new lock adds its name here. */
export type AdvisoryLockName = 'migrations' | 'daily-topic' | 'deal-rebuild' | 'deal-publish' | 'deal-watch-list';

/**
 * Wait for the advisory lock `name` (scoped to `key`) inside the transaction
 * `client` is in. It is held until that transaction ends, so every other
 * process asking for the same lock waits until then.
 */
export async function lockAdvisoryXact(
  client: pg.PoolClient,
  name: AdvisoryLockName,
  key = '',
): Promise<void> {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('sleekdrops:${name}:' || $1, 0))`,
    [key],
  );
}
