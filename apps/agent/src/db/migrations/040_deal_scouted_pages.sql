-- When the deal scout last looked at each watched product page, so a page it
-- read and passed by - refused, not a product, not read or not drafted - is
-- not read and drafted again on every run, and the run reads the candidates
-- after it instead.

ALTER TABLE deal_watch_items ADD COLUMN IF NOT EXISTS last_scouted_at TIMESTAMPTZ;

COMMENT ON COLUMN deal_watch_items.last_scouted_at IS
  'When the deal scout last considered the page as a new deal, on the database clock; NULL while it never has. The scout passes the page by for RESCOUT_AFTER_HOURS (src/pipeline/dealScout.ts) after it.';
