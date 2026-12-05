-- 078: a pattern's yardage as a range on the craft screen (Ravelry 2a, Baseline task d16f4a06; plan
-- baseline-plans/ravelry-2-and-duo-plan-2026-12-04.md section 2a, "Yardage range").
--
-- Additive only. craft_yarns.yards_needed keeps the pattern's TOP yardage (as Ravelry 1/4 stored it); the new
-- nullable yards_needed_min holds its LOW end, written by the Ravelry import only when the pattern has a real range
-- (low < top). The card then reads "pattern needs 437–722 yd"; with one number it shows that number.
-- Existing rows stay NULL (no backfill): "Import again" fills them. No function, trigger, policy or grant changes
-- (071's table grants and RLS cover the new column). Re-running is safe. Rollback: supabase/rollbacks/078_craft_yarn_yards_min.down.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- The CHECK is a column constraint, so a re-run (column already there) skips both together.
ALTER TABLE craft_yarns
  ADD COLUMN IF NOT EXISTS yards_needed_min NUMERIC
    CONSTRAINT craft_yarns_yards_needed_min_check CHECK (yards_needed_min IS NULL OR yards_needed_min >= 0);

COMMENT ON COLUMN craft_yarns.yards_needed_min IS
  'Ravelry 2a (078): the pattern''s low yardage when it gives a range (yards_needed holds the top). NULL = one number or none.';

COMMIT;
NOTIFY pgrst, 'reload schema';
