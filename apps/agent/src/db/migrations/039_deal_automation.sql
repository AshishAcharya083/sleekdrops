-- Automatic deals: what the deal scout and the price checker need beside the
-- tables of 036.
--
-- A deal can now be taken down by the agent itself, with the reason its
-- re-check found (DEAL_TAKE_DOWN_REASONS in src/db/deals.ts). A watched page's
-- due check is claimed under a lease (claimed_by plus lease_expires_at, the
-- helpers in src/pipeline/lease.ts), so two agent copies never check one page
-- twice, and last_attempt_at keeps a page whose read failed from being read
-- again at once. deal_scout_leases lets one agent copy at a time scout a
-- platform's deals, and deal_retailer_reads paces the reads of each retailer's
-- site across every copy.
--
-- Idempotent, like 036: the same file can be applied to a database that
-- already has its change.

-- The reasons CHECK, found by what it says: with one value Postgres shows it
-- as taken_down_reason = '...', with several as taken_down_reason = ANY (...).
-- The status pairing CHECK says taken_down_reason IS NOT NULL, and is kept.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'deals'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%(taken_down_reason = %'
  LOOP
    EXECUTE format('ALTER TABLE deals DROP CONSTRAINT %I', c.conname);
  END LOOP;
END;
$$;

ALTER TABLE deals ADD CONSTRAINT deals_taken_down_reason_check CHECK (taken_down_reason IN (
  'operator', 'price_rose', 'out_of_stock', 'sale_ended', 'page_gone', 'page_refused',
  'retailer_not_allowed', 'category_not_allowed'
));

COMMENT ON COLUMN deals.taken_down_reason IS
  'Why the deal was taken down: operator (an operator took it down in the admin panel), or what the agent''s re-check of its page found: price_rose, out_of_stock, sale_ended, page_gone (missing, or no longer selling it in AUD on the retailer''s site), page_refused (the retailer refuses the agent''s reads), retailer_not_allowed or category_not_allowed. Set exactly when status is taken_down, NULL otherwise. The values are DEAL_TAKE_DOWN_REASONS in src/db/deals.ts.';

CREATE INDEX IF NOT EXISTS deals_platform_id_product_url_idx ON deals (platform_id, product_url);

ALTER TABLE deal_watch_items ADD COLUMN IF NOT EXISTS claimed_by TEXT;
ALTER TABLE deal_watch_items ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;
ALTER TABLE deal_watch_items ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;

COMMENT ON COLUMN deal_watch_items.claimed_by IS
  'The agent copy checking the page now; NULL while no check holds it.';
COMMENT ON COLUMN deal_watch_items.lease_expires_at IS
  'When the claim on the page lapses unless it is released first, on the database clock; NULL while no check holds it. A lapsed claim may be taken again.';
COMMENT ON COLUMN deal_watch_items.last_attempt_at IS
  'When a check of the page last started, on the database clock, whether or not it read a price; NULL before the first. A page is not tried again within an hour of it.';
COMMENT ON COLUMN deal_watch_items.watch_until IS
  'When the page leaves the watch list: 90 days after it was last added, on the database clock. The list keeps at most 300 pages per platform, dropping those added longest ago first.';

CREATE TABLE IF NOT EXISTS deal_scout_leases (
  platform_id      TEXT NOT NULL,
  claimed_by       TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deal_scout_leases_platform_id_pkey PRIMARY KEY (platform_id),
  CONSTRAINT deal_scout_leases_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES platforms (id),
  CONSTRAINT deal_scout_leases_claim_check CHECK ((claimed_by IS NULL) = (lease_expires_at IS NULL))
);

COMMENT ON TABLE deal_scout_leases IS
  'One row per platform whose deals are scouted: which agent copy is scouting it now, so no two copies scout one platform at once.';
COMMENT ON COLUMN deal_scout_leases.platform_id IS
  'The platform (platforms.id) whose deals are scouted.';
COMMENT ON COLUMN deal_scout_leases.claimed_by IS
  'The agent copy scouting the platform now; NULL while none is.';
COMMENT ON COLUMN deal_scout_leases.lease_expires_at IS
  'When the scouting copy''s claim lapses unless it renews it, on the database clock; NULL exactly when claimed_by is.';
COMMENT ON COLUMN deal_scout_leases.last_started_at IS
  'When the platform''s last deal scout run started, on the database clock.';

CREATE TABLE IF NOT EXISTS deal_retailer_reads (
  retailer_id  TEXT NOT NULL,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deal_retailer_reads_retailer_id_pkey PRIMARY KEY (retailer_id),
  CONSTRAINT deal_retailer_reads_retailer_id_check CHECK (retailer_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

COMMENT ON TABLE deal_retailer_reads IS
  'When the agent last read each retailer''s site, by any agent copy for any platform: a retailer is read at most once every 10 seconds.';
COMMENT ON COLUMN deal_retailer_reads.retailer_id IS
  'The retailer''s id in the agent''s retailer allow-list, such as jb-hi-fi.';
COMMENT ON COLUMN deal_retailer_reads.last_read_at IS
  'When a page or the robots.txt of the retailer''s site was last asked for, on the database clock.';

-- Both new tables are the agent's alone.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON deal_scout_leases FROM anon, authenticated;
    ALTER TABLE deal_scout_leases ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON deal_retailer_reads FROM anon, authenticated;
    ALTER TABLE deal_retailer_reads ENABLE ROW LEVEL SECURITY;
  END IF;
END;
$$;
