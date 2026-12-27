// The admin allow-list (admin_operators), edited by people in Supabase's Table
// Editor and only ever read here.
import { q } from './pool.js';

/** Whether `email` has a row in admin_operators. The column is citext; the email is lower-cased as well. */
export async function isAdminOperator(email: string): Promise<boolean> {
  const rows = await q<{ allowed: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM admin_operators WHERE email = $1) AS allowed',
    [email.toLowerCase()],
  );
  return rows[0]?.allowed === true;
}
