-- 078: a pattern's yardage as a range on the craft screen, and single-use needles/yarn commits (Ravelry 2a, Baseline
-- task d16f4a06; plan baseline-plans/ravelry-2-and-duo-plan-2026-12-04.md section 2a). Additive only: one nullable
-- column and one new table.
--
-- Part 1, yardage range:
-- Additive only. craft_yarns.yards_needed keeps the pattern's TOP yardage (as Ravelry 1/4 stored it); the new
-- nullable yards_needed_min holds its LOW end, written by the Ravelry import only when the pattern has a real range
-- (low < top). The card then reads "pattern needs 437–722 yd"; with one number it shows that number.
-- Existing rows stay NULL (no backfill): "Import again" fills them. No function, trigger, policy or grant changes
-- (071's table grants and RLS cover the new column).
--
-- Part 2 (fix round 1), craft_gear_commits: one row per committed needles/yarn change (MCP craft_gear_edit and the
-- Needles & yarn sheet), written by the app BEFORE the change itself. The preview's token covers the project's latest
-- row id (its "gear revision"), and the row carries that base revision, so:
--   UNIQUE (user_id, project_id, base_rev): two commits made from the same preview state can't both pass, also when
--     they arrive together (the second insert is 23505 → 409 "changed"), whatever change each carries;
--   UNIQUE (user_id, token): a token is used once, ever, even when the needles line or the yarn rows later return to
--     the exact state the preview saw (the ABA case); every commit advances the revision, so old tokens go stale.
-- A commit whose change then fails deletes its own row (the revision goes back). Owner RLS, 4 policies; the API roles
-- get SELECT, INSERT and DELETE only (rows are never updated).
-- Re-running is safe. Rollback: supabase/rollbacks/078_craft_yarn_yards_min.down.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- The CHECK is a column constraint, so a re-run (column already there) skips both together.
ALTER TABLE craft_yarns
  ADD COLUMN IF NOT EXISTS yards_needed_min NUMERIC
    CONSTRAINT craft_yarns_yards_needed_min_check CHECK (yards_needed_min IS NULL OR yards_needed_min >= 0);

COMMENT ON COLUMN craft_yarns.yards_needed_min IS
  'Ravelry 2a (078): the pattern''s low yardage when it gives a range (yards_needed holds the top). NULL = one number or none.';

CREATE TABLE IF NOT EXISTS craft_gear_commits (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  base_rev BIGINT NOT NULL CHECK (base_rev >= 0),
  token TEXT NOT NULL CHECK (token ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT craft_gear_commits_token_key UNIQUE (user_id, token),
  CONSTRAINT craft_gear_commits_rev_key UNIQUE (user_id, project_id, base_rev)
);
CREATE INDEX IF NOT EXISTS idx_craft_gear_commits_project ON craft_gear_commits(user_id, project_id, id DESC);
COMMENT ON TABLE craft_gear_commits IS
  'Ravelry 2a (078): one row per committed needles/yarn change; makes each preview token single-use (see 078).';

ALTER TABLE craft_gear_commits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own craft_gear_commits" ON craft_gear_commits;
DROP POLICY IF EXISTS "Users can insert own craft_gear_commits" ON craft_gear_commits;
DROP POLICY IF EXISTS "Users can update own craft_gear_commits" ON craft_gear_commits;
DROP POLICY IF EXISTS "Users can delete own craft_gear_commits" ON craft_gear_commits;
CREATE POLICY "Users can view own craft_gear_commits" ON craft_gear_commits FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own craft_gear_commits" ON craft_gear_commits FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own craft_gear_commits" ON craft_gear_commits FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own craft_gear_commits" ON craft_gear_commits FOR DELETE USING (auth.uid() = user_id);
-- Exactly SELECT, INSERT and DELETE for the API roles (like 072 for the craft tables: no TRUNCATE, REFERENCES,
-- TRIGGER or UPDATE from the stack's default privileges).
REVOKE ALL ON craft_gear_commits FROM anon, PUBLIC, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON craft_gear_commits TO authenticated, service_role;
REVOKE ALL ON SEQUENCE craft_gear_commits_id_seq FROM anon, PUBLIC;
GRANT USAGE, SELECT ON SEQUENCE craft_gear_commits_id_seq TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
