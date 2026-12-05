-- Every platform publishes into the pipeline's own database. Since 022 its
-- posts and affiliate_links tables are keyed by (platform_id, slug), so one
-- set of tables holds every brand's rows and a platform no longer names a
-- content database of its own: publish_target loses contentDatabaseUrlEnv.
--
-- The shared posts table takes PeakOdds' pieces as they are. 019's post_type
-- check knew only SleekDrops' types, so it gains 'preview'. A preview carries
-- the event it is about, which until now only a PeakOdds content database had
-- columns for, so posts gains them too. Both are NULL on a piece tied to no
-- event, which is every SleekDrops post.
--
-- Idempotent, like 022: the same file is applied to a database restored from
-- a dump that never recorded it, and to one that already has its changes.

-- The shape check requires the old key, so it goes first. Found by what it
-- checks, as in 020.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'platforms'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%publish_target%'
  LOOP
    EXECUTE format('ALTER TABLE platforms DROP CONSTRAINT %I', c.conname);
  END LOOP;
END;
$$;

UPDATE platforms
   SET publish_target = publish_target - 'contentDatabaseUrlEnv'
 WHERE publish_target ? 'contentDatabaseUrlEnv';

ALTER TABLE platforms ADD CONSTRAINT platforms_publish_target_check CHECK (
  jsonb_typeof(publish_target) = 'object'
  AND publish_target ?& ARRAY['githubRepoEnv', 'siteUrlEnv', 'rebuildHookEnv', 'dispatchEventType']
  AND NOT publish_target ? 'contentDatabaseUrlEnv'
  AND NOT jsonb_path_exists(
    publish_target - 'dispatchEventType',
    '$.* ? (@.type() != "null" && (@.type() != "string" || !(@ like_regex "^[A-Z][A-Z0-9_]*$")))'
  )
  AND jsonb_typeof(publish_target -> 'githubRepoEnv') = 'string'
  AND jsonb_typeof(publish_target -> 'siteUrlEnv') = 'string'
  AND jsonb_typeof(publish_target -> 'dispatchEventType') = 'string'
  AND (publish_target ->> 'dispatchEventType') ~ '^[a-z][a-z0-9-]{0,99}$'
);

COMMENT ON COLUMN platforms.publish_target IS
  'Names of the environment variables holding the GitHub repo, site URL and rebuild hook (null = repository_dispatch), plus dispatchEventType: the event_type value of that repository dispatch - never the values of the variables. Posts and affiliate links are written to this database, tagged with the platform''s id.';

ALTER TABLE posts ADD COLUMN IF NOT EXISTS event_starts_at TIMESTAMPTZ;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS odds_as_at      TIMESTAMPTZ;

COMMENT ON COLUMN posts.event_starts_at IS
  'When the event a preview is about starts, UTC; NULL for a piece tied to no event.';
COMMENT ON COLUMN posts.odds_as_at IS
  'When the stalest price the piece quotes was seen, UTC; NULL when it quotes none.';

-- Found by what it checks, as above.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'posts'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%post_type%'
  LOOP
    EXECUTE format('ALTER TABLE posts DROP CONSTRAINT %I', c.conname);
  END LOOP;
END;
$$;

-- 'review' stays: SleekDrops' hand-written reviews are published as posts
-- too, though the pipeline never writes one.
ALTER TABLE posts ADD CONSTRAINT posts_post_type_check
  CHECK (post_type IN ('article', 'review', 'guide', 'roundup', 'preview'));
