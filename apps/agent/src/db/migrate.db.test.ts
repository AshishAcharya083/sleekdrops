// Several processes migrate one database at once: instances booting together,
// and every db test file importing testDb.ts. Runs against a database of this
// file's own, so the race starts from an empty schema, as CI's does.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { captureConsole } from '../lib/captureConsole.js';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const CONCURRENT_RUNS = 4;

const scratch = scratchDatabase('agent_migrate_concurrent');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');

const MIGRATION_FILES = readdirSync(new URL('./migrations/', import.meta.url))
  .filter((file) => file.endsWith('.sql'))
  .sort();

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** The migrations the captured lines say were applied, one per `migration applied` line. */
function appliedIn(lines: string[]): string[] {
  return lines.flatMap((line) => {
    const parsed: { message?: string; migration?: string } = JSON.parse(line);
    return parsed.message === 'migration applied' && parsed.migration ? [parsed.migration] : [];
  });
}

async function recordedMigrations(): Promise<{ name: string; applied_at: Date }[]> {
  return q('SELECT name, applied_at FROM schema_migrations ORDER BY name');
}

test('concurrent migrations of an empty database apply each file exactly once', { skip }, async () => {
  const logged = captureConsole(['log']);
  try {
    await Promise.all(Array.from({ length: CONCURRENT_RUNS }, () => migrate()));
  } finally {
    logged.restore();
  }

  const recorded = await recordedMigrations();
  assert.deepEqual(
    recorded.map((row) => row.name),
    MIGRATION_FILES,
  );
  assert.deepEqual(appliedIn(logged.lines).sort(), MIGRATION_FILES);

  const again = captureConsole(['log']);
  try {
    await Promise.all(Array.from({ length: CONCURRENT_RUNS }, () => migrate()));
  } finally {
    again.restore();
  }
  assert.deepEqual(await recordedMigrations(), recorded);
  assert.deepEqual(again.lines, []);
});
