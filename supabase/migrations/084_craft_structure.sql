-- 084: Craft slice 1, structure, measurement and safe counting (Baseline e90ad348; Brent 12/20 "Yes, start Part A";
-- ship/craft-rules-draft.md slice plan item 1, its "Migration sketch (083)" read as 084; ship/craft-answers.md, all 28
-- answers as recommended). Builds on 083 (live at 8e8e878); it does not redo or fork it.
--
-- Astra's safeguards, carried from 083 (binding):
--   "Rollback must preserve open work and the interim safeguards, never restore 074's relabel bug."
--   "If 083 ships first, 084 must roll back to the safe 083 behavior. Restoring 074 reintroduces destructive lowering
--    and relabelling."
--   A change previewed on one screen is refused whole if another screen changed that section since.
--   The stored pattern start number survives every internal shift.
--
-- One source per fact (decided here, see the Part A handoff):
--  * Numbering stays in 083's craft_section_starts.numbering ('counted' | 'pattern', with the stored start). The draft's
--    craft_segments.numbering column is NOT added. Every reader goes through craft_counter_rows / craft_section_starts.
--  * One change log: 083's craft_counter_changes is extended (new kinds, details, client_key unique per user,
--    screen_position, correction, ticked_ids). No craft_counter_events table. 083's rows stay where they are, so Undo of
--    a pre-084 Mark reached or label fix still works. Taps (next / minus / plus / fix) are stored with an empty
--    part_ids, so they never block an Undo by themselves; changes (convert, switch_back, mark_reached, raise, add_back)
--    carry their piece in part_ids like 083's.
--
-- What changes (draft rules 1, 1b, 2, 3, 4, 5, 6, 8b, 12, 14):
--  1. craft_segments gains row_word, flat, start_side, kind ('fixed' | 'measured'), measure_text / _amount / _unit,
--     estimate_repeats, repeat_rows, start_stitches, reached_at, reached_count, match_segment_id. Backfilled so every
--     existing project reads exactly as before: kind 'fixed', the piece's word, flat when the word is 'row'.
--  2. New tables craft_repeat_lines, craft_shaping_steps (positions counted from the section's start), craft_conversions.
--  3. craft_projects.break_minutes (NULL = by craft: knit 45, crochet 60, other 45; 0 = only when paused), row_gauge;
--     craft_sitting_details.ended_by, cut_minutes.
--  4. Internal row numbers: display never uses them. A measured section that is open keeps one free number after its
--     last row inside its range (its "next" row); Next takes it, and when the range is full every later row of the
--     piece and everything keyed to a row number moves up by one block, once. Labels are never rewritten.
--  5. craft_current_row (073, same signature) knows measured sections: an open measured section with no unticked row
--     is current at its next free number; rows of a reached measured section never are.
--  6. craft_rows gains 'next' and 'correct' (one-time client key, full screen position, 3-second guard), keeps
--     done / undo / undo_one / fix / close (074's function is kept as craft_rows_074 and called for those).
--  7. craft_mark_reached / craft_unreach; craft_convert_preview / craft_convert; craft_switch_back_preview /
--     craft_switch_back / craft_switch_back_undo; craft_match / craft_unmatch; craft_section_structure (read | preview |
--     commit); craft_sections (the counter facts per section); craft_add_back / craft_add_back_undo; craft_set_break.
--  8. craft_save_sitting skips rows whose latest tick was a correction (rule 14). Next past the break time cuts the
--     timer's sitting at the last tap + break time (rule 6, Astra r2) and starts a new one.
--  9. craft_set_total stays raise-only, never lowers, never rewrites words, and labels new rows with the section's own
--     number (follow-up 1); a raise is logged and can be undone while its rows are untouched (follow-up 2).
-- 10. One label reader (follow-up 3): craft_counter_label also treats zero-width spaces (U+200B–U+200D, U+2060) as
--     white space and more dashes (U+2053, U+301C, U+FE58, U+FE63, U+FF0D, U+FF5E) as ranges; craft_reach_words reads
--     through it.
-- 11. Setup and Reset planner: one piece per section group regardless of word; the word moves to the section. A task
--     mixing words stays a STOP.
-- 12. A row saying "(est.)" can't be added to (or typed into) a task with a measured section.
--
-- Every new function is SECURITY INVOKER with search_path = public, writes take lock_timeout 5s, checks
-- work_sessions_assert_caller(p_user_id), is revoked from PUBLIC/anon and granted to authenticated/service_role.
-- Lock order: craft_part_lock (the piece's tasks FOR NO KEY UPDATE in id order, the craft project, the piece) for one
-- piece; craft_relabel_lock (every task of the project's pieces, the craft project, the pieces in id order) for
-- project-wide changes; then checklist rows by id.
--
-- Rollback: supabase/rollbacks/084_craft_structure.down.sql (roll the app back first). It returns to 083's safe
-- behaviour (083's craft_set_total, byte-identical; never 074's), keeps every stored fact in _084_kept tables and
-- leaves 083's objects working. Re-applying this file restores the kept facts.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── 1. Sections know their structure (rule 1b) ──────────────────────────────
ALTER TABLE craft_segments
  ADD COLUMN IF NOT EXISTS row_word TEXT,
  ADD COLUMN IF NOT EXISTS flat BOOLEAN,
  ADD COLUMN IF NOT EXISTS start_side TEXT,
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS measure_text TEXT,
  ADD COLUMN IF NOT EXISTS measure_amount NUMERIC,
  ADD COLUMN IF NOT EXISTS measure_unit TEXT,
  ADD COLUMN IF NOT EXISTS estimate_repeats INTEGER,
  ADD COLUMN IF NOT EXISTS repeat_rows INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS start_stitches INTEGER,
  ADD COLUMN IF NOT EXISTS reached_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reached_count INTEGER,
  ADD COLUMN IF NOT EXISTS match_segment_id UUID;
ALTER TABLE craft_segments DROP CONSTRAINT IF EXISTS craft_segments_084_shape;
ALTER TABLE craft_segments DROP CONSTRAINT IF EXISTS craft_segments_match_segment_id_fkey;
ALTER TABLE craft_segments ADD CONSTRAINT craft_segments_match_segment_id_fkey
  FOREIGN KEY (match_segment_id) REFERENCES craft_segments(id) ON DELETE SET NULL;

-- The restore and backfill below leave every row's updated_at as it was (a section the user never touched still reads
-- as untouched): the updated_at triggers are off for these statements only and back on right after.
ALTER TABLE craft_segments DISABLE TRIGGER trg_craft_segments_updated;
-- Re-apply after the rollback: the kept structure comes back by segment id (before the backfill, which only fills gaps).
DO $$
BEGIN
  IF to_regclass('public.craft_segments_084_kept') IS NOT NULL THEN
    UPDATE craft_segments s SET row_word = k.row_word, flat = k.flat, start_side = k.start_side, kind = k.kind,
      measure_text = k.measure_text, measure_amount = k.measure_amount, measure_unit = k.measure_unit,
      estimate_repeats = k.estimate_repeats, repeat_rows = k.repeat_rows, start_stitches = k.start_stitches,
      reached_at = k.reached_at, reached_count = k.reached_count,
      match_segment_id = CASE WHEN EXISTS (SELECT 1 FROM craft_segments m WHERE m.id = k.match_segment_id) THEN k.match_segment_id END
    FROM craft_segments_084_kept k WHERE k.id = s.id;
    DROP TABLE craft_segments_084_kept;
  END IF;
END;
$$;
-- Backfill: every existing section reads as it does now (the piece's word; flat when it is rows; fixed).
UPDATE craft_segments s SET row_word = p.row_word FROM craft_parts p WHERE p.id = s.part_id AND s.row_word IS NULL;
UPDATE craft_segments SET flat = (row_word = 'row') WHERE flat IS NULL;
ALTER TABLE craft_segments ENABLE TRIGGER trg_craft_segments_updated;
ALTER TABLE craft_segments ALTER COLUMN flat DROP DEFAULT;
ALTER TABLE craft_segments ALTER COLUMN flat SET NOT NULL;
-- A section written without its word or flat (any writer: setup, Reset, an older app build) gets the same defaults
-- as the backfill: the piece's word, flat when it is rows.
CREATE OR REPLACE FUNCTION craft_segment_defaults()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.row_word IS NULL THEN
    SELECT p.row_word INTO NEW.row_word FROM craft_parts p WHERE p.id = NEW.part_id;
  END IF;
  IF NEW.flat IS NULL THEN
    NEW.flat := COALESCE(NEW.row_word = 'row', false);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_craft_segments_084_defaults ON craft_segments;
CREATE TRIGGER trg_craft_segments_084_defaults BEFORE INSERT ON craft_segments
  FOR EACH ROW EXECUTE FUNCTION craft_segment_defaults();
ALTER TABLE craft_segments ADD CONSTRAINT craft_segments_084_shape CHECK (
  (row_word IS NULL OR row_word IN ('row', 'round'))
  AND (start_side IS NULL OR start_side IN ('rs', 'ws'))
  AND kind IN ('fixed', 'measured')
  AND (measure_text IS NULL OR char_length(measure_text) <= 300)
  AND (measure_amount IS NULL OR measure_amount > 0)
  AND (measure_unit IS NULL OR measure_unit IN ('in', 'cm'))
  AND (estimate_repeats IS NULL OR estimate_repeats BETWEEN 0 AND 2000)
  AND repeat_rows BETWEEN 1 AND 100
  AND (start_stitches IS NULL OR start_stitches > 0)
  AND (reached_count IS NULL OR reached_count >= 0)
  AND ((reached_at IS NULL) = (reached_count IS NULL))
  AND (kind = 'measured' OR reached_at IS NULL)
  AND (match_segment_id IS NULL OR match_segment_id <> id));
COMMENT ON COLUMN craft_segments.kind IS '084: fixed (listed rounds) or measured (one repeat, rounds saved as they are knitted, open until Mark reached).';
COMMENT ON COLUMN craft_segments.row_word IS '084: the section''s own word (rule 1b); NULL reads as the piece''s.';

-- ── 2. The repeat's lines, the shaping schedule, conversions ────────────────
CREATE TABLE IF NOT EXISTS craft_repeat_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  segment_id UUID NOT NULL REFERENCES craft_segments(id) ON DELETE CASCADE,
  line INTEGER NOT NULL CHECK (line BETWEEN 1 AND 100),
  words TEXT NOT NULL CHECK (char_length(words) BETWEEN 1 AND 500),
  stitch_type TEXT CHECK (stitch_type ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  stitch_change INTEGER NOT NULL DEFAULT 0 CHECK (stitch_change BETWEEN -1000 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (segment_id, line)
);
CREATE TABLE IF NOT EXISTS craft_shaping_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  segment_id UUID NOT NULL REFERENCES craft_segments(id) ON DELETE CASCADE,
  step INTEGER NOT NULL CHECK (step BETWEEN 1 AND 50),
  every_rows INTEGER NOT NULL CHECK (every_rows BETWEEN 1 AND 500),
  times INTEGER NOT NULL CHECK (times BETWEEN 1 AND 500),
  -- The first shaping round of this step, counted from the end of the step before (from the section's start for the
  -- first step); NULL = every_rows.
  first_at INTEGER CHECK (first_at BETWEEN 1 AND 500),
  words TEXT CHECK (char_length(words) <= 500),
  stitch_change INTEGER NOT NULL DEFAULT 0 CHECK (stitch_change BETWEEN -1000 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (segment_id, step)
);
CREATE TABLE IF NOT EXISTS craft_conversions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  part_id UUID NOT NULL,
  segment_id UUID NOT NULL,
  -- Narrowed: the original section kept its id and the rows before the stretch; the stretch became segment_id.
  prefix_segment_id UUID,
  section_name TEXT,
  -- Every round no longer listed, exactly as it was (to_jsonb of the checklist row).
  removed_rows JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- The measuring step ({ id, text, is_done }).
  check_item JSONB,
  -- The stretch's words (the repeat), its first row and its size (the old estimate).
  words TEXT,
  first_row INTEGER,
  old_estimate INTEGER NOT NULL DEFAULT 0,
  -- Notes on rounds no longer listed moved to the section ([{ id, row }]).
  moved_notes JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Sections whose stored numbering became 'pattern' (a 'label' piece): [{ start_id, before }].
  numbering_set JSONB NOT NULL DEFAULT '[]'::jsonb,
  change_id UUID,
  switched_back_at TIMESTAMPTZ,
  switch_back_change_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_craft_conversions_segment ON craft_conversions(segment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_craft_conversions_project ON craft_conversions(user_id, project_id);
CREATE INDEX IF NOT EXISTS idx_craft_repeat_lines_user ON craft_repeat_lines(user_id);
CREATE INDEX IF NOT EXISTS idx_craft_shaping_steps_user ON craft_shaping_steps(user_id);

-- Re-apply: kept lines, steps and conversions come back (by id; a section deleted meanwhile drops its lines and steps).
DO $$
DECLARE
  v_t TEXT;
  v_cols TEXT;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['craft_repeat_lines', 'craft_shaping_steps', 'craft_conversions'] LOOP
    IF to_regclass('public.' || v_t || '_084_kept') IS NOT NULL THEN
      SELECT string_agg(quote_ident(k.column_name), ', ' ORDER BY k.ordinal_position) INTO v_cols
        FROM information_schema.columns k JOIN information_schema.columns n
          ON n.table_schema = 'public' AND n.table_name = v_t AND n.column_name = k.column_name
        WHERE k.table_schema = 'public' AND k.table_name = v_t || '_084_kept';
      IF v_t = 'craft_conversions' THEN
        EXECUTE format('INSERT INTO %I (%s) SELECT %s FROM %I k WHERE EXISTS (SELECT 1 FROM projects p WHERE p.id = k.project_id) AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = k.user_id) ON CONFLICT (id) DO NOTHING', v_t, v_cols, v_cols, v_t || '_084_kept');
      ELSE
        EXECUTE format('INSERT INTO %I (%s) SELECT %s FROM %I k WHERE EXISTS (SELECT 1 FROM craft_segments s WHERE s.id = k.segment_id) ON CONFLICT DO NOTHING',
          v_t, v_cols, v_cols, v_t || '_084_kept');
      END IF;
      EXECUTE format('DROP TABLE %I', v_t || '_084_kept');
    END IF;
  END LOOP;
END;
$$;

-- Lines and steps belong to their section's owner.
CREATE OR REPLACE FUNCTION craft_segment_child_check()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM craft_segments s WHERE s.id = NEW.segment_id AND s.user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'the section belongs to someone else' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_craft_repeat_lines_owner ON craft_repeat_lines;
CREATE TRIGGER trg_craft_repeat_lines_owner BEFORE INSERT OR UPDATE ON craft_repeat_lines FOR EACH ROW EXECUTE FUNCTION craft_segment_child_check();
DROP TRIGGER IF EXISTS trg_craft_shaping_steps_owner ON craft_shaping_steps;
CREATE TRIGGER trg_craft_shaping_steps_owner BEFORE INSERT OR UPDATE ON craft_shaping_steps FOR EACH ROW EXECUTE FUNCTION craft_segment_child_check();

ALTER TABLE craft_repeat_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE craft_shaping_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE craft_conversions ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  v_t TEXT;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['craft_repeat_lines', 'craft_shaping_steps', 'craft_conversions'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'Users can view own ' || v_t, v_t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING ((SELECT auth.uid()) = user_id)', 'Users can view own ' || v_t, v_t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'Users add own ' || v_t, v_t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id)', 'Users add own ' || v_t, v_t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'Users change own ' || v_t, v_t);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id)', 'Users change own ' || v_t, v_t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'Users remove own ' || v_t, v_t);
    IF v_t = 'craft_conversions' THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR DELETE USING (false)', 'Users remove own ' || v_t, v_t);
    ELSE
      EXECUTE format('CREATE POLICY %I ON %I FOR DELETE USING ((SELECT auth.uid()) = user_id)', 'Users remove own ' || v_t, v_t);
    END IF;
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated, service_role', v_t);
  END LOOP;
END;
$$;
-- The functions are SECURITY INVOKER: the caller's role needs the writes; lines and steps are written only through
-- craft_section_structure / craft_convert (no route writes them directly), conversions only by the counter functions.
GRANT SELECT, INSERT, UPDATE, DELETE ON craft_repeat_lines TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON craft_shaping_steps TO authenticated, service_role;
GRANT SELECT, INSERT ON craft_conversions TO authenticated, service_role;
GRANT UPDATE (switched_back_at, switch_back_change_id) ON craft_conversions TO authenticated, service_role;
CREATE OR REPLACE FUNCTION craft_conversions_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('craft.counter_write', true), '') <> 'on' THEN
    RAISE EXCEPTION 'craft_conversions is written only by the craft counter functions' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'switched_back_at' - 'switch_back_change_id') IS DISTINCT FROM (to_jsonb(OLD) - 'switched_back_at' - 'switch_back_change_id') THEN
    RAISE EXCEPTION 'only the switch-back fields of a conversion can change' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_craft_conversions_guard ON craft_conversions;
CREATE TRIGGER trg_craft_conversions_guard BEFORE INSERT OR UPDATE ON craft_conversions FOR EACH ROW EXECUTE FUNCTION craft_conversions_guard();
COMMENT ON TABLE craft_conversions IS
  '084: one row per converted section (rule 2): the rounds no longer listed, the measuring step and the old estimate, so Switch back can list rounds again after the last knitted round. Written only by craft_convert / craft_switch_back; owner SELECT.';

-- ── 3. Break time, row gauge, cut sittings (rule 6) ─────────────────────────
ALTER TABLE craft_projects ADD COLUMN IF NOT EXISTS break_minutes INTEGER, ADD COLUMN IF NOT EXISTS row_gauge NUMERIC;
ALTER TABLE craft_projects DROP CONSTRAINT IF EXISTS craft_projects_084_break;
ALTER TABLE craft_projects ADD CONSTRAINT craft_projects_084_break CHECK ((break_minutes IS NULL OR break_minutes BETWEEN 0 AND 1440)
  AND (row_gauge IS NULL OR (row_gauge > 0 AND row_gauge <= 1000)));
ALTER TABLE craft_sitting_details ADD COLUMN IF NOT EXISTS ended_by TEXT, ADD COLUMN IF NOT EXISTS cut_minutes INTEGER;
ALTER TABLE craft_sitting_details DROP CONSTRAINT IF EXISTS craft_sitting_details_084_cut;
ALTER TABLE craft_sitting_details ADD CONSTRAINT craft_sitting_details_084_cut CHECK ((ended_by IS NULL OR ended_by IN ('pause', 'switch', 'break', 'manual'))
  AND (cut_minutes IS NULL OR cut_minutes >= 0));
ALTER TABLE craft_projects DISABLE TRIGGER trg_craft_projects_updated;
ALTER TABLE craft_sitting_details DISABLE TRIGGER trg_craft_sitting_details_updated;
DO $$
BEGIN
  IF to_regclass('public.craft_projects_084_kept') IS NOT NULL THEN
    UPDATE craft_projects p SET break_minutes = k.break_minutes, row_gauge = k.row_gauge FROM craft_projects_084_kept k WHERE k.project_id = p.project_id;
    DROP TABLE craft_projects_084_kept;
  END IF;
  IF to_regclass('public.craft_sitting_details_084_kept') IS NOT NULL THEN
    UPDATE craft_sitting_details d SET ended_by = k.ended_by, cut_minutes = k.cut_minutes FROM craft_sitting_details_084_kept k WHERE k.session_id = d.session_id;
    DROP TABLE craft_sitting_details_084_kept;
  END IF;
END;
$$;
ALTER TABLE craft_projects ENABLE TRIGGER trg_craft_projects_updated;
ALTER TABLE craft_sitting_details ENABLE TRIGGER trg_craft_sitting_details_updated;

-- ── 4. One change log: 083's craft_counter_changes, extended ────────────────
ALTER TABLE craft_counter_changes
  ADD COLUMN IF NOT EXISTS details JSONB,
  ADD COLUMN IF NOT EXISTS client_key TEXT,
  ADD COLUMN IF NOT EXISTS screen_position JSONB,
  ADD COLUMN IF NOT EXISTS correction BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ticked_ids UUID[];
ALTER TABLE craft_counter_changes DROP CONSTRAINT IF EXISTS craft_counter_changes_kind_check;
ALTER TABLE craft_counter_changes DROP CONSTRAINT IF EXISTS craft_counter_changes_shape;
ALTER TABLE craft_counter_changes ADD CONSTRAINT craft_counter_changes_kind_check CHECK (kind IN ('reached', 'relabel', 'numbers',
  'next', 'minus', 'plus', 'fix', 'mark_reached', 'convert', 'switch_back', 'match', 'raise', 'add_back'));
-- 083's three shapes are unchanged for its rows (details NULL); every 084 row carries details.
ALTER TABLE craft_counter_changes ADD CONSTRAINT craft_counter_changes_shape CHECK (
  (details IS NULL AND client_key IS NULL AND screen_position IS NULL AND NOT correction AND ticked_ids IS NULL AND (
    (kind = 'reached' AND part_id IS NOT NULL AND removed_rows IS NOT NULL AND check_item IS NOT NULL AND relabels IS NULL AND numbers IS NULL)
    OR (kind = 'relabel' AND part_id IS NOT NULL AND section_key IS NOT NULL AND relabels IS NOT NULL AND removed_rows IS NULL AND check_item IS NULL AND numbers IS NULL)
    OR (kind = 'numbers' AND part_id IS NOT NULL AND section_key IS NOT NULL AND numbers IS NOT NULL AND removed_rows IS NULL AND check_item IS NULL AND relabels IS NULL)))
  OR (details IS NOT NULL AND kind NOT IN ('reached', 'relabel', 'numbers') AND part_id IS NOT NULL
    AND relabels IS NULL AND numbers IS NULL
    AND (client_key IS NULL OR char_length(client_key) BETWEEN 1 AND 190)
    AND (correction = (kind IN ('minus', 'plus', 'fix')))));
CREATE UNIQUE INDEX IF NOT EXISTS idx_craft_counter_changes_client_key ON craft_counter_changes(user_id, client_key) WHERE client_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_craft_counter_changes_ticked ON craft_counter_changes USING gin (ticked_ids) WHERE ticked_ids IS NOT NULL;
COMMENT ON TABLE craft_counter_changes IS
  '083/084: the craft counter''s one change log. 083 kinds (reached, relabel, numbers) behind Mark reached / Check round labels Undo; 084 kinds (next, minus, plus, fix, mark_reached, convert, switch_back, match, raise, add_back) with details, the tap''s one-time client_key, the screen position and correction. Written only by the counter functions; undone_at is the only update; owner SELECT.';
-- Re-apply: the 084 rows kept by the rollback come back (ids unchanged).
DO $$
DECLARE
  v_cols TEXT;
BEGIN
  IF to_regclass('public.craft_counter_changes_084_kept') IS NOT NULL THEN
    SELECT string_agg(quote_ident(k.column_name), ', ' ORDER BY k.ordinal_position) INTO v_cols
      FROM information_schema.columns k JOIN information_schema.columns n
        ON n.table_schema = 'public' AND n.table_name = 'craft_counter_changes' AND n.column_name = k.column_name
      WHERE k.table_schema = 'public' AND k.table_name = 'craft_counter_changes_084_kept';
    PERFORM set_config('craft.counter_write', 'on', true);
    EXECUTE format('INSERT INTO craft_counter_changes (%s) SELECT %s FROM craft_counter_changes_084_kept ON CONFLICT (id) DO NOTHING', v_cols, v_cols);
    PERFORM set_config('craft.counter_write', '', true);
    DROP TABLE craft_counter_changes_084_kept;
  END IF;
END;
$$;


-- ── 10. One label reader (follow-up 3) ──────────────────────────────────────
-- 083's rule, with zero-width spaces (U+200B, U+200C, U+200D, U+2060) added to the white space and more dashes
-- (U+2053 swung dash, U+301C wave dash, U+FE58 small em dash, U+FE63 small hyphen-minus, U+FF0D fullwidth hyphen-minus,
-- U+FF5E fullwidth tilde) added to the range marks. Same signature, so 083's callers keep working. Escapes only.
CREATE OR REPLACE FUNCTION craft_counter_label(p_text TEXT)
RETURNS TABLE (head TEXT, num NUMERIC, rest TEXT, ranged BOOLEAN)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  WITH c AS (
    SELECT '[\t\n\v\f\r    -‍    ⁠　﻿]'::text AS ws
  ), m AS (
    SELECT c.ws, regexp_match(p_text, '^((?:Row|Rnd|Round)' || c.ws || '+)([0-9]+)(?![0-9A-Za-z_])', 'i') AS m FROM c
  ), r AS (
    SELECT m.ws, m.m, CASE WHEN m.m IS NULL THEN NULL ELSE substr(p_text, char_length(m.m[1]) + char_length(m.m[2]) + 1) END AS rest FROM m
  )
  SELECT r.m[1], r.m[2]::numeric, r.rest,
    COALESCE(r.rest ~* ('^(?:' || r.ws || '*(?:[-‐‑‒–—―⁓−〜﹘﹣－～~/&,+]|(?:to|through|thru|and)(?![0-9A-Za-z_]))' || r.ws || '*[0-9]|\.[0-9])'), false)
  FROM r;
$$;

-- The words that decide "same instructions" (rule 2), read through craft_counter_label: the text after the leading
-- label (a leading range as well), an "(est.)" anywhere, then without case or white space (the reader's set).
CREATE OR REPLACE FUNCTION craft_reach_words(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  WITH c AS (
    SELECT '[\t\n\v\f\r    -‍    ⁠　﻿]'::text AS ws,
      '[-‐‑‒–—―⁓−〜﹘﹣－～~/&,+]'::text AS dash
  ), l AS (
    SELECT c.ws, c.dash, lb.num, lb.rest, lb.ranged FROM c CROSS JOIN LATERAL craft_counter_label(COALESCE(p_text, '')) lb
  ), t AS (
    SELECT l.ws, CASE WHEN l.num IS NULL THEN COALESCE(p_text, '')
      ELSE regexp_replace(
        CASE WHEN l.ranged THEN regexp_replace(l.rest, '^' || l.ws || '*(?:' || l.dash || '|(?:to|through|thru|and)(?![0-9A-Za-z_]))' || l.ws || '*[0-9]+(?:\.[0-9]+)?|^\.[0-9]+', '', 'i')
          ELSE l.rest END,
        '^(?:' || l.ws || '+\(est\.\))?' || l.ws || '*(?:[·:‐‑‒–—―⁓−〜﹘﹣－-]' || l.ws || '*)?', '', 'i') END AS words
    FROM l
  )
  SELECT lower(regexp_replace(regexp_replace(t.words, '\(est\.\)', '', 'gi'), t.ws || '+', '', 'g')) FROM t;
$$;

-- ── 5. The current row knows measured sections (073's signature) ───────────
-- The lowest unticked row up to the total, leaving out rows of a reached measured section; an open measured section
-- with no unticked row is current at its next free number (the number after its last row, kept free inside its range
-- by craft_make_room); else total + 1.
CREATE OR REPLACE FUNCTION craft_current_row(p_user_id UUID, p_part_id UUID, p_total INTEGER)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT LEAST(
    (SELECT min(i.craft_row) FROM task_checklist_items i
      WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND NOT i.is_done AND i.craft_row <= p_total
        AND NOT EXISTS (SELECT 1 FROM craft_segments s WHERE s.part_id = p_part_id AND s.user_id = p_user_id
                        AND s.kind = 'measured' AND s.reached_at IS NOT NULL AND i.craft_row BETWEEN s.from_row AND s.to_row)),
    (SELECT min(COALESCE((SELECT max(i.craft_row) FROM task_checklist_items i
                            WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.craft_row BETWEEN s.from_row AND s.to_row),
                         s.from_row - 1) + 1)
      FROM craft_segments s WHERE s.part_id = p_part_id AND s.user_id = p_user_id AND s.kind = 'measured' AND s.reached_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM task_checklist_items i WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id
                        AND NOT i.is_done AND i.craft_row BETWEEN s.from_row AND s.to_row)),
    p_total + 1);
$$;

-- The section that holds a row number: the first segment by the screen's order (sort order, from_row, id).
CREATE OR REPLACE FUNCTION craft_segment_at(p_user_id UUID, p_part_id UUID, p_row INTEGER)
RETURNS craft_segments
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT s.* FROM craft_segments s WHERE s.part_id = p_part_id AND s.user_id = p_user_id AND p_row BETWEEN s.from_row AND s.to_row
  ORDER BY s.sort_order, s.from_row, s.id LIMIT 1;
$$;

-- The piece's place (rule 4, Astra r2: the full position): the current row, its section (craft_counter_rows' key) and,
-- within that section, the rows done before it, repeats done and the row within the repeat. virtual = the current row
-- is a measured section's next free number (no checklist row yet).
CREATE OR REPLACE FUNCTION craft_position(p_user_id UUID, p_part_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_cur INTEGER;
  v_seg craft_segments%ROWTYPE;
  v_item RECORD;
  v_key TEXT;
  v_done INTEGER;
  v_rr INTEGER := 1;
BEGIN
  SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PART_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  v_cur := craft_current_row(p_user_id, p_part_id, v_part.total_rows);
  IF v_cur > v_part.total_rows THEN
    RETURN jsonb_build_object('part_id', p_part_id, 'current_row', v_cur, 'finished', true);
  END IF;
  SELECT i.id, i.task_id INTO v_item FROM task_checklist_items i WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.craft_row = v_cur;
  v_seg := craft_segment_at(p_user_id, p_part_id, v_cur);
  v_key := CASE WHEN v_seg.id IS NOT NULL THEN 's:' || v_seg.id::text ELSE 't:' || v_item.task_id::text END;
  SELECT count(*) INTO v_done FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.section_key = v_key AND r.craft_row < v_cur;
  IF v_seg.id IS NOT NULL THEN v_rr := v_seg.repeat_rows; END IF;
  RETURN jsonb_build_object('part_id', p_part_id, 'current_row', v_cur, 'finished', false, 'virtual', v_item.id IS NULL,
    'item_id', v_item.id, 'section_key', v_key, 'segment_id', v_seg.id, 'kind', COALESCE(v_seg.kind, 'fixed'),
    'done', v_done, 'repeat_rows', v_rr, 'repeats', v_done / v_rr, 'row_in_repeat', v_done % v_rr + 1);
END;
$$;

-- The shaping schedule laid out from the section's start (rule 1b): every shaping round with its step and stitch
-- change. Step k's first round is first_at (else every_rows) after the last shaping round of step k − 1 (0 for k = 1).
CREATE OR REPLACE FUNCTION craft_shaping_rounds(p_user_id UUID, p_segment_id UUID)
RETURNS TABLE (round INTEGER, step INTEGER, change INTEGER, words TEXT, n INTEGER)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_base INTEGER := 0;
  v_s craft_shaping_steps%ROWTYPE;
  v_i INTEGER;
  v_n INTEGER := 0;
BEGIN
  FOR v_s IN SELECT * FROM craft_shaping_steps WHERE segment_id = p_segment_id AND user_id = p_user_id ORDER BY step LOOP
    FOR v_i IN 0 .. v_s.times - 1 LOOP
      v_n := v_n + 1;
      round := v_base + COALESCE(v_s.first_at, v_s.every_rows) + v_s.every_rows * v_i;
      step := v_s.step; change := v_s.stitch_change; words := v_s.words; n := v_n;
      RETURN NEXT;
    END LOOP;
    v_base := v_base + COALESCE(v_s.first_at, v_s.every_rows) + v_s.every_rows * (v_s.times - 1);
  END LOOP;
END;
$$;

-- The side of a flat section's row (1-based within the section): its start_side, else carried from the piece's
-- previous flat section's last row (flipped), else right side; flips each row. NULL for a section in the round.
CREATE OR REPLACE FUNCTION craft_section_side(p_user_id UUID, p_segment_id UUID, p_row_in_section INTEGER)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_seg craft_segments%ROWTYPE;
  v_s RECORD;
  v_side TEXT := NULL;
  v_rows INTEGER;
BEGIN
  SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id AND user_id = p_user_id;
  IF NOT FOUND OR NOT v_seg.flat THEN RETURN NULL; END IF;
  FOR v_s IN SELECT s.* FROM craft_segments s WHERE s.part_id = v_seg.part_id AND s.user_id = p_user_id
             ORDER BY s.sort_order, s.from_row, s.id LOOP
    IF v_s.id = v_seg.id THEN
      v_side := COALESCE(v_s.start_side, CASE WHEN v_side IS NULL THEN 'rs' WHEN v_side = 'rs' THEN 'ws' ELSE 'rs' END);
      EXIT;
    END IF;
    IF NOT v_s.flat THEN v_side := NULL; CONTINUE; END IF;
    SELECT count(*) INTO v_rows FROM craft_counter_rows(p_user_id, v_s.part_id) r WHERE r.section_key = 's:' || v_s.id::text;
    IF v_s.kind = 'measured' AND v_s.reached_count IS NOT NULL THEN v_rows := v_s.reached_count; END IF;
    v_side := COALESCE(v_s.start_side, CASE WHEN v_side IS NULL THEN 'rs' WHEN v_side = 'rs' THEN 'ws' ELSE 'rs' END);
    IF v_rows = 0 THEN
      v_side := CASE WHEN v_side = 'rs' THEN 'ws' ELSE 'rs' END;   -- nothing knitted: the next section starts on this side
    ELSIF v_rows % 2 = 0 THEN
      v_side := CASE WHEN v_side = 'rs' THEN 'ws' ELSE 'rs' END;   -- the last row's side
    END IF;
  END LOOP;
  IF p_row_in_section > 1 AND (p_row_in_section - 1) % 2 = 1 THEN
    v_side := CASE WHEN v_side = 'rs' THEN 'ws' ELSE 'rs' END;
  END IF;
  RETURN v_side;
END;
$$;

-- What the counter shows for one section (rules 1b, 3, 4, 8b): rows done (the rows saved: for the current section the
-- rows before the current row, for a reached one its count), repeats and the row within the repeat, the repeat line,
-- the side, stitches now, the shaping (done of total, next shaping round, remaining, final stitches) and open / past
-- the estimate. Pure reads.
CREATE OR REPLACE FUNCTION craft_section_facts(p_user_id UUID, p_segment_id UUID, p_done INTEGER DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_seg craft_segments%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_done INTEGER := p_done;
  v_rows INTEGER;
  v_line RECORD;
  v_lines INTEGER;
  v_line_change INTEGER;
  v_sh_done INTEGER;
  v_sh_total INTEGER;
  v_sh_change INTEGER;
  v_sh_all INTEGER;
  v_next RECORD;
  v_start INTEGER;
  v_rr INTEGER;
BEGIN
  SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_SEGMENT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_part FROM craft_parts WHERE id = v_seg.part_id;
  SELECT count(*) INTO v_rows FROM craft_counter_rows(p_user_id, v_seg.part_id) r WHERE r.section_key = 's:' || v_seg.id::text;
  IF v_done IS NULL THEN
    v_done := CASE WHEN v_seg.reached_count IS NOT NULL THEN v_seg.reached_count
      ELSE (SELECT count(*) FROM craft_counter_rows(p_user_id, v_seg.part_id) r JOIN task_checklist_items i ON i.id = r.item_id
            WHERE r.section_key = 's:' || v_seg.id::text AND i.is_done) END;
  END IF;
  v_rr := v_seg.repeat_rows;
  SELECT count(*), COALESCE(sum(stitch_change), 0) INTO v_lines, v_line_change FROM craft_repeat_lines WHERE segment_id = v_seg.id;
  SELECT l.line, l.words, l.stitch_type, l.stitch_change INTO v_line FROM craft_repeat_lines l
    WHERE l.segment_id = v_seg.id AND l.line = v_done % v_rr + 1;
  SELECT count(*) FILTER (WHERE round <= v_done), count(*), COALESCE(sum(change) FILTER (WHERE round <= v_done), 0), COALESCE(sum(change), 0)
    INTO v_sh_done, v_sh_total, v_sh_change, v_sh_all FROM craft_shaping_rounds(p_user_id, v_seg.id);
  SELECT x.round, x.step, x.change, x.words, x.n INTO v_next FROM craft_shaping_rounds(p_user_id, v_seg.id) x WHERE x.round > v_done ORDER BY x.round LIMIT 1;
  v_start := COALESCE(v_seg.start_stitches, v_part.stitch_count);
  RETURN jsonb_build_object(
    'segment_id', v_seg.id, 'section_key', 's:' || v_seg.id::text, 'name', v_seg.name, 'kind', v_seg.kind,
    'row_word', COALESCE(v_seg.row_word, v_part.row_word), 'flat', v_seg.flat, 'start_side', v_seg.start_side,
    'rows', v_rows, 'done', v_done, 'repeat_rows', v_rr, 'repeats', v_done / v_rr, 'row_in_repeat', v_done % v_rr + 1,
    'line', CASE WHEN v_line.line IS NULL THEN NULL ELSE jsonb_build_object('line', v_line.line, 'of', v_lines, 'words', v_line.words,
      'stitch_type', v_line.stitch_type, 'stitch_change', v_line.stitch_change) END,
    'side', craft_section_side(p_user_id, v_seg.id, v_done + 1),
    'start_stitches', v_start,
    'stitches', CASE WHEN v_start IS NULL THEN NULL
      ELSE v_start + v_sh_change + (v_done / v_rr) * v_line_change
        + COALESCE((SELECT sum(stitch_change) FROM craft_repeat_lines WHERE segment_id = v_seg.id AND line <= v_done % v_rr), 0) END,
    'shaping', CASE WHEN v_sh_total = 0 THEN NULL ELSE jsonb_build_object('done', v_sh_done, 'total', v_sh_total,
      'remaining', v_sh_total - v_sh_done, 'next_round', v_next.round, 'next_in', v_next.round - v_done,
      'next_number', v_next.n, 'current', v_next.round = v_done + 1, 'next_words', v_next.words, 'next_change', v_next.change,
      'final_stitches', CASE WHEN v_start IS NULL THEN NULL ELSE v_start + v_sh_all END) END,
    'measure', CASE WHEN v_seg.kind = 'measured' THEN jsonb_build_object('text', v_seg.measure_text, 'amount', v_seg.measure_amount,
      'unit', v_seg.measure_unit, 'estimate', v_seg.estimate_repeats,
      'so_far', CASE WHEN v_part.id IS NOT NULL AND (SELECT row_gauge FROM craft_projects WHERE project_id = v_part.project_id) IS NOT NULL
        THEN round(v_done / (SELECT row_gauge FROM craft_projects WHERE project_id = v_part.project_id), 1) END) END,
    'reached_at', v_seg.reached_at, 'reached_count', v_seg.reached_count,
    'open', v_seg.kind = 'measured' AND v_seg.reached_at IS NULL,
    'past_estimate', v_seg.kind = 'measured' AND v_seg.reached_at IS NULL AND v_seg.estimate_repeats IS NOT NULL AND v_done / v_rr >= v_seg.estimate_repeats,
    'match', CASE WHEN v_seg.match_segment_id IS NULL THEN NULL ELSE (SELECT jsonb_build_object('segment_id', m.id, 'part_id', m.part_id,
      'part_name', mp.name, 'name', m.name, 'reached_count', m.reached_count, 'reached_at', m.reached_at)
      FROM craft_segments m JOIN craft_parts mp ON mp.id = m.part_id WHERE m.id = v_seg.match_segment_id AND m.user_id = p_user_id) END);
END;
$$;

-- Keep room for p_need new rows right after a measured section's last row, inside its range (rule "internal row
-- numbers"). When they don't fit, every later row of the piece and everything keyed to a row number at or after the
-- section's end + 1 moves up by one block (at least 50), once, in two steps (no number is ever used twice), and the
-- section's range and the piece's total grow by the same block. Labels are never rewritten; the stored pattern starts
-- don't move. Caller holds craft_part_lock. Returns the block moved (0 when there was room).
CREATE OR REPLACE FUNCTION craft_make_room(p_user_id UUID, p_part_id UUID, p_segment_id UUID, p_need INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_seg craft_segments%ROWTYPE;
  v_last INTEGER;
  v_x INTEGER;
  v_d INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id AND part_id = p_part_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_SEGMENT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  SELECT COALESCE(max(craft_row), v_seg.from_row - 1) INTO v_last FROM task_checklist_items
    WHERE craft_part_id = p_part_id AND user_id = p_user_id AND craft_row BETWEEN v_seg.from_row AND v_seg.to_row;
  IF v_last + p_need <= v_seg.to_row THEN
    -- Room inside the range; the piece's total still has to reach it.
    UPDATE craft_parts SET total_rows = GREATEST(total_rows, v_seg.to_row) WHERE id = p_part_id AND user_id = p_user_id AND total_rows < v_seg.to_row;
    RETURN 0;
  END IF;
  v_x := v_seg.to_row + 1;
  v_d := GREATEST(50, ((v_last + p_need - v_seg.to_row + 49) / 50) * 50);
  UPDATE task_checklist_items SET craft_row = craft_row + 1000000 WHERE craft_part_id = p_part_id AND user_id = p_user_id AND craft_row >= v_x;
  UPDATE task_checklist_items SET craft_row = craft_row - 1000000 + v_d WHERE craft_part_id = p_part_id AND user_id = p_user_id AND craft_row >= 1000000 + v_x;
  PERFORM 1 FROM craft_segments WHERE part_id = p_part_id AND user_id = p_user_id ORDER BY id FOR UPDATE;
  UPDATE craft_segments SET from_row = from_row + v_d, to_row = to_row + v_d WHERE part_id = p_part_id AND user_id = p_user_id AND from_row >= v_x;
  UPDATE craft_segments SET to_row = to_row + v_d WHERE part_id = p_part_id AND user_id = p_user_id AND from_row < v_x AND to_row >= v_x - 1
    AND (id = v_seg.id OR to_row >= v_x);
  UPDATE craft_notes SET row = row + v_d WHERE part_id = p_part_id AND user_id = p_user_id AND row >= v_x;
  UPDATE craft_frogs SET from_row = from_row + CASE WHEN from_row >= v_x THEN v_d ELSE 0 END, to_row = to_row + v_d
    WHERE part_id = p_part_id AND user_id = p_user_id AND to_row >= v_x;
  UPDATE craft_instructions SET from_row = from_row + CASE WHEN from_row >= v_x THEN v_d ELSE 0 END, to_row = to_row + v_d
    WHERE part_id = p_part_id AND user_id = p_user_id AND to_row >= v_x;
  UPDATE craft_sitting_details SET from_row = from_row + CASE WHEN from_row >= v_x THEN v_d ELSE 0 END,
    to_row = to_row + CASE WHEN to_row >= v_x THEN v_d ELSE 0 END,
    in_progress_row = in_progress_row + CASE WHEN in_progress_row >= v_x THEN v_d ELSE 0 END
    WHERE part_id = p_part_id AND user_id = p_user_id AND (to_row >= v_x OR in_progress_row >= v_x);
  UPDATE craft_timers SET start_row = start_row + v_d, version = version + 1 WHERE user_id = p_user_id AND part_id = p_part_id AND start_row >= v_x;
  UPDATE craft_parts SET total_rows = total_rows + v_d,
    quarter_row = CASE WHEN quarter_row >= v_x THEN quarter_row + v_d ELSE quarter_row END
    WHERE id = p_part_id AND user_id = p_user_id;
  RETURN v_d;
END;
$$;

-- One change-log row (the 083 table): sets the write flag around its own insert. part_ids empty for taps (they never
-- block an Undo), the piece for changes.
CREATE OR REPLACE FUNCTION craft_log_change(p_user_id UUID, p_project_id UUID, p_kind TEXT, p_part_id UUID, p_is_change BOOLEAN,
  p_segment_id UUID, p_task_id UUID, p_section_name TEXT, p_section_key TEXT, p_details JSONB,
  p_client_key TEXT DEFAULT NULL, p_position JSONB DEFAULT NULL, p_ticked UUID[] DEFAULT NULL, p_fingerprint TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  PERFORM set_config('craft.counter_write', 'on', true);
  INSERT INTO craft_counter_changes (user_id, project_id, kind, part_id, part_ids, segment_id, task_id, section_name, section_key,
    preview_fingerprint, after_fingerprint, details, client_key, screen_position, correction, ticked_ids)
  VALUES (p_user_id, p_project_id, p_kind, p_part_id, CASE WHEN p_is_change THEN ARRAY[p_part_id] ELSE '{}'::uuid[] END,
    p_segment_id, p_task_id, p_section_name, p_section_key,
    COALESCE(p_fingerprint, CASE WHEN p_client_key IS NOT NULL THEN 'key:' || p_client_key ELSE p_kind || ':' || gen_random_uuid()::text END),
    '', COALESCE(p_details, '{}'::jsonb), p_client_key, p_position, p_kind IN ('minus', 'plus', 'fix'),
    CASE WHEN p_ticked IS NULL OR cardinality(p_ticked) = 0 THEN NULL ELSE p_ticked END)
  RETURNING id INTO v_id;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN v_id;
END;
$$;

-- Rule 14: a row whose latest tick (in the log) was a correction (Fix count, − or +) is not knitting; sittings skip it.
CREATE OR REPLACE FUNCTION craft_tick_is_correction(p_user_id UUID, p_item_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE((SELECT c.correction FROM craft_counter_changes c
    WHERE c.user_id = p_user_id AND c.ticked_ids IS NOT NULL AND p_item_id = ANY (c.ticked_ids) AND c.undone_at IS NULL
    ORDER BY c.created_at DESC, c.id DESC LIMIT 1), false);
$$;

-- A label for a new row in its section (follow-up 1): the section's own number from the one numbering source
-- (craft_counter_rows: counted, the stored pattern start, or craft_row on a 'label' piece), with the word and separator
-- of the section's last row (else the section's word and " · ").
CREATE OR REPLACE FUNCTION craft_new_row_text(p_user_id UUID, p_part_id UUID, p_section_key TEXT, p_pos INTEGER, p_craft_row INTEGER,
  p_words TEXT, p_est BOOLEAN DEFAULT false)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_last RECORD;
  v_part craft_parts%ROWTYPE;
  v_seg craft_segments%ROWTYPE;
  v_word TEXT;
  v_sep TEXT;
  v_n INTEGER;
  v_words TEXT := NULLIF(btrim(COALESCE(p_words, '')), '');
BEGIN
  SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
  SELECT r.text, r.numbering, r.start_number, r.n, r.pos INTO v_last FROM craft_counter_rows(p_user_id, p_part_id) r
    WHERE r.section_key = p_section_key ORDER BY r.craft_row DESC LIMIT 1;
  IF p_section_key LIKE 's:%' THEN
    SELECT * INTO v_seg FROM craft_segments WHERE id = substr(p_section_key, 3)::uuid;
  END IF;
  v_word := COALESCE((regexp_match(v_last.text, '^(Row|Rnd|Round)[ \t]+[0-9]', 'i'))[1],
    CASE WHEN COALESCE(v_seg.row_word, v_part.row_word) = 'round' THEN 'Rnd' ELSE 'Row' END);
  v_sep := COALESCE((regexp_match(v_last.text, '^(?:Row|Rnd|Round)[ \t]+[0-9]+(?:[ \t]+\(est\.\))?([ \t]*[·:–-][ \t]*)[^ \t]', 'i'))[1], ' · ');
  v_n := CASE WHEN v_part.row_numbering = 'label' AND p_craft_row IS NOT NULL THEN p_craft_row
    WHEN v_last.numbering = 'pattern' AND v_last.start_number IS NOT NULL THEN v_last.start_number + p_pos - 1
    WHEN v_last.numbering IS NULL AND v_seg.id IS NOT NULL THEN COALESCE((SELECT st.start_number + p_pos - 1 FROM craft_section_starts st
      WHERE st.segment_id = v_seg.id AND st.numbering = 'pattern'), p_pos)
    ELSE p_pos END;
  RETURN v_word || ' ' || v_n || CASE WHEN p_est THEN ' (est.)' ELSE '' END || COALESCE(v_sep || v_words, '');
END;
$$;

-- A new checklist row at a section's end (after the section's last row in its task; the task's later items move down
-- one). Caller holds craft_part_lock and made room.
CREATE OR REPLACE FUNCTION craft_insert_row(p_user_id UUID, p_part_id UUID, p_segment_id UUID, p_craft_row INTEGER, p_text TEXT,
  p_done BOOLEAN, p_units NUMERIC, p_work_type TEXT)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_seg craft_segments%ROWTYPE;
  v_after RECORD;
  v_sort INTEGER;
  v_id UUID;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id AND user_id = p_user_id;
  IF v_seg.task_id IS NULL THEN
    RAISE EXCEPTION 'this section has no task to hold its rows' USING ERRCODE = '22023';
  END IF;
  SELECT i.sort_order, i.id INTO v_after FROM task_checklist_items i
    WHERE i.task_id = v_seg.task_id AND i.user_id = p_user_id AND i.craft_part_id = p_part_id AND i.craft_row < p_craft_row
    ORDER BY i.craft_row DESC LIMIT 1;
  IF v_after.id IS NULL THEN
    -- No earlier row of this piece on the task: before the task's first item that is a later row, else at the start.
    SELECT COALESCE(min(sort_order), 0) - 1 INTO v_sort FROM task_checklist_items
      WHERE task_id = v_seg.task_id AND user_id = p_user_id AND craft_part_id = p_part_id;
    v_sort := GREATEST(v_sort, 0);
  ELSE
    v_sort := v_after.sort_order + 1;
  END IF;
  UPDATE task_checklist_items SET sort_order = sort_order + 1 WHERE task_id = v_seg.task_id AND user_id = p_user_id AND sort_order >= v_sort;
  INSERT INTO task_checklist_items (user_id, task_id, text, is_done, sort_order, unit_count, work_type, craft_part_id, craft_row)
  VALUES (p_user_id, v_seg.task_id, p_text, p_done, v_sort, p_units, p_work_type, p_part_id, p_craft_row)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;


-- ── 6. Break time and soft cuts (rule 6) ────────────────────────────────────
-- The project's break time in minutes: break_minutes, else by craft (knit 45, crochet 60, other 45); never shorter
-- than three times the usual time for one round here (minutes per stitch from this project's timed sittings times the
-- current row's stitches; else minutes per round). 0 = only when paused (never cut).
CREATE OR REPLACE FUNCTION craft_break_minutes(p_user_id UUID, p_project_id UUID, p_part_id UUID, p_row INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_cp RECORD;
  v_base INTEGER;
  v_min NUMERIC;
  v_units NUMERIC;
  v_rows INTEGER;
  v_here NUMERIC;
  v_usual NUMERIC := NULL;
BEGIN
  SELECT craft, break_minutes INTO v_cp FROM craft_projects WHERE project_id = p_project_id AND user_id = p_user_id;
  IF v_cp.break_minutes = 0 THEN RETURN 0; END IF;
  v_base := COALESCE(v_cp.break_minutes, CASE WHEN v_cp.craft = 'crochet' THEN 60 ELSE 45 END);
  SELECT COALESCE(sum(s.minutes), 0) INTO v_min FROM work_sessions s
    WHERE s.user_id = p_user_id AND s.project_id = p_project_id AND NOT COALESCE(s.exclude_from_stats, false)
      AND EXISTS (SELECT 1 FROM work_session_items w JOIN task_checklist_items i ON i.id = w.checklist_item_id
                  WHERE w.session_id = s.id AND NOT w.in_progress AND i.craft_part_id IS NOT NULL);
  SELECT COALESCE(sum(i.unit_count), 0), count(*) INTO v_units, v_rows FROM work_session_items w
    JOIN task_checklist_items i ON i.id = w.checklist_item_id JOIN work_sessions s ON s.id = w.session_id
    WHERE s.user_id = p_user_id AND s.project_id = p_project_id AND NOT w.in_progress AND i.craft_part_id IS NOT NULL
      AND NOT COALESCE(s.exclude_from_stats, false);
  IF v_min > 0 AND v_rows > 0 THEN
    SELECT unit_count INTO v_here FROM task_checklist_items WHERE craft_part_id = p_part_id AND user_id = p_user_id AND craft_row = p_row;
    v_here := COALESCE(v_here, (SELECT stitch_count FROM craft_parts WHERE id = p_part_id),
      (SELECT unit_count FROM task_checklist_items WHERE craft_part_id = p_part_id AND user_id = p_user_id AND craft_row < p_row AND unit_count IS NOT NULL
       ORDER BY craft_row DESC LIMIT 1));
    v_usual := CASE WHEN v_units > 0 AND v_here IS NOT NULL THEN v_min / v_units * v_here ELSE v_min / v_rows END;
  END IF;
  RETURN GREATEST(v_base, COALESCE(ceil(3 * v_usual)::int, 0));
END;
$$;

-- Next past the break time (rule 6, Astra r2): the timer's sitting on this piece is saved as ending at the last tap +
-- the break time (craft_save_sitting's typed path, rows from the timer's start row to the row before the current row),
-- marked ended_by 'break' with the minutes past the break kept as cut_minutes (only for Add back); the timer starts
-- again now on the current row. A tap after the break never extends the old sitting. Returns the cut, else NULL.
CREATE OR REPLACE FUNCTION craft_timer_cut(p_user_id UUID, p_part_id UUID, p_cur INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_t craft_timers%ROWTYPE;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_last TIMESTAMPTZ;
  v_break INTEGER;
  v_end TIMESTAMPTZ;
  v_start TIMESTAMPTZ;
  v_minutes INTEGER;
  v_saved JSONB;
  v_cut INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
  SELECT * INTO v_t FROM craft_timers WHERE user_id = p_user_id AND project_id = v_part.project_id FOR UPDATE;
  IF NOT FOUND OR v_t.running_since IS NULL OR v_t.part_id IS DISTINCT FROM p_part_id THEN RETURN NULL; END IF;
  v_break := craft_break_minutes(p_user_id, v_part.project_id, p_part_id, p_cur);
  IF v_break = 0 THEN RETURN NULL; END IF;
  -- The last tap: the latest row of this piece ticked in this sitting, else the sitting's start (or when it resumed).
  SELECT GREATEST(v_t.sitting_started_at, v_t.running_since, max(i.completed_at)) INTO v_last FROM task_checklist_items i
    WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.is_done AND i.completed_at >= v_t.sitting_started_at;
  v_end := v_last + make_interval(mins => v_break);
  IF v_end >= v_now THEN RETURN NULL; END IF;
  v_start := v_t.sitting_started_at - make_interval(secs => GREATEST(0, v_t.adjust_seconds));
  v_minutes := round(craft_timer_elapsed(v_t.banked_seconds, v_t.adjust_seconds, v_t.running_since, v_end) / 60.0)::int;
  v_minutes := LEAST(GREATEST(v_minutes, 1), 1440, GREATEST(1, floor(extract(epoch FROM v_end - v_start) / 60.0)::int));
  v_cut := floor(extract(epoch FROM v_now - v_end) / 60.0)::int;
  IF p_cur - 1 >= v_t.start_row - 1 AND p_cur - 1 >= 0 THEN
    v_saved := craft_save_sitting(p_user_id, p_part_id, false, NULL, v_minutes, NULL, v_start, v_end,
      GREATEST(0, LEAST(v_t.start_row - 1, p_cur - 1)), p_cur - 1, 0, p_cur, NULL, 'cut:' || p_part_id::text || ':' || v_t.sitting_started_at::text, false);
    IF v_saved->>'status' = 'ok' THEN
      UPDATE craft_sitting_details SET ended_by = 'break', cut_minutes = v_cut WHERE session_id = (v_saved->>'session_id')::uuid AND user_id = p_user_id;
    END IF;
  END IF;
  UPDATE craft_timers SET sitting_started_at = v_now, running_since = v_now, banked_seconds = 0, adjust_seconds = 0, paused_at = NULL,
    start_row = GREATEST(1, p_cur), start_quarter = 0, last_done_seconds = NULL, version = version + 1
    WHERE user_id = p_user_id;
  RETURN jsonb_build_object('session_id', v_saved->>'session_id', 'status', v_saved->>'status', 'ended_at', v_end, 'minutes', v_minutes,
    'cut_minutes', v_cut, 'break_minutes', v_break);
END;
$$;

-- ── 6. Counting: Next, −, + and Fix count (rules 1, 5, 14) ──────────────────
-- p_mode 'next': one round knitted. 'correct': the count in this section only becomes p_target rows (−, + and Fix
-- count; never knitting, time or speed). Both need the tap's one-time p_client_key (1–190 characters) and the screen's
-- p_position { section_key, done } (done = rows done in the section; repeats and the row in the repeat follow from it).
--  * The same key again returns the first reply ('duplicate': true) and counts nothing.
--  * Next from a screen whose position is the last Next's position (within 30 s) is the same screen's second tap:
--    'ignored', quietly. Any other position that isn't the server's is 'stale' (b2: "repeat 38 row 1" vs row 2).
--  * A Next on the same section within 3 s of the last one is 'ignored'.
--  * Next ticks the current row; in a measured section with no row there yet, it saves a new ticked row with the
--    repeat line's words, labelled with the section's own number, and keeps room after it.
--  * correct: down unticks the section's highest done rows; up ticks its lowest open rows (a measured section saves new
--    rows as needed; a fixed one stops at its end). Logged as a correction (kind minus / plus / fix), so no sitting
--    takes those rows.
CREATE OR REPLACE FUNCTION craft_count(p_user_id UUID, p_part_id UUID, p_mode TEXT, p_client_key TEXT, p_position JSONB, p_target INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_prev RECORD;
  v_pos JSONB;
  v_seg craft_segments%ROWTYPE;
  v_cur INTEGER;
  v_last RECORD;
  v_cut JSONB := NULL;
  v_ids UUID[] := '{}';
  v_id UUID;
  v_line RECORD;
  v_text TEXT;
  v_units NUMERIC;
  v_type TEXT;
  v_done INTEGER;
  v_kind TEXT;
  v_moved INTEGER := 0;
  v_reply JSONB;
  v_new JSONB;
  v_unticked UUID[] := '{}';
  v_name TEXT;
  v_task UUID;
  v_k INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_client_key IS NULL OR char_length(btrim(p_client_key)) NOT BETWEEN 1 AND 190 THEN
    RAISE EXCEPTION 'a one-time key (1 to 190 characters) is required' USING ERRCODE = '22023';
  END IF;
  IF p_mode = 'correct' AND (p_target IS NULL OR p_target < 0 OR p_target > 2000) THEN
    RAISE EXCEPTION 'the count must be 0 to 2000' USING ERRCODE = '22023';
  END IF;
  IF p_position IS NOT NULL AND (jsonb_typeof(p_position) <> 'object' OR jsonb_typeof(p_position->'section_key') <> 'string'
     OR jsonb_typeof(p_position->'done') <> 'number') THEN
    RAISE EXCEPTION 'position must be { section_key, done }' USING ERRCODE = '22023';
  END IF;
  IF p_mode = 'correct' AND p_position IS NULL THEN
    RAISE EXCEPTION 'position is required for a correction' USING ERRCODE = '22023';
  END IF;
  v_part := craft_part_lock(p_user_id, p_part_id);
  -- (a) the same tap sent twice.
  SELECT id, part_id, details INTO v_prev FROM craft_counter_changes WHERE user_id = p_user_id AND client_key = btrim(p_client_key);
  IF FOUND THEN
    IF v_prev.part_id <> p_part_id THEN
      RAISE EXCEPTION 'This key was already used for another piece' USING ERRCODE = '23505';
    END IF;
    RETURN (v_prev.details->'reply') || jsonb_build_object('duplicate', true);
  END IF;
  v_pos := craft_position(p_user_id, p_part_id);
  IF (v_pos->>'finished')::boolean THEN
    RETURN jsonb_build_object('status', 'finished', 'part_id', p_part_id, 'current_row', v_pos->'current_row', 'position', v_pos);
  END IF;
  v_cur := (v_pos->>'current_row')::int;
  IF p_position IS NOT NULL AND (p_position->>'section_key' IS DISTINCT FROM v_pos->>'section_key'
     OR (p_position->>'done')::int IS DISTINCT FROM (v_pos->>'done')::int) THEN
    IF p_mode = 'next' AND EXISTS (SELECT 1 FROM craft_counter_changes c WHERE c.user_id = p_user_id AND c.part_id = p_part_id AND c.kind = 'next'
         AND c.undone_at IS NULL AND c.created_at > clock_timestamp() - interval '30 seconds'
         AND c.screen_position->>'section_key' = p_position->>'section_key' AND (c.screen_position->>'done')::int = (p_position->>'done')::int
         AND c.id = (SELECT c2.id FROM craft_counter_changes c2 WHERE c2.user_id = p_user_id AND c2.part_id = p_part_id AND c2.kind = 'next'
                     AND c2.undone_at IS NULL ORDER BY c2.created_at DESC, c2.id DESC LIMIT 1)) THEN
      RETURN jsonb_build_object('status', 'ignored', 'reason', 'same_screen', 'part_id', p_part_id, 'current_row', v_cur, 'position', v_pos);
    END IF;
    RETURN jsonb_build_object('status', 'stale', 'part_id', p_part_id, 'current_row', v_cur, 'position', v_pos);
  END IF;
  -- The 3-second guard: no real round takes 3 seconds. Fix round 1 (Fable P3-1): only while that Next still stands,
  -- every row it ticked still ticked; a correction that took it back (the toast's Undo, Fix count) makes the next tap
  -- a real round again (Next, Undo, Next counts), while a true double tap is still counted once.
  IF p_mode = 'next' AND EXISTS (SELECT 1 FROM craft_counter_changes c WHERE c.user_id = p_user_id AND c.part_id = p_part_id AND c.kind = 'next'
       AND c.undone_at IS NULL AND c.section_key = v_pos->>'section_key' AND c.created_at > clock_timestamp() - interval '3 seconds'
       AND (c.ticked_ids IS NULL OR (SELECT count(*) FROM task_checklist_items i WHERE i.id = ANY (c.ticked_ids) AND i.is_done) = cardinality(c.ticked_ids))) THEN
    RETURN jsonb_build_object('status', 'ignored', 'reason', 'too_soon', 'part_id', p_part_id, 'current_row', v_cur, 'position', v_pos);
  END IF;
  IF v_pos->>'segment_id' IS NOT NULL THEN
    SELECT * INTO v_seg FROM craft_segments WHERE id = (v_pos->>'segment_id')::uuid;
  END IF;
  v_name := COALESCE(v_seg.name, (SELECT title FROM tasks WHERE id = (SELECT task_id FROM task_checklist_items WHERE id = (v_pos->>'item_id')::uuid)));
  v_task := COALESCE(v_seg.task_id, (SELECT task_id FROM task_checklist_items WHERE id = (v_pos->>'item_id')::uuid));

  IF p_mode = 'next' THEN
    v_cut := craft_timer_cut(p_user_id, p_part_id, v_cur);
    IF NOT (v_pos->>'virtual')::boolean THEN
      UPDATE task_checklist_items SET is_done = true WHERE id = (v_pos->>'item_id')::uuid AND user_id = p_user_id AND NOT is_done RETURNING id INTO v_id;
      v_ids := ARRAY[(v_pos->>'item_id')::uuid];
    ELSE
      v_done := (v_pos->>'done')::int;
      SELECT l.words, l.stitch_type INTO v_line FROM craft_repeat_lines l WHERE l.segment_id = v_seg.id AND l.line = v_done % v_seg.repeat_rows + 1;
      SELECT i.unit_count, i.work_type INTO v_last FROM task_checklist_items i
        WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.craft_row < v_cur ORDER BY i.craft_row DESC LIMIT 1;
      v_units := COALESCE((craft_section_facts(p_user_id, v_seg.id, v_done)->>'stitches')::numeric, v_part.stitch_count, v_last.unit_count);
      v_type := COALESCE(v_line.stitch_type, v_last.work_type);
      v_text := craft_new_row_text(p_user_id, p_part_id, v_pos->>'section_key', v_done + 1, v_cur, v_line.words);
      v_id := craft_insert_row(p_user_id, p_part_id, v_seg.id, v_cur, v_text, true, v_units, v_type);
      v_ids := ARRAY[v_id];
      v_moved := craft_make_room(p_user_id, p_part_id, v_seg.id, 1);
    END IF;
    v_kind := 'next';
    UPDATE craft_timers SET last_done_seconds = craft_timer_elapsed(banked_seconds, 0, running_since, clock_timestamp())
      WHERE user_id = p_user_id AND project_id = v_part.project_id;
  ELSE
    v_done := (v_pos->>'done')::int;
    IF p_target = v_done THEN
      RETURN jsonb_build_object('status', 'ok', 'mode', p_mode, 'part_id', p_part_id, 'current_row', v_cur, 'previous_row', v_cur,
        'position', v_pos, 'ticked', '[]'::jsonb, 'unticked', '[]'::jsonb);
    END IF;
    IF p_target < v_done THEN
      WITH r AS (SELECT r.item_id FROM craft_counter_rows(p_user_id, p_part_id) r JOIN task_checklist_items i ON i.id = r.item_id
                 WHERE r.section_key = v_pos->>'section_key' AND r.pos > p_target AND i.is_done),
      u AS (UPDATE task_checklist_items SET is_done = false WHERE id IN (SELECT item_id FROM r) AND user_id = p_user_id RETURNING id)
      SELECT COALESCE(array_agg(id), '{}') INTO v_unticked FROM u;
      UPDATE craft_timers SET last_done_seconds = NULL WHERE user_id = p_user_id AND project_id = v_part.project_id AND last_done_seconds IS NOT NULL;
    ELSE
      IF COALESCE(v_seg.kind, 'fixed') = 'fixed' AND p_target > (SELECT count(*) FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.section_key = v_pos->>'section_key') THEN
        RETURN jsonb_build_object('status', 'refused', 'reason', 'past_end', 'part_id', p_part_id, 'current_row', v_cur, 'position', v_pos,
          'rows', (SELECT count(*) FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.section_key = v_pos->>'section_key'));
      END IF;
      WITH r AS (SELECT r.item_id FROM craft_counter_rows(p_user_id, p_part_id) r JOIN task_checklist_items i ON i.id = r.item_id
                 WHERE r.section_key = v_pos->>'section_key' AND r.pos <= p_target AND NOT i.is_done),
      u AS (UPDATE task_checklist_items SET is_done = true WHERE id IN (SELECT item_id FROM r) AND user_id = p_user_id RETURNING id)
      SELECT COALESCE(array_agg(id), '{}') INTO v_ids FROM u;
      -- A measured section past its saved rows: new ticked rows (corrections), each at the next free number.
      IF v_seg.kind = 'measured' THEN
        v_k := (SELECT count(*) FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.section_key = v_pos->>'section_key');
        WHILE v_k < p_target LOOP
          v_moved := v_moved + craft_make_room(p_user_id, p_part_id, v_seg.id, 1);
          v_cur := COALESCE((SELECT max(craft_row) FROM task_checklist_items WHERE craft_part_id = p_part_id AND user_id = p_user_id
            AND craft_row BETWEEN (SELECT from_row FROM craft_segments WHERE id = v_seg.id) AND (SELECT to_row FROM craft_segments WHERE id = v_seg.id)),
            v_seg.from_row - 1) + 1;
          SELECT l.words, l.stitch_type INTO v_line FROM craft_repeat_lines l WHERE l.segment_id = v_seg.id AND l.line = v_k % v_seg.repeat_rows + 1;
          SELECT i.unit_count, i.work_type INTO v_last FROM task_checklist_items i
            WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.craft_row < v_cur ORDER BY i.craft_row DESC LIMIT 1;
          v_id := craft_insert_row(p_user_id, p_part_id, v_seg.id, v_cur,
            craft_new_row_text(p_user_id, p_part_id, v_pos->>'section_key', v_k + 1, v_cur, v_line.words), true,
            COALESCE((craft_section_facts(p_user_id, v_seg.id, v_k)->>'stitches')::numeric, v_part.stitch_count, v_last.unit_count),
            COALESCE(v_line.stitch_type, v_last.work_type));
          v_ids := v_ids || v_id;
          v_k := v_k + 1;
        END LOOP;
        v_moved := v_moved + craft_make_room(p_user_id, p_part_id, v_seg.id, 1);
      END IF;
    END IF;
    v_kind := CASE WHEN p_target = v_done - 1 THEN 'minus' WHEN p_target = v_done + 1 THEN 'plus' ELSE 'fix' END;
  END IF;

  SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
  v_new := craft_position(p_user_id, p_part_id);
  -- Undo / a lower count below the timer's start row lowers it (074 FR1), so rows knitted again are in the sitting.
  IF cardinality(v_unticked) > 0 THEN
    UPDATE craft_timers SET start_row = (v_new->>'current_row')::int, start_quarter = 0, version = version + 1
      WHERE user_id = p_user_id AND part_id = p_part_id AND start_row > (v_new->>'current_row')::int;
  END IF;
  IF (v_part.quarter <> 0 OR v_part.quarter_row IS NOT NULL) AND v_part.quarter_row IS DISTINCT FROM (v_new->>'current_row')::int THEN
    UPDATE craft_parts SET quarter = 0, quarter_row = NULL WHERE id = p_part_id AND user_id = p_user_id;
  END IF;
  UPDATE craft_projects SET active_part_id = p_part_id
    WHERE project_id = v_part.project_id AND user_id = p_user_id AND active_part_id IS DISTINCT FROM p_part_id;
  v_reply := jsonb_build_object('status', 'ok', 'mode', p_mode, 'kind', v_kind, 'part_id', p_part_id,
    'previous_row', (v_pos->>'current_row')::int, 'current_row', (v_new->>'current_row')::int,
    'previous_position', v_pos, 'position', v_new,
    'ticked', to_jsonb(v_ids), 'unticked', to_jsonb(v_unticked), 'moved', v_moved, 'cut', v_cut);
  PERFORM craft_log_change(p_user_id, v_part.project_id, v_kind, p_part_id, false, v_seg.id, v_task, v_name, v_pos->>'section_key',
    jsonb_build_object('reply', v_reply, 'unticked', to_jsonb(v_unticked), 'target', p_target),
    btrim(p_client_key), COALESCE(p_position, jsonb_build_object('section_key', v_pos->>'section_key', 'done', (v_pos->>'done')::int)),
    v_ids, NULL);
  RETURN v_reply;
END;
$$;

-- 074's craft_rows, kept as it was under the name craft_rows_074 (renamed, never edited; the rollback renames it back).
DO $$
BEGIN
  IF to_regprocedure('public.craft_rows_074(uuid,uuid,integer,integer,text,uuid)') IS NULL THEN
    ALTER FUNCTION craft_rows(UUID, UUID, INTEGER, INTEGER, TEXT, UUID) RENAME TO craft_rows_074;
  ELSE
    DROP FUNCTION IF EXISTS craft_rows(UUID, UUID, INTEGER, INTEGER, TEXT, UUID, TEXT, JSONB);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION craft_rows_074(UUID, UUID, INTEGER, INTEGER, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_rows_074(UUID, UUID, INTEGER, INTEGER, TEXT, UUID) TO authenticated, service_role;

-- craft_rows: 074's six arguments (same names, so every existing caller still resolves) plus the tap's one-time key
-- and screen position. 'next' / 'correct' go to craft_count (p_to_row is the target count for 'correct'). 'done' on a
-- measured section's next free number is a Next without a key guard (the row is saved the same way). 'fix' (part-wide
-- Fix count, 074) still works and its forward ticks are logged as a correction, so a sitting never takes them.
CREATE FUNCTION craft_rows(p_user_id UUID, p_part_id UUID, p_expected_row INTEGER, p_to_row INTEGER, p_mode TEXT, p_segment_id UUID DEFAULT NULL,
  p_client_key TEXT DEFAULT NULL, p_position JSONB DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_pos JSONB;
  v_res JSONB;
  v_ids UUID[];
  v_cur INTEGER;
  v_name TEXT;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_mode IN ('next', 'correct') THEN
    IF p_mode = 'next' AND p_position IS NULL AND p_expected_row IS NOT NULL THEN
      v_part := craft_part_lock(p_user_id, p_part_id);
      IF craft_current_row(p_user_id, p_part_id, v_part.total_rows) <> p_expected_row THEN
        RETURN jsonb_build_object('status', 'stale', 'part_id', p_part_id, 'current_row', craft_current_row(p_user_id, p_part_id, v_part.total_rows));
      END IF;
    END IF;
    RETURN craft_count(p_user_id, p_part_id, p_mode, p_client_key, p_position, p_to_row);
  END IF;
  IF p_mode = 'done' AND p_part_id IS NOT NULL AND p_expected_row IS NOT NULL THEN
    v_part := craft_part_lock(p_user_id, p_part_id);
    v_pos := craft_position(p_user_id, p_part_id);
    IF COALESCE((v_pos->>'virtual')::boolean, false) AND (v_pos->>'current_row')::int = p_expected_row THEN
      RETURN craft_count(p_user_id, p_part_id, 'next', 'done:' || gen_random_uuid()::text, NULL, NULL) || jsonb_build_object('mode', 'done');
    END IF;
  END IF;
  -- Fix round 1 (Fable P2-2): Undo rows…, the toast's Undo and the old part-wide Fix count never untick a round of a
  -- reached measured section (074 would untick every ticked row from p_to_row up to the current row). Refused whole,
  -- under the piece's lock; its Undo Mark reached opens the section again first.
  -- Polish round 2 (Codex P3): the same floor as the sheet's (the view's undo_floor): nothing at or below a reached
  -- section's last number is undone either, whatever that section's count, so a section reached at 0 (no ticked row of
  -- its own) no longer lets a direct request untick an earlier listed section's rounds beneath it.
  IF p_mode IN ('undo', 'undo_one', 'fix') AND p_part_id IS NOT NULL AND p_to_row IS NOT NULL THEN
    v_part := craft_part_lock(p_user_id, p_part_id);
    v_cur := craft_current_row(p_user_id, p_part_id, v_part.total_rows);
    SELECT s.name INTO v_name FROM craft_segments s
      WHERE s.part_id = p_part_id AND s.user_id = p_user_id AND s.kind = 'measured' AND s.reached_at IS NOT NULL
        AND ((s.to_row >= p_to_row AND s.to_row < v_cur)
             OR EXISTS (SELECT 1 FROM task_checklist_items i WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.is_done
                        AND i.craft_row BETWEEN s.from_row AND s.to_row AND i.craft_row >= p_to_row AND i.craft_row < v_cur))
      ORDER BY s.from_row DESC LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'reached', 'part_id', p_part_id, 'current_row', v_cur, 'section_name', v_name,
        'message', 'Not changed: ' || v_name || ' was marked reached. Use Undo Mark reached… in the ⋯ menu first to change its '
          || CASE WHEN v_part.row_word = 'round' THEN 'rounds' ELSE 'rows' END || '. Nothing was changed.');
    END IF;
  END IF;
  v_res := craft_rows_074(p_user_id, p_part_id, p_expected_row, p_to_row, p_mode, p_segment_id);
  IF p_mode = 'fix' AND v_res->>'status' = 'ok' AND jsonb_array_length(COALESCE(v_res->'ticked', '[]'::jsonb)) > 0 THEN
    SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id;
    v_ids := ARRAY(SELECT i.id FROM task_checklist_items i WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id
      AND i.craft_row IN (SELECT x::int FROM jsonb_array_elements_text(v_res->'ticked') x));
    PERFORM craft_log_change(p_user_id, v_part.project_id, 'fix', p_part_id, false, NULL, NULL, NULL, NULL,
      jsonb_build_object('legacy', true, 'to_row', p_to_row), NULL, NULL, v_ids, NULL);
  END IF;
  RETURN v_res;
END;
$$;
REVOKE ALL ON FUNCTION craft_rows(UUID, UUID, INTEGER, INTEGER, TEXT, UUID, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_rows(UUID, UUID, INTEGER, INTEGER, TEXT, UUID, TEXT, JSONB) TO authenticated, service_role;

-- Fix round 1 (Fable P2-2): "Ripped back" never pulls out a round of a reached measured section. 074's craft_frog is
-- kept as it was under the name craft_frog_074 (renamed, never edited; the rollback renames it back); craft_frog (the
-- same eight arguments) takes 074's locks in 074's order (the sittings linking the piece's rows from p_from_row, then
-- every task of the project in id order, the craft project, its pieces in id order), refuses when p_from_row–p_to_row
-- touches a reached measured section (a key already used still answers 'duplicate'), and otherwise hands over to 074.
DO $$
BEGIN
  IF to_regprocedure('public.craft_frog_074(uuid,uuid,integer,integer,integer,text,uuid[],text)') IS NULL THEN
    ALTER FUNCTION craft_frog(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT) RENAME TO craft_frog_074;
  ELSE
    DROP FUNCTION IF EXISTS craft_frog(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION craft_frog_074(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_frog_074(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT) TO authenticated, service_role;

CREATE FUNCTION craft_frog(p_user_id UUID, p_part_id UUID, p_expected_row INTEGER, p_from_row INTEGER, p_to_row INTEGER,
  p_note TEXT, p_exclude_session_ids UUID[], p_idempotency_key TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_sessions UUID[];
  v_tasks UUID[];
  v_name TEXT;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_part_id IS NOT NULL AND p_from_row IS NOT NULL AND p_to_row IS NOT NULL AND p_to_row >= p_from_row THEN
    SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
    IF FOUND THEN
      SELECT COALESCE(array_agg(DISTINCT w.session_id), '{}') INTO v_sessions FROM work_session_items w
        JOIN task_checklist_items i ON i.id = w.checklist_item_id
        WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND w.user_id = p_user_id AND i.craft_row >= p_from_row;
      PERFORM 1 FROM work_sessions WHERE id = ANY (v_sessions) AND user_id = p_user_id ORDER BY id FOR UPDATE;
      SELECT COALESCE(array_agg(id), '{}') INTO v_tasks FROM tasks WHERE project_id = v_part.project_id AND user_id = p_user_id;
      PERFORM work_sessions_lock_tasks(p_user_id, v_tasks);
      PERFORM 1 FROM craft_projects WHERE project_id = v_part.project_id AND user_id = p_user_id FOR NO KEY UPDATE;
      PERFORM 1 FROM craft_parts WHERE project_id = v_part.project_id AND user_id = p_user_id ORDER BY id FOR UPDATE;
      SELECT s.name INTO v_name FROM craft_segments s
        WHERE s.part_id = p_part_id AND s.user_id = p_user_id AND s.kind = 'measured' AND s.reached_at IS NOT NULL
          AND s.from_row <= p_to_row AND s.to_row >= p_from_row
        ORDER BY s.from_row DESC LIMIT 1;
      IF FOUND AND NOT EXISTS (SELECT 1 FROM craft_frogs f WHERE f.user_id = p_user_id AND f.idempotency_key = btrim(p_idempotency_key)) THEN
        RETURN jsonb_build_object('status', 'refused', 'reason', 'reached', 'part_id', p_part_id, 'section_name', v_name,
          'current_row', craft_current_row(p_user_id, p_part_id, v_part.total_rows),
          'message', 'Not saved: ' || v_name || ' was marked reached. Use Undo Mark reached… in the ⋯ menu first to rip back into it. Nothing was changed.');
      END IF;
    END IF;
  END IF;
  RETURN craft_frog_074(p_user_id, p_part_id, p_expected_row, p_from_row, p_to_row, p_note, p_exclude_session_ids, p_idempotency_key);
END;
$$;
REVOKE ALL ON FUNCTION craft_frog(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_frog(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT) TO authenticated, service_role;


-- ── 9. craft_set_total: raise only, section numbers, logged (083's, with follow-ups 1 and 2) ─────
CREATE OR REPLACE FUNCTION craft_set_total(p_user_id UUID, p_part_id UUID, p_total INTEGER, p_expected_total INTEGER,
  p_text TEXT DEFAULT NULL, p_work_type TEXT DEFAULT NULL, p_how TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_last RECORD;
  v_word TEXT;
  v_sep TEXT;
  v_text TEXT := NULLIF(btrim(regexp_replace(COALESCE(p_text, ''), '^[ \t]*(Row|Rnd|Round)[ \t]+[0-9]+[ \t]*([·:–-][ \t]*)?', '')), '');
  v_type TEXT;
  v_sort INTEGER;
  v_added INTEGER := 0;
  v_steps JSONB;
  v_key TEXT;
  v_cnt INTEGER;
  v_seg craft_segments%ROWTYPE;
  v_seg_to INTEGER;
  v_change UUID;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_part_id IS NULL OR p_total IS NULL OR p_expected_total IS NULL THEN
    RAISE EXCEPTION 'part id, total and expected total are required' USING ERRCODE = '22023';
  END IF;
  IF p_total NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'total must be 1 to 2000' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_text) > 200 THEN
    RAISE EXCEPTION 'the text for new rows must be 200 characters or fewer' USING ERRCODE = '22023';
  END IF;
  IF p_how IS NOT NULL AND p_how NOT IN ('after_row', 'after_steps', 'take_back') THEN
    RAISE EXCEPTION 'how must be after_row, after_steps or take_back' USING ERRCODE = '22023';
  END IF;
  v_part := craft_part_lock(p_user_id, p_part_id);
  -- 083 (rule 5): lowering is retired; nothing changes.
  IF p_total < v_part.total_rows THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'lowering_retired', 'part_id', p_part_id, 'total', v_part.total_rows);
  END IF;
  IF v_part.total_rows <> p_expected_total THEN
    RETURN jsonb_build_object('status', 'stale', 'part_id', p_part_id, 'total', v_part.total_rows);
  END IF;
  IF p_total = v_part.total_rows THEN
    RETURN jsonb_build_object('status', 'ok', 'part_id', p_part_id, 'total', p_total, 'added', 0, 'removed', 0, 'renumbered', 0, 'dropped', '[]'::jsonb);
  END IF;

  IF p_how = 'take_back' AND p_total > v_part.total_rows THEN
    RAISE EXCEPTION 'take_back only lowers a total; after_row and after_steps only raise one' USING ERRCODE = '22023';
  END IF;

  IF p_total > v_part.total_rows THEN
    SELECT i.id, i.task_id, i.text, i.work_type, i.unit_count, i.craft_row, i.sort_order INTO v_last FROM task_checklist_items i
      WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id ORDER BY i.craft_row DESC LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'no_rows', 'part_id', p_part_id, 'total', v_part.total_rows);
    END IF;
    -- 084 (follow-up 1): the new rows take the section's own numbers; a measured section grows by Next, not here.
    SELECT r.section_key INTO v_key FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.item_id = v_last.id;
    SELECT count(*) INTO v_cnt FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.section_key = v_key;
    v_seg := craft_segment_at(p_user_id, p_part_id, v_last.craft_row);
    v_seg_to := v_seg.to_row;
    IF v_seg.kind = 'measured' THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'measured', 'part_id', p_part_id, 'total', v_part.total_rows);
    END IF;
    v_word := COALESCE((regexp_match(v_last.text, '^(Row|Rnd|Round)[ \t]+[0-9]'))[1], CASE WHEN v_part.row_word = 'round' THEN 'Round' ELSE 'Row' END);
    v_sep := COALESCE((regexp_match(v_last.text, '^(?:Row|Rnd|Round)[ \t]+[0-9]+(?:[ \t]+\(est\.\))?([ \t]*[·:–-][ \t]*)[^ \t]'))[1], ' · ');
    v_type := COALESCE(NULLIF(btrim(p_work_type), ''), v_last.work_type);
    IF p_how IS NULL THEN
      -- FR5: an unticked step right after the last row (before the task's next row; a band's "Count …" item is the
      -- band close's, not a step): the caller must say before or after it.
      SELECT COALESCE(jsonb_agg(s.text ORDER BY s.sort_order, s.id), '[]'::jsonb) INTO v_steps FROM task_checklist_items s
        WHERE s.task_id = v_last.task_id AND s.user_id = p_user_id AND s.craft_part_id IS NULL AND NOT s.is_done
          AND (s.sort_order, s.id) > (v_last.sort_order, v_last.id)
          AND NOT EXISTS (SELECT 1 FROM task_checklist_items r WHERE r.task_id = v_last.task_id AND r.user_id = p_user_id
                          AND r.craft_part_id IS NOT NULL AND (r.sort_order, r.id) > (v_last.sort_order, v_last.id) AND (r.sort_order, r.id) < (s.sort_order, s.id))
          AND NOT (s.text ~* '^[[:space:]]*count' AND EXISTS (SELECT 1 FROM craft_segments g
                   WHERE g.task_id = s.task_id AND g.user_id = p_user_id AND g.close_check));
      IF jsonb_array_length(v_steps) > 0 THEN
        RETURN jsonb_build_object('status', 'refused', 'reason', 'where', 'steps', v_steps, 'after_row', v_last.craft_row,
          'part_id', p_part_id, 'total', v_part.total_rows);
      END IF;
    END IF;
    IF p_how = 'after_steps' THEN
      SELECT COALESCE(max(sort_order), 0) INTO v_sort FROM task_checklist_items WHERE task_id = v_last.task_id AND user_id = p_user_id;
    ELSE
      -- Right after the last row: the task's items after it move down to make room (their order is kept).
      v_sort := COALESCE(v_last.sort_order, 0);
      UPDATE task_checklist_items SET sort_order = sort_order + (p_total - v_part.total_rows)
        WHERE task_id = v_last.task_id AND user_id = p_user_id AND sort_order > v_sort;
    END IF;
    INSERT INTO task_checklist_items (user_id, task_id, text, is_done, sort_order, unit_count, work_type, craft_part_id, craft_row)
    SELECT p_user_id, v_last.task_id, craft_new_row_text(p_user_id, p_part_id, v_key, v_cnt + (n - v_part.total_rows), n, v_text), false, v_sort + (n - v_part.total_rows),
      COALESCE(v_part.stitch_count, v_last.unit_count), v_type, p_part_id, n
      FROM generate_series(v_part.total_rows + 1, p_total) AS n;
    GET DIAGNOSTICS v_added = ROW_COUNT;
    UPDATE craft_segments SET to_row = p_total
      WHERE id = (SELECT id FROM craft_segments WHERE part_id = p_part_id AND user_id = p_user_id AND to_row >= v_last.craft_row
                  ORDER BY to_row DESC, sort_order DESC, id DESC LIMIT 1);
    UPDATE craft_projects SET active_part_id = p_part_id
      WHERE project_id = v_part.project_id AND user_id = p_user_id AND active_part_id IS DISTINCT FROM p_part_id;
  END IF;
  UPDATE craft_parts SET total_rows = p_total WHERE id = p_part_id AND user_id = p_user_id;
  -- 084 (follow-up 2): the raise is logged with its rows, so its Undo can take back exactly those while untouched.
  v_change := craft_log_change(p_user_id, v_part.project_id, 'raise', p_part_id, true, v_seg.id, v_last.task_id, v_seg.name, v_key,
    jsonb_build_object('previous_total', v_part.total_rows, 'total', p_total, 'segment_id', v_seg.id, 'segment_to_row', v_seg_to,
      'added', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', i.id, 'row', i.craft_row, 'text', i.text) ORDER BY i.craft_row), '[]'::jsonb)
        FROM task_checklist_items i WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.craft_row > v_part.total_rows AND i.craft_row <= p_total)));
  RETURN jsonb_build_object('status', 'ok', 'part_id', p_part_id, 'total', p_total, 'previous_total', v_part.total_rows, 'change_id', v_change,
    'added', v_added, 'removed', 0, 'renumbered', 0, 'dropped', '[]'::jsonb,
    'current_row', craft_current_row(p_user_id, p_part_id, p_total));
END;
$$;

-- ── 8. craft_save_sitting (074's, same 15 arguments): a row whose latest tick was a correction is never linked ──
CREATE OR REPLACE FUNCTION craft_save_sitting(p_user_id UUID, p_part_id UUID, p_use_timer BOOLEAN, p_timer_version INTEGER, p_minutes INTEGER,
  p_date DATE, p_started_at TIMESTAMPTZ, p_ended_at TIMESTAMPTZ, p_from_row INTEGER, p_to_row INTEGER, p_to_quarter INTEGER,
  p_expected_row INTEGER, p_note TEXT, p_idempotency_key TEXT, p_in_progress BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  c_tz CONSTANT TEXT := 'America/New_York';
  v_ref TEXT;
  v_existing RECORD;
  v_part craft_parts%ROWTYPE;
  v_tpart craft_parts%ROWTYPE;
  v_seen_part UUID;
  v_cross BOOLEAN := false;
  v_lock_tasks UUID[];
  v_t craft_timers%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_today DATE;
  v_cur INTEGER;
  v_minutes INTEGER;
  v_raw_minutes INTEGER := NULL;
  v_span NUMERIC;
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ;
  v_date DATE;
  v_from INTEGER;
  v_first_new INTEGER;
  v_from_quarter INTEGER := 0;
  v_quarter INTEGER := COALESCE(p_to_quarter, 0);
  v_partway BOOLEAN;
  v_ip RECORD;
  v_ip_id UUID;
  v_ip_row INTEGER;
  v_other UUID[] := '{}';
  v_other_rows JSONB := '[]'::jsonb;
  v_mine UUID[];
  v_links UUID[];
  v_task UUID;
  v_tasks UUID[];
  v_created JSONB;
  v_session UUID;
  v_ticked INTEGER[];
  v_unticked INTEGER[];
  v_detail_part UUID;
  v_detail_from INTEGER;
  v_detail_to INTEGER;
  v_last_other JSONB;
  v_note TEXT := NULLIF(btrim(p_note), '');
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_part_id IS NULL OR p_use_timer IS NULL OR p_to_row IS NULL OR p_expected_row IS NULL THEN
    RAISE EXCEPTION 'part id, use_timer, to row and expected row are required' USING ERRCODE = '22023';
  END IF;
  IF p_idempotency_key IS NULL OR char_length(btrim(p_idempotency_key)) NOT BETWEEN 1 AND 190 THEN
    RAISE EXCEPTION 'idempotency key must be 1 to 190 characters' USING ERRCODE = '22023';
  END IF;
  IF v_quarter NOT BETWEEN 0 AND 3 THEN
    RAISE EXCEPTION 'quarter must be 0 to 3' USING ERRCODE = '22023';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 2000 THEN
    RAISE EXCEPTION 'note must be 2000 characters or fewer' USING ERRCODE = '22023';
  END IF;
  IF p_minutes IS NOT NULL AND p_minutes NOT BETWEEN 1 AND 1440 THEN
    RAISE EXCEPTION 'A sitting is 1 to 1440 minutes' USING ERRCODE = '22023';
  END IF;
  v_partway := COALESCE(p_in_progress, false) OR v_quarter > 0;
  v_ref := 'client:' || btrim(p_idempotency_key);

  -- Locks. With the timer on another part of this project the sitting reaches that part's rows
  -- too, so every part of the project is locked in the same order as craft_part_lock: all their
  -- tasks in id order (059), the craft project, then the parts in id order.
  SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PART_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF p_use_timer THEN
    SELECT part_id INTO v_seen_part FROM craft_timers WHERE user_id = p_user_id AND project_id = v_part.project_id;
    v_cross := v_seen_part IS NOT NULL AND v_seen_part <> p_part_id;
  END IF;
  IF v_cross THEN
    SELECT COALESCE(array_agg(DISTINCT x), '{}'::uuid[]) INTO v_lock_tasks FROM (
      SELECT i.task_id AS x FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
        WHERE cp.project_id = v_part.project_id AND cp.user_id = p_user_id AND i.user_id = p_user_id
      UNION
      SELECT s.task_id FROM craft_segments s JOIN craft_parts cp ON cp.id = s.part_id
        WHERE cp.project_id = v_part.project_id AND cp.user_id = p_user_id AND s.user_id = p_user_id AND s.task_id IS NOT NULL
    ) s;
    PERFORM work_sessions_lock_tasks(p_user_id, v_lock_tasks);
    PERFORM 1 FROM craft_projects WHERE project_id = v_part.project_id AND user_id = p_user_id FOR NO KEY UPDATE;
    PERFORM 1 FROM craft_parts WHERE project_id = v_part.project_id AND user_id = p_user_id ORDER BY id FOR UPDATE;
    SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CRAFT_PART_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (SELECT 1 FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
               WHERE cp.project_id = v_part.project_id AND cp.user_id = p_user_id AND i.user_id = p_user_id AND NOT (i.task_id = ANY (v_lock_tasks)))
       OR EXISTS (SELECT 1 FROM craft_segments s JOIN craft_parts cp ON cp.id = s.part_id
               WHERE cp.project_id = v_part.project_id AND cp.user_id = p_user_id AND s.user_id = p_user_id AND s.task_id IS NOT NULL
                 AND NOT (s.task_id = ANY (v_lock_tasks))) THEN
      RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
    END IF;
  ELSE
    v_part := craft_part_lock(p_user_id, p_part_id);
  END IF;

  SELECT id, project_id INTO v_existing FROM work_sessions WHERE user_id = p_user_id AND source_ref = v_ref;
  IF FOUND THEN
    IF v_existing.project_id <> v_part.project_id THEN
      RAISE EXCEPTION 'This idempotency key was already used for a sitting in another project' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('status', 'duplicate', 'session_id', v_existing.id, 'part_id', p_part_id,
      'current_row', craft_current_row(p_user_id, p_part_id, v_part.total_rows))
      || craft_sitting_rows(p_user_id, v_existing.id, p_part_id);
  END IF;

  v_cur := craft_current_row(p_user_id, p_part_id, v_part.total_rows);
  IF p_expected_row <> v_cur THEN
    RETURN jsonb_build_object('status', 'stale', 'part_id', p_part_id, 'current_row', v_cur);
  END IF;
  v_now := clock_timestamp();
  v_today := (v_now AT TIME ZONE c_tz)::date;

  IF p_use_timer THEN
    SELECT * INTO v_t FROM craft_timers WHERE user_id = p_user_id FOR UPDATE;
    IF NOT FOUND OR v_t.project_id <> v_part.project_id THEN
      RETURN jsonb_build_object('status', 'no_timer', 'part_id', p_part_id, 'current_row', v_cur);
    END IF;
    -- A changed version, or a timer that moved to another part since the locks were chosen.
    IF p_timer_version IS DISTINCT FROM v_t.version OR v_t.part_id IS DISTINCT FROM v_seen_part THEN
      RETURN jsonb_build_object('status', 'stale_timer', 'part_id', p_part_id, 'current_row', v_cur,
        'timer', craft_timer_state(p_user_id, v_now));
    END IF;
    v_raw_minutes := round(craft_timer_elapsed(v_t.banked_seconds, 0, v_t.running_since, v_now) / 60.0)::int;
    v_minutes := COALESCE(p_minutes, round(craft_timer_elapsed(v_t.banked_seconds, v_t.adjust_seconds, v_t.running_since, v_now) / 60.0)::int);
    v_end := CASE WHEN v_t.running_since IS NOT NULL THEN v_now ELSE COALESCE(v_t.paused_at, v_now) END;
    v_start := v_t.sitting_started_at - make_interval(secs => GREATEST(0, v_t.adjust_seconds));
    IF v_end <= v_start THEN v_end := v_start + interval '1 minute'; END IF;
    IF v_cross THEN
      SELECT * INTO v_tpart FROM craft_parts WHERE id = v_t.part_id AND user_id = p_user_id AND project_id = v_part.project_id;
      v_cross := FOUND;
    END IF;
    IF v_cross THEN
      -- The timer's part: its rows from the start row, ticked, finished in no sitting.
      SELECT COALESCE(array_agg(i.id ORDER BY i.craft_row), '{}') INTO v_other FROM task_checklist_items i
        WHERE i.craft_part_id = v_tpart.id AND i.user_id = p_user_id AND i.is_done AND i.craft_row >= v_t.start_row
          AND NOT EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id AND NOT w.in_progress)
          AND NOT craft_tick_is_correction(p_user_id, i.id);
      -- The parts between it and this one: rows ticked since the sitting started, finished in no sitting.
      v_other := v_other || COALESCE((SELECT array_agg(i.id ORDER BY cp.sort_order, cp.id, i.craft_row)
        FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
        WHERE cp.project_id = v_part.project_id AND cp.user_id = p_user_id AND i.user_id = p_user_id AND i.is_done
          AND (cp.sort_order, cp.id) > (v_tpart.sort_order, v_tpart.id) AND (cp.sort_order, cp.id) < (v_part.sort_order, v_part.id)
          AND i.completed_at >= v_t.sitting_started_at
          AND NOT EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id AND NOT w.in_progress)
          AND NOT craft_tick_is_correction(p_user_id, i.id)), '{}');
      SELECT COALESCE(jsonb_agg(jsonb_build_object('part_id', g.part_id, 'rows', g.rows) ORDER BY g.sort_order, g.part_id), '[]'::jsonb)
        INTO v_other_rows FROM (
          SELECT cp.id AS part_id, cp.sort_order, jsonb_agg(i.craft_row ORDER BY i.craft_row) AS rows
          FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
          WHERE i.id = ANY (v_other) GROUP BY cp.id, cp.sort_order) g;
      -- This part: from the row before its first row ticked since the sitting started.
      SELECT min(i.craft_row) INTO v_first_new FROM task_checklist_items i
        WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.is_done AND i.completed_at >= v_t.sitting_started_at
          AND NOT EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id AND NOT w.in_progress);
      v_from := COALESCE(p_from_row, GREATEST(0, LEAST(p_to_row, v_cur - 1, COALESCE(v_first_new, v_cur) - 1)));
      v_from_quarter := 0;
    ELSE
      v_from := COALESCE(p_from_row, GREATEST(0, LEAST(v_t.start_row - 1, p_to_row)));
      v_from_quarter := CASE WHEN p_from_row IS NULL AND v_t.start_row - 1 <= p_to_row THEN v_t.start_quarter ELSE 0 END;
    END IF;
  ELSE
    IF p_minutes IS NULL THEN
      RAISE EXCEPTION 'minutes are required without the timer' USING ERRCODE = '22023';
    END IF;
    IF p_from_row IS NULL THEN
      RAISE EXCEPTION 'from row is required without the timer' USING ERRCODE = '22023';
    END IF;
    v_minutes := p_minutes;
    v_start := p_started_at;
    v_end := p_ended_at;
    v_from := p_from_row;
    IF v_start IS NOT NULL AND v_end IS NOT NULL AND v_end <= v_start THEN
      RAISE EXCEPTION 'end must be after start' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF v_minutes IS NULL OR v_minutes < 1 THEN
    RAISE EXCEPTION 'A sitting needs at least 1 minute' USING ERRCODE = '22023';
  END IF;
  IF v_minutes > 1440 THEN
    RAISE EXCEPTION 'A sitting is at most 1440 minutes (24 hours); type the minutes you worked' USING ERRCODE = '22023';
  END IF;
  -- Typed minutes vs start–end: the project page's rule (F0). Less is breaks taken off; more
  -- than start–end + 1 can't be right. The start never moves.
  IF p_minutes IS NOT NULL AND v_start IS NOT NULL AND v_end IS NOT NULL THEN
    v_span := extract(epoch FROM v_end - v_start) / 60.0;
    IF p_minutes - v_span > 1 THEN
      RAISE EXCEPTION 'minutes (%) are more than start–end (% min); minutes can be less (breaks taken off) but not more', p_minutes, round(v_span)
        USING ERRCODE = '22023';
    END IF;
  END IF;
  IF v_end IS NOT NULL AND v_end > v_now + interval '5 minutes' THEN
    RAISE EXCEPTION 'A sitting can''t end in the future' USING ERRCODE = '22023';
  END IF;
  v_date := COALESCE(CASE WHEN v_start IS NOT NULL THEN (v_start AT TIME ZONE c_tz)::date END, p_date, v_today);
  IF p_date IS NOT NULL AND v_start IS NOT NULL AND p_date <> v_date THEN
    RAISE EXCEPTION 'the date must be the start''s ET day (%)', v_date USING ERRCODE = '22023';
  END IF;
  IF v_date > v_today THEN
    RAISE EXCEPTION 'A sitting can''t be dated after today (%)', v_today USING ERRCODE = '22023';
  END IF;
  IF v_from < 0 OR p_to_row < v_from OR p_to_row > v_part.total_rows THEN
    RAISE EXCEPTION 'rows must go from % up to at most %', GREATEST(v_from, 0), v_part.total_rows USING ERRCODE = '22023';
  END IF;
  IF v_quarter > 0 AND (NOT v_part.quarters OR p_to_row >= v_part.total_rows) THEN
    RAISE EXCEPTION 'a part of a row needs a part with quarters and a next row' USING ERRCODE = '22023';
  END IF;
  -- The row being worked: the next row of this part after "last full row".
  IF v_partway THEN
    SELECT i.id, i.craft_row, i.is_done INTO v_ip FROM task_checklist_items i
      WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.craft_row > p_to_row AND i.craft_row <= v_part.total_rows
      ORDER BY i.craft_row LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'There is no % after % to be partway through', v_part.row_word, p_to_row USING ERRCODE = '22023';
    END IF;
    -- Rows after "last full row" below the current row are unticked below; one at or past it stays as it is.
    IF v_ip.is_done AND v_ip.craft_row >= v_cur THEN
      RAISE EXCEPTION '% % is already ticked, so the sitting can''t be partway through it', initcap(v_part.row_word), v_ip.craft_row USING ERRCODE = '22023';
    END IF;
    v_ip_id := v_ip.id;
    v_ip_row := v_ip.craft_row;
  END IF;

  -- Rows finished in this sitting; linked unless another sitting already FINISHED them.
  SELECT COALESCE(array_agg(i.id ORDER BY i.craft_row), '{}') INTO v_mine
    FROM task_checklist_items i
   WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND i.craft_row > v_from AND i.craft_row <= p_to_row
     AND NOT EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id AND NOT w.in_progress)
     AND NOT (i.is_done AND craft_tick_is_correction(p_user_id, i.id));
  v_links := v_other || v_mine;
  -- FR1: the row in progress counts too (worked on in this sitting): finish scarf row 100 (task A) and
  -- stop partway into row 101 (task B) = two tasks = no task, 059's multi-task rule; only row 101 = task B.
  SELECT COALESCE(array_agg(DISTINCT i.task_id), '{}') INTO v_tasks FROM task_checklist_items i
    WHERE i.id = ANY (v_links || CASE WHEN v_ip_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[v_ip_id] END);
  IF cardinality(v_tasks) = 1 THEN
    v_task := v_tasks[1];
  ELSIF cardinality(v_tasks) = 0 THEN
    SELECT task_id INTO v_task FROM craft_segments
      WHERE part_id = p_part_id AND user_id = p_user_id AND LEAST(v_cur, v_part.total_rows) BETWEEN from_row AND to_row
      ORDER BY sort_order, from_row, id LIMIT 1;
  END IF;

  -- "Last full row" lower than the taps: those rows are unticked first, so the row in progress is
  -- unticked when it is linked.
  WITH u AS (
    UPDATE task_checklist_items SET is_done = false
    WHERE craft_part_id = p_part_id AND user_id = p_user_id AND craft_row > p_to_row AND craft_row < v_cur AND is_done
    RETURNING craft_row
  ) SELECT COALESCE(array_agg(craft_row ORDER BY craft_row), '{}') INTO v_unticked FROM u;

  v_created := work_session_create(p_user_id, jsonb_build_object(
    'project_id', v_part.project_id, 'task_id', v_task, 'session_date', v_date, 'started_at', v_start, 'ended_at', v_end,
    'minutes', v_minutes, 'note', v_note, 'source', 'manual', 'source_ref', v_ref,
    'in_progress_item_ids', CASE WHEN v_ip_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_ip_id) END), v_links, true);
  v_session := (v_created->>'session_id')::uuid;

  WITH u AS (
    UPDATE task_checklist_items SET is_done = true, completed_at = COALESCE(v_end, v_now)
    WHERE craft_part_id = p_part_id AND user_id = p_user_id AND craft_row > v_from AND craft_row <= p_to_row AND NOT is_done
    RETURNING craft_row
  ) SELECT COALESCE(array_agg(craft_row ORDER BY craft_row), '{}') INTO v_ticked FROM u;

  -- Every linked row: a row of one of this project's parts, the caller's, ticked.
  IF EXISTS (SELECT 1 FROM unnest(v_links) AS x(id)
             WHERE NOT EXISTS (SELECT 1 FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
                               WHERE i.id = x.id AND i.user_id = p_user_id AND i.is_done
                                 AND cp.user_id = p_user_id AND cp.project_id = v_part.project_id)) THEN
    RAISE EXCEPTION 'a linked row is not a ticked row of this project' USING ERRCODE = '23503';
  END IF;

  -- F1: the details name the part the sitting ended on.
  v_detail_part := p_part_id;
  v_detail_from := v_from;
  v_detail_to := p_to_row;
  IF cardinality(v_mine) = 0 AND v_ip_id IS NULL AND jsonb_array_length(v_other_rows) > 0 THEN
    v_last_other := v_other_rows -> (jsonb_array_length(v_other_rows) - 1);
    v_detail_part := (v_last_other->>'part_id')::uuid;
    SELECT min(r::int) - 1, max(r::int) INTO v_detail_from, v_detail_to FROM jsonb_array_elements_text(v_last_other->'rows') AS r;
    v_from_quarter := 0;
  END IF;
  INSERT INTO craft_sitting_details (session_id, user_id, part_id, from_row, from_quarter, to_row, to_quarter, in_progress_row, adjust_minutes)
  VALUES (v_session, p_user_id, v_detail_part, v_detail_from, v_from_quarter, v_detail_to,
    CASE WHEN v_detail_part = p_part_id THEN v_quarter ELSE 0 END,
    CASE WHEN v_detail_part = p_part_id THEN v_ip_row END,
    CASE WHEN v_raw_minutes IS NULL THEN 0 ELSE v_minutes - v_raw_minutes END);

  UPDATE craft_parts SET quarter = v_quarter, quarter_row = CASE WHEN v_quarter > 0 THEN p_to_row + 1 END
    WHERE id = p_part_id AND user_id = p_user_id
      AND (quarter IS DISTINCT FROM v_quarter OR quarter_row IS DISTINCT FROM CASE WHEN v_quarter > 0 THEN p_to_row + 1 END);
  UPDATE craft_projects SET active_part_id = p_part_id
    WHERE project_id = v_part.project_id AND user_id = p_user_id AND active_part_id IS DISTINCT FROM p_part_id;
  IF p_use_timer THEN
    DELETE FROM craft_timers WHERE user_id = p_user_id;
  END IF;

  RETURN jsonb_build_object('status', 'ok', 'session_id', v_session, 'part_id', p_part_id, 'project_id', v_part.project_id,
    'session_date', v_date, 'minutes', v_minutes, 'started_at', v_start, 'ended_at', v_end, 'task_id', v_task,
    'rows_linked', cardinality(v_links), 'from_row', v_from,
    'ticked', to_jsonb(v_ticked), 'unticked', to_jsonb(v_unticked),
    'previous_row', v_cur, 'current_row', craft_current_row(p_user_id, p_part_id, v_part.total_rows))
    || craft_sitting_rows(p_user_id, v_session, p_part_id);
END;
$$;

-- ── 11. The setup / Reset planner (075's): one piece per section group, the word per section ──
CREATE OR REPLACE FUNCTION craft_plan_core(p_user_id UUID, p_project_id UUID, p_reset BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  c_ws CONSTANT TEXT := '[\t\n\v\f\r    -     　﻿]';
  c_label CONSTANT TEXT := '^((Row|Rnd|Round)[ \t]+([0-9]+))(?![0-9A-Za-z_])';
  v_range TEXT;
  v_stops TEXT[] := '{}';
  v_parts JSONB;
  v_undone BOOLEAN[];
BEGIN
  v_range := '^(?:' || c_ws || '*(?:[-‐‑‒–—―−~/&,+]|(?:to|through|thru|and)(?![0-9A-Za-z_]))' || c_ws || '*[0-9]|\.[0-9])';
  IF NOT p_reset AND EXISTS (SELECT 1 FROM craft_projects WHERE project_id = p_project_id) THEN v_stops := v_stops || 'on_craft_screen'::text; END IF;
  IF NOT p_reset AND EXISTS (SELECT 1 FROM task_checklist_items i JOIN tasks k ON k.id = i.task_id
             WHERE k.project_id = p_project_id AND k.user_id = p_user_id AND i.user_id = p_user_id AND i.craft_part_id IS NOT NULL) THEN
    v_stops := v_stops || 'linked'::text;
  END IF;
  IF EXISTS (SELECT 1 FROM task_checklist_items i JOIN tasks k ON k.id = i.task_id
               CROSS JOIN LATERAL regexp_match(i.text, c_label) AS r(m)
             WHERE k.project_id = p_project_id AND k.user_id = p_user_id AND i.user_id = p_user_id AND NOT k.is_sample AND r.m IS NOT NULL
               AND ((r.m)[3]::numeric = 0 OR (r.m)[3]::numeric > 1000000 OR substr(i.text, char_length((r.m)[1]) + 1) ~* v_range)) THEN
    v_stops := v_stops || 'bad_number'::text;
  END IF;

  WITH sec AS (
    SELECT id, row_number() OVER (ORDER BY sort_order, floor(extract(epoch FROM created_at) * 1000) NULLS FIRST, id) AS rank
    FROM project_sections WHERE project_id = p_project_id AND user_id = p_user_id
  ), tk AS (
    SELECT k.id, s.id AS grp, s.rank, floor(extract(epoch FROM k.created_at) * 1000) AS ms
    FROM tasks k LEFT JOIN sec s ON s.id = k.section_id
    WHERE k.project_id = p_project_id AND k.user_id = p_user_id AND NOT k.is_sample
  ), it AS (
    SELECT i.task_id, i.id, i.is_done, i.unit_count, i.sort_order, (r.m)[2] AS word, (r.m)[3]::numeric AS num
    FROM task_checklist_items i CROSS JOIN LATERAL regexp_match(i.text, c_label) AS r(m)
    WHERE i.user_id = p_user_id AND i.task_id IN (SELECT id FROM tk) AND r.m IS NOT NULL
      AND (r.m)[3]::numeric BETWEEN 1 AND 1000000 AND substr(i.text, char_length((r.m)[1]) + 1) !~* v_range
  ), tw AS (
    SELECT task_id, count(DISTINCT (word = 'Row')) AS words, bool_and(word = 'Row') AS is_row,
      min(num) AS lo, max(num) AS hi, count(*) AS n, count(DISTINCT num) AS nd
    FROM it GROUP BY task_id
  ), te AS (
    SELECT tk.id, tk.grp, tk.rank, tk.ms, tw.is_row, tw.lo, tw.hi, tw.n, tw.nd,
      lag(tw.hi) OVER (PARTITION BY tk.grp ORDER BY tw.lo, tk.ms, tk.id) AS prev_hi_by_label
    FROM tk JOIN tw ON tw.task_id = tk.id WHERE tw.words = 1
  ), te2 AS (
    SELECT te.*, bool_and(te.n = te.nd AND (te.prev_hi_by_label IS NULL OR te.lo > te.prev_hi_by_label)) OVER (PARTITION BY te.grp) AS run_on
    FROM te
  ), te3 AS (
    SELECT te2.*, row_number() OVER (PARTITION BY te2.grp ORDER BY CASE WHEN te2.run_on THEN te2.lo ELSE 0 END, te2.ms, te2.id) AS ord
    FROM te2
  ), te4 AS (
    SELECT te3.*, CASE WHEN lag(te3.ord) OVER (PARTITION BY te3.grp ORDER BY te3.ord) IS NULL THEN 1 ELSE 0 END AS brk
    FROM te3
  ), te5 AS (
    SELECT te4.*, sum(te4.brk) OVER (PARTITION BY te4.grp ORDER BY te4.ord) AS run_no FROM te4
  ), te6 AS (
    SELECT te5.*, lag(te5.hi) OVER (PARTITION BY te5.grp, te5.run_no ORDER BY te5.ord) AS prev_hi FROM te5
  ), prow AS (
    SELECT te6.grp, te6.rank, te6.run_no, te6.ord, te6.id AS task_id, te6.is_row, te6.lo, te6.prev_hi,
      it.id AS item_id, it.num, it.sort_order, it.is_done, it.unit_count
    FROM te6 JOIN it ON it.task_id = te6.id
  ), modes AS (
    SELECT grp, run_no, bool_and(prev_hi IS NULL OR lo > prev_hi) AND count(*) = count(DISTINCT num) AS labels
    FROM prow GROUP BY grp, run_no
  ), numbered AS (
    SELECT p.*, CASE WHEN m.labels THEN p.num::int
      ELSE (row_number() OVER (PARTITION BY p.grp, p.run_no ORDER BY p.ord, p.sort_order, p.item_id))::int END AS row
    FROM prow p JOIN modes m ON m.grp IS NOT DISTINCT FROM p.grp AND m.run_no = p.run_no
  ), seg AS (
    SELECT grp, run_no, ord, task_id, min(row) AS fr, max(row) AS tr, bool_and(is_row) AS is_row FROM numbered GROUP BY grp, run_no, ord, task_id
  ), parts AS (
    SELECT x.grp, x.rank, x.run_no, bool_or(NOT x.is_done) AS undone,
      jsonb_build_object(
        'row_word', (SELECT CASE WHEN s.is_row THEN 'row' ELSE 'round' END FROM seg s WHERE s.grp IS NOT DISTINCT FROM x.grp AND s.run_no = x.run_no ORDER BY s.ord LIMIT 1),
        'total_rows', max(x.row),
        'stitch_count', CASE WHEN count(x.unit_count) = count(*) AND count(DISTINCT x.unit_count) = 1 AND min(x.unit_count) > 0
            AND min(x.unit_count) <= 2147483647 AND min(x.unit_count) = trunc(min(x.unit_count)) THEN to_jsonb(min(x.unit_count)::int) ELSE 'null'::jsonb END,
        'segments', (SELECT jsonb_agg(jsonb_build_object('task_id', s.task_id, 'from_row', s.fr, 'to_row', s.tr, 'row_word', CASE WHEN s.is_row THEN 'row' ELSE 'round' END) ORDER BY s.ord)
                     FROM seg s WHERE s.grp IS NOT DISTINCT FROM x.grp AND s.run_no = x.run_no),
        'rows', jsonb_agg(jsonb_build_object('item_id', x.item_id, 'row', x.row) ORDER BY x.row)) AS part
    FROM numbered x GROUP BY x.grp, x.rank, x.run_no
  )
  SELECT COALESCE(jsonb_agg(part ORDER BY rank NULLS LAST, run_no), '[]'::jsonb), array_agg(undone ORDER BY rank NULLS LAST, run_no)
  INTO v_parts, v_undone FROM parts;

  IF EXISTS (SELECT 1 FROM task_checklist_items i JOIN tasks k ON k.id = i.task_id
             WHERE k.project_id = p_project_id AND k.user_id = p_user_id AND i.user_id = p_user_id AND NOT k.is_sample
               AND i.text ~ c_label GROUP BY k.id HAVING count(DISTINCT (substring(i.text FROM '^(Row|Rnd|Round)') = 'Row')) > 1) THEN
    v_stops := v_stops || 'mixed_words'::text;
  END IF;
  IF jsonb_array_length(v_parts) = 0 THEN v_stops := v_stops || 'no_rows'::text; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_parts) p WHERE (p->>'total_rows')::numeric > 2000) THEN v_stops := v_stops || 'too_many_rows'::text; END IF;
  RETURN jsonb_build_object('stops', to_jsonb(v_stops),
    'active_part_index', to_jsonb(array_position(v_undone, true) - 1), 'parts', v_parts);
END;
$$;

CREATE OR REPLACE FUNCTION craft_setup_write(p_user_id UUID, p_project_id UUID, p_plan JSONB, v_plan JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_trim CONSTANT TEXT := E'\t\n\x0b\f\r                  　﻿';
  c_label CONSTANT TEXT := '^(Row|Rnd|Round)[ \t]+[0-9]+(?![0-9A-Za-z_])';
  v_part JSONB;
  v_names TEXT[] := '{}';
  v_given JSONB;
  v_tasks UUID[];
  v_part_id UUID;
  v_part_ids UUID[] := '{}';
  v_index INTEGER := 0;
  v_count INTEGER;
  v_rows INTEGER := 0;
  v_segments INTEGER := 0;
  v_active INTEGER;
  v_numbering TEXT;
BEGIN
  IF jsonb_array_length(v_plan->'stops') > 0 THEN
    RAISE EXCEPTION 'CRAFT_SETUP_STOP: %', v_plan->>'stops' USING ERRCODE = '22023';
  END IF;
  FOR v_part IN SELECT value FROM jsonb_array_elements(p_plan->'parts') LOOP
    v_names := v_names || btrim(v_part->>'name', c_trim);
  END LOOP;
  v_given := jsonb_build_object(
    'active_part_index', COALESCE(p_plan->'active_part_index', 'null'::jsonb),
    'parts', (SELECT jsonb_agg(jsonb_build_object(
        'row_word', COALESCE(p.value->'row_word', 'null'::jsonb), 'total_rows', COALESCE(p.value->'total_rows', 'null'::jsonb),
        'stitch_count', COALESCE(p.value->'stitch_count', 'null'::jsonb),
        'segments', COALESCE((SELECT jsonb_agg(jsonb_build_object('task_id', COALESCE(s.value->'task_id', 'null'::jsonb), 'from_row', COALESCE(s.value->'from_row', 'null'::jsonb),
            'to_row', COALESCE(s.value->'to_row', 'null'::jsonb), 'row_word', COALESCE(s.value->'row_word', p.value->'row_word', 'null'::jsonb)) ORDER BY s.ordinality) FROM jsonb_array_elements(p.value->'segments') WITH ORDINALITY s), '[]'::jsonb),
        'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object('item_id', COALESCE(r.value->'item_id', 'null'::jsonb), 'row', COALESCE(r.value->'row', 'null'::jsonb))
            ORDER BY r.ordinality) FROM jsonb_array_elements(p.value->'rows') WITH ORDINALITY r), '[]'::jsonb)
      ) ORDER BY p.ordinality) FROM jsonb_array_elements(p_plan->'parts') WITH ORDINALITY p));
  IF v_given IS DISTINCT FROM jsonb_build_object('active_part_index', v_plan->'active_part_index', 'parts', v_plan->'parts') THEN
    RAISE EXCEPTION 'CRAFT_SETUP_PLAN: the plan does not match the project' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(id ORDER BY id) INTO v_tasks FROM tasks WHERE project_id = p_project_id AND user_id = p_user_id;

  FOR v_part IN SELECT value FROM jsonb_array_elements(v_plan->'parts') LOOP
    v_index := v_index + 1;
    -- FR2: 'label' when every planned row's label is its row number (= planCraftSetup's numbering "labels").
    SELECT CASE WHEN bool_and(substring(i.text FROM '^(?:Row|Rnd|Round)[ \t]+([0-9]+)(?![0-9A-Za-z_])')::numeric = (r.value->>'row')::numeric)
      THEN 'label' ELSE 'straight' END INTO v_numbering
    FROM jsonb_array_elements(v_part->'rows') r JOIN task_checklist_items i ON i.id = (r.value->>'item_id')::uuid AND i.user_id = p_user_id;
    INSERT INTO craft_parts (user_id, project_id, name, sort_order, total_rows, row_word, stitch_count, row_numbering)
    VALUES (p_user_id, p_project_id, v_names[v_index], v_index - 1, (v_part->>'total_rows')::int, v_part->>'row_word', (v_part->>'stitch_count')::int, v_numbering)
    RETURNING id INTO v_part_id;
    v_part_ids := v_part_ids || v_part_id;
    INSERT INTO craft_segments (user_id, part_id, task_id, name, from_row, to_row, sort_order, row_word, flat)
    SELECT p_user_id, v_part_id, k.id, rtrim(left(btrim(k.title, c_trim), 80), c_trim), (s.value->>'from_row')::int, (s.value->>'to_row')::int, s.ordinality - 1,
      s.value->>'row_word', s.value->>'row_word' = 'row'
    FROM jsonb_array_elements(v_part->'segments') WITH ORDINALITY s JOIN tasks k ON k.id = (s.value->>'task_id')::uuid;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_segments := v_segments + v_count;
    UPDATE task_checklist_items i SET craft_part_id = v_part_id, craft_row = (r.value->>'row')::int
    FROM jsonb_array_elements(v_part->'rows') r
    WHERE i.id = (r.value->>'item_id')::uuid AND i.user_id = p_user_id AND i.craft_part_id IS NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> jsonb_array_length(v_part->'rows') THEN
      RAISE EXCEPTION 'craft setup rows are not valid' USING ERRCODE = '22023';
    END IF;
    v_rows := v_rows + v_count;
  END LOOP;
  IF jsonb_typeof(v_plan->'active_part_index') = 'number' THEN
    v_active := (v_plan->>'active_part_index')::int;
    UPDATE craft_projects SET active_part_id = v_part_ids[v_active + 1] WHERE project_id = p_project_id AND user_id = p_user_id;
  ELSE
    UPDATE craft_projects SET active_part_id = NULL WHERE project_id = p_project_id AND user_id = p_user_id AND active_part_id IS NOT NULL;
  END IF;

  -- Belt and braces after the writes: the same tasks, and no numbered item of a non-swatch task left unlinked.
  IF (SELECT array_agg(id ORDER BY id) FROM tasks WHERE project_id = p_project_id AND user_id = p_user_id) IS DISTINCT FROM v_tasks
     OR EXISTS (SELECT 1 FROM task_checklist_items i JOIN tasks k ON k.id = i.task_id
                WHERE k.project_id = p_project_id AND k.user_id = p_user_id AND NOT k.is_sample AND i.craft_part_id IS NULL AND i.text ~ c_label) THEN
    RAISE EXCEPTION 'CRAFT_SETUP_CHANGED: something changed while setting up' USING ERRCODE = 'MC072';
  END IF;

  RETURN jsonb_build_object('project_id', p_project_id, 'parts', cardinality(v_part_ids), 'segments', v_segments,
    'rows_linked', v_rows, 'active_part_id', CASE WHEN v_active IS NULL THEN NULL ELSE v_part_ids[v_active + 1] END,
    'part_ids', to_jsonb(v_part_ids));
END;
$$;

-- ── 7. Mark reached on a measured section (rule 3) ──────────────────────────
-- A row's words without its label, "(est.)" and separator, as written (the repeat line's words).
CREATE OR REPLACE FUNCTION craft_row_words(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  WITH c AS (
    SELECT '[\t\n\v\f\r    -‍    ⁠　﻿]'::text AS ws
  ), l AS (
    SELECT c.ws, lb.num, lb.rest FROM c CROSS JOIN LATERAL craft_counter_label(COALESCE(p_text, '')) lb
  )
  SELECT btrim(regexp_replace(CASE WHEN l.num IS NULL THEN COALESCE(p_text, '')
      ELSE regexp_replace(l.rest, '^(?:' || l.ws || '+\(est\.\))?' || l.ws || '*(?:[·:‐‑‒–—―⁓−〜﹘﹣－-]' || l.ws || '*)?', '', 'i') END,
    l.ws || '*\(est\.\)', '', 'gi'))
  FROM l;
$$;

-- The measuring step of a section: the one its conversion recorded, else the first plain item after the section's
-- last row on its task that is a measuring step (craft_reach_measure).
CREATE OR REPLACE FUNCTION craft_measure_step(p_user_id UUID, p_segment_id UUID)
RETURNS UUID
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_seg craft_segments%ROWTYPE;
  v_id UUID;
  v_last RECORD;
BEGIN
  SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id AND user_id = p_user_id;
  SELECT (c.check_item->>'id')::uuid INTO v_id FROM craft_conversions c
    WHERE c.segment_id = p_segment_id AND c.user_id = p_user_id AND c.check_item IS NOT NULL ORDER BY c.created_at DESC LIMIT 1;
  IF v_id IS NOT NULL AND EXISTS (SELECT 1 FROM task_checklist_items WHERE id = v_id AND user_id = p_user_id) THEN RETURN v_id; END IF;
  SELECT i.sort_order, i.id INTO v_last FROM task_checklist_items i
    WHERE i.task_id = v_seg.task_id AND i.user_id = p_user_id AND i.craft_part_id = v_seg.part_id AND i.craft_row BETWEEN v_seg.from_row AND v_seg.to_row
    ORDER BY i.craft_row DESC LIMIT 1;
  SELECT i.id INTO v_id FROM task_checklist_items i
    WHERE i.task_id = v_seg.task_id AND i.user_id = p_user_id AND i.craft_part_id IS NULL
      AND (v_last.id IS NULL OR (i.sort_order, i.id) > (v_last.sort_order, v_last.id)) AND craft_reach_measure(i.text)
    ORDER BY i.sort_order, i.id LIMIT 1;
  RETURN v_id;
END;
$$;

-- Mark reached (rule 3): the section is finished at the count knitted (rows ticked in it), with the time; its measuring
-- step is ticked; nothing is counted, credited, renumbered or relabelled. Fix round 1: its unticked rows (none still to
-- knit once it is reached) are taken out and kept whole in the change for its Undo; one in a sitting refuses it. With shaping left and no p_confirm it
-- changes nothing and answers needs_confirm ("One decrease remaining. Your sleeve has 42 stitches. The pattern
-- finishes with 40."; Continue knitting = don't call again, Finish anyway = p_confirm true).
CREATE OR REPLACE FUNCTION craft_mark_reached(p_user_id UUID, p_part_id UUID, p_segment_id UUID, p_confirm BOOLEAN DEFAULT false)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_seg craft_segments%ROWTYPE;
  v_facts JSONB;
  v_done INTEGER;
  v_check RECORD;
  v_left INTEGER;
  v_change UUID;
  v_word TEXT;
  v_msg TEXT;
  v_in_sitting INTEGER;
  v_removed JSONB;
  v_removed_ids UUID[];
  v_count INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_part_id IS NULL OR p_segment_id IS NULL THEN
    RAISE EXCEPTION 'part id and section id are required' USING ERRCODE = '22023';
  END IF;
  v_part := craft_part_lock(p_user_id, p_part_id);
  SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id AND part_id = p_part_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_SEGMENT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF v_seg.kind <> 'measured' THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'not_measured', 'part_id', p_part_id, 'segment_id', p_segment_id);
  END IF;
  IF v_seg.reached_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_reached', 'part_id', p_part_id, 'segment_id', p_segment_id,
      'reached_count', v_seg.reached_count);
  END IF;
  -- Fix round 1 (Fable P2-1): the section's rows, by id (a held checklist edit is waited for and read again), so the
  -- count and the rounds still to knit are read under lock.
  PERFORM 1 FROM task_checklist_items i WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id
    AND i.craft_row BETWEEN v_seg.from_row AND v_seg.to_row ORDER BY i.id FOR NO KEY UPDATE;
  v_facts := craft_section_facts(p_user_id, p_segment_id);
  v_done := (v_facts->>'done')::int;
  v_left := COALESCE((v_facts->'shaping'->>'remaining')::int, 0);
  IF v_left > 0 AND NOT COALESCE(p_confirm, false) THEN
    v_word := CASE WHEN (v_facts->'shaping'->>'next_change')::int > 0 THEN 'increase' ELSE 'decrease' END;
    v_msg := CASE v_left WHEN 1 THEN 'One' WHEN 2 THEN 'Two' WHEN 3 THEN 'Three' WHEN 4 THEN 'Four' WHEN 5 THEN 'Five' WHEN 6 THEN 'Six'
        WHEN 7 THEN 'Seven' WHEN 8 THEN 'Eight' WHEN 9 THEN 'Nine' ELSE v_left::text END
      || ' ' || v_word || CASE WHEN v_left = 1 THEN '' ELSE 's' END || ' remaining.'
      || CASE WHEN v_facts->>'stitches' IS NOT NULL THEN ' Your ' || lower(v_seg.name) || ' has ' || (v_facts->>'stitches') || ' stitches.' ELSE '' END
      || CASE WHEN v_facts->'shaping'->>'final_stitches' IS NOT NULL THEN ' The pattern finishes with ' || (v_facts->'shaping'->>'final_stitches') || '.' ELSE '' END;
    RETURN jsonb_build_object('status', 'needs_confirm', 'part_id', p_part_id, 'segment_id', p_segment_id, 'remaining', v_left,
      'stitches', v_facts->'stitches', 'final_stitches', v_facts->'shaping'->'final_stitches', 'message', v_msg,
      'choices', jsonb_build_array('Continue knitting', 'Finish anyway'), 'facts', v_facts);
  END IF;
  SELECT i.id, i.text, i.is_done, i.completed_at INTO v_check FROM task_checklist_items i
    WHERE i.id = craft_measure_step(p_user_id, p_segment_id) AND i.user_id = p_user_id FOR UPDATE;
  -- Fix round 1 (Fable P2-1): a reached section holds no round still to knit. Its unticked rows (a Next taken back by
  -- the toast's Undo, Fix count down) go, kept whole in the change (as 083's "Reached it here" keeps its rows) so Undo
  -- Mark reached puts them back exactly. One in a sitting (finished or partway) is never removed: refused whole.
  SELECT i.craft_row INTO v_in_sitting FROM task_checklist_items i
    WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND NOT i.is_done AND i.craft_row BETWEEN v_seg.from_row AND v_seg.to_row
      AND (EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id)
           OR EXISTS (SELECT 1 FROM craft_sitting_details d WHERE d.part_id = p_part_id AND d.user_id = p_user_id AND d.in_progress_row = i.craft_row))
    ORDER BY i.craft_row LIMIT 1;
  IF v_in_sitting IS NOT NULL THEN
    SELECT r.n INTO v_in_sitting FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.craft_row = v_in_sitting;
    v_word := CASE WHEN COALESCE(v_seg.row_word, v_part.row_word) = 'round' THEN 'Round' ELSE 'Row' END;
    RETURN jsonb_build_object('status', 'refused', 'reason', 'in_sitting', 'part_id', p_part_id, 'segment_id', p_segment_id,
      'message', 'Not marked: ' || v_seg.name || ' ' || v_word || ' ' || v_in_sitting || ' isn''t ticked but is in a saved sitting. '
        || 'Use Fix count to tick it again, or Ripped back to take it out of that sitting, then Mark reached. Nothing was changed.');
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.craft_row), '[]'::jsonb), COALESCE(array_agg(i.id), '{}') INTO v_removed, v_removed_ids
    FROM task_checklist_items i
    WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id AND NOT i.is_done AND i.craft_row BETWEEN v_seg.from_row AND v_seg.to_row;
  IF cardinality(v_removed_ids) > 0 THEN
    DELETE FROM task_checklist_items WHERE id = ANY (v_removed_ids) AND user_id = p_user_id AND NOT is_done;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> cardinality(v_removed_ids) THEN
      RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
    END IF;
  END IF;
  UPDATE craft_segments SET reached_at = clock_timestamp(), reached_count = v_done WHERE id = p_segment_id AND user_id = p_user_id;
  IF v_check.id IS NOT NULL AND NOT v_check.is_done THEN
    UPDATE task_checklist_items SET is_done = true WHERE id = v_check.id AND user_id = p_user_id;
  END IF;
  v_change := craft_log_change(p_user_id, v_part.project_id, 'mark_reached', p_part_id, true, p_segment_id, v_seg.task_id, v_seg.name,
    's:' || p_segment_id::text,
    jsonb_build_object('count', v_done, 'repeats', v_done / v_seg.repeat_rows, 'row_in_repeat', v_done % v_seg.repeat_rows,
      'check', CASE WHEN v_check.id IS NULL THEN NULL ELSE jsonb_build_object('id', v_check.id, 'text', v_check.text, 'was_done', v_check.is_done) END,
      'shaping_left', v_left, 'confirmed', COALESCE(p_confirm, false),
      'removed_rows', v_removed, 'from_row', v_seg.from_row, 'to_row', v_seg.to_row));
  RETURN jsonb_build_object('status', 'ok', 'part_id', p_part_id, 'segment_id', p_segment_id, 'change_id', v_change,
    'reached_count', v_done, 'repeats', v_done / v_seg.repeat_rows, 'rows', v_done % v_seg.repeat_rows,
    'message', v_seg.name || ' reached at ' || (v_done / v_seg.repeat_rows) || CASE WHEN v_done / v_seg.repeat_rows = 1 THEN ' repeat' ELSE ' repeats' END
      || CASE WHEN v_done % v_seg.repeat_rows > 0 THEN ' and ' || (v_done % v_seg.repeat_rows) || CASE WHEN v_done % v_seg.repeat_rows = 1 THEN ' row' ELSE ' rows' END ELSE '' END,
    'check_id', v_check.id, 'current_row', craft_current_row(p_user_id, p_part_id, v_part.total_rows), 'position', craft_position(p_user_id, p_part_id));
END;
$$;

-- Undo of Mark reached: refused when it was undone, a later change on the piece is in effect, rounds were knitted
-- outside the section since ("You've knitted 2 rounds of Top decreases since."), or its measuring step was edited or
-- unticked. Else the section is open again at its count, the rounds Mark reached took out are back exactly, and the
-- step is unticked (when Mark reached ticked it).
CREATE OR REPLACE FUNCTION craft_unreach(p_user_id UUID, p_change_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_ch craft_counter_changes%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_knit INTEGER;
  v_where TEXT;
  v_check RECORD;
  v_rows JSONB;
  v_seg craft_segments%ROWTYPE;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id AND kind = 'mark_reached';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_CHANGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM craft_parts WHERE id = v_ch.part_id AND user_id = p_user_id) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'piece_gone', 'change_id', p_change_id);
  END IF;
  v_part := craft_part_lock(p_user_id, v_ch.part_id);
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id FOR UPDATE;
  IF v_ch.undone_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_undone', 'change_id', p_change_id);
  END IF;
  IF EXISTS (SELECT 1 FROM craft_counter_changes c WHERE c.user_id = p_user_id AND c.id <> v_ch.id AND c.undone_at IS NULL
             AND v_ch.part_id = ANY (c.part_ids) AND (c.created_at, c.id) > (v_ch.created_at, v_ch.id)) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'later_change', 'change_id', p_change_id, 'part_id', v_ch.part_id);
  END IF;
  SELECT count(*), (array_agg(r.section_name ORDER BY r.craft_row))[1] INTO v_knit, v_where
    FROM craft_counter_rows(p_user_id, v_ch.part_id) r JOIN task_checklist_items i ON i.id = r.item_id
    WHERE i.is_done AND i.completed_at > v_ch.created_at AND r.section_key IS DISTINCT FROM v_ch.section_key;
  IF v_knit > 0 THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'knitted_since', 'change_id', p_change_id, 'part_id', v_ch.part_id,
      'count', v_knit, 'section_name', v_where,
      'message', 'You''ve knitted ' || v_knit || ' ' || CASE WHEN v_part.row_word = 'round' THEN 'round' ELSE 'row' END || CASE WHEN v_knit = 1 THEN '' ELSE 's' END
        || ' of ' || v_where || ' since. Undo those first.');
  END IF;
  -- Fix round 1 (Fable P2-1): the rounds Mark reached took away come back exactly (same ids, words, numbers, order),
  -- or nothing changes: refused when the section moved, a task is gone, or a number or id is in use again.
  v_rows := COALESCE(v_ch.details->'removed_rows', '[]'::jsonb);
  IF jsonb_array_length(v_rows) > 0 THEN
    SELECT * INTO v_seg FROM craft_segments WHERE id = v_ch.segment_id AND user_id = p_user_id FOR UPDATE;
    IF NOT FOUND OR v_seg.from_row IS DISTINCT FROM (v_ch.details->>'from_row')::int OR v_seg.to_row IS DISTINCT FROM (v_ch.details->>'to_row')::int THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'changed_since', 'change_id', p_change_id, 'part_id', v_ch.part_id);
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = (x->>'task_id')::uuid AND t.user_id = p_user_id)) THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'task_gone', 'change_id', p_change_id, 'part_id', v_ch.part_id);
    END IF;
    IF EXISTS (SELECT 1 FROM task_checklist_items i WHERE i.user_id = p_user_id AND (i.id IN (SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_rows) x)
                 OR (i.craft_part_id = v_ch.part_id AND i.craft_row IN (SELECT (x->>'craft_row')::int FROM jsonb_array_elements(v_rows) x)))) THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'number_in_use', 'change_id', p_change_id, 'part_id', v_ch.part_id);
    END IF;
  END IF;
  IF v_ch.details->'check' IS NOT NULL AND jsonb_typeof(v_ch.details->'check') = 'object' THEN
    SELECT i.text, i.is_done INTO v_check FROM task_checklist_items i WHERE i.id = (v_ch.details->'check'->>'id')::uuid AND i.user_id = p_user_id FOR UPDATE;
    IF NOT FOUND OR v_check.text IS DISTINCT FROM v_ch.details->'check'->>'text' OR NOT v_check.is_done THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'check_changed', 'change_id', p_change_id, 'part_id', v_ch.part_id);
    END IF;
    IF NOT COALESCE((v_ch.details->'check'->>'was_done')::boolean, false) THEN
      UPDATE task_checklist_items SET is_done = false WHERE id = (v_ch.details->'check'->>'id')::uuid AND user_id = p_user_id;
    END IF;
  END IF;
  -- While the section is still marked reached (so 084's "(est.)" guard lets a kept "(est.)" round back in).
  IF jsonb_array_length(v_rows) > 0 THEN
    INSERT INTO task_checklist_items SELECT * FROM jsonb_populate_recordset(NULL::task_checklist_items, v_rows);
  END IF;
  UPDATE craft_segments SET reached_at = NULL, reached_count = NULL WHERE id = v_ch.segment_id AND user_id = p_user_id;
  PERFORM set_config('craft.counter_write', 'on', true);
  UPDATE craft_counter_changes SET undone_at = clock_timestamp() WHERE id = v_ch.id AND user_id = p_user_id;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN jsonb_build_object('status', 'ok', 'change_id', p_change_id, 'part_id', v_ch.part_id, 'segment_id', v_ch.segment_id,
    'current_row', craft_current_row(p_user_id, v_ch.part_id, v_part.total_rows), 'position', craft_position(p_user_id, v_ch.part_id));
END;
$$;

-- ── 7. Converting a project (rule 2) ────────────────────────────────────────
-- Per section of the project's pieces: the stretch that would become a measured repeat. It ends at the section's last
-- row P right before a measuring step M (the first unticked plain item after P on its task; craft_reach_measure) and
-- runs back through every row of the section with P's words (craft_reach_words), ticked or not. It stops at a row with
-- other words ('words'), at the section's start, or at a row it can't move ('in_sitting': unticked but finished in a
-- sitting, or partway while it isn't the stretch's first open row). p_first ({ "<key>": first_row }) widens (down to
-- the section's start, never past a row it can't move) or narrows the stretch. Knitted rows stay (repeats completed),
-- a partway row stays (the current repeat), every other unticked row stops being listed (kept with the section).
-- On a 'label' piece every other section's rows must run on without a gap ('pattern_gaps'): its numbers become the
-- stored pattern numbers, so a later internal shift changes nothing on screen.
CREATE OR REPLACE FUNCTION craft_convert_plan(p_user_id UUID, p_project_id UUID, p_first JSONB DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_p RECORD;
  v_seg RECORD;
  v_rows JSONB;
  v_last JSONB;
  v_m RECORD;
  v_words TEXT;
  v_s JSONB;
  v_stop JSONB;
  v_row JSONB;
  v_why TEXT;
  v_first INTEGER;
  v_open_seen BOOLEAN;
  v_out JSONB := '[]'::jsonb;
  v_entry JSONB;
  v_removed JSONB;
  v_key TEXT;
  v_fp TEXT;
  v_word TEXT;
  v_words_txt TEXT;
  v_gaps BOOLEAN;
  v_unchanged JSONB := '[]'::jsonb;
BEGIN
  PERFORM 1 FROM craft_projects WHERE project_id = p_project_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  FOR v_p IN SELECT * FROM craft_parts WHERE project_id = p_project_id AND user_id = p_user_id ORDER BY sort_order, id LOOP
    FOR v_seg IN SELECT s.* FROM craft_segments s WHERE s.part_id = v_p.id AND s.user_id = p_user_id ORDER BY s.sort_order, s.from_row, s.id LOOP
      v_key := 's:' || v_seg.id::text;
      v_word := CASE WHEN COALESCE(v_seg.row_word, v_p.row_word) = 'round' THEN 'round' ELSE 'row' END;
      v_entry := jsonb_build_object('part_id', v_p.id, 'part_name', v_p.name, 'key', v_key, 'segment_id', v_seg.id, 'name', v_seg.name,
        'row_word', v_word);
      IF v_seg.kind = 'measured' THEN
        v_unchanged := v_unchanged || jsonb_build_object('part_name', v_p.name, 'name', v_seg.name, 'why', 'measured');
        CONTINUE;
      END IF;
      SELECT jsonb_agg(jsonb_build_object('id', r.item_id, 'row', r.craft_row, 'n', r.n, 'pos', r.pos, 'text', r.text, 'done', r.is_done,
          'sort_order', r.sort_order, 'task_id', r.task_id, 'units', i.unit_count, 'work_type', i.work_type,
          'words', craft_reach_words(r.text), 'est', position('(est.)' IN lower(r.text)) > 0,
          'linked', EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = r.item_id AND NOT w.in_progress),
          'partway', EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = r.item_id AND w.in_progress)
            OR EXISTS (SELECT 1 FROM craft_sitting_details d WHERE d.part_id = v_p.id AND d.user_id = p_user_id AND d.in_progress_row = r.craft_row))
          ORDER BY r.craft_row)
        INTO v_rows FROM craft_counter_rows(p_user_id, v_p.id) r JOIN task_checklist_items i ON i.id = r.item_id WHERE r.section_key = v_key;
      IF v_rows IS NULL OR v_seg.task_id IS NULL THEN CONTINUE; END IF;
      v_last := v_rows->(jsonb_array_length(v_rows) - 1);
      SELECT i.id, i.text, i.is_done, i.sort_order INTO v_m FROM task_checklist_items i
        WHERE i.task_id = (v_last->>'task_id')::uuid AND i.user_id = p_user_id AND i.craft_part_id IS NULL AND NOT i.is_done
          AND (i.sort_order, i.id) > ((v_last->>'sort_order')::int, (v_last->>'id')::uuid)
        ORDER BY i.sort_order, i.id LIMIT 1;
      IF v_m.id IS NULL OR NOT craft_reach_measure(v_m.text)
         OR EXISTS (SELECT 1 FROM task_checklist_items i WHERE i.task_id = (v_last->>'task_id')::uuid AND i.user_id = p_user_id
                    AND i.craft_part_id IS NOT NULL AND (i.sort_order, i.id) > ((v_last->>'sort_order')::int, (v_last->>'id')::uuid)
                    AND (i.sort_order, i.id) < (v_m.sort_order, v_m.id)) THEN
        v_unchanged := v_unchanged || jsonb_build_object('part_name', v_p.name, 'name', v_seg.name, 'why', 'no_measure');
        CONTINUE;
      END IF;
      -- Run back from P.
      v_words := v_last->>'words';
      v_s := '[]'::jsonb; v_stop := NULL;
      FOR v_row IN SELECT x FROM jsonb_array_elements(v_rows) x ORDER BY (x->>'row')::int DESC LOOP
        v_why := CASE WHEN NOT (v_row->>'done')::boolean AND (v_row->>'linked')::boolean THEN 'in_sitting'
          WHEN v_row->>'words' IS DISTINCT FROM v_words THEN 'words' END;
        IF v_why IS NOT NULL THEN
          v_stop := jsonb_build_object('id', v_row->'id', 'row', v_row->'row', 'n', v_row->'n', 'text', v_row->'text', 'reason', v_why);
          EXIT;
        END IF;
        v_s := jsonb_build_array(v_row) || v_s;
      END LOOP;
      v_entry := v_entry || jsonb_build_object('suggested_first_row', (v_s->0->>'row')::int, 'section_first_row', (v_rows->0->>'row')::int,
        'stop', v_stop, 'check', jsonb_build_object('id', v_m.id, 'text', v_m.text));
      IF jsonb_array_length(v_s) = 0 THEN
        v_out := v_out || (v_entry || jsonb_build_object('offered', false, 'reason', 'no_stretch'));
        CONTINUE;
      END IF;
      -- Widen or narrow.
      v_first := (v_s->0->>'row')::int;
      IF p_first IS NOT NULL AND p_first ? v_key AND jsonb_typeof(p_first->v_key) = 'number' THEN
        v_first := (p_first->>v_key)::int;
        IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE (x->>'row')::int = v_first) OR v_first > (v_last->>'row')::int THEN
          v_out := v_out || (v_entry || jsonb_build_object('offered', false, 'reason', 'bad_first_row', 'first_row', v_first));
          CONTINUE;
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE (x->>'row')::int >= v_first AND NOT (x->>'done')::boolean AND (x->>'linked')::boolean) THEN
          v_out := v_out || (v_entry || jsonb_build_object('offered', false, 'reason', 'in_sitting', 'first_row', v_first));
          CONTINUE;
        END IF;
        SELECT jsonb_agg(x ORDER BY (x->>'row')::int) INTO v_s FROM jsonb_array_elements(v_rows) x WHERE (x->>'row')::int >= v_first;
      END IF;
      -- A partway row stays only as the stretch's first open row.
      v_open_seen := false; v_why := NULL;
      FOR v_row IN SELECT x FROM jsonb_array_elements(v_s) x ORDER BY (x->>'row')::int LOOP
        IF NOT (v_row->>'done')::boolean THEN
          IF (v_row->>'partway')::boolean AND v_open_seen THEN v_why := 'in_sitting'; END IF;
          v_open_seen := true;
        END IF;
      END LOOP;
      IF v_why IS NOT NULL THEN
        v_out := v_out || (v_entry || jsonb_build_object('offered', false, 'reason', 'in_sitting', 'first_row', v_first));
        CONTINUE;
      END IF;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x->'id', 'row', x->'row', 'n', x->'n', 'text', x->'text', 'est', x->'est') ORDER BY (x->>'row')::int), '[]'::jsonb)
        INTO v_removed FROM jsonb_array_elements(v_s) x WHERE NOT (x->>'done')::boolean AND NOT (x->>'partway')::boolean;
      -- A 'label' piece: every other section's rows run on (craft_row consecutive), or the numbers couldn't be kept.
      v_gaps := false;
      IF v_p.row_numbering = 'label' THEN
        SELECT EXISTS (SELECT 1 FROM (SELECT r.section_key, max(r.craft_row) - min(r.craft_row) + 1 AS span, count(*) AS n
            FROM craft_counter_rows(p_user_id, v_p.id) r WHERE r.section_key <> v_key GROUP BY r.section_key) g WHERE g.span <> g.n) INTO v_gaps;
      END IF;
      v_words_txt := craft_row_words(v_last->>'text');
      v_fp := encode(sha256(convert_to(concat_ws(E'\n',
        'craft-convert-v1|' || v_p.id::text || '|' || v_p.total_rows || '|' || COALESCE(v_p.row_numbering, ''),
        's|' || v_key || '|' || v_seg.from_row || '|' || v_seg.to_row || '|' || v_seg.kind || '|' || v_first,
        (SELECT string_agg(format('r|%s|%s|%s|%s|%s|%s', x->>'id', x->>'row', encode(sha256(convert_to(x->>'text', 'UTF8')), 'hex'),
           x->>'done', x->>'linked', x->>'partway'), E'\n' ORDER BY (x->>'row')::int) FROM jsonb_array_elements(v_rows) x),
        format('m|%s|%s|%s', v_m.id, encode(sha256(convert_to(v_m.text, 'UTF8')), 'hex'), v_m.is_done),
        (SELECT COALESCE(string_agg(format('n|%s|%s', st.id, st.numbering), E'\n' ORDER BY st.id), '') FROM craft_section_starts st WHERE st.part_id = v_p.id),
        'g|' || v_gaps), 'UTF8')), 'hex');
      v_entry := v_entry || jsonb_build_object(
        'offered', NOT v_gaps, 'reason', CASE WHEN v_gaps THEN 'pattern_gaps' END,
        'first_row', v_first, 'last_row', (v_last->>'row')::int, 'split', v_first > (v_rows->0->>'row')::int,
        'rows', (SELECT jsonb_agg(jsonb_build_object('id', x->'id', 'row', x->'row', 'n', x->'n', 'text', x->'text', 'done', x->'done',
           'est', x->'est', 'partway', x->'partway') ORDER BY (x->>'row')::int) FROM jsonb_array_elements(v_s) x),
        'knitted', (SELECT count(*) FROM jsonb_array_elements(v_s) x WHERE (x->>'done')::boolean),
        'partway', EXISTS (SELECT 1 FROM jsonb_array_elements(v_s) x WHERE NOT (x->>'done')::boolean AND (x->>'partway')::boolean),
        'removed', v_removed,
        'removed_est', (SELECT count(*) FROM jsonb_array_elements(v_removed) x WHERE (x->>'est')::boolean),
        'removed_plain', (SELECT count(*) FROM jsonb_array_elements(v_removed) x WHERE NOT (x->>'est')::boolean),
        'estimate', jsonb_array_length(v_s), 'words', v_words_txt,
        'notes', (SELECT count(*) FROM craft_notes c WHERE c.part_id = v_p.id AND c.user_id = p_user_id
                  AND c.row IN (SELECT (x->>'row')::int FROM jsonb_array_elements(v_removed) x)),
        'fingerprint', v_fp);
      -- "Mitten 1 · Hand: 15 rounds knitted become 15 repeats completed. Rounds 16–21 (1 plain, 5 marked est.) are no
      -- longer listed; their words are kept. 'Check: …' becomes the measurement."
      v_entry := v_entry || jsonb_build_object('summary', v_p.name || ' · ' || v_seg.name || ': '
        || (v_entry->>'knitted') || ' ' || v_word || CASE WHEN (v_entry->>'knitted')::int = 1 THEN '' ELSE 's' END || ' knitted become '
        || (v_entry->>'knitted') || CASE WHEN (v_entry->>'knitted')::int = 1 THEN ' repeat' ELSE ' repeats' END || ' completed.'
        || CASE WHEN (v_entry->>'partway')::boolean THEN ' The ' || v_word || ' you''re partway through stays the current repeat.' ELSE '' END
        || CASE WHEN jsonb_array_length(v_removed) = 0 THEN ''
            ELSE ' ' || initcap(v_word) || CASE WHEN jsonb_array_length(v_removed) = 1 THEN ' ' || (v_removed->0->>'n')
              ELSE 's ' || (v_removed->0->>'n') || '–' || (v_removed->(jsonb_array_length(v_removed) - 1)->>'n') END
              || ' (' || concat_ws(', ',
                   CASE WHEN (v_entry->>'removed_plain')::int > 0 THEN (v_entry->>'removed_plain') || ' plain' END,
                   CASE WHEN (v_entry->>'removed_est')::int > 0 THEN (v_entry->>'removed_est') || ' marked est.' END) || ')'
              || CASE WHEN jsonb_array_length(v_removed) = 1 THEN ' is' ELSE ' are' END || ' no longer listed; their words are kept.' END
        || ' ''' || v_m.text || ''' becomes the measurement.');
      v_out := v_out || v_entry;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'sections', v_out,
    'offered', EXISTS (SELECT 1 FROM jsonb_array_elements(v_out) x WHERE (x->>'offered')::boolean),
    'unchanged', v_unchanged);
END;
$$;

CREATE OR REPLACE FUNCTION craft_convert_preview(p_user_id UUID, p_project_id UUID, p_first JSONB DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  RETURN craft_convert_plan(p_user_id, p_project_id, p_first);
END;
$$;

-- Convert: p_choices = [{ part_id, key, first_row?, fingerprint }] (1–50). All or nothing: every chosen section is
-- recomputed under the project's locks (craft_relabel_lock, then the sections' rows and steps by id) and the whole
-- change is refused ('stale') when any fingerprint differs. Per section: the unknitted rows go (kept in
-- craft_conversions), their notes move to the section (row cleared, recorded), a narrowed stretch splits off (the
-- rows before keep the section's id), the section becomes measured (measurement from the step, estimate = the
-- stretch's size, one repeat line with the stretch's words), the step stays and stays unticked, a 'label' piece keeps
-- its numbers as stored pattern numbers, room is kept after the last row, and the change is logged ('convert').
CREATE OR REPLACE FUNCTION craft_convert(p_user_id UUID, p_project_id UUID, p_choices JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_first JSONB := '{}'::jsonb;
  v_plan JSONB;
  v_c JSONB;
  v_e JSONB;
  v_seg craft_segments%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_target UUID;
  v_ids UUID[];
  v_removed JSONB;
  v_notes JSONB;
  v_count INTEGER;
  v_amount NUMERIC;
  v_unit TEXT;
  v_m TEXT[];
  v_conv UUID;
  v_change UUID;
  v_numbering JSONB;
  v_st RECORD;
  v_st_id UUID;
  v_st_num TEXT;
  v_done JSONB := '[]'::jsonb;
  v_measure TEXT;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_project_id IS NULL OR jsonb_typeof(p_choices) IS DISTINCT FROM 'array' OR jsonb_array_length(p_choices) NOT BETWEEN 1 AND 50
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_choices) x WHERE jsonb_typeof(x) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(x) k WHERE k NOT IN ('part_id', 'key', 'first_row', 'fingerprint'))
       OR jsonb_typeof(x->'key') <> 'string' OR jsonb_typeof(x->'fingerprint') <> 'string' OR (x->>'fingerprint') !~ '^[0-9a-f]{64}$'
       OR (x ? 'first_row' AND jsonb_typeof(x->'first_row') NOT IN ('number', 'null')))
     OR (SELECT count(DISTINCT x->>'key') FROM jsonb_array_elements(p_choices) x) <> jsonb_array_length(p_choices) THEN
    RAISE EXCEPTION 'choices must be [{ part_id, key, first_row?, fingerprint }], one per section' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_object_agg(x->>'key', x->'first_row') FILTER (WHERE jsonb_typeof(x->'first_row') = 'number'), '{}'::jsonb)
    INTO v_first FROM jsonb_array_elements(p_choices) x;
  PERFORM craft_relabel_lock(p_user_id, p_project_id);
  -- The chosen sections' rows and steps, by id (a held checklist edit is waited for and read).
  PERFORM 1 FROM task_checklist_items i WHERE i.user_id = p_user_id AND (i.id IN (
      SELECT r.item_id FROM craft_parts p CROSS JOIN LATERAL craft_counter_rows(p_user_id, p.id) r
      WHERE p.project_id = p_project_id AND p.user_id = p_user_id AND r.section_key IN (SELECT x->>'key' FROM jsonb_array_elements(p_choices) x))
    OR i.task_id IN (SELECT s.task_id FROM craft_segments s WHERE s.user_id = p_user_id AND 's:' || s.id::text IN (SELECT x->>'key' FROM jsonb_array_elements(p_choices) x)))
    ORDER BY i.id FOR NO KEY UPDATE;
  v_plan := craft_convert_plan(p_user_id, p_project_id, v_first);
  FOR v_c IN SELECT x FROM jsonb_array_elements(p_choices) x LOOP
    SELECT x INTO v_e FROM jsonb_array_elements(v_plan->'sections') x WHERE x->>'key' = v_c->>'key';
    IF v_e IS NULL OR NOT COALESCE((v_e->>'offered')::boolean, false) THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', COALESCE(v_e->>'reason', 'not_offered'), 'key', v_c->>'key', 'plan', v_plan);
    END IF;
    IF v_e->>'fingerprint' <> v_c->>'fingerprint' OR (v_c ? 'part_id' AND v_c->>'part_id' IS DISTINCT FROM v_e->>'part_id') THEN
      RETURN jsonb_build_object('status', 'stale', 'key', v_c->>'key', 'plan', v_plan);
    END IF;
  END LOOP;
  FOR v_c IN SELECT x FROM jsonb_array_elements(p_choices) x LOOP
    SELECT x INTO v_e FROM jsonb_array_elements(v_plan->'sections') x WHERE x->>'key' = v_c->>'key';
    SELECT * INTO v_part FROM craft_parts WHERE id = (v_e->>'part_id')::uuid;
    SELECT * INTO v_seg FROM craft_segments WHERE id = (v_e->>'segment_id')::uuid FOR UPDATE;
    v_ids := ARRAY(SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_e->'removed') x);
    SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.craft_row), '[]'::jsonb) INTO v_removed FROM task_checklist_items i
      WHERE i.id = ANY (v_ids) AND i.user_id = p_user_id AND NOT i.is_done;
    -- Fix round 1 (A8): each moved note keeps its round's number in the section (n), so Switch back puts it back there.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'row', c.row,
        'n', (SELECT (x->>'n')::int FROM jsonb_array_elements(v_e->'removed') x WHERE (x->>'row')::int = c.row LIMIT 1)) ORDER BY c.id), '[]'::jsonb)
      INTO v_notes FROM craft_notes c
      WHERE c.part_id = v_part.id AND c.user_id = p_user_id AND c.row IN (SELECT (x->>'craft_row')::int FROM jsonb_array_elements(v_removed) x);
    UPDATE craft_notes SET row = NULL WHERE id IN (SELECT (n->>'id')::uuid FROM jsonb_array_elements(v_notes) n) AND user_id = p_user_id;
    v_target := v_seg.id;
    IF (v_e->>'split')::boolean THEN
      UPDATE craft_segments SET to_row = (v_e->>'first_row')::int - 1 WHERE id = v_seg.id;
      INSERT INTO craft_segments (user_id, part_id, task_id, name, from_row, to_row, sort_order, close_check, row_word, flat, start_side)
      VALUES (p_user_id, v_part.id, v_seg.task_id, v_seg.name, (v_e->>'first_row')::int, v_seg.to_row, v_seg.sort_order, false,
        v_seg.row_word, v_seg.flat, NULL)
      RETURNING id INTO v_target;
    END IF;
    v_measure := btrim(regexp_replace(v_e->'check'->>'text', '^[[:space:]]*check:[[:space:]]*', '', 'i'));
    v_m := regexp_match(v_measure, '([0-9]+(?:\.[0-9]+)?)[ \t]*(inches|inch|in|"|”|″|cm)(?![A-Za-z])', 'i');
    v_amount := CASE WHEN v_m IS NULL THEN NULL ELSE v_m[1]::numeric END;
    v_unit := CASE WHEN v_m IS NULL THEN NULL WHEN lower(v_m[2]) = 'cm' THEN 'cm' ELSE 'in' END;
    UPDATE craft_segments SET kind = 'measured', measure_text = left(v_measure, 300), measure_amount = v_amount, measure_unit = v_unit,
      estimate_repeats = LEAST((v_e->>'estimate')::int, 2000), repeat_rows = 1,
      start_stitches = COALESCE(start_stitches, (SELECT i.unit_count::int FROM task_checklist_items i WHERE i.id = (v_e->'rows'->0->>'id')::uuid
        AND i.unit_count > 0 AND i.unit_count = trunc(i.unit_count) AND i.unit_count <= 2147483647))
      WHERE id = v_target;
    DELETE FROM craft_repeat_lines WHERE segment_id = v_target;
    INSERT INTO craft_repeat_lines (user_id, segment_id, line, words, stitch_type, stitch_change)
    SELECT p_user_id, v_target, 1, left(COALESCE(NULLIF(v_e->>'words', ''), initcap(COALESCE(v_seg.row_word, v_part.row_word))), 500),
      (SELECT i.work_type FROM task_checklist_items i WHERE i.id = (v_e->'rows'->(jsonb_array_length(v_e->'rows') - 1)->>'id')::uuid
        AND i.work_type ~ '^[a-z0-9][a-z0-9-]{0,39}$'), 0;
    -- Fix round 1 (Codex P2-2, Fable P2-3): the rows go only now, after the section is measured and its first stitch
    -- count and stitch type were read from them (a section with nothing knitted keeps them too), so a piece left with
    -- no saved row stays (craft_part_keeps: an open measured section) with its counter and Pace.
    DELETE FROM task_checklist_items WHERE id = ANY (v_ids) AND user_id = p_user_id AND craft_part_id = v_part.id AND NOT is_done;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> cardinality(v_ids) THEN
      RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
    END IF;
    -- A 'label' piece: each section's numbers become stored pattern numbers (start = its first craft_row).
    v_numbering := '[]'::jsonb;
    IF v_part.row_numbering = 'label' THEN
      PERFORM set_config('craft.counter_write', 'on', true);
      FOR v_st IN SELECT r.section_key, min(r.craft_row) AS first_row, (array_agg(r.item_id ORDER BY r.craft_row))[1] AS first_item,
          (array_agg(r.segment_id))[1] AS segment_id, (array_agg(r.task_id ORDER BY r.craft_row))[1] AS task_id
        FROM craft_counter_rows(p_user_id, v_part.id) r GROUP BY r.section_key LOOP
        IF NOT EXISTS (SELECT 1 FROM craft_section_starts st WHERE st.part_id = v_part.id AND st.user_id = p_user_id
                       AND ((v_st.segment_id IS NOT NULL AND st.segment_id = v_st.segment_id) OR (v_st.segment_id IS NULL AND st.segment_id IS NULL AND st.task_id = v_st.task_id))) THEN
          INSERT INTO craft_section_starts (user_id, project_id, part_id, segment_id, task_id, first_item_id, first_row, start_number, rule, numbering)
          VALUES (p_user_id, p_project_id, v_part.id, v_st.segment_id, v_st.task_id, v_st.first_item, v_st.first_row, v_st.first_row, 'label_text', 'counted');
        END IF;
        SELECT st.id, st.numbering INTO v_st_id, v_st_num FROM craft_section_starts st WHERE st.part_id = v_part.id AND st.user_id = p_user_id
          AND ((v_st.segment_id IS NOT NULL AND st.segment_id = v_st.segment_id) OR (v_st.segment_id IS NULL AND st.segment_id IS NULL AND st.task_id = v_st.task_id));
        IF v_st_num <> 'pattern' THEN
          UPDATE craft_section_starts SET numbering = 'pattern' WHERE id = v_st_id;
          v_numbering := v_numbering || jsonb_build_object('start_id', v_st_id, 'before', v_st_num);
        END IF;
      END LOOP;
      PERFORM set_config('craft.counter_write', '', true);
    END IF;
    PERFORM craft_make_room(p_user_id, v_part.id, v_target, 1);
    v_change := craft_log_change(p_user_id, p_project_id, 'convert', v_part.id, true, v_target, v_seg.task_id, v_seg.name, 's:' || v_target::text,
      jsonb_build_object('original_segment_id', v_seg.id, 'split', (v_e->>'split')::boolean, 'knitted', (v_e->>'knitted')::int,
        'removed', jsonb_array_length(v_removed), 'estimate', (v_e->>'estimate')::int, 'summary', v_e->>'summary'),
      NULL, NULL, NULL, v_e->>'fingerprint');
    PERFORM set_config('craft.counter_write', 'on', true);
    INSERT INTO craft_conversions (user_id, project_id, part_id, segment_id, prefix_segment_id, section_name, removed_rows, check_item, words,
      first_row, old_estimate, moved_notes, numbering_set, change_id)
    VALUES (p_user_id, p_project_id, v_part.id, v_target, CASE WHEN v_target <> v_seg.id THEN v_seg.id END, v_seg.name, v_removed,
      jsonb_build_object('id', v_e->'check'->'id', 'text', v_e->'check'->'text', 'is_done', false), v_e->>'words',
      (v_e->>'first_row')::int, (v_e->>'estimate')::int, v_notes, v_numbering, v_change)
    RETURNING id INTO v_conv;
    PERFORM set_config('craft.counter_write', '', true);
    v_done := v_done || jsonb_build_object('part_id', v_part.id, 'segment_id', v_target, 'key', 's:' || v_target::text, 'conversion_id', v_conv,
      'change_id', v_change, 'knitted', (v_e->>'knitted')::int, 'removed', jsonb_array_length(v_removed), 'summary', v_e->>'summary',
      'current_row', craft_current_row(p_user_id, v_part.id, (SELECT total_rows FROM craft_parts WHERE id = v_part.id)));
  END LOOP;
  RETURN jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'converted', v_done);
END;
$$;

-- ── 7. Switch back to listed rounds (rule 2, Astra 1 and r2) ────────────────
-- Open converted sections only. Every round knitted stays exactly as it is; the kept words are listed again after
-- the last knitted round, only as many as are still short of the old estimate, marked "(est.)" and numbered by the
-- section; the measuring step stays after them. A completed (reached) section is left exactly as it is (its step is
-- already ticked; no rounds listed). Not offered when every converted section is completed.
CREATE OR REPLACE FUNCTION craft_switch_back_plan(p_user_id UUID, p_project_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_c RECORD;
  v_rows INTEGER;
  v_open JSONB := '[]'::jsonb;
  v_done JSONB := '[]'::jsonb;
  v_add JSONB;
  v_k INTEGER;
  v_fp TEXT;
  v_ticked INTEGER;
BEGIN
  PERFORM 1 FROM craft_projects WHERE project_id = p_project_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  FOR v_c IN SELECT c.*, s.reached_at, s.reached_count, s.kind, s.name AS seg_name, p.name AS part_name, p.sort_order AS part_sort,
      COALESCE(s.row_word, p.row_word) AS word, s.from_row AS seg_from
    FROM craft_conversions c JOIN craft_segments s ON s.id = c.segment_id JOIN craft_parts p ON p.id = c.part_id
    WHERE c.project_id = p_project_id AND c.user_id = p_user_id AND c.switched_back_at IS NULL AND s.kind = 'measured'
    ORDER BY p.sort_order, p.id, s.from_row LOOP
    SELECT count(*), count(*) FILTER (WHERE i.is_done) INTO v_rows, v_ticked FROM craft_counter_rows(p_user_id, v_c.part_id) r
      JOIN task_checklist_items i ON i.id = r.item_id WHERE r.section_key = 's:' || v_c.segment_id::text;
    IF v_c.reached_at IS NOT NULL THEN
      v_done := v_done || jsonb_build_object('conversion_id', v_c.id, 'part_id', v_c.part_id, 'part_name', v_c.part_name, 'segment_id', v_c.segment_id,
        'name', v_c.seg_name, 'reached_count', v_c.reached_count);
      CONTINUE;
    END IF;
    v_k := GREATEST(0, v_c.old_estimate - v_rows);
    SELECT COALESCE(jsonb_agg(jsonb_build_object('n', v_rows + g,
        'text', craft_new_row_text(p_user_id, v_c.part_id, 's:' || v_c.segment_id::text, v_rows + g, NULL,
          COALESCE((SELECT l.words FROM craft_repeat_lines l WHERE l.segment_id = v_c.segment_id AND l.line = 1), v_c.words), true)) ORDER BY g), '[]'::jsonb)
      INTO v_add FROM generate_series(1, v_k) g;
    v_open := v_open || jsonb_build_object('conversion_id', v_c.id, 'part_id', v_c.part_id, 'part_name', v_c.part_name, 'segment_id', v_c.segment_id,
      'name', v_c.seg_name, 'knitted', v_ticked, 'rows', v_rows, 'old_estimate', v_c.old_estimate, 'add', v_add, 'check', v_c.check_item,
      'summary', v_c.part_name || ' · ' || v_c.seg_name || ': ' || v_ticked || ' ' || v_c.word || CASE WHEN v_ticked = 1 THEN '' ELSE 's' END
        || ' knitted stay as they are. ' || CASE WHEN v_k = 0 THEN 'No rounds are listed again (past the estimate).'
          ELSE initcap(v_c.word) || CASE WHEN v_k = 1 THEN ' ' || (v_rows + 1) ELSE 's ' || (v_rows + 1) || '–' || (v_rows + v_k) END
            || CASE WHEN v_k = 1 THEN ' is' ELSE ' are' END || ' listed again, marked est.' END
        || CASE WHEN v_c.check_item IS NOT NULL THEN ' ''' || (v_c.check_item->>'text') || ''' comes after them.' ELSE '' END);
  END LOOP;
  v_fp := encode(sha256(convert_to(concat_ws(E'\n', 'craft-switch-back-v1|' || p_project_id::text,
    (SELECT COALESCE(string_agg(format('o|%s|%s|%s|%s', x->>'conversion_id', x->>'knitted', x->>'rows', x->'add'), E'\n'), '') FROM jsonb_array_elements(v_open) x),
    -- Fix round 1 (Codex P2-3): every row of the open sections with its tick, words, number and sitting link, so a
    -- tick, an untick or a count fixed on another screen after the preview makes it stale.
    (SELECT COALESCE(string_agg(format('r|%s|%s|%s|%s|%s|%s', x->>'segment_id', i.id, i.is_done, i.craft_row, md5(i.text),
         EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id)), E'\n' ORDER BY i.id), '')
       FROM jsonb_array_elements(v_open) x JOIN craft_segments s ON s.id = (x->>'segment_id')::uuid
       JOIN task_checklist_items i ON i.craft_part_id = s.part_id AND i.craft_row BETWEEN s.from_row AND s.to_row),
    (SELECT COALESCE(string_agg(format('d|%s', x->>'conversion_id'), E'\n'), '') FROM jsonb_array_elements(v_done) x)), 'UTF8')), 'hex');
  RETURN jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'offered', jsonb_array_length(v_open) > 0,
    'reason', CASE WHEN jsonb_array_length(v_open) = 0 AND jsonb_array_length(v_done) > 0 THEN 'all_completed'
                   WHEN jsonb_array_length(v_open) = 0 THEN 'nothing_converted' END,
    'sections', v_open, 'completed', v_done, 'fingerprint', v_fp);
END;
$$;

CREATE OR REPLACE FUNCTION craft_switch_back_preview(p_user_id UUID, p_project_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  RETURN craft_switch_back_plan(p_user_id, p_project_id);
END;
$$;

CREATE OR REPLACE FUNCTION craft_switch_back(p_user_id UUID, p_project_id UUID, p_fingerprint TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_plan JSONB;
  v_e JSONB;
  v_seg craft_segments%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_a JSONB;
  v_row INTEGER;
  v_ids UUID[];
  v_id UUID;
  v_last RECORD;
  v_change UUID;
  v_out JSONB := '[]'::jsonb;
  v_notes JSONB;
  v_n RECORD;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_project_id IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'project id and the preview fingerprint are required' USING ERRCODE = '22023';
  END IF;
  PERFORM craft_relabel_lock(p_user_id, p_project_id);
  -- Fix round 1 (Codex P2-3): the open converted sections' rows, by id (a tick held on another screen is waited for), then
  -- the plan is read again under them and compared with the preview.
  PERFORM 1 FROM task_checklist_items i WHERE i.user_id = p_user_id AND i.id IN (
      SELECT i2.id FROM craft_conversions c JOIN craft_segments s ON s.id = c.segment_id
        JOIN task_checklist_items i2 ON i2.craft_part_id = s.part_id AND i2.craft_row BETWEEN s.from_row AND s.to_row
      WHERE c.project_id = p_project_id AND c.user_id = p_user_id AND c.switched_back_at IS NULL AND s.kind = 'measured')
    ORDER BY i.id FOR NO KEY UPDATE;
  v_plan := craft_switch_back_plan(p_user_id, p_project_id);
  IF NOT (v_plan->>'offered')::boolean THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', v_plan->>'reason', 'plan', v_plan);
  END IF;
  IF v_plan->>'fingerprint' <> p_fingerprint THEN
    RETURN jsonb_build_object('status', 'stale', 'plan', v_plan);
  END IF;
  FOR v_e IN SELECT x FROM jsonb_array_elements(v_plan->'sections') x LOOP
    SELECT * INTO v_seg FROM craft_segments WHERE id = (v_e->>'segment_id')::uuid FOR UPDATE;
    SELECT * INTO v_part FROM craft_parts WHERE id = v_seg.part_id;
    -- Fixed first, so the "(est.)" guard lets the listed rounds in.
    UPDATE craft_segments SET kind = 'fixed' WHERE id = v_seg.id;
    v_ids := '{}';
    IF jsonb_array_length(v_e->'add') > 0 THEN
      PERFORM craft_make_room(p_user_id, v_part.id, v_seg.id, jsonb_array_length(v_e->'add'));
      SELECT * INTO v_seg FROM craft_segments WHERE id = v_seg.id;
      FOR v_a IN SELECT x FROM jsonb_array_elements(v_e->'add') x ORDER BY (x->>'n')::int LOOP
        SELECT COALESCE(max(craft_row), v_seg.from_row - 1) + 1 INTO v_row FROM task_checklist_items
          WHERE craft_part_id = v_part.id AND user_id = p_user_id AND craft_row BETWEEN v_seg.from_row AND v_seg.to_row;
        SELECT i.unit_count, i.work_type INTO v_last FROM task_checklist_items i
          WHERE i.craft_part_id = v_part.id AND i.user_id = p_user_id AND i.craft_row < v_row ORDER BY i.craft_row DESC LIMIT 1;
        v_id := craft_insert_row(p_user_id, v_part.id, v_seg.id, v_row,
          craft_new_row_text(p_user_id, v_part.id, 's:' || v_seg.id::text, (v_a->>'n')::int, v_row,
            COALESCE((SELECT l.words FROM craft_repeat_lines l WHERE l.segment_id = v_seg.id AND l.line = 1), ''), true),
          false, COALESCE(v_part.stitch_count, v_last.unit_count), v_last.work_type);
        v_ids := v_ids || v_id;
      END LOOP;
    END IF;
    -- Fix round 1 (A8): a note Convert moved to the section goes back to its round (the one with its number), while it
    -- is still where Convert left it; recorded so the Undo puts it back on the section.
    v_notes := '[]'::jsonb;
    FOR v_n IN SELECT (n->>'id')::uuid AS id, (n->>'n')::int AS n FROM craft_conversions c CROSS JOIN LATERAL jsonb_array_elements(COALESCE(c.moved_notes, '[]'::jsonb)) n
        WHERE c.id = (v_e->>'conversion_id')::uuid AND c.user_id = p_user_id LOOP
      SELECT r.craft_row INTO v_row FROM craft_counter_rows(p_user_id, v_part.id) r WHERE r.section_key = 's:' || v_seg.id::text AND r.n = v_n.n
        ORDER BY r.craft_row LIMIT 1;
      IF FOUND AND v_n.n IS NOT NULL THEN
        UPDATE craft_notes SET row = v_row WHERE id = v_n.id AND user_id = p_user_id AND part_id = v_part.id AND row IS NULL;
        IF FOUND THEN v_notes := v_notes || jsonb_build_object('id', v_n.id, 'row', v_row); END IF;
      END IF;
    END LOOP;
    v_change := craft_log_change(p_user_id, p_project_id, 'switch_back', v_part.id, true, v_seg.id, v_seg.task_id, v_seg.name, 's:' || v_seg.id::text,
      jsonb_build_object('conversion_id', v_e->>'conversion_id', 'inserted', to_jsonb(v_ids), 'notes_back', v_notes,
        'inserted_text', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'text', i.text, 'row', i.craft_row)) FROM task_checklist_items i WHERE i.id = ANY (v_ids)), '[]'::jsonb)),
      NULL, NULL, NULL, encode(sha256(convert_to(p_fingerprint || '|' || v_seg.id::text, 'UTF8')), 'hex'));
    PERFORM set_config('craft.counter_write', 'on', true);
    UPDATE craft_conversions SET switched_back_at = clock_timestamp(), switch_back_change_id = v_change WHERE id = (v_e->>'conversion_id')::uuid;
    PERFORM set_config('craft.counter_write', '', true);
    v_out := v_out || jsonb_build_object('part_id', v_part.id, 'segment_id', v_seg.id, 'change_id', v_change, 'listed', cardinality(v_ids),
      'current_row', craft_current_row(p_user_id, v_part.id, (SELECT total_rows FROM craft_parts WHERE id = v_part.id)));
  END LOOP;
  RETURN jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'switched', v_out, 'completed', v_plan->'completed');
END;
$$;

-- Undo of Switch back: only while every listed round is untouched (there, unticked, words as listed, in no sitting) and
-- no later change on the piece; the listed rounds go and the section is measured again.
CREATE OR REPLACE FUNCTION craft_switch_back_undo(p_user_id UUID, p_change_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_ch craft_counter_changes%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_ids UUID[];
  v_count INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id AND kind = 'switch_back';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_CHANGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  v_part := craft_part_lock(p_user_id, v_ch.part_id);
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id FOR UPDATE;
  IF v_ch.undone_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_undone', 'change_id', p_change_id);
  END IF;
  IF EXISTS (SELECT 1 FROM craft_counter_changes c WHERE c.user_id = p_user_id AND c.id <> v_ch.id AND c.undone_at IS NULL
             AND v_ch.part_id = ANY (c.part_ids) AND (c.created_at, c.id) > (v_ch.created_at, v_ch.id)) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'later_change', 'change_id', p_change_id);
  END IF;
  v_ids := ARRAY(SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(v_ch.details->'inserted') x);
  -- Fix round 1 (Codex P2-1): the listed rows are locked by id first (a tick held on another screen is waited for and
  -- read), then checked; a row changed refuses the whole Undo, and every listed row must go or nothing does.
  PERFORM 1 FROM task_checklist_items WHERE id = ANY (v_ids) AND user_id = p_user_id ORDER BY id FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v_ch.details->'inserted_text', '[]'::jsonb)) x
             WHERE NOT EXISTS (SELECT 1 FROM task_checklist_items i WHERE i.id = (x->>'id')::uuid AND NOT i.is_done AND i.text = x->>'text'
                               AND i.craft_row IS NOT DISTINCT FROM (x->>'row')::int))
     OR (SELECT count(*) FROM task_checklist_items i WHERE i.id = ANY (v_ids) AND i.user_id = p_user_id) <> cardinality(v_ids)
     OR EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = ANY (v_ids)) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'rows_touched', 'change_id', p_change_id);
  END IF;
  -- Measured again first, so a piece whose only rows were these keeps its row (craft_part_keeps).
  UPDATE craft_segments SET kind = 'measured' WHERE id = v_ch.segment_id AND user_id = p_user_id;
  DELETE FROM task_checklist_items WHERE id = ANY (v_ids) AND user_id = p_user_id AND NOT is_done;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
  END IF;
  -- A note Switch back put on a listed round goes back to the section (row cleared), as Convert left it.
  UPDATE craft_notes c SET row = NULL FROM jsonb_array_elements(COALESCE(v_ch.details->'notes_back', '[]'::jsonb)) n
    WHERE c.id = (n->>'id')::uuid AND c.user_id = p_user_id AND c.row = (n->>'row')::int;
  PERFORM craft_make_room(p_user_id, v_ch.part_id, v_ch.segment_id, 1);
  PERFORM set_config('craft.counter_write', 'on', true);
  UPDATE craft_conversions SET switched_back_at = NULL, switch_back_change_id = NULL WHERE switch_back_change_id = v_ch.id;
  UPDATE craft_counter_changes SET undone_at = clock_timestamp() WHERE id = v_ch.id;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN jsonb_build_object('status', 'ok', 'change_id', p_change_id, 'removed', v_count,
    'current_row', craft_current_row(p_user_id, v_ch.part_id, (SELECT total_rows FROM craft_parts WHERE id = v_ch.part_id)));
END;
$$;


-- ── 9. Undo of a raise (follow-up 2) ────────────────────────────────────────
-- The most recent raise of a piece, while none of its new rows is ticked, in a sitting (finished or partway) or
-- edited, and nothing changed on the piece since. Preview carries a fingerprint; the commit refuses when stale.
CREATE OR REPLACE FUNCTION craft_raise_undo_plan(p_user_id UUID, p_change_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_ch craft_counter_changes%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_rows JSONB;
  v_reason TEXT := NULL;
  v_fp TEXT;
BEGIN
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id AND kind = 'raise';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_CHANGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_part FROM craft_parts WHERE id = v_ch.part_id AND user_id = p_user_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x->>'id', 'row', (x->>'row')::int, 'text', x->>'text',
      'now_row', i.craft_row, 'now_text', i.text, 'done', i.is_done, 'exists', i.id IS NOT NULL,
      'sat', EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = (x->>'id')::uuid)
        OR EXISTS (SELECT 1 FROM craft_sitting_details d WHERE d.part_id = v_ch.part_id AND d.in_progress_row = i.craft_row))
      ORDER BY (x->>'row')::int), '[]'::jsonb)
    INTO v_rows FROM jsonb_array_elements(v_ch.details->'added') x LEFT JOIN task_checklist_items i ON i.id = (x->>'id')::uuid AND i.user_id = p_user_id;
  v_reason := CASE
    WHEN v_ch.undone_at IS NOT NULL THEN 'already_undone'
    WHEN v_part.id IS NULL THEN 'piece_gone'
    WHEN EXISTS (SELECT 1 FROM craft_counter_changes c WHERE c.user_id = p_user_id AND c.id <> v_ch.id AND c.undone_at IS NULL
                 AND v_ch.part_id = ANY (c.part_ids) AND (c.created_at, c.id) > (v_ch.created_at, v_ch.id)) THEN 'later_change'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE NOT (x->>'exists')::boolean) THEN 'rows_gone'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE (x->>'done')::boolean) THEN 'ticked'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE (x->>'sat')::boolean) THEN 'sat'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE x->>'now_text' IS DISTINCT FROM x->>'text') THEN 'edited'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE (x->>'now_row')::int IS DISTINCT FROM (x->>'row')::int)
      OR v_part.total_rows IS DISTINCT FROM (v_ch.details->>'total')::int THEN 'changed_since'
  END;
  v_fp := encode(sha256(convert_to(concat_ws(E'\n', 'craft-raise-undo-v1|' || p_change_id::text || '|' || COALESCE(v_part.total_rows::text, ''),
    (SELECT COALESCE(string_agg(format('%s|%s|%s|%s|%s', x->>'id', x->>'now_row', encode(sha256(convert_to(COALESCE(x->>'now_text', ''), 'UTF8')), 'hex'),
      x->>'done', x->>'sat'), E'\n' ORDER BY (x->>'row')::int), '') FROM jsonb_array_elements(v_rows) x)), 'UTF8')), 'hex');
  RETURN jsonb_build_object('status', 'ok', 'change_id', p_change_id, 'part_id', v_ch.part_id, 'offered', v_reason IS NULL, 'reason', v_reason,
    'rows', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x->'id', 'row', x->'row', 'text', x->'text') ORDER BY (x->>'row')::int), '[]'::jsonb) FROM jsonb_array_elements(v_rows) x),
    'total', v_part.total_rows, 'previous_total', (v_ch.details->>'previous_total')::int, 'fingerprint', v_fp);
END;
$$;

CREATE OR REPLACE FUNCTION craft_raise_undo_preview(p_user_id UUID, p_change_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  RETURN craft_raise_undo_plan(p_user_id, p_change_id);
END;
$$;

CREATE OR REPLACE FUNCTION craft_raise_undo(p_user_id UUID, p_change_id UUID, p_fingerprint TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_ch craft_counter_changes%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_plan JSONB;
  v_ids UUID[];
  v_count INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_change_id IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'change id and the preview fingerprint are required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id AND kind = 'raise';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_CHANGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  v_part := craft_part_lock(p_user_id, v_ch.part_id);
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id FOR UPDATE;
  v_ids := ARRAY(SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_ch.details->'added') x);
  PERFORM 1 FROM task_checklist_items WHERE id = ANY (v_ids) AND user_id = p_user_id ORDER BY id FOR NO KEY UPDATE;
  v_plan := craft_raise_undo_plan(p_user_id, p_change_id);
  IF NOT (v_plan->>'offered')::boolean THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', v_plan->>'reason', 'change_id', p_change_id, 'plan', v_plan);
  END IF;
  IF v_plan->>'fingerprint' <> p_fingerprint THEN
    RETURN jsonb_build_object('status', 'stale', 'change_id', p_change_id, 'plan', v_plan);
  END IF;
  DELETE FROM task_checklist_items WHERE id = ANY (v_ids) AND user_id = p_user_id AND NOT is_done;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
  END IF;
  UPDATE craft_parts SET total_rows = (v_ch.details->>'previous_total')::int WHERE id = v_ch.part_id AND user_id = p_user_id;
  IF v_ch.details->>'segment_id' IS NOT NULL THEN
    UPDATE craft_segments SET to_row = (v_ch.details->>'segment_to_row')::int WHERE id = (v_ch.details->>'segment_id')::uuid AND user_id = p_user_id;
  END IF;
  PERFORM set_config('craft.counter_write', 'on', true);
  UPDATE craft_counter_changes SET undone_at = clock_timestamp() WHERE id = v_ch.id;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN jsonb_build_object('status', 'ok', 'change_id', p_change_id, 'part_id', v_ch.part_id, 'removed', v_count,
    'total', (v_ch.details->>'previous_total')::int,
    'current_row', craft_current_row(p_user_id, v_ch.part_id, (v_ch.details->>'previous_total')::int));
END;
$$;

-- ── 7. Match (rule 7): a reference only ─────────────────────────────────────
-- Another piece's section with the same name in the same project; it never records knitting or sets a count.
CREATE OR REPLACE FUNCTION craft_match(p_user_id UUID, p_segment_id UUID, p_match_segment_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_seg craft_segments%ROWTYPE;
  v_m craft_segments%ROWTYPE;
  v_p craft_parts%ROWTYPE;
  v_mp craft_parts%ROWTYPE;
  v_change UUID;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id AND user_id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRAFT_SEGMENT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  PERFORM craft_part_lock(p_user_id, v_seg.part_id);
  SELECT * INTO v_p FROM craft_parts WHERE id = v_seg.part_id;
  IF p_match_segment_id IS NULL THEN
    UPDATE craft_segments SET match_segment_id = NULL WHERE id = p_segment_id;
    PERFORM set_config('craft.counter_write', 'on', true);
    UPDATE craft_counter_changes SET undone_at = clock_timestamp() WHERE user_id = p_user_id AND kind = 'match' AND segment_id = p_segment_id AND undone_at IS NULL;
    PERFORM set_config('craft.counter_write', '', true);
    RETURN jsonb_build_object('status', 'ok', 'segment_id', p_segment_id, 'match', NULL);
  END IF;
  SELECT * INTO v_m FROM craft_segments WHERE id = p_match_segment_id AND user_id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRAFT_SEGMENT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_mp FROM craft_parts WHERE id = v_m.part_id;
  IF v_mp.project_id <> v_p.project_id OR v_m.part_id = v_seg.part_id OR lower(btrim(v_m.name)) <> lower(btrim(v_seg.name)) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'not_matching', 'segment_id', p_segment_id);
  END IF;
  UPDATE craft_segments SET match_segment_id = p_match_segment_id WHERE id = p_segment_id;
  PERFORM set_config('craft.counter_write', 'on', true);
  UPDATE craft_counter_changes SET undone_at = clock_timestamp() WHERE user_id = p_user_id AND kind = 'match' AND segment_id = p_segment_id AND undone_at IS NULL;
  PERFORM set_config('craft.counter_write', '', true);
  v_change := craft_log_change(p_user_id, v_p.project_id, 'match', v_seg.part_id, false, p_segment_id, v_seg.task_id, v_seg.name, 's:' || p_segment_id::text,
    jsonb_build_object('match_segment_id', p_match_segment_id, 'match_part_id', v_m.part_id));
  RETURN jsonb_build_object('status', 'ok', 'segment_id', p_segment_id, 'change_id', v_change,
    'match', craft_section_facts(p_user_id, p_segment_id)->'match');
END;
$$;

CREATE OR REPLACE FUNCTION craft_unmatch(p_user_id UUID, p_segment_id UUID)
RETURNS JSONB
LANGUAGE sql
SET search_path = public
AS $$ SELECT craft_match(p_user_id, p_segment_id, NULL); $$;

-- ── 7. The counter facts per piece (rules 1b, 4, 8b) ────────────────────────
-- The piece's place and every section's facts, in the screen's order.
CREATE OR REPLACE FUNCTION craft_sections(p_user_id UUID, p_part_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_pos JSONB;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  v_pos := craft_position(p_user_id, p_part_id);
  RETURN jsonb_build_object('part_id', p_part_id, 'position', v_pos,
    'open', EXISTS (SELECT 1 FROM craft_segments s WHERE s.part_id = p_part_id AND s.user_id = p_user_id AND s.kind = 'measured' AND s.reached_at IS NULL),
    'sections', COALESCE((SELECT jsonb_agg(
        craft_section_facts(p_user_id, s.id, CASE WHEN v_pos->>'segment_id' = s.id::text THEN (v_pos->>'done')::int END)
        || jsonb_build_object('current', v_pos->>'segment_id' = s.id::text, 'sort_order', s.sort_order, 'from_row', s.from_row, 'to_row', s.to_row,
             'task_id', s.task_id, 'numbering', COALESCE((SELECT r.numbering FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.section_key = 's:' || s.id::text LIMIT 1), 'counted'),
             'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('line', l.line, 'words', l.words, 'stitch_type', l.stitch_type, 'stitch_change', l.stitch_change) ORDER BY l.line)
                                FROM craft_repeat_lines l WHERE l.segment_id = s.id), '[]'::jsonb),
             'steps', COALESCE((SELECT jsonb_agg(jsonb_build_object('step', t.step, 'every_rows', t.every_rows, 'times', t.times, 'first_at', t.first_at,
                                'words', t.words, 'stitch_change', t.stitch_change) ORDER BY t.step) FROM craft_shaping_steps t WHERE t.segment_id = s.id), '[]'::jsonb))
        ORDER BY s.sort_order, s.from_row, s.id)
      FROM craft_segments s WHERE s.part_id = p_part_id AND s.user_id = p_user_id), '[]'::jsonb));
END;
$$;

-- ── 7. A section's structure, for assistants (rule 12) and slice 4 ──────────
-- p_action 'read' | 'preview' | 'commit'. p_changes keys: row_word, flat, start_side, kind, measure_text,
-- measure_amount, measure_unit, estimate_repeats, repeat_rows, start_stitches, lines [{ words, stitch_type?,
-- stitch_change? }], steps [{ every_rows, times, first_at?, words?, stitch_change? }]. Fixed → measured only when the
-- section has no unticked row; measured → fixed is refused (Switch back does that). Lines set repeat_rows to their
-- count. Preview returns before / after and a fingerprint of the section now; commit needs it (stale = refused whole).
CREATE OR REPLACE FUNCTION craft_section_structure(p_user_id UUID, p_segment_id UUID, p_action TEXT, p_changes JSONB DEFAULT NULL, p_fingerprint TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_seg craft_segments%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_before JSONB;
  v_after JSONB;
  v_fp TEXT;
  v_c JSONB := COALESCE(p_changes, '{}'::jsonb);
  v_k TEXT;
  v_x JSONB;
  v_errors TEXT[] := '{}';
  v_lines JSONB;
  v_steps JSONB;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_action IS NULL OR p_action NOT IN ('read', 'preview', 'commit') THEN
    RAISE EXCEPTION 'action must be read, preview or commit' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id AND user_id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRAFT_SEGMENT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF p_action = 'commit' THEN
    PERFORM craft_part_lock(p_user_id, v_seg.part_id);
    SELECT * INTO v_seg FROM craft_segments WHERE id = p_segment_id FOR UPDATE;
  END IF;
  SELECT * INTO v_part FROM craft_parts WHERE id = v_seg.part_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('words', l.words, 'stitch_type', l.stitch_type, 'stitch_change', l.stitch_change) ORDER BY l.line), '[]'::jsonb)
    INTO v_lines FROM craft_repeat_lines l WHERE l.segment_id = p_segment_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('every_rows', t.every_rows, 'times', t.times, 'first_at', t.first_at, 'words', t.words,
      'stitch_change', t.stitch_change) ORDER BY t.step), '[]'::jsonb)
    INTO v_steps FROM craft_shaping_steps t WHERE t.segment_id = p_segment_id;
  v_before := jsonb_build_object('row_word', COALESCE(v_seg.row_word, v_part.row_word), 'flat', v_seg.flat, 'start_side', v_seg.start_side,
    'kind', v_seg.kind, 'measure_text', v_seg.measure_text, 'measure_amount', v_seg.measure_amount, 'measure_unit', v_seg.measure_unit,
    'estimate_repeats', v_seg.estimate_repeats, 'repeat_rows', v_seg.repeat_rows, 'start_stitches', v_seg.start_stitches,
    'lines', v_lines, 'steps', v_steps);
  v_fp := encode(sha256(convert_to('craft-section-v1|' || p_segment_id::text || '|' || v_before::text || '|' || COALESCE(v_seg.reached_at::text, '')
    || '|' || (SELECT count(*) FROM task_checklist_items i WHERE i.craft_part_id = v_seg.part_id AND NOT i.is_done AND i.craft_row BETWEEN v_seg.from_row AND v_seg.to_row), 'UTF8')), 'hex');
  IF p_action = 'read' THEN
    RETURN jsonb_build_object('status', 'ok', 'segment_id', p_segment_id, 'part_id', v_seg.part_id, 'part_name', v_part.name, 'name', v_seg.name,
      'structure', v_before, 'facts', craft_section_facts(p_user_id, p_segment_id), 'fingerprint', v_fp);
  END IF;
  IF jsonb_typeof(v_c) <> 'object' THEN
    RAISE EXCEPTION 'changes must be an object' USING ERRCODE = '22023';
  END IF;
  FOR v_k IN SELECT jsonb_object_keys(v_c) LOOP
    IF v_k NOT IN ('row_word', 'flat', 'start_side', 'kind', 'measure_text', 'measure_amount', 'measure_unit', 'estimate_repeats', 'repeat_rows',
                   'start_stitches', 'lines', 'steps') THEN
      v_errors := v_errors || ('unknown field: ' || v_k);
    END IF;
  END LOOP;
  v_after := v_before || (v_c - 'lines' - 'steps');
  IF v_c ? 'lines' THEN
    IF jsonb_typeof(v_c->'lines') <> 'array' OR jsonb_array_length(v_c->'lines') > 100
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_c->'lines') x WHERE jsonb_typeof(x) <> 'object' OR jsonb_typeof(x->'words') <> 'string'
         OR char_length(btrim(x->>'words')) NOT BETWEEN 1 AND 500
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(x) k WHERE k NOT IN ('words', 'stitch_type', 'stitch_change'))
         OR (x ? 'stitch_type' AND jsonb_typeof(x->'stitch_type') <> 'null' AND (x->>'stitch_type') !~ '^[a-z0-9][a-z0-9-]{0,39}$')
         OR (x ? 'stitch_change' AND (jsonb_typeof(x->'stitch_change') <> 'number' OR abs((x->>'stitch_change')::numeric) > 1000))) THEN
      v_errors := v_errors || 'lines must be [{ words, stitch_type?, stitch_change? }] (up to 100)'::text;
    ELSE
      v_after := v_after || jsonb_build_object('lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object('words', btrim(x->>'words'), 'stitch_type', x->'stitch_type',
        'stitch_change', COALESCE((x->>'stitch_change')::int, 0)) ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(v_c->'lines') WITH ORDINALITY t(x, o)));
      IF jsonb_array_length(v_c->'lines') > 0 THEN v_after := v_after || jsonb_build_object('repeat_rows', jsonb_array_length(v_c->'lines')); END IF;
    END IF;
  END IF;
  IF v_c ? 'steps' THEN
    IF jsonb_typeof(v_c->'steps') <> 'array' OR jsonb_array_length(v_c->'steps') > 50
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_c->'steps') x WHERE jsonb_typeof(x) <> 'object'
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(x) k WHERE k NOT IN ('every_rows', 'times', 'first_at', 'words', 'stitch_change'))
         OR jsonb_typeof(x->'every_rows') <> 'number' OR (x->>'every_rows')::numeric NOT BETWEEN 1 AND 500
         OR jsonb_typeof(x->'times') <> 'number' OR (x->>'times')::numeric NOT BETWEEN 1 AND 500
         OR (x ? 'first_at' AND jsonb_typeof(x->'first_at') <> 'null' AND (jsonb_typeof(x->'first_at') <> 'number' OR (x->>'first_at')::numeric NOT BETWEEN 1 AND 500))
         OR (x ? 'words' AND jsonb_typeof(x->'words') NOT IN ('string', 'null'))
         OR (x ? 'stitch_change' AND (jsonb_typeof(x->'stitch_change') <> 'number' OR abs((x->>'stitch_change')::numeric) > 1000))) THEN
      v_errors := v_errors || 'steps must be [{ every_rows, times, first_at?, words?, stitch_change? }] (up to 50)'::text;
    ELSE
      v_after := v_after || jsonb_build_object('steps', (SELECT COALESCE(jsonb_agg(jsonb_build_object('every_rows', (x->>'every_rows')::int, 'times', (x->>'times')::int,
        'first_at', (x->>'first_at')::int, 'words', x->>'words', 'stitch_change', COALESCE((x->>'stitch_change')::int, 0)) ORDER BY o), '[]'::jsonb)
        FROM jsonb_array_elements(v_c->'steps') WITH ORDINALITY t(x, o)));
    END IF;
  END IF;
  IF v_after->>'row_word' NOT IN ('row', 'round') THEN v_errors := v_errors || 'row_word must be row or round'::text; END IF;
  IF jsonb_typeof(v_after->'flat') <> 'boolean' THEN v_errors := v_errors || 'flat must be true or false'::text; END IF;
  IF jsonb_typeof(v_after->'start_side') <> 'null' AND v_after->>'start_side' NOT IN ('rs', 'ws') THEN v_errors := v_errors || 'start_side must be rs, ws or null'::text; END IF;
  IF v_after->>'kind' NOT IN ('fixed', 'measured') THEN v_errors := v_errors || 'kind must be fixed or measured'::text; END IF;
  IF jsonb_typeof(v_after->'measure_unit') <> 'null' AND v_after->>'measure_unit' NOT IN ('in', 'cm') THEN v_errors := v_errors || 'measure_unit must be in or cm'::text; END IF;
  IF jsonb_typeof(v_after->'measure_text') NOT IN ('null', 'string') OR char_length(v_after->>'measure_text') > 300 THEN v_errors := v_errors || 'measure_text is at most 300 characters'::text; END IF;
  IF jsonb_typeof(v_after->'measure_amount') <> 'null' AND (jsonb_typeof(v_after->'measure_amount') <> 'number' OR (v_after->>'measure_amount')::numeric <= 0) THEN
    v_errors := v_errors || 'measure_amount must be a positive number'::text; END IF;
  IF jsonb_typeof(v_after->'estimate_repeats') <> 'null' AND (jsonb_typeof(v_after->'estimate_repeats') <> 'number' OR (v_after->>'estimate_repeats')::numeric NOT BETWEEN 0 AND 2000) THEN
    v_errors := v_errors || 'estimate_repeats must be 0 to 2000'::text; END IF;
  IF jsonb_typeof(v_after->'repeat_rows') <> 'number' OR (v_after->>'repeat_rows')::numeric NOT BETWEEN 1 AND 100 THEN v_errors := v_errors || 'repeat_rows must be 1 to 100'::text; END IF;
  IF jsonb_typeof(v_after->'start_stitches') <> 'null' AND (jsonb_typeof(v_after->'start_stitches') <> 'number' OR (v_after->>'start_stitches')::numeric <= 0) THEN
    v_errors := v_errors || 'start_stitches must be a positive number'::text; END IF;
  IF cardinality(v_errors) = 0 AND v_before->>'kind' = 'measured' AND v_after->>'kind' = 'fixed' THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'use_switch_back', 'segment_id', p_segment_id,
      'message', 'A measured section goes back to listed rounds with Switch back, which keeps every round you knitted.');
  END IF;
  IF cardinality(v_errors) = 0 AND v_before->>'kind' = 'fixed' AND v_after->>'kind' = 'measured'
     AND EXISTS (SELECT 1 FROM task_checklist_items i WHERE i.craft_part_id = v_seg.part_id AND i.user_id = p_user_id AND NOT i.is_done
                 AND i.craft_row BETWEEN v_seg.from_row AND v_seg.to_row) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'has_listed_rows', 'segment_id', p_segment_id,
      'message', 'This section still lists rounds not knitted. Convert this project… turns them into a measured repeat with a preview.');
  END IF;
  IF cardinality(v_errors) > 0 THEN
    RETURN jsonb_build_object('status', 'invalid', 'errors', to_jsonb(v_errors), 'segment_id', p_segment_id);
  END IF;
  IF p_action = 'preview' THEN
    RETURN jsonb_build_object('status', 'ok', 'segment_id', p_segment_id, 'name', v_seg.name, 'part_name', v_part.name,
      'before', v_before, 'after', v_after, 'changed', v_before IS DISTINCT FROM v_after, 'fingerprint', v_fp);
  END IF;
  IF p_fingerprint IS NULL OR p_fingerprint <> v_fp THEN
    RETURN jsonb_build_object('status', 'stale', 'segment_id', p_segment_id, 'fingerprint', v_fp);
  END IF;
  UPDATE craft_segments SET row_word = v_after->>'row_word', flat = (v_after->>'flat')::boolean, start_side = v_after->>'start_side',
    kind = v_after->>'kind', measure_text = v_after->>'measure_text', measure_amount = (v_after->>'measure_amount')::numeric,
    measure_unit = v_after->>'measure_unit', estimate_repeats = (v_after->>'estimate_repeats')::int, repeat_rows = (v_after->>'repeat_rows')::int,
    start_stitches = (v_after->>'start_stitches')::int
    WHERE id = p_segment_id;
  IF v_c ? 'lines' THEN
    DELETE FROM craft_repeat_lines WHERE segment_id = p_segment_id;
    INSERT INTO craft_repeat_lines (user_id, segment_id, line, words, stitch_type, stitch_change)
    SELECT p_user_id, p_segment_id, o::int, x->>'words', x->>'stitch_type', (x->>'stitch_change')::int
      FROM jsonb_array_elements(v_after->'lines') WITH ORDINALITY t(x, o);
  END IF;
  IF v_c ? 'steps' THEN
    DELETE FROM craft_shaping_steps WHERE segment_id = p_segment_id;
    INSERT INTO craft_shaping_steps (user_id, segment_id, step, every_rows, times, first_at, words, stitch_change)
    SELECT p_user_id, p_segment_id, o::int, (x->>'every_rows')::int, (x->>'times')::int, (x->>'first_at')::int, x->>'words', (x->>'stitch_change')::int
      FROM jsonb_array_elements(v_after->'steps') WITH ORDINALITY t(x, o);
  END IF;
  IF v_after->>'kind' = 'measured' AND v_before->>'kind' = 'fixed' THEN
    PERFORM craft_make_room(p_user_id, v_seg.part_id, p_segment_id, 1);
  END IF;
  RETURN jsonb_build_object('status', 'ok', 'segment_id', p_segment_id, 'before', v_before, 'after', v_after,
    'facts', craft_section_facts(p_user_id, p_segment_id));
END;
$$;

-- ── 6. Add back and the break time setting ──────────────────────────────────
-- Add back (rule 6): a sitting the timer cut gets its cut minutes back (end and minutes move by them); undoable.
CREATE OR REPLACE FUNCTION craft_add_back(p_user_id UUID, p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_s RECORD;
  v_d RECORD;
  v_change UUID;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  SELECT * INTO v_s FROM work_sessions WHERE id = p_session_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'WORK_SESSION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_d FROM craft_sitting_details WHERE session_id = p_session_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_d.ended_by IS DISTINCT FROM 'break' OR COALESCE(v_d.cut_minutes, 0) = 0 THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'not_cut', 'session_id', p_session_id);
  END IF;
  IF EXISTS (SELECT 1 FROM craft_counter_changes c WHERE c.user_id = p_user_id AND c.kind = 'add_back' AND c.undone_at IS NULL
             AND c.details->>'session_id' = p_session_id::text) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_added', 'session_id', p_session_id);
  END IF;
  IF v_s.minutes + v_d.cut_minutes > 1440 THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'too_long', 'session_id', p_session_id, 'minutes', v_s.minutes, 'cut_minutes', v_d.cut_minutes);
  END IF;
  UPDATE work_sessions SET minutes = minutes + v_d.cut_minutes,
    ended_at = CASE WHEN ended_at IS NULL THEN NULL ELSE ended_at + make_interval(mins => v_d.cut_minutes) END
    WHERE id = p_session_id AND user_id = p_user_id;
  v_change := craft_log_change(p_user_id, v_s.project_id, 'add_back', v_d.part_id, false, NULL, v_s.task_id, NULL, NULL,
    jsonb_build_object('session_id', p_session_id, 'minutes_before', v_s.minutes, 'ended_at_before', v_s.ended_at,
      'minutes_after', v_s.minutes + v_d.cut_minutes, 'cut_minutes', v_d.cut_minutes));
  RETURN jsonb_build_object('status', 'ok', 'session_id', p_session_id, 'change_id', v_change, 'minutes', v_s.minutes + v_d.cut_minutes, 'added', v_d.cut_minutes);
END;
$$;

CREATE OR REPLACE FUNCTION craft_add_back_undo(p_user_id UUID, p_change_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_ch craft_counter_changes%ROWTYPE;
  v_s RECORD;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id AND kind = 'add_back' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRAFT_CHANGE_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF v_ch.undone_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_undone', 'change_id', p_change_id);
  END IF;
  SELECT * INTO v_s FROM work_sessions WHERE id = (v_ch.details->>'session_id')::uuid AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'sitting_gone', 'change_id', p_change_id);
  END IF;
  IF v_s.minutes <> (v_ch.details->>'minutes_after')::int THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'changed_since', 'change_id', p_change_id);
  END IF;
  UPDATE work_sessions SET minutes = (v_ch.details->>'minutes_before')::int, ended_at = (v_ch.details->>'ended_at_before')::timestamptz
    WHERE id = v_s.id AND user_id = p_user_id;
  PERFORM set_config('craft.counter_write', 'on', true);
  UPDATE craft_counter_changes SET undone_at = clock_timestamp() WHERE id = v_ch.id;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN jsonb_build_object('status', 'ok', 'change_id', p_change_id, 'session_id', v_s.id, 'minutes', (v_ch.details->>'minutes_before')::int);
END;
$$;

-- The project's break time: NULL = by craft, 0 = only when paused, else 1 to 1440 minutes (the screen offers 30, 45, 60, 90).
CREATE OR REPLACE FUNCTION craft_set_break(p_user_id UUID, p_project_id UUID, p_minutes INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_minutes IS NOT NULL AND p_minutes NOT BETWEEN 0 AND 1440 THEN
    RAISE EXCEPTION 'break time must be 0 (only when paused) to 1440 minutes' USING ERRCODE = '22023';
  END IF;
  UPDATE craft_projects SET break_minutes = p_minutes WHERE project_id = p_project_id AND user_id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRAFT_PROJECT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  RETURN jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'break_minutes', p_minutes);
END;
$$;

-- ── 12. No guessed rounds in a measured section (rule 12) ──────────────────
-- A row saying "(est.)" can't be added to, or typed into, a task that holds an open measured section.
CREATE OR REPLACE FUNCTION craft_est_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF position('(est.)' IN lower(NEW.text)) > 0 AND (TG_OP = 'INSERT' OR position('(est.)' IN lower(COALESCE(OLD.text, ''))) = 0)
     AND EXISTS (SELECT 1 FROM craft_segments s WHERE s.task_id = NEW.task_id AND s.kind = 'measured' AND s.reached_at IS NULL) THEN
    RAISE EXCEPTION 'CRAFT_EST_MEASURED: this section is measured; it keeps one repeat, not guessed "(est.)" rounds' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_checklist_craft_est_guard ON task_checklist_items;
CREATE TRIGGER trg_checklist_craft_est_guard BEFORE INSERT OR UPDATE OF text ON task_checklist_items
  FOR EACH ROW EXECUTE FUNCTION craft_est_guard();

-- ── 13. A piece with an open measured section stays (fix round 1, Codex P2-2 / Fable P2-3) ──────────────────
-- 075's self-heal deletes a piece left with no checklist row unless something would be lost with it. An open measured
-- section is such a thing: its rounds are counted from its structure, not from saved rows (a converted section with
-- nothing knitted has none), so the piece keeps its counter and its Pace. 075's list, plus that one line; the rollback
-- puts 075's own back.
CREATE OR REPLACE FUNCTION craft_part_keeps(p_part_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM craft_sitting_details WHERE part_id = p_part_id)
      OR EXISTS (SELECT 1 FROM craft_frogs WHERE part_id = p_part_id)
      OR EXISTS (SELECT 1 FROM craft_notes WHERE part_id = p_part_id)
      OR EXISTS (SELECT 1 FROM craft_instructions WHERE part_id = p_part_id)
      OR EXISTS (SELECT 1 FROM craft_links WHERE part_id = p_part_id)
      OR EXISTS (SELECT 1 FROM craft_yarns WHERE part_id = p_part_id)
      OR EXISTS (SELECT 1 FROM craft_timers WHERE part_id = p_part_id)
      OR EXISTS (SELECT 1 FROM craft_segments s WHERE s.part_id = p_part_id AND s.kind = 'measured' AND s.reached_at IS NULL
                 AND s.task_id IS NOT NULL AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = s.task_id));
$$;
REVOKE ALL ON FUNCTION craft_part_keeps(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_part_keeps(UUID) TO authenticated, service_role;


-- ── Rights ─────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION craft_segment_child_check() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION craft_conversions_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION craft_segment_defaults() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION craft_est_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION craft_counter_label(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_reach_words(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_current_row(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_segment_at(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_position(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_shaping_rounds(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_section_side(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_section_facts(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_make_room(UUID, UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_log_change(UUID, UUID, TEXT, UUID, BOOLEAN, UUID, UUID, TEXT, TEXT, JSONB, TEXT, JSONB, UUID[], TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_tick_is_correction(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_new_row_text(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_insert_row(UUID, UUID, UUID, INTEGER, TEXT, BOOLEAN, NUMERIC, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_break_minutes(UUID, UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_timer_cut(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_count(UUID, UUID, TEXT, TEXT, JSONB, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_row_words(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_measure_step(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_mark_reached(UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_unreach(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_convert_plan(UUID, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_convert_preview(UUID, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_convert(UUID, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_switch_back_plan(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_switch_back_preview(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_switch_back(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_switch_back_undo(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_raise_undo_plan(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_raise_undo_preview(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_raise_undo(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_match(UUID, UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_unmatch(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_sections(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_section_structure(UUID, UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_add_back(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_add_back_undo(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_set_break(UUID, UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_counter_label(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_reach_words(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_current_row(UUID, UUID, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_segment_at(UUID, UUID, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_position(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_shaping_rounds(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_section_side(UUID, UUID, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_section_facts(UUID, UUID, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_make_room(UUID, UUID, UUID, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_log_change(UUID, UUID, TEXT, UUID, BOOLEAN, UUID, UUID, TEXT, TEXT, JSONB, TEXT, JSONB, UUID[], TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_tick_is_correction(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_new_row_text(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_insert_row(UUID, UUID, UUID, INTEGER, TEXT, BOOLEAN, NUMERIC, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_break_minutes(UUID, UUID, UUID, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_timer_cut(UUID, UUID, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_count(UUID, UUID, TEXT, TEXT, JSONB, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_row_words(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_measure_step(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_mark_reached(UUID, UUID, UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_unreach(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_convert_plan(UUID, UUID, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_convert_preview(UUID, UUID, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_convert(UUID, UUID, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_switch_back_plan(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_switch_back_preview(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_switch_back(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_switch_back_undo(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_raise_undo_plan(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_raise_undo_preview(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_raise_undo(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_match(UUID, UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_unmatch(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_sections(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_section_structure(UUID, UUID, TEXT, JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_add_back(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_add_back_undo(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_set_break(UUID, UUID, INTEGER) TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
