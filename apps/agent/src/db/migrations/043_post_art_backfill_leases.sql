-- The post art backfill tick (src/pipeline/postArtBackfillTick.ts) gives a
-- site's published posts with no picture their drawn art, a few at a time.
-- post_art_backfill_leases lets one agent copy at a time run it for a
-- platform, under a lease (claimed_by plus lease_expires_at, the helpers in
-- src/pipeline/lease.ts), and spaces its runs across every copy.
--
-- Idempotent: the same file can be applied to a database that already has
-- its change.

CREATE TABLE IF NOT EXISTS post_art_backfill_leases (
  platform_id      TEXT NOT NULL,
  claimed_by       TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT post_art_backfill_leases_platform_id_pkey PRIMARY KEY (platform_id),
  CONSTRAINT post_art_backfill_leases_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES platforms (id),
  CONSTRAINT post_art_backfill_leases_claim_check CHECK ((claimed_by IS NULL) = (lease_expires_at IS NULL))
);

COMMENT ON TABLE post_art_backfill_leases IS
  'One row per platform whose posts get drawn art: which agent copy is drawing art for its posts without a picture now, so no two copies draw for one platform at once.';
COMMENT ON COLUMN post_art_backfill_leases.platform_id IS
  'The platform (platforms.id) whose posts get their art.';
COMMENT ON COLUMN post_art_backfill_leases.claimed_by IS
  'The agent copy drawing art for the platform''s posts now; NULL while none is.';
COMMENT ON COLUMN post_art_backfill_leases.lease_expires_at IS
  'When the drawing copy''s claim lapses unless it renews it, on the database clock; NULL exactly when claimed_by is.';
COMMENT ON COLUMN post_art_backfill_leases.last_started_at IS
  'When the platform''s last post art backfill run started, on the database clock.';

-- The table is the agent's alone.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON post_art_backfill_leases FROM anon, authenticated;
    ALTER TABLE post_art_backfill_leases ENABLE ROW LEVEL SECURITY;
  END IF;
END;
$$;
