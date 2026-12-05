-- Settings that apply to every platform at once, starting with the AI engine
-- credentials. Until now the Claude subscription token and the Gemini AI
-- Studio key sat inside each platform's own `llm` settings row, so a key
-- pasted while one site was selected did nothing for the other, and the
-- operator was asked for the same two keys once per site.
--
-- Each credential carries over from the per-platform row that saved it most
-- recently, and then leaves every per-platform row: the model choices and the
-- engine toggle stay there, the keys no longer do.
--
-- Idempotent: once the per-platform rows hold no key there is nothing left to
-- carry over, and a key already in shared_settings is never overwritten.

CREATE TABLE IF NOT EXISTS shared_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE shared_settings IS
  'Admin settings that apply to every platform at once, one row per key. Per-platform settings stay in settings.';
COMMENT ON COLUMN shared_settings.key IS
  'Setting name, such as llm_credentials ({ gemini_api_key, claude_token }: the AI engine keys every platform runs on).';
COMMENT ON COLUMN shared_settings.value IS
  'The setting''s JSONB value, read and written whole by getSharedSetting/setSharedSetting.';
COMMENT ON COLUMN shared_settings.updated_at IS
  'When the value was last written.';

-- The table holds credentials, so it gets the same Data API lockdown 019 gave
-- every table on a database that has Supabase's roles.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON shared_settings FROM anon, authenticated;
    ALTER TABLE shared_settings ENABLE ROW LEVEL SECURITY;
  END IF;
END;
$$;

WITH credentials AS (
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'gemini_api_key',
           (SELECT value ->> 'gemini_api_key' FROM settings
             WHERE key = 'llm' AND COALESCE(value ->> 'gemini_api_key', '') <> ''
             ORDER BY updated_at DESC LIMIT 1),
           'claude_token',
           (SELECT value ->> 'claude_token' FROM settings
             WHERE key = 'llm' AND COALESCE(value ->> 'claude_token', '') <> ''
             ORDER BY updated_at DESC LIMIT 1)
         )) AS value
)
INSERT INTO shared_settings (key, value)
SELECT 'llm_credentials', value FROM credentials WHERE value <> '{}'::jsonb
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value || shared_settings.value;

UPDATE settings
   SET value = value - 'gemini_api_key' - 'claude_token'
 WHERE key = 'llm'
   AND jsonb_typeof(value) = 'object'
   AND (value ? 'gemini_api_key' OR value ? 'claude_token');
