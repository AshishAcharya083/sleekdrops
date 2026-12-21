-- Sign-ins that connect social channels without pasting a token.
--
-- One row per sign-in an operator starts from Channels. Its `state` is the
-- OAuth state sent to the identity provider and checked when the provider
-- sends the operator back: the row belongs to one site and one redirect
-- address, may be exchanged once, and stops working ten minutes after it was
-- issued, all on the database clock (distribution/metaSignIn.ts).
--
-- Once exchanged, the accounts the sign-in may connect are kept on the row with
-- their tokens, so no token ever travels to the panel. Connecting deletes the
-- row, and a row past its expiry is deleted by the next sign-in.
--
-- Idempotent, like 030: the same file can be applied to a database that
-- already has its change.

CREATE TABLE IF NOT EXISTS channel_sign_ins (
  id                UUID NOT NULL DEFAULT gen_random_uuid(),
  platform_id       TEXT NOT NULL,
  identity_provider TEXT NOT NULL,
  state             TEXT NOT NULL,
  redirect_uri      TEXT NOT NULL,
  candidates        JSONB,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ NOT NULL,
  exchanged_at      TIMESTAMPTZ,
  CONSTRAINT channel_sign_ins_id_pkey PRIMARY KEY (id),
  CONSTRAINT channel_sign_ins_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES platforms (id),
  CONSTRAINT channel_sign_ins_state_key UNIQUE (state),
  CONSTRAINT channel_sign_ins_identity_provider_check CHECK (identity_provider IN ('meta')),
  CONSTRAINT channel_sign_ins_expires_at_check CHECK (expires_at > created_at),
  CONSTRAINT channel_sign_ins_candidates_check CHECK (candidates IS NULL OR exchanged_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS channel_sign_ins_platform_id_idx ON channel_sign_ins (platform_id);
CREATE INDEX IF NOT EXISTS channel_sign_ins_expires_at_idx ON channel_sign_ins (expires_at);

COMMENT ON TABLE channel_sign_ins IS
  'Sign-ins started from the Channels tab to connect social accounts: single-use, bound to one site and redirect address, deleted once connected or expired.';
COMMENT ON COLUMN channel_sign_ins.id IS
  'The sign-in''s id, which the panel names when it connects the accounts the sign-in listed.';
COMMENT ON COLUMN channel_sign_ins.platform_id IS
  'The platform (platforms.id) whose Channels tab started the sign-in; only that platform may exchange or connect it.';
COMMENT ON COLUMN channel_sign_ins.identity_provider IS
  'Who the operator signs in with: meta (Facebook Login, which lists the Pages the operator manages).';
COMMENT ON COLUMN channel_sign_ins.state IS
  'The random OAuth state sent with the sign-in and checked when the provider sends the operator back.';
COMMENT ON COLUMN channel_sign_ins.redirect_uri IS
  'The address the provider sends the operator back to, on the admin panel''s own origin; the code exchange repeats it exactly.';
COMMENT ON COLUMN channel_sign_ins.candidates IS
  'The accounts the exchanged sign-in may connect, each with its provider, account id, display name, whether it can post and its access token; NULL until exchanged. Never sent to the panel.';
COMMENT ON COLUMN channel_sign_ins.created_at IS
  'When the sign-in was started, on the database clock.';
COMMENT ON COLUMN channel_sign_ins.expires_at IS
  'When the sign-in stops working: ten minutes after created_at. Nothing is exchanged or connected after it, and the row is deleted.';
COMMENT ON COLUMN channel_sign_ins.exchanged_at IS
  'When the provider''s code was exchanged, which uses the state up; NULL while the sign-in waits for the operator to come back.';

-- The table holds access tokens, so it gets the same Data API lockdown 019 gave
-- every table on a database that has Supabase's roles.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON channel_sign_ins FROM anon, authenticated;
    ALTER TABLE channel_sign_ins ENABLE ROW LEVEL SECURITY;
  END IF;
END;
$$;
