-- The admin panel's allow-list. Operators sign in with Google through the
-- shared Supabase project, and the admin API serves a signed-in session only
-- when its confirmed Google email has a row here (api/operatorAuth.ts). The
-- rows are edited in Supabase's Table Editor; the agent only reads them.
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE IF NOT EXISTS admin_operators (
  email citext NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_operators_email_pkey PRIMARY KEY (email)
);

COMMENT ON TABLE admin_operators IS
  'The admin allow-list: who may use the Hulaki admin panel and its API. Edited in Supabase''s Table Editor; deleting a row cuts that operator off within about a minute.';
COMMENT ON COLUMN admin_operators.email IS
  'The admin allow-list, edited in Supabase''s Table Editor: one Google account email per row, compared without case. A signed-in session is served only when its confirmed Google email is listed here. Personal data, used only to check access; deleting the row removes it.';
COMMENT ON COLUMN admin_operators.note IS
  'Free text for the people who edit the list, such as who the operator is; NULL when nothing was noted. The agent never reads it.';
COMMENT ON COLUMN admin_operators.created_at IS
  'When the row was added, on the database clock.';

-- Every Google account that signs in, listed or not, reaches Supabase's Data
-- API as the authenticated role, so the list is closed to it as well as to the
-- publishable key's anon role.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON admin_operators FROM anon, authenticated;
    ALTER TABLE admin_operators ENABLE ROW LEVEL SECURITY;
  END IF;
END;
$$;
