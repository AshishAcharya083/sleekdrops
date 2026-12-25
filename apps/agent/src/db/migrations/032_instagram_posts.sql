-- Instagram as a distribution channel: where a post lives, and the counters
-- Instagram reports for it.
--
-- An Instagram media id does not resolve to a page on its own - the address is
-- a permalink Instagram hands back after publishing - so a posted item keeps
-- the address it was given. And Instagram reports reach, likes, comments,
-- saves and shares rather than impressions, clicks and reactions, so those are
-- stored as what they are instead of being folded into Facebook's counters,
-- where they would skew the placement comparison (distribution/insights.ts).
--
-- Additive and nullable: every existing row reads as "not reported", which is
-- what it is.

ALTER TABLE distribution_queue ADD COLUMN IF NOT EXISTS remote_url TEXT;

COMMENT ON COLUMN distribution_queue.remote_url IS
  'Where the post lives on the network, as the network reported it after posting (an Instagram permalink). NULL when the network gave none, in which case the adapter derives one from remote_post_id where it can.';

ALTER TABLE distribution_metrics ADD COLUMN IF NOT EXISTS reach INT;
ALTER TABLE distribution_metrics ADD COLUMN IF NOT EXISTS likes INT;
ALTER TABLE distribution_metrics ADD COLUMN IF NOT EXISTS comments INT;
ALTER TABLE distribution_metrics ADD COLUMN IF NOT EXISTS saves INT;
ALTER TABLE distribution_metrics ADD COLUMN IF NOT EXISTS shares INT;

COMMENT ON COLUMN distribution_metrics.reach IS
  'Accounts that saw the post at least once, lifetime, as Instagram reports it. NULL when the network did not report it.';
COMMENT ON COLUMN distribution_metrics.likes IS
  'Likes on the post, lifetime, as Instagram reports it. NULL when the network did not report it.';
COMMENT ON COLUMN distribution_metrics.comments IS
  'Comments on the post, lifetime - a count only, never their text or authors. NULL when the network did not report it.';
COMMENT ON COLUMN distribution_metrics.saves IS
  'Times the post was saved, lifetime, as Instagram reports it. NULL when the network did not report it.';
COMMENT ON COLUMN distribution_metrics.shares IS
  'Times the post was shared, lifetime, as Instagram reports it. NULL when the network did not report it.';
