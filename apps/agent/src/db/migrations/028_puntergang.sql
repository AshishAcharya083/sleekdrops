-- Keep the platform id, existing posts, operator edits and historical snapshots.
UPDATE platforms SET name = 'PunterGang',
  byline_name = CASE WHEN byline_name = 'PeakOdds Editorial Team'
                     THEN 'PunterGang Editorial Team' ELSE byline_name END,
  updated_at = now()
WHERE id = 'peakodds' AND name = 'PeakOdds';

WITH renamed AS (
  INSERT INTO platform_profile_versions (platform_id, version, profile, author)
  SELECT p.id, v.version + 1,
         jsonb_set(v.profile, '{brand_text}', to_jsonb(replace(p.brand_text, 'PeakOdds', 'PunterGang'))),
         'SLE-441'
  FROM platforms p JOIN platform_profile_versions v ON v.id = p.profile_version
  WHERE p.id = 'peakodds' AND p.brand_text LIKE '%PeakOdds%'
  RETURNING id, platform_id, profile
)
UPDATE platforms p SET brand_text = r.profile->>'brand_text', profile_version = r.id, updated_at = now()
FROM renamed r WHERE p.id = r.platform_id;
