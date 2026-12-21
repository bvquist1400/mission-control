-- Rollback for 084_craft_structure.sql.
--
-- Returns to 083's safe behaviour, never 074's. Astra (12/18 10:48): "Rollback must preserve open work and the interim
-- safeguards, never restore 074's relabel bug." Astra (12/19): "If 083 ships first, 084 must roll back to the safe 083
-- behavior. Restoring 074 reintroduces destructive lowering and relabelling." So craft_set_total is put back exactly as
-- 083 defined it (raise only; lowering answers 'lowering_retired'; no word is ever rewritten), byte for byte.
--
-- ORDER: roll the app back first (to 8e8e878's build, which doesn't call craft_count, craft_mark_reached, craft_unreach,
-- craft_convert*, craft_switch_back*, craft_raise_undo*, craft_match, craft_unmatch, craft_sections,
-- craft_section_structure, craft_add_back*, craft_set_break, and doesn't send craft_rows' p_client_key / p_position),
-- then run this. The ship kit checks that GitHub main and the production deployment don't call 084's functions before
-- it runs this file.
--
-- Keeps every stored fact (copied into _084_kept tables: writes revoked, owner SELECT kept; never deleted):
--  * craft_counter_changes_084_kept: every 084 row of the change log (taps, conversions, Mark reached, Switch back,
--    raises, Add back, Match). 083's own rows (reached, relabel, numbers) stay in craft_counter_changes, untouched, so
--    083's Undo keeps working. The 084 columns go; 083's checks come back exactly.
--  * craft_segments_084_kept: each section's 084 structure (word, flat, side, kind, measurement, estimate, repeat rows,
--    starting stitches, reached, match), by segment id.
--  * craft_repeat_lines_084_kept, craft_shaping_steps_084_kept, craft_conversions_084_kept: the tables, as they were.
--  * craft_projects_084_kept (break time, row gauge) and craft_sitting_details_084_kept (ended_by, cut_minutes).
-- Re-applying 084 restores all of them and drops the kept tables.
--
-- Left untouched: 083's craft_counter_changes rows, craft_section_starts (stored starts and numbering), every
-- craft_reach_* and craft_relabel_* function. Put back exactly: 083's craft_counter_label, craft_reach_words and
-- craft_set_total; 073's craft_current_row; 074's craft_save_sitting, craft_rows and craft_frog (renamed back from
-- craft_rows_074 and craft_frog_074, never edited); 075's craft_plan_core, craft_setup_write and craft_part_keeps.
--
-- Data after this rollback reads through 8e8e878's app: rounds saved by Next stay as ordinary ticked rows; a converted
-- section reads as its rounds so far, a gap, and its Check step (the rounds no longer listed are in
-- craft_conversions_084_kept); nothing knitted is lost; no label changes.
--
-- Safe to re-run: every step checks what is there first. 10 s lock timeout, as 081–083.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── Keep the stored facts ──────────────────────────────────────────────────
DO $$
DECLARE
  v_t TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'craft_counter_changes' AND column_name = 'details')
     AND to_regclass('public.craft_counter_changes_084_kept') IS NULL THEN
    CREATE TABLE craft_counter_changes_084_kept AS SELECT * FROM craft_counter_changes WHERE details IS NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'craft_segments' AND column_name = 'kind')
     AND to_regclass('public.craft_segments_084_kept') IS NULL THEN
    CREATE TABLE craft_segments_084_kept AS SELECT id, user_id, part_id, row_word, flat, start_side, kind, measure_text, measure_amount, measure_unit,
      estimate_repeats, repeat_rows, start_stitches, reached_at, reached_count, match_segment_id FROM craft_segments;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'craft_projects' AND column_name = 'break_minutes')
     AND to_regclass('public.craft_projects_084_kept') IS NULL THEN
    CREATE TABLE craft_projects_084_kept AS SELECT project_id, user_id, break_minutes, row_gauge FROM craft_projects
      WHERE break_minutes IS NOT NULL OR row_gauge IS NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'craft_sitting_details' AND column_name = 'ended_by')
     AND to_regclass('public.craft_sitting_details_084_kept') IS NULL THEN
    CREATE TABLE craft_sitting_details_084_kept AS SELECT session_id, user_id, ended_by, cut_minutes FROM craft_sitting_details
      WHERE ended_by IS NOT NULL OR cut_minutes IS NOT NULL;
  END IF;
  FOREACH v_t IN ARRAY ARRAY['craft_repeat_lines', 'craft_shaping_steps', 'craft_conversions'] LOOP
    IF to_regclass('public.' || v_t) IS NOT NULL AND to_regclass('public.' || v_t || '_084_kept') IS NULL THEN
      EXECUTE format('CREATE TABLE %I AS SELECT * FROM %I', v_t || '_084_kept', v_t);
    END IF;
    EXECUTE format('DROP TABLE IF EXISTS %I', v_t);
  END LOOP;
  -- Every kept table: owner SELECT only; no writes for anyone but the owner role running a migration.
  FOREACH v_t IN ARRAY ARRAY['craft_counter_changes_084_kept', 'craft_segments_084_kept', 'craft_projects_084_kept', 'craft_sitting_details_084_kept',
                             'craft_repeat_lines_084_kept', 'craft_shaping_steps_084_kept', 'craft_conversions_084_kept'] LOOP
    IF to_regclass('public.' || v_t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'Users can view own ' || v_t, v_t);
      EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING ((SELECT auth.uid()) = user_id)', 'Users can view own ' || v_t, v_t);
      EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated, service_role', v_t);
      EXECUTE format('GRANT SELECT ON %I TO authenticated, service_role', v_t);
      EXECUTE format('COMMENT ON TABLE %I IS %L', v_t, '084 rollback: kept facts, read-only; re-applying 084 restores them and drops this table.');
    END IF;
  END LOOP;
END;
$$;

-- ── The change log back to 083's shape (083's rows untouched) ───────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'craft_counter_changes' AND column_name = 'details') THEN
    DELETE FROM craft_counter_changes WHERE details IS NOT NULL AND id IN (SELECT id FROM craft_counter_changes_084_kept);
    IF EXISTS (SELECT 1 FROM craft_counter_changes WHERE details IS NOT NULL) THEN
      RAISE EXCEPTION 'an 084 change was not kept; nothing rolled back' USING ERRCODE = 'P0001';
    END IF;
    DROP INDEX IF EXISTS idx_craft_counter_changes_client_key;
    DROP INDEX IF EXISTS idx_craft_counter_changes_ticked;
    ALTER TABLE craft_counter_changes DROP CONSTRAINT IF EXISTS craft_counter_changes_kind_check;
    ALTER TABLE craft_counter_changes DROP CONSTRAINT IF EXISTS craft_counter_changes_shape;
    ALTER TABLE craft_counter_changes DROP COLUMN IF EXISTS details, DROP COLUMN IF EXISTS client_key, DROP COLUMN IF EXISTS screen_position,
      DROP COLUMN IF EXISTS correction, DROP COLUMN IF EXISTS ticked_ids;
    ALTER TABLE craft_counter_changes ADD CONSTRAINT craft_counter_changes_kind_check CHECK (kind IN ('reached', 'relabel', 'numbers'));
    ALTER TABLE craft_counter_changes ADD CONSTRAINT craft_counter_changes_shape CHECK (
      (kind = 'reached' AND part_id IS NOT NULL AND removed_rows IS NOT NULL AND check_item IS NOT NULL AND relabels IS NULL AND numbers IS NULL)
      OR (kind = 'relabel' AND part_id IS NOT NULL AND section_key IS NOT NULL AND relabels IS NOT NULL AND removed_rows IS NULL AND check_item IS NULL AND numbers IS NULL)
      OR (kind = 'numbers' AND part_id IS NOT NULL AND section_key IS NOT NULL AND numbers IS NOT NULL AND removed_rows IS NULL AND check_item IS NULL AND relabels IS NULL));
    COMMENT ON TABLE craft_counter_changes IS
      '083: the craft counter''s stored changes (Mark reached, Check round labels) behind Undo across reloads. Written only by craft_reach / craft_relabel and their Undo; undone_at is the only update; owner SELECT.';
  END IF;
END;
$$;

-- ── 084's functions go; 074's craft_rows comes back under its own name ─────
DROP TRIGGER IF EXISTS trg_checklist_craft_est_guard ON task_checklist_items;
DROP FUNCTION IF EXISTS craft_rows(UUID, UUID, INTEGER, INTEGER, TEXT, UUID, TEXT, JSONB);
DO $$
BEGIN
  IF to_regprocedure('public.craft_rows_074(uuid,uuid,integer,integer,text,uuid)') IS NOT NULL THEN
    ALTER FUNCTION craft_rows_074(UUID, UUID, INTEGER, INTEGER, TEXT, UUID) RENAME TO craft_rows;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION craft_rows(UUID, UUID, INTEGER, INTEGER, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_rows(UUID, UUID, INTEGER, INTEGER, TEXT, UUID) TO authenticated, service_role;
-- Fix round 1: 084's craft_frog (the reached-section guard) goes; 074's comes back under its own name, never edited.
DO $$
BEGIN
  IF to_regprocedure('public.craft_frog_074(uuid,uuid,integer,integer,integer,text,uuid[],text)') IS NOT NULL THEN
    DROP FUNCTION IF EXISTS craft_frog(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT);
    ALTER FUNCTION craft_frog_074(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT) RENAME TO craft_frog;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION craft_frog(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_frog(UUID, UUID, INTEGER, INTEGER, INTEGER, TEXT, UUID[], TEXT) TO authenticated, service_role;
DROP FUNCTION IF EXISTS craft_count(UUID, UUID, TEXT, TEXT, JSONB, INTEGER);
DROP FUNCTION IF EXISTS craft_timer_cut(UUID, UUID, INTEGER);
DROP FUNCTION IF EXISTS craft_break_minutes(UUID, UUID, UUID, INTEGER);
DROP FUNCTION IF EXISTS craft_mark_reached(UUID, UUID, UUID, BOOLEAN);
DROP FUNCTION IF EXISTS craft_unreach(UUID, UUID);
DROP FUNCTION IF EXISTS craft_convert(UUID, UUID, JSONB);
DROP FUNCTION IF EXISTS craft_convert_preview(UUID, UUID, JSONB);
DROP FUNCTION IF EXISTS craft_convert_plan(UUID, UUID, JSONB);
DROP FUNCTION IF EXISTS craft_switch_back(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS craft_switch_back_preview(UUID, UUID);
DROP FUNCTION IF EXISTS craft_switch_back_plan(UUID, UUID);
DROP FUNCTION IF EXISTS craft_switch_back_undo(UUID, UUID);
DROP FUNCTION IF EXISTS craft_raise_undo(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS craft_raise_undo_preview(UUID, UUID);
DROP FUNCTION IF EXISTS craft_raise_undo_plan(UUID, UUID);
DROP FUNCTION IF EXISTS craft_unmatch(UUID, UUID);
DROP FUNCTION IF EXISTS craft_match(UUID, UUID, UUID);
DROP FUNCTION IF EXISTS craft_sections(UUID, UUID);
DROP FUNCTION IF EXISTS craft_section_structure(UUID, UUID, TEXT, JSONB, TEXT);
DROP FUNCTION IF EXISTS craft_add_back(UUID, UUID);
DROP FUNCTION IF EXISTS craft_add_back_undo(UUID, UUID);
DROP FUNCTION IF EXISTS craft_set_break(UUID, UUID, INTEGER);
DROP FUNCTION IF EXISTS craft_measure_step(UUID, UUID);
DROP FUNCTION IF EXISTS craft_row_words(TEXT);
DROP FUNCTION IF EXISTS craft_insert_row(UUID, UUID, UUID, INTEGER, TEXT, BOOLEAN, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS craft_new_row_text(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS craft_tick_is_correction(UUID, UUID);
DROP FUNCTION IF EXISTS craft_log_change(UUID, UUID, TEXT, UUID, BOOLEAN, UUID, UUID, TEXT, TEXT, JSONB, TEXT, JSONB, UUID[], TEXT);
DROP FUNCTION IF EXISTS craft_make_room(UUID, UUID, UUID, INTEGER);
DROP FUNCTION IF EXISTS craft_section_facts(UUID, UUID, INTEGER);
DROP FUNCTION IF EXISTS craft_section_side(UUID, UUID, INTEGER);
DROP FUNCTION IF EXISTS craft_shaping_rounds(UUID, UUID);
DROP FUNCTION IF EXISTS craft_position(UUID, UUID);
DROP FUNCTION IF EXISTS craft_segment_at(UUID, UUID, INTEGER);
DROP FUNCTION IF EXISTS craft_est_guard();
DROP FUNCTION IF EXISTS craft_conversions_guard();
DROP FUNCTION IF EXISTS craft_segment_child_check();
DROP TRIGGER IF EXISTS trg_craft_segments_084_defaults ON craft_segments;
DROP FUNCTION IF EXISTS craft_segment_defaults();


-- ── 083's functions, exactly as 083 defined them ───────────────────────────
CREATE OR REPLACE FUNCTION craft_counter_label(p_text TEXT)
RETURNS TABLE (head TEXT, num NUMERIC, rest TEXT, ranged BOOLEAN)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  WITH c AS (
    SELECT '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'::text AS ws
  ), m AS (
    SELECT c.ws, regexp_match(p_text, '^((?:Row|Rnd|Round)' || c.ws || '+)([0-9]+)(?![0-9A-Za-z_])', 'i') AS m FROM c
  ), r AS (
    SELECT m.ws, m.m, CASE WHEN m.m IS NULL THEN NULL ELSE substr(p_text, char_length(m.m[1]) + char_length(m.m[2]) + 1) END AS rest FROM m
  )
  SELECT r.m[1], r.m[2]::numeric, r.rest,
    COALESCE(r.rest ~* ('^(?:' || r.ws || '*(?:[-\u2010\u2011\u2012\u2013\u2014\u2015\u2212~/&,+]|(?:to|through|thru|and)(?![0-9A-Za-z_]))' || r.ws || '*[0-9]|\.[0-9])'), false)
  FROM r;
$$;

CREATE OR REPLACE FUNCTION craft_reach_words(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT lower(regexp_replace(regexp_replace(
    btrim(regexp_replace(COALESCE(p_text, ''), '^(Row|Rnd|Round)[ \t]+[0-9]+(?:[–-][0-9]+)?(?:[ \t]+\(est\.\))?[ \t]*(?:[·:–-][ \t]*)?', '', 'i')),
    '\(est\.\)', '', 'gi'), '\s+', '', 'g'));
$$;

-- Astra r3: the rollback returns to 083's craft_set_total (raise only, lowering refused, no rewrite), never 074's.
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
    SELECT p_user_id, v_last.task_id, v_word || ' ' || n || COALESCE(v_sep || v_text, ''), false, v_sort + (n - v_part.total_rows),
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
  RETURN jsonb_build_object('status', 'ok', 'part_id', p_part_id, 'total', p_total, 'previous_total', v_part.total_rows,
    'added', v_added, 'removed', 0, 'renumbered', 0, 'dropped', '[]'::jsonb,
    'current_row', craft_current_row(p_user_id, p_part_id, p_total));
END;
$$;

-- ── 073's craft_current_row, 074's craft_save_sitting, 075's planner, exactly as defined there ──
CREATE OR REPLACE FUNCTION craft_current_row(p_user_id UUID, p_part_id UUID, p_total INTEGER)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(min(craft_row), p_total + 1) FROM task_checklist_items
  WHERE craft_part_id = p_part_id AND user_id = p_user_id AND NOT is_done AND craft_row <= p_total;
$$;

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
          AND NOT EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id AND NOT w.in_progress);
      -- The parts between it and this one: rows ticked since the sitting started, finished in no sitting.
      v_other := v_other || COALESCE((SELECT array_agg(i.id ORDER BY cp.sort_order, cp.id, i.craft_row)
        FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
        WHERE cp.project_id = v_part.project_id AND cp.user_id = p_user_id AND i.user_id = p_user_id AND i.is_done
          AND (cp.sort_order, cp.id) > (v_tpart.sort_order, v_tpart.id) AND (cp.sort_order, cp.id) < (v_part.sort_order, v_part.id)
          AND i.completed_at >= v_t.sitting_started_at
          AND NOT EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id AND NOT w.in_progress)), '{}');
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
     AND NOT EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = i.id AND NOT w.in_progress);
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
    SELECT te3.*, CASE WHEN lag(te3.is_row) OVER (PARTITION BY te3.grp ORDER BY te3.ord) IS DISTINCT FROM te3.is_row THEN 1 ELSE 0 END AS brk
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
    SELECT grp, run_no, ord, task_id, min(row) AS fr, max(row) AS tr FROM numbered GROUP BY grp, run_no, ord, task_id
  ), parts AS (
    SELECT x.grp, x.rank, x.run_no, bool_or(NOT x.is_done) AS undone,
      jsonb_build_object(
        'row_word', CASE WHEN bool_and(x.is_row) THEN 'row' ELSE 'round' END,
        'total_rows', max(x.row),
        'stitch_count', CASE WHEN count(x.unit_count) = count(*) AND count(DISTINCT x.unit_count) = 1 AND min(x.unit_count) > 0
            AND min(x.unit_count) <= 2147483647 AND min(x.unit_count) = trunc(min(x.unit_count)) THEN to_jsonb(min(x.unit_count)::int) ELSE 'null'::jsonb END,
        'segments', (SELECT jsonb_agg(jsonb_build_object('task_id', s.task_id, 'from_row', s.fr, 'to_row', s.tr) ORDER BY s.ord)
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
            'to_row', COALESCE(s.value->'to_row', 'null'::jsonb)) ORDER BY s.ordinality) FROM jsonb_array_elements(p.value->'segments') WITH ORDINALITY s), '[]'::jsonb),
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
    INSERT INTO craft_segments (user_id, part_id, task_id, name, from_row, to_row, sort_order)
    SELECT p_user_id, v_part_id, k.id, rtrim(left(btrim(k.title, c_trim), 80), c_trim), (s.value->>'from_row')::int, (s.value->>'to_row')::int, s.ordinality - 1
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

-- ── 075's craft_part_keeps, exactly as 075 defined it (before the columns it no longer reads go) ──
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
      OR EXISTS (SELECT 1 FROM craft_timers WHERE part_id = p_part_id);
$$;
REVOKE ALL ON FUNCTION craft_part_keeps(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_part_keeps(UUID) TO authenticated, service_role;

-- ── The 084 columns go (their data is kept above) ───────────────────────────
ALTER TABLE craft_segments DROP CONSTRAINT IF EXISTS craft_segments_084_shape;
ALTER TABLE craft_segments DROP CONSTRAINT IF EXISTS craft_segments_match_segment_id_fkey;
ALTER TABLE craft_segments DROP COLUMN IF EXISTS row_word, DROP COLUMN IF EXISTS flat, DROP COLUMN IF EXISTS start_side, DROP COLUMN IF EXISTS kind,
  DROP COLUMN IF EXISTS measure_text, DROP COLUMN IF EXISTS measure_amount, DROP COLUMN IF EXISTS measure_unit, DROP COLUMN IF EXISTS estimate_repeats,
  DROP COLUMN IF EXISTS repeat_rows, DROP COLUMN IF EXISTS start_stitches, DROP COLUMN IF EXISTS reached_at, DROP COLUMN IF EXISTS reached_count,
  DROP COLUMN IF EXISTS match_segment_id;
ALTER TABLE craft_projects DROP CONSTRAINT IF EXISTS craft_projects_084_break;
ALTER TABLE craft_projects DROP COLUMN IF EXISTS break_minutes, DROP COLUMN IF EXISTS row_gauge;
ALTER TABLE craft_sitting_details DROP CONSTRAINT IF EXISTS craft_sitting_details_084_cut;
ALTER TABLE craft_sitting_details DROP COLUMN IF EXISTS ended_by, DROP COLUMN IF EXISTS cut_minutes;

COMMIT;
NOTIFY pgrst, 'reload schema';
