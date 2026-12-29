-- Supabase's Before User Created hook for the shared project: only a Google
-- account whose email is on the admin allow-list (admin_operators) gets a
-- Supabase user and a session. Everyone else is refused before the user row
-- is written. Supabase calls the hook only once it is switched on under
-- Authentication > Hooks in each project's dashboard; the admin API's own
-- check (api/operatorAuth.ts) stays the backstop either way.
--
-- The function runs as supabase_auth_admin, Supabase Auth's own role, which
-- may execute it and read the allow-list and nothing more. search_path is
-- empty so nothing a schema adds can stand in for what it reads.
CREATE OR REPLACE FUNCTION public.hook_before_user_created(event jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN event->'user'->'app_metadata'->>'provider' = 'google'
     AND btrim(coalesce(event->'user'->>'email', '')) <> ''
     AND EXISTS (
       SELECT 1 FROM public.admin_operators o
        WHERE lower(o.email::text) = lower(btrim(event->'user'->>'email'))
     )
    THEN '{}'::jsonb
    -- Mirrors apps/admin/src/channels.ts (ADMIN_ALLOW_LIST_REFUSAL_MARKER):
    -- the panel finds admin_allow_list_refused in the redirect's
    -- error_description. adminSignUpHook.db.test.ts pins this message and
    -- channels.test.ts the marker.
    ELSE jsonb_build_object('error', jsonb_build_object(
      'http_code', 403,
      'message', 'admin_allow_list_refused: this Google account is not on the admin allow-list'
    ))
  END
$$;

COMMENT ON FUNCTION public.hook_before_user_created(jsonb) IS
  'Supabase Auth Before User Created hook, switched on per project under Authentication > Hooks (Postgres, schema public). Returns {} to let a sign-up through only for the google provider with a non-empty email listed in admin_operators, compared without case; otherwise {"error": {"http_code": 403, "message": "admin_allow_list_refused: ..."}}, which the admin panel recognises by its admin_allow_list_refused marker. Users created before the hook was switched on are not removed by it.';

-- Only Supabase Auth may call the hook: not PUBLIC, and not the publishable
-- key's anon role or a signed-in user's authenticated role through the Data
-- API. The Supabase roles are named only where they exist, so the migration
-- also runs on plain Postgres.
REVOKE EXECUTE ON FUNCTION public.hook_before_user_created(jsonb) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE EXECUTE ON FUNCTION public.hook_before_user_created(jsonb) FROM anon, authenticated;
  END IF;

  -- admin_operators has row level security and no policy for the Data API
  -- roles, so Supabase Auth's role gets a read-only policy of its own beside
  -- its SELECT grant.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
    GRANT EXECUTE ON FUNCTION public.hook_before_user_created(jsonb) TO supabase_auth_admin;
    GRANT SELECT ON admin_operators TO supabase_auth_admin;
    DROP POLICY IF EXISTS admin_operators_auth_admin_read ON admin_operators;
    CREATE POLICY admin_operators_auth_admin_read ON admin_operators
      FOR SELECT TO supabase_auth_admin USING (true);
    COMMENT ON POLICY admin_operators_auth_admin_read ON admin_operators IS
      'Lets Supabase Auth (supabase_auth_admin) read the allow-list for hook_before_user_created, and nothing else. anon and authenticated stay without access.';
  END IF;
END;
$$;
