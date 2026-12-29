// The admin allow-list against a database of this file's own, set up the way
// Supabase sets up a project: the Data API's anon and authenticated roles, and
// default privileges that grant both of them every new table. Where the
// admin sign-up hook (migration 042) is switched on, only a listed Google
// account gets a Supabase session, but accounts created before it and any
// project where it is off still reach the Data API as authenticated, so no
// table may give that role more than the publishable key's anon role already
// has.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const scratch = scratchDatabase('agent_admin_operators');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q } = await import('./pool.js');
const { migrate } = await import('./migrate.js');
const { asAnon, asAuthenticated, ensureDataApiRoles, sqlState } = await import('./testFixtures.js');
const { isAdminOperator } = await import('./adminOperators.js');

const INSUFFICIENT_PRIVILEGE = '42501';
const UNIQUE_VIOLATION = '23505';

before(async () => {
  if (!reachable) return;
  await ensureDataApiRoles();
  await q('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated');
  await migrate();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/**
 * Each table privilege or row policy the authenticated role has on a public
 * table that anon lacks, as `<table>: <privilege>`.
 */
async function authenticatedOnlyAccess(client: pg.ClientBase): Promise<string[]> {
  const grants = await client.query<{ entry: string }>(
    `SELECT c.relname || ': ' || p.privilege AS entry
       FROM pg_class c
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p(privilege)
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND has_table_privilege('authenticated', c.oid, p.privilege)
        AND NOT has_table_privilege('anon', c.oid, p.privilege)`,
  );
  const policies = await client.query<{ entry: string }>(
    `SELECT tablename || ': policy ' || policyname AS entry
       FROM pg_policies
      WHERE schemaname = 'public'
        AND 'authenticated' = ANY (roles)
        AND NOT ('anon' = ANY (roles) OR 'public' = ANY (roles))`,
  );
  return [...grants.rows, ...policies.rows].map(({ entry }) => entry).sort();
}

test('neither the publishable key nor a signed-in Google account can read or change the allow-list', { skip }, async () => {
  await q("INSERT INTO admin_operators (email, note) VALUES ('listed@example.test', 'test row') ON CONFLICT DO NOTHING");
  for (const [role, as] of [
    ['anon', asAnon],
    ['authenticated', asAuthenticated],
  ] as const) {
    for (const sql of [
      'SELECT email FROM admin_operators',
      "INSERT INTO admin_operators (email) VALUES ('intruder@example.test')",
      "DELETE FROM admin_operators WHERE email = 'listed@example.test'",
    ]) {
      await assert.rejects(
        as(sql),
        (err: unknown) => err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE,
        `${role}: ${sql}`,
      );
    }
  }
  const [table] = await q<{ relrowsecurity: boolean }>("SELECT relrowsecurity FROM pg_class WHERE oid = 'admin_operators'::regclass");
  assert.equal(table.relrowsecurity, true);
});

test('no agent table gives a signed-in Supabase user more than the publishable key has', { skip }, async () => {
  const client = await pool.connect();
  try {
    assert.deepEqual(await authenticatedOnlyAccess(client), []);
  } finally {
    client.release();
  }
});

test('the audit catches a table or a row policy granted to signed-in users alone', { skip }, async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('CREATE TABLE audit_probe (id int)');
    await client.query('REVOKE ALL ON audit_probe FROM anon, authenticated');
    await client.query('GRANT SELECT ON audit_probe TO authenticated');
    await client.query('CREATE POLICY audit_probe_signed_in ON audit_probe FOR SELECT TO authenticated USING (true)');
    assert.deepEqual(await authenticatedOnlyAccess(client), ['audit_probe: SELECT', 'audit_probe: policy audit_probe_signed_in']);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('an email is on the list whatever its case, and listed only once', { skip }, async () => {
  await q("INSERT INTO admin_operators (email) VALUES ('Ashish.Operator@Example.test')");
  assert.equal(await isAdminOperator('ashish.operator@example.test'), true);
  assert.equal(await isAdminOperator('ASHISH.OPERATOR@EXAMPLE.TEST'), true);
  assert.equal(await isAdminOperator('someone.else@example.test'), false);
  assert.equal(await sqlState("INSERT INTO admin_operators (email) VALUES ('ashish.operator@example.test')"), UNIQUE_VIOLATION);
  await q("DELETE FROM admin_operators WHERE email = 'ashish.operator@example.test'");
  assert.equal(await isAdminOperator('ashish.operator@example.test'), false, 'a deleted row lets no one in');
});
