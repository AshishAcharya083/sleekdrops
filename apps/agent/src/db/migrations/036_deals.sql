-- Deals, the price checks behind them and the product pages being watched.
--
-- A deal is one product page offered on a site that offers deals (SleekDrops):
-- its price now, read on the retailer's own page, when and where that was read,
-- and a was-price only when our own price checks back it. The site lists a deal
-- while it is live: status live, not expired and checked within the last
-- 24 hours (liveDealSql / isDealLive in src/db/deals.ts, the only module with
-- SQL on these tables). The values of deals.status are DEAL_STATUSES there.
--
-- deal_price_checks keeps every check of a product page, the evidence a
-- was-price rests on. deal_watch_items is the capped list of product pages
-- whose prices are checked, each watched for 90 days.
--
-- Idempotent, like 031: the same file can be applied to a database that
-- already has its change.

CREATE TABLE IF NOT EXISTS deals (
  id                UUID NOT NULL DEFAULT gen_random_uuid(),
  platform_id       TEXT NOT NULL,
  slug              TEXT NOT NULL,
  title             TEXT NOT NULL,
  description       TEXT NOT NULL,
  brand             TEXT NOT NULL,
  brand_mark        TEXT NOT NULL,
  retailer          TEXT NOT NULL,
  category_slug     TEXT NOT NULL,
  product_url       TEXT NOT NULL,
  go_slug           TEXT NOT NULL,
  price_now_cents   INTEGER NOT NULL,
  was_price_cents   INTEGER,
  was_price_from    TIMESTAMPTZ,
  was_price_to      TIMESTAMPTZ,
  price_checked_at  TIMESTAMPTZ NOT NULL,
  checked_url       TEXT NOT NULL,
  expires_at        TIMESTAMPTZ,
  featured          BOOLEAN NOT NULL DEFAULT false,
  status            TEXT NOT NULL DEFAULT 'live',
  taken_down_reason TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deals_id_pkey PRIMARY KEY (id),
  CONSTRAINT deals_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES platforms (id),
  CONSTRAINT deals_platform_id_slug_key UNIQUE (platform_id, slug),
  CONSTRAINT deals_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT deals_go_slug_check CHECK (go_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT deals_category_slug_check CHECK (category_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT deals_brand_mark_check CHECK (char_length(brand_mark) BETWEEN 1 AND 2),
  CONSTRAINT deals_product_url_check CHECK (product_url ~ '^https://'),
  CONSTRAINT deals_checked_url_check CHECK (checked_url ~ '^https://'),
  CONSTRAINT deals_price_now_cents_check CHECK (price_now_cents > 0),
  CONSTRAINT deals_was_price_cents_check CHECK (was_price_cents IS NULL OR was_price_cents > price_now_cents),
  CONSTRAINT deals_was_price_dates_check CHECK (
    (was_price_cents IS NULL AND was_price_from IS NULL AND was_price_to IS NULL)
    OR (was_price_cents IS NOT NULL AND was_price_from IS NOT NULL AND was_price_to IS NOT NULL
        AND was_price_from <= was_price_to)
  ),
  CONSTRAINT deals_status_check CHECK (status IN ('live', 'taken_down', 'ended')),
  CONSTRAINT deals_taken_down_reason_check CHECK (taken_down_reason IN ('operator')),
  CONSTRAINT deals_taken_down_reason_status_check CHECK ((status = 'taken_down') = (taken_down_reason IS NOT NULL))
);

DROP TRIGGER IF EXISTS deals_touch_updated_at ON deals;
CREATE TRIGGER deals_touch_updated_at
  BEFORE UPDATE ON deals
  FOR EACH ROW EXECUTE FUNCTION content_touch_updated_at();

COMMENT ON TABLE deals IS
  'Deals a site offers, one row per product deal, keyed by (platform_id, slug). The site lists a deal while it is live: status live, expires_at NULL or in the future and price_checked_at within the last 24 hours (src/db/deals.ts).';
COMMENT ON COLUMN deals.id IS
  'The deal''s id.';
COMMENT ON COLUMN deals.platform_id IS
  'The platform (platforms.id) whose site offers the deal; only a platform that offers deals has any.';
COMMENT ON COLUMN deals.slug IS
  'The deal page''s slug on the site (/deals/<slug>): lowercase letters and digits joined by single hyphens, unique per platform.';
COMMENT ON COLUMN deals.title IS
  'The deal''s headline as the site shows it.';
COMMENT ON COLUMN deals.description IS
  'The short description shown on the deal page and in the home page''s drop panel.';
COMMENT ON COLUMN deals.brand IS
  'The product''s brand, as shown on the deal card.';
COMMENT ON COLUMN deals.brand_mark IS
  'One or two characters shown in the deal card''s logo tile.';
COMMENT ON COLUMN deals.retailer IS
  'The retailer selling the product at this price, named in the price-checked stamp.';
COMMENT ON COLUMN deals.category_slug IS
  'The slug of the site category the deal is filed under, such as tech or home.';
COMMENT ON COLUMN deals.product_url IS
  'The https address of the retailer''s product page the deal is for.';
COMMENT ON COLUMN deals.go_slug IS
  'The slug of the /go/<slug> link the deal''s buy button uses; resolved through the platform''s affiliate_links row of that slug.';
COMMENT ON COLUMN deals.price_now_cents IS
  'The price now, in Australian cents, as last read on the retailer''s page.';
COMMENT ON COLUMN deals.was_price_cents IS
  'The was-price, in Australian cents, backed by our own price checks; NULL when no check backs one, and then no was-price or discount is shown.';
COMMENT ON COLUMN deals.was_price_from IS
  'When the retailer''s price was first seen at was_price_cents in our checks; NULL exactly when was_price_cents is.';
COMMENT ON COLUMN deals.was_price_to IS
  'When the retailer''s price was last seen at was_price_cents in our checks; NULL exactly when was_price_cents is.';
COMMENT ON COLUMN deals.price_checked_at IS
  'When price_now_cents was last read on the retailer''s page, on the database clock. A deal not checked within 24 hours is stale and not listed.';
COMMENT ON COLUMN deals.checked_url IS
  'The https address the last price check read, shown as the checked-on page.';
COMMENT ON COLUMN deals.expires_at IS
  'When the deal ends; the site stops listing it from then on. NULL when the deal has no end date and stays listed while it is checked.';
COMMENT ON COLUMN deals.featured IS
  'Whether the site may put the deal first, as today''s drop.';
COMMENT ON COLUMN deals.status IS
  'live (offered while not expired and checked within 24 hours), taken_down (removed, with taken_down_reason) or ended (expired, gone stale, or its price or stock no longer holds). The values are DEAL_STATUSES in src/db/deals.ts.';
COMMENT ON COLUMN deals.taken_down_reason IS
  'Why the deal was taken down: operator (an operator took it down in the admin panel). Set exactly when status is taken_down, NULL otherwise. The values are DEAL_TAKE_DOWN_REASONS in src/db/deals.ts.';
COMMENT ON COLUMN deals.created_at IS
  'When the deal was first written, on the database clock.';
COMMENT ON COLUMN deals.updated_at IS
  'When the deal last changed, kept by the content_touch_updated_at trigger.';

CREATE TABLE IF NOT EXISTS deal_price_checks (
  id               UUID NOT NULL DEFAULT gen_random_uuid(),
  platform_id      TEXT NOT NULL,
  page_url         TEXT NOT NULL,
  price_cents      INTEGER NOT NULL,
  currency         TEXT NOT NULL,
  in_stock         BOOLEAN NOT NULL,
  stated_was_cents INTEGER,
  checked_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deal_price_checks_id_pkey PRIMARY KEY (id),
  CONSTRAINT deal_price_checks_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES platforms (id),
  CONSTRAINT deal_price_checks_page_url_check CHECK (page_url ~ '^https://'),
  CONSTRAINT deal_price_checks_price_cents_check CHECK (price_cents > 0),
  CONSTRAINT deal_price_checks_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT deal_price_checks_stated_was_cents_check CHECK (stated_was_cents IS NULL OR stated_was_cents > 0)
);

CREATE INDEX IF NOT EXISTS deal_price_checks_platform_id_idx
  ON deal_price_checks (platform_id, page_url, checked_at DESC);

COMMENT ON TABLE deal_price_checks IS
  'Every check of a retailer''s product page: the evidence a deal''s price and was-price rest on.';
COMMENT ON COLUMN deal_price_checks.id IS
  'The check''s id.';
COMMENT ON COLUMN deal_price_checks.platform_id IS
  'The platform (platforms.id) whose deals the check is for.';
COMMENT ON COLUMN deal_price_checks.page_url IS
  'The https address of the product page that was read.';
COMMENT ON COLUMN deal_price_checks.price_cents IS
  'The price the page showed, in cents of currency.';
COMMENT ON COLUMN deal_price_checks.currency IS
  'The ISO 4217 code of the price, such as AUD.';
COMMENT ON COLUMN deal_price_checks.in_stock IS
  'Whether the page showed the product as in stock.';
COMMENT ON COLUMN deal_price_checks.stated_was_cents IS
  'The was-price the retailer itself stated on the page, in cents of currency, kept as evidence only; NULL when the page stated none. Never shown as a deal''s was-price on its own.';
COMMENT ON COLUMN deal_price_checks.checked_at IS
  'When the page was read, on the database clock.';

CREATE TABLE IF NOT EXISTS deal_watch_items (
  id              UUID NOT NULL DEFAULT gen_random_uuid(),
  platform_id     TEXT NOT NULL,
  page_url        TEXT NOT NULL,
  retailer        TEXT NOT NULL,
  first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_checked_at TIMESTAMPTZ,
  watch_until     TIMESTAMPTZ NOT NULL,
  CONSTRAINT deal_watch_items_id_pkey PRIMARY KEY (id),
  CONSTRAINT deal_watch_items_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES platforms (id),
  CONSTRAINT deal_watch_items_platform_id_page_url_key UNIQUE (platform_id, page_url),
  CONSTRAINT deal_watch_items_page_url_check CHECK (page_url ~ '^https://'),
  CONSTRAINT deal_watch_items_watch_until_check CHECK (watch_until > first_seen_at)
);

COMMENT ON TABLE deal_watch_items IS
  'The capped list of product pages whose prices are checked for deals, one row per platform and page.';
COMMENT ON COLUMN deal_watch_items.id IS
  'The watch item''s id.';
COMMENT ON COLUMN deal_watch_items.platform_id IS
  'The platform (platforms.id) whose deals the page is watched for.';
COMMENT ON COLUMN deal_watch_items.page_url IS
  'The https address of the retailer''s product page.';
COMMENT ON COLUMN deal_watch_items.retailer IS
  'The retailer whose page it is.';
COMMENT ON COLUMN deal_watch_items.first_seen_at IS
  'When the page was first added to the watch list, on the database clock.';
COMMENT ON COLUMN deal_watch_items.last_checked_at IS
  'When the page''s price was last checked, on the database clock; NULL until its first check.';
COMMENT ON COLUMN deal_watch_items.watch_until IS
  'When the page leaves the watch list: 90 days after it was last added, on the database clock.';

-- The site's build reads live deals with the publishable key, select only; the
-- price checks and the watch list are the agent's alone. A plain Postgres
-- (local docker-compose, CI) has neither role, and this block does nothing.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    ALTER TABLE deals ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON deals TO anon, authenticated;
    DROP POLICY IF EXISTS deals_read_live ON deals;
    CREATE POLICY deals_read_live ON deals
      FOR SELECT TO anon, authenticated
      USING (status = 'live');

    REVOKE ALL ON deal_price_checks FROM anon, authenticated;
    ALTER TABLE deal_price_checks ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON deal_watch_items FROM anon, authenticated;
    ALTER TABLE deal_watch_items ENABLE ROW LEVEL SECURITY;
  END IF;
END;
$$;
