-- Offers on betting links, and each site's Advertising settings.
--
-- A betting link (an affiliate_links row with a partner_name) can now carry an
-- offer: a headline, an optional promo code, a T&Cs line and the offer spaces
-- of the site it appears in. Its last day is expires_at minus one day, so the
-- existing /go/ redirect keeps the link working through that day. The values
-- in placements are OFFER_PLACEMENTS in src/db/bettingLinks.ts.
--
-- site_advertising holds one row per site: who advertisers write to, and
-- whether open offer spaces show 'Your brand here' (house) or nothing (hide).
-- A site with no row reads as no email and hide.
--
-- Idempotent, like 026: the same file can be applied to a database restored
-- from a dump that never recorded it, and to one that already has its change.

ALTER TABLE affiliate_links ADD COLUMN IF NOT EXISTS offer_title TEXT;
ALTER TABLE affiliate_links ADD COLUMN IF NOT EXISTS promo_code TEXT;
ALTER TABLE affiliate_links ADD COLUMN IF NOT EXISTS terms TEXT;
ALTER TABLE affiliate_links ADD COLUMN IF NOT EXISTS placements TEXT[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'affiliate_links'::regclass AND conname = 'affiliate_links_placements_check'
  ) THEN
    ALTER TABLE affiliate_links ADD CONSTRAINT affiliate_links_placements_check
      CHECK (placements <@ ARRAY['home', 'preview_rail', 'guide_end']::text[]);
  END IF;
END;
$$;

COMMENT ON COLUMN affiliate_links.offer_title IS
  'The offer headline a betting link shows in the site''s offer spaces, up to 90 characters; NULL when the link carries no offer.';
COMMENT ON COLUMN affiliate_links.promo_code IS
  'The uppercase promo code (A-Z, 0-9 and hyphens, up to 24 characters) shown with the offer; NULL when the offer has none.';
COMMENT ON COLUMN affiliate_links.terms IS
  'The partner''s T&Cs line shown beside the offer, as written, up to 200 characters; required whenever offer_title is set.';
COMMENT ON COLUMN affiliate_links.placements IS
  'The offer spaces of the site the link''s offer appears in: home (home offers board), preview_rail (match preview rail), guide_end (end of guides); empty when it appears in none.';
COMMENT ON COLUMN affiliate_links.expires_at IS
  'The day the /go/ link stops resolving; NULL when it never expires. On a betting link with an offer, the offer''s last day is the day before.';

CREATE TABLE IF NOT EXISTS site_advertising (
  platform_id   TEXT NOT NULL,
  contact_email TEXT,
  open_spaces   TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT site_advertising_platform_id_pkey PRIMARY KEY (platform_id),
  CONSTRAINT site_advertising_platform_id_fkey FOREIGN KEY (platform_id) REFERENCES platforms (id),
  CONSTRAINT site_advertising_open_spaces_check CHECK (open_spaces IN ('house', 'hide'))
);

DROP TRIGGER IF EXISTS site_advertising_touch_updated_at ON site_advertising;
CREATE TRIGGER site_advertising_touch_updated_at
  BEFORE UPDATE ON site_advertising
  FOR EACH ROW EXECUTE FUNCTION content_touch_updated_at();

COMMENT ON TABLE site_advertising IS
  'Each site''s Advertising settings, one row per platform; the site''s build reads its own row, and a site with none shows no open spaces.';
COMMENT ON COLUMN site_advertising.platform_id IS
  'The platform (platforms.id) whose site the settings are for.';
COMMENT ON COLUMN site_advertising.contact_email IS
  'The address advertisers are asked to write to from an open offer space and the Advertise page; NULL when the site gives none.';
COMMENT ON COLUMN site_advertising.open_spaces IS
  'What an offer space with no offer shows: house (a ''Your brand here'' card with contact_email) or hide (nothing).';
COMMENT ON COLUMN site_advertising.created_at IS
  'When the site''s settings were first saved.';
COMMENT ON COLUMN site_advertising.updated_at IS
  'When the site''s settings last changed, kept by the content_touch_updated_at trigger.';

-- PunterGang's platform row comes from the boot seed, so a database that does
-- not have it yet gets no row here and reads the default.
INSERT INTO site_advertising (platform_id, contact_email, open_spaces)
SELECT id, 'imashish083@gmail.com', 'house' FROM platforms WHERE id = 'peakodds'
ON CONFLICT (platform_id) DO NOTHING;

-- The site's build reads its settings with the publishable key, the same way
-- it reads affiliate_links (019): select only, never write. A plain Postgres
-- (local docker-compose, CI) has neither role, and this block does nothing.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RETURN;
  END IF;

  ALTER TABLE site_advertising ENABLE ROW LEVEL SECURITY;
  GRANT SELECT ON site_advertising TO anon, authenticated;

  DROP POLICY IF EXISTS site_advertising_read ON site_advertising;
  CREATE POLICY site_advertising_read ON site_advertising
    FOR SELECT TO anon, authenticated
    USING (true);
END;
$$;
