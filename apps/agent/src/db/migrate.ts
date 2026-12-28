// Tiny forward-only SQL migration runner: applies src/db/migrations/*.sql in
// name order, recording each in schema_migrations. Safe to re-run, and safe to
// run from several processes at once: instances booting together and the
// parallel db test files all migrate the same database.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger } from '../lib/log.js';
import {
  databaseConnectionHint,
  isDatabaseConnectionError,
  lockAdvisoryXact,
  pool,
  waitForDatabase,
  withTransaction,
} from './pool.js';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

const log = createLogger('migrate');

export interface MigrateOptions {
  /** Apply only the migrations named before this file: an upgrade test's starting schema. */
  readonly before?: string;
}

export async function migrate({ before }: MigrateOptions = {}): Promise<void> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && (before === undefined || f < before))
    .sort();
  for (const file of files) {
    if (await applyOnce(file)) log.info('migration applied', { operation: 'migrate', outcome: 'ok', migration: file });
  }
}

/**
 * Apply `file` unless it is already recorded, in one transaction holding the
 * migrations lock. A process that waited on the lock sees what the holder
 * committed and skips it. Creating schema_migrations sits under the lock too:
 * two concurrent CREATE TABLE IF NOT EXISTS can both try to create its type.
 */
async function applyOnce(file: string): Promise<boolean> {
  return withTransaction(async (client) => {
    await lockAdvisoryXact(client, 'migrations');
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name TEXT PRIMARY KEY,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    );
    const recorded = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
    if (recorded.rowCount !== 0) return false;
    await client.query(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
    await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    return true;
  });
}

// Allow `pnpm migrate` to run this standalone. It waits for the database like
// boot does: `pnpm db:up && pnpm db:migrate` reaches this while the Postgres
// container is still accepting no connections.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  waitForDatabase()
    .then(() => migrate())
    .then(() => pool.end())
    .catch((err: unknown) => {
      log.error('migrations failed', {
        operation: 'migrate',
        outcome: 'failed',
        hint: isDatabaseConnectionError(err) ? databaseConnectionHint(err) : undefined,
        ...errorLogFields(err),
      });
      process.exit(1);
    });
}
