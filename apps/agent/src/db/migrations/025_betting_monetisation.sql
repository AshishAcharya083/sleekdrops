-- A third monetisation mode, 'betting', for a platform that earns only through
-- go-links whose destination staff attached: the pipeline builds, heals into
-- and requires no Amazon link for it. PeakOdds moves to it from 'none'.
--
-- Idempotent: the CHECK is dropped by name and added again, and the PeakOdds
-- update sets the value it already holds on a re-run. A fresh database has no
-- PeakOdds row yet; the boot seed then writes it as 'betting'.

ALTER TABLE platforms DROP CONSTRAINT IF EXISTS platforms_monetisation_check;
ALTER TABLE platforms ADD CONSTRAINT platforms_monetisation_check
  CHECK (monetisation IN ('amazon', 'betting', 'none'));

UPDATE platforms SET monetisation = 'betting' WHERE id = 'peakodds';

COMMENT ON COLUMN platforms.monetisation IS
  'amazon | betting | none. amazon earns through Amazon go-links built from the research; betting earns only through go-links whose destination staff attached, with no Amazon link built or required; none carries no affiliate links.';
