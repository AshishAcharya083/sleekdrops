// withTransaction against a database of this file's own, so the tables its
// tests create and roll back are never seen by another suite.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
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
