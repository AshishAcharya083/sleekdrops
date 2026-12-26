-- Articles a day, the approver's decision on each one, and classes of their own
-- for an article its evidence stopped and for one the web search stopped.
--
-- auto_articles_per_day replaces the on/off daily_auto_topic switch. A site
-- with the switch on starts at one a day, which is what the switch did, and
-- every other site starts at none. The old rows stay: the release being
-- replaced still reads them while this one starts.
--
-- Idempotent: running it again finds nothing to change.
INSERT INTO settings (platform_id, key, value)
SELECT platform_id, 'auto_articles_per_day',
       CASE WHEN value = 'true'::jsonb THEN '1'::jsonb ELSE '0'::jsonb END
FROM settings
WHERE key = 'daily_auto_topic'
ON CONFLICT (platform_id, key) DO NOTHING;

ALTER TABLE articles
  ADD COLUMN IF NOT EXISTS approval JSONB,
  ADD COLUMN IF NOT EXISTS feedback_applied_at TIMESTAMPTZ;

-- Articles the evidence gate has stopped so far were filed as 'genuine', which
-- asks for a person, and which the scheduler would now run again.
UPDATE articles SET failure_class = 'content'
WHERE failure_class = 'genuine'
  AND stage = 'research'
  AND status = 'failed'
  AND error LIKE 'Evidence is too thin%';

-- The values are FAILURE_CLASSES in src/pipeline/failures.ts.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'articles'::regclass AND conname = 'articles_failure_class_check'
  ) THEN
    ALTER TABLE articles ADD CONSTRAINT articles_failure_class_check
      CHECK (failure_class IN ('transient', 'outage', 'content', 'genuine'));
  END IF;
END;
$$;

COMMENT ON COLUMN articles.approval IS
  'The approver''s decision on a site that publishes on its own: approved or held, why, and every sentence it changed (pipeline/types.ts, ArticleApproval). NULL until it has decided, and on a site a person approves for.';
COMMENT ON COLUMN articles.feedback_applied_at IS
  'When the editor last worked a person''s feedback into this draft. From then on the approver reads the article and changes none of it. NULL again when the draft is written anew.';
COMMENT ON COLUMN articles.failure_class IS
  'Why the last stage run failed: ''transient'' (parse, shape, timeout, transport, provider 429/5xx - auto-retried), ''outage'' (the web search was down, which says nothing about the article), ''content'' (the evidence or the draft was turned down - another run reaches the same verdict) or ''genuine'' (anything else that needs a person, such as a missing credential). NULL when the stage has not failed, or failed before the taxonomy existed.';
