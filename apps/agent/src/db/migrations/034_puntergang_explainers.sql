-- PunterGang's evergreen explainers: the myth-busting shape
-- (src/platform/peakodds/formats.ts, PUNTERGANG_MYTH_BUSTER_SHAPE) joins the
-- shapes the platform row offers, and its scout, keyword and angle goals and
-- platform scout queries ask for explainers as well as fixtures. The row was
-- seeded once, and a later seed never rewrites it.
--
-- Only the PeakOdds row. A goal or a query list an operator has edited keeps
-- the operator's text: only text still exactly as the seed wrote it is
-- replaced, as a new profile version, so what earlier articles were written
-- under stays recoverable. Running it again finds nothing to change.
UPDATE platforms
SET article_shapes = article_shapes || '["myth-buster"]'::jsonb,
    updated_at = now()
WHERE id = 'peakodds' AND NOT article_shapes ? 'myth-buster';

WITH goals (agent, seeded, replacement) AS (
  VALUES
    ('scout',
     $seed$Find upcoming team and individual sport fixtures, rounds and player or award markets worth a preview, each with a confirmed start time from a dated source. Never racing, never futures or market movers, never bookmaker reviews, promotions or calculators.$seed$,
     $seed$Find upcoming team and individual sport fixtures, rounds and player or award markets worth a preview, each with a confirmed start time from a dated source. Also find evergreen explainer topics on the maths behind betting and the beliefs punters get wrong: the bookmaker's margin and the fair price, implied probability, why backing favourites still loses, closing line value, why a small sample proves little, and what AI tipping in general can and cannot do - never PunterGang's own picks. An explainer explains and never promises a way to win, profit or beat the bookmaker. Never racing, never futures or market movers, never bookmaker reviews, promotions or calculator tools.$seed$),
    ('keyword',
     $seed$Target the queries a punter types before a game ("<team> v <team> tips", "<round> preview"), never bookmaker, bonus or promo-code queries.$seed$,
     $seed$Target the queries a punter types before a game ("<team> v <team> tips", "<round> preview") or to understand the maths ("what is implied probability", "bookmaker margin explained", "why do favourites lose"), never bookmaker, bonus, promo-code or "how to win" queries.$seed$),
    ('angle',
     $seed$Find the one fact the market may be underrating, and say plainly how it could be wrong.$seed$,
     $seed$For a preview, find the one fact the market may be underrating, and say plainly how it could be wrong. For an explainer, find the belief the worked maths does not support, and show where the reading stops.$seed$)
),
queries (seeded, replacement) AS (
  VALUES (
    $seed$["major sporting fixtures this weekend team news and injuries", "player award markets favourites this season", "sports betting explainer questions punters ask"]$seed$::jsonb,
    $seed$["major sporting fixtures this weekend team news and injuries", "player award markets favourites this season", "sports betting explainer questions punters ask", "bookmaker margin overround and fair odds explained", "implied probability from decimal odds explained", "why backing the favourite every time loses money", "closing line value explained", "sports betting winning streak small sample size luck", "AI sports tipping accuracy against the betting market"]$seed$::jsonb
  )
),
current_profile AS (
  SELECT p.id, v.version, v.profile
  FROM platforms p JOIN platform_profile_versions v ON v.id = p.profile_version
  WHERE p.id = 'peakodds'
),
updated AS (
  SELECT c.id, c.version, c.profile AS before,
         jsonb_set(
           jsonb_set(
             c.profile,
             '{agent_goals}',
             c.profile->'agent_goals' || COALESCE(
               (SELECT jsonb_object_agg(g.agent, g.replacement) FROM goals g
                 WHERE c.profile->'agent_goals'->>g.agent = g.seeded),
               '{}'::jsonb)
           ),
           '{scout_queries}',
           COALESCE(
             (SELECT r.replacement FROM queries r WHERE c.profile->'scout_queries' = r.seeded),
             c.profile->'scout_queries')
         ) AS profile
  FROM current_profile c
),
versioned AS (
  INSERT INTO platform_profile_versions (platform_id, version, profile, author)
  SELECT id, version + 1, profile, 'SLE-691' FROM updated WHERE profile <> before
  RETURNING id, platform_id, profile
)
UPDATE platforms p
SET agent_goals = v.profile->'agent_goals',
    scout_queries = v.profile->'scout_queries',
    profile_version = v.id,
    updated_at = now()
FROM versioned v
WHERE p.id = v.platform_id;
