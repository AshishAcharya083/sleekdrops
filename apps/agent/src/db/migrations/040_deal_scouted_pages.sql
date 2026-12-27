-- The product pages the deal scout has looked at lately, so a page it read and
-- passed by - refused, not a product, not read or not drafted - is not read
-- and drafted again on every run, and the run reads the candidates after it
-- instead. Kept apart from deal_watch_items: the price checker stops watching
-- a page that is gone, refused or shows no price, and the scout still passes
-- it by.
--
-- Idempotent, like 039: the same file can be applied to a database that
-- already has its change.

CREATE TABLE IF NOT EXISTS deal_scouted_pages (
  platform_id TEXT NOT NULL,
  page_url    TEXT NOT NULL,
  scouted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deal_scouted_pages_platform_id_page_url_pkey PRIMARY KEY (platform_id, page_url),
  CONSTRAINT deal_scouted_pages_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES platforms (id)
);

COMMENT ON TABLE deal_scouted_pages IS
  'The product pages a platform''s deal scout looked at as new deals within the last RESCOUT_AFTER_HOURS (src/pipeline/dealScout.ts), one row per platform and page. The scout passes these pages by; older rows are dropped as new ones are written.';
COMMENT ON COLUMN deal_scouted_pages.platform_id IS
  'The platform (platforms.id) whose deal scout looked at the page.';
COMMENT ON COLUMN deal_scouted_pages.page_url IS
  'The address of the retailer''s product page, as the scout found it.';
COMMENT ON COLUMN deal_scouted_pages.scouted_at IS
  'When the scout last looked at the page as a new deal, on the database clock.';

-- The agent's alone.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON deal_scouted_pages FROM anon, authenticated;
    ALTER TABLE deal_scouted_pages ENABLE ROW LEVEL SECURITY;
  END IF;
END;
$$;
