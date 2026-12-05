-- posts and affiliate_links shared by every platform.
--
-- 019 keyed both tables by slug alone and held posts to SleekDrops' six
-- categories, so a second site could not publish here without overwriting
-- SleekDrops' rows of the same slug. Every row now says which platform it
-- belongs to, each post which edition, and both tables are keyed by
-- (platform_id, slug). A post's category is checked against its own
-- platform's platforms.categories instead of a fixed list.
--
-- Existing rows are SleekDrops' Australia edition's. Existing affiliate links
-- keep edition_id NULL: a link serves every edition of its platform unless it
-- names one.
--
-- As in 018, the columns are added with a default so the backfill is the ALTER
-- itself, and the default is dropped straight after: a write that does not
-- say which platform it is for fails instead of landing on SleekDrops.
--
-- Idempotent, like 019: the same file is applied to a database restored from
-- a dump that never recorded it, and to one that already has its changes.
-- Constraints are found by what they check rather than by name, as in 020.

ALTER TABLE posts           ADD COLUMN IF NOT EXISTS platform_id TEXT NOT NULL DEFAULT 'sleekdrops';
ALTER TABLE posts           ADD COLUMN IF NOT EXISTS edition_id  TEXT NOT NULL DEFAULT 'au';
ALTER TABLE affiliate_links ADD COLUMN IF NOT EXISTS platform_id TEXT NOT NULL DEFAULT 'sleekdrops';
ALTER TABLE affiliate_links ADD COLUMN IF NOT EXISTS edition_id  TEXT;

ALTER TABLE posts           ALTER COLUMN platform_id DROP DEFAULT;
ALTER TABLE posts           ALTER COLUMN edition_id  DROP DEFAULT;
ALTER TABLE affiliate_links ALTER COLUMN platform_id DROP DEFAULT;

DO $$
DECLARE
  t text;
  pk record;
BEGIN
  FOREACH t IN ARRAY ARRAY['posts', 'affiliate_links'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = t::regclass AND contype = 'f'
         AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (platform_id) REFERENCES %platforms(id)'
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (platform_id) REFERENCES platforms(id)',
        t, t || '_platform_id_fkey');
    END IF;

    -- Composite, so an edition can only be one of the row's own platform's. A
    -- link with no edition is not checked against editions at all.
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = t::regclass AND contype = 'f'
         AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (platform_id, edition_id) REFERENCES %editions(platform_id, id)'
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (platform_id, edition_id) REFERENCES editions(platform_id, id)',
        t, t || '_edition_fkey');
    END IF;

    FOR pk IN
      SELECT conname FROM pg_constraint
       WHERE conrelid = t::regclass AND contype = 'p'
         AND pg_get_constraintdef(oid) <> 'PRIMARY KEY (platform_id, slug)'
    LOOP
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, pk.conname);
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = t::regclass AND contype = 'p') THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I PRIMARY KEY (platform_id, slug)', t, t || '_pkey');
    END IF;
  END LOOP;
END;
$$;

-- 019's fixed list of SleekDrops' categories.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'posts'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%category%'
  LOOP
    EXECUTE format('ALTER TABLE posts DROP CONSTRAINT %I', c.conname);
  END LOOP;
END;
$$;

-- In its place, the row's own platform's categories (a JSON array of names,
-- as 018 and seedPlatforms write it). A trigger rather than a CHECK because
-- the list lives in another table; it runs for an edit made anywhere, such as
-- the Supabase table editor, as well as for the publisher's upsert. Only a
-- write that sets the category or the platform is checked, so a hero swap on
-- an old post never fails over a category since retired.
CREATE OR REPLACE FUNCTION posts_check_category() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
BEGIN
  IF NOT COALESCE(
    (SELECT p.categories ? NEW.category FROM public.platforms p WHERE p.id = NEW.platform_id),
    false
  ) THEN
    RAISE EXCEPTION 'category % is not one of platform %''s categories', NEW.category, NEW.platform_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS posts_check_category ON posts;
CREATE TRIGGER posts_check_category
  BEFORE INSERT OR UPDATE OF category, platform_id ON posts
  FOR EACH ROW EXECUTE FUNCTION posts_check_category();

COMMENT ON TABLE posts IS
  'Every platform''s published and parked pieces, one row per (platform_id, slug); each platform''s site builds from its own published rows.';
COMMENT ON COLUMN posts.platform_id IS
  'The platform (platforms.id) whose site the piece belongs to; category must be one of that platform''s categories.';
COMMENT ON COLUMN posts.edition_id IS
  'The edition of the platform (editions.id) the piece was written for.';

COMMENT ON TABLE affiliate_links IS
  'Every platform''s /go/<slug> destinations, one row per (platform_id, slug); each platform''s site resolves only its own.';
COMMENT ON COLUMN affiliate_links.platform_id IS
  'The platform (platforms.id) whose site serves the /go/ link.';
COMMENT ON COLUMN affiliate_links.edition_id IS
  'The one edition of the platform (editions.id) the link is for; NULL when it serves every edition of its platform.';
