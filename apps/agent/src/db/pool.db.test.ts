// withTransaction and the pool's client cap against a database of this file's
// own, so the tables its tests create and roll back are never seen by another
// suite.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const scratch = scratchDatabase('agent_pool_transaction');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q, withTransaction } = await import('./pool.js');

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

test('a transaction that throws leaves nothing behind and frees its client', { skip }, async () => {
  const failure = new Error('stage failed');
  // More failures than the pool has clients: a leaked client would hang the last one.
  for (let attempt = 0; attempt <= pool.options.max; attempt++) {
    await assert.rejects(
      withTransaction(async (client) => {
        await client.query('CREATE TABLE rolled_back (id INT)');
        await client.query('INSERT INTO rolled_back VALUES (1)');
        throw failure;
      }),
      failure,
    );
  }

  const [table] = await q<{ name: string | null }>("SELECT to_regclass('rolled_back')::text AS name");
  assert.equal(table.name, null);
});

test('a transaction that returns commits and hands back its result', { skip }, async () => {
  const result = await withTransaction(async (client) => {
    await client.query('CREATE TABLE committed (id INT)');
    await client.query('INSERT INTO committed VALUES (7)');
    return 'done';
  });

  assert.equal(result, 'done');
  assert.deepEqual(await q('SELECT id FROM committed'), [{ id: 7 }]);
});

test('a connection that drops inside a transaction fails that transaction and nothing else', { skip }, async () => {
  await assert.rejects(
    withTransaction(async (client) => {
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await q('SELECT pg_terminate_backend($1)', [rows[0].pid]);
      await client.query('SELECT 1');
    }),
    /connection/i,
  );
  assert.deepEqual(await q('SELECT 1 AS answers'), [{ answers: 1 }]);
});

test('more queries than the pool has clients all succeed, queued behind the clients it holds', { skip }, async () => {
  const max = pool.options.max;
  const extra = 3;
  // A connection outside the pool holds the lock every query waits on, so the
  // pool's clients stay busy until the test lets go of it.
  const holder = new pg.Client({ connectionString: scratch.url });
  await holder.connect();
  await holder.query('SELECT pg_advisory_lock(495)');

  let peak = 0;
  let acquired = 0;
  const allBusy = Promise.withResolvers<void>();
  const onAcquire = () => {
    peak = Math.max(peak, pool.totalCount);
    if (++acquired === max) allBusy.resolve();
  };
  pool.on('acquire', onAcquire);

  try {
    const queries = Array.from({ length: max + extra }, (_, n) =>
      q<{ n: number }>('SELECT pg_advisory_xact_lock_shared(495), $1::int AS n', [n]),
    );
    await allBusy.promise;
    assert.equal(pool.totalCount, max);
    assert.equal(pool.waitingCount, extra);

    await holder.query('SELECT pg_advisory_unlock(495)');
    const results = await Promise.all(queries);

    assert.deepEqual(
      results.map(([row]) => row.n),
      Array.from({ length: max + extra }, (_, n) => n),
    );
    assert.ok(peak <= max, `the pool opened ${peak} clients, over its max of ${max}`);
  } finally {
    pool.off('acquire', onAcquire);
    await holder.end();
  }
});
