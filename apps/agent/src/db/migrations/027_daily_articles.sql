-- Keep automatic website commissions distinct from editor-approved articles.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS daily_auto boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS articles_daily_auto_idx ON articles (platform_id, created_at)
  WHERE daily_auto;
