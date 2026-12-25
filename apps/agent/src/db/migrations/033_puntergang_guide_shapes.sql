-- PunterGang's guides and explainers take PunterGang's own shapes
-- (src/platform/peakodds/formats.ts, PUNTERGANG_GUIDE_SHAPES) instead of the
-- SleekDrops question-chain shape written for buyers. The platform row was
-- seeded once with 'question-led', and a later seed never rewrites it.
--
-- Only the PeakOdds row, only while it still offers 'question-led': every
-- other shape it lists keeps its place, and the new ones go on the end.
-- Running it again finds nothing to change.
UPDATE platforms
SET article_shapes = COALESCE(
      (SELECT jsonb_agg(shape ORDER BY position)
         FROM jsonb_array_elements(article_shapes) WITH ORDINALITY AS listed(shape, position)
        WHERE shape <> '"question-led"'::jsonb),
      '[]'::jsonb
    ) || '["punter-explainer", "punter-guide", "punter-questions"]'::jsonb,
    updated_at = now()
WHERE id = 'peakodds' AND article_shapes ? 'question-led';
