-- Assembly send-backs. An article whose assembly check fails goes back to the
-- edit stage with the failure reasons, at most max_assembly_rewrite_rounds
-- times, before it fails for a person to look at. The count is kept apart
-- from revision_round, which counts the SEO review's own edit rounds and
-- decides when a failing review is pushed through to assembly.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS assembly_rewrite_round INT NOT NULL DEFAULT 0;

COMMENT ON COLUMN articles.assembly_rewrite_round IS
  'How many times the assemble stage has sent this article back to the edit stage with its assembly failures. Bounded by the max_assembly_rewrite_rounds setting; reset by a retry that regenerates the draft.';
