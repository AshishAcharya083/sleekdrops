-- The Assembler goal is retired: the assemble stage is deterministic, its
-- checks live in content/compliance.ts, and no prompt ever read the goal.
-- 'assemble' is no longer an agent id that may carry one
-- (src/platform/types.ts, AGENT_IDS).
--
-- Only the PunterGang row, and only where its assemble goal is still exactly
-- one of the two texts its seed ever wrote. An operator-edited goal stays
-- stored (the registry and the profile API no longer read it, and the next
-- save from the panel drops it). The removal is recorded as a new profile
-- version, so earlier versions keep the goal they were saved with. Running it
-- again finds nothing to change.
WITH seeded (goal) AS (
  VALUES
    ($seed$Reject the article on any bookmaker link, certainty phrase or inducement term, then append the edition footer.$seed$),
    ($seed$Reject the article on any direct bookmaker link, any bookmaker named outside a /go/ link editors attached to that bookmaker, any link to an offshore operator, any certainty phrase or inducement term, then append the edition footer.$seed$)
),
current_profile AS (
  SELECT p.id, v.version, v.profile
  FROM platforms p JOIN platform_profile_versions v ON v.id = p.profile_version
  WHERE p.id = 'peakodds'
    AND v.profile->'agent_goals'->>'assemble' IN (SELECT goal FROM seeded)
),
versioned AS (
  INSERT INTO platform_profile_versions (platform_id, version, profile, author)
  SELECT id, version + 1,
         jsonb_set(profile, '{agent_goals}', (profile->'agent_goals') - 'assemble'),
         'SLE-839'
  FROM current_profile
  RETURNING id, platform_id, profile
)
UPDATE platforms p
SET agent_goals = v.profile->'agent_goals',
    profile_version = v.id,
    updated_at = now()
FROM versioned v
WHERE p.id = v.platform_id;

COMMENT ON COLUMN platforms.agent_goals IS
  'Per-agent goal text keyed by agent id (src/platform/types.ts, AGENT_IDS). An agent with no entry keeps the goal its own prompt states; an entry under an id no longer offered, such as a retired assemble goal, is ignored.';
