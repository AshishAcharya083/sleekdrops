// Supabase's Before User Created hook (migration 042) against a database of
// this file's own, set up the way Supabase sets up a project: the Data API's
// anon and authenticated roles with default EXECUTE on every new function, and
// Supabase Auth's supabase_auth_admin role, which the hook is called as.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withEnv } from '../lib/testEnv.js';
import { reachable, scratchDatabase, skip } from './scratchDatabase.js';

const scratch = scratchDatabase('agent_admin_sign_up_hook');
if (reachable) await scratch.create();
// The pool binds its target when first imported, so it, and everything imported
// after it, keeps the scratch database once withEnv restores DATABASE_URL.
const { pool, q } = await withEnv(reachable ? { DATABASE_URL: scratch.url } : {}, () => import('./pool.js'));
const { migrate } = await import('./migrate.js');
const { asAnon, asAuthenticated, asSupabaseAuth, ensureDataApiRoles, ensureSupabaseAuthRole } = await import(
  './testFixtures.js'
);

const INSUFFICIENT_PRIVILEGE = '42501';
const REFUSAL = {
  error: {
    http_code: 403,
    message: 'admin_allow_list_refused: this Google account is not on the admin allow-list',
  },
};

before(async () => {
  if (!reachable) return;
  await ensureDataApiRoles();
  await ensureSupabaseAuthRole();
  await q('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated');
  await migrate();
  await q("INSERT INTO admin_operators (email) VALUES ('Listed.Operator@Example.test')");
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** The hook's event for a user about to be created, shaped as Supabase Auth sends it. */
function signUp(provider: string, email: string | null): Record<string, unknown> {
  return {
    metadata: { uuid: '8b34dcdd-9df1-4c10-850a-b3277c653040', name: 'before-user-created', ip_address: '127.0.0.1' },
    user: {
      id: 'ff7fc9ae-3b1b-4642-9241-64adb9848a03',
      aud: 'authenticated',
      role: '',
      email,
      phone: '',
      app_metadata: { provider, providers: [provider] },
      user_metadata: {},
      identities: [],
      is_anonymous: false,
    },
  };
}

/** What the hook answers, called the way Supabase Auth calls it. */
async function hook(event: Record<string, unknown>): Promise<unknown> {
  const [row] = await asSupabaseAuth<{ answer: unknown }>('SELECT public.hook_before_user_created($1::jsonb) AS answer', [
    JSON.stringify(event),
  ]);
  return row.answer;
}

test('a Google sign-up whose email is on the allow-list goes through, in any letter case', { skip }, async () => {
  for (const email of ['listed.operator@example.test', 'LISTED.OPERATOR@EXAMPLE.TEST', 'Listed.Operator@Example.test']) {
    assert.deepEqual(await hook(signUp('google', email)), {}, email);
  }
});

test('an unlisted Google email, another provider and an empty email are refused with a 403', { skip }, async () => {
  for (const [label, event] of [
    ['unlisted Google email', signUp('google', 'stranger@gmail.example.test')],
    ['listed email through another provider', signUp('email', 'listed.operator@example.test')],
    ['listed email through GitHub', signUp('github', 'listed.operator@example.test')],
    ['empty email', signUp('google', '')],
    ['blank email', signUp('google', '   ')],
    ['no email', signUp('google', null)],
  ] as const) {
    assert.deepEqual(await hook(event), REFUSAL, label);
  }
});

test('neither the publishable key nor a signed-in user can run the hook or read the allow-list', { skip }, async () => {
  const call = `SELECT public.hook_before_user_created('${JSON.stringify(signUp('google', 'listed.operator@example.test'))}'::jsonb)`;
  for (const [role, as] of [
    ['anon', asAnon],
    ['authenticated', asAuthenticated],
  ] as const) {
    for (const sql of [call, 'SELECT email FROM admin_operators']) {
      await assert.rejects(
        as(sql),
        (err: unknown) => err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE,
        `${role}: ${sql}`,
      );
    }
  }
});

test('Supabase Auth may only read the allow-list, never change it', { skip }, async () => {
  for (const sql of [
    "INSERT INTO admin_operators (email) VALUES ('intruder@example.test')",
    "DELETE FROM admin_operators WHERE email = 'listed.operator@example.test'",
  ]) {
    await assert.rejects(
      asSupabaseAuth(sql),
      (err: unknown) => err instanceof pg.DatabaseError && err.code === INSUFFICIENT_PRIVILEGE,
      sql,
    );
  }
});
