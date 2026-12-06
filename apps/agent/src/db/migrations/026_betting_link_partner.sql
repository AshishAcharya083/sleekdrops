-- Betting-app links staff manage from the admin's Betting links tab.
--
-- A betting link is an affiliate_links row like any other, so the site's
-- /go/<slug> redirect resolves it unchanged. What it adds is which betting
-- app it is: partner_name, the bookmaker's display name. A row with one is a
-- link staff manage by hand; the pipeline and Amazon rows leave it NULL. The
-- edition a link is for is the edition_id 022 already added.
--
-- Idempotent, like 022: the same file is applied to a database restored from
-- a dump that never recorded it, and to one that already has its change.

ALTER TABLE affiliate_links ADD COLUMN IF NOT EXISTS partner_name TEXT;

COMMENT ON COLUMN affiliate_links.partner_name IS
  'The betting app''s display name on a link staff manage from the admin''s Betting links tab; NULL on pipeline-authored and Amazon rows.';
