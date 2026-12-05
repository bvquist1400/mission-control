-- Removes only 078 (craft_yarns.yards_needed_min and its CHECK; the craft_gear_commits table). Roll the app back first: the 078 app writes the
-- column from the Ravelry import and reads it for the card. The low yardage values are lost; yards_needed (the top)
-- stays; the commit record goes (old preview tokens were single-use anyway). Re-running is safe.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TABLE IF EXISTS craft_gear_commits;
ALTER TABLE craft_yarns DROP CONSTRAINT IF EXISTS craft_yarns_yards_needed_min_check;
ALTER TABLE craft_yarns DROP COLUMN IF EXISTS yards_needed_min;

COMMIT;
NOTIFY pgrst, 'reload schema';
