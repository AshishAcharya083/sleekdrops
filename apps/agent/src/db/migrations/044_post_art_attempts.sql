-- The post art backfill (src/pipeline/postArtBackfill.ts) draws for a few
-- published posts with no picture per run. A post whose drawing fails keeps
-- no picture, so without a record of the try it would head the queue again on
-- every run and keep the rest of the backlog from ever being drawn.
-- post_art_attempts records when each such post was last tried: the backfill
-- draws for untried posts first and tries a failed one again only after a
-- cool-down.
--
-- Idempotent: the same file can be applied to a database that already has
-- its change.

CREATE TABLE IF NOT EXISTS post_art_attempts (
  platform_id   TEXT NOT NULL,
  slug          TEXT NOT NULL,
  last_tried_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT post_art_attempts_platform_id_slug_pkey PRIMARY KEY (platform_id, slug),
  CONSTRAINT post_art_attempts_platform_id_slug_fkey FOREIGN KEY (platform_id, slug)
    REFERENCES posts (platform_id, slug) ON UPDATE CASCADE ON DELETE CASCADE
);

COMMENT ON TABLE post_art_attempts IS
  'One row per post the post art backfill tried to draw for and left without a picture: when it was last tried, so a post that keeps failing does not hold up the others.';
COMMENT ON COLUMN post_art_attempts.platform_id IS
  'The platform of the post (posts.platform_id).';
COMMENT ON COLUMN post_art_attempts.slug IS
  'The post''s slug (posts.slug), unique within its platform.';
COMMENT ON COLUMN post_art_attempts.last_tried_at IS
  'When the backfill last tried to draw the post''s art and failed, on the database clock.';

-- The table is the agent's alone.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON post_art_attempts FROM anon, authenticated;
    ALTER TABLE post_art_attempts ENABLE ROW LEVEL SECURITY;
  END IF;
END;
$$;
