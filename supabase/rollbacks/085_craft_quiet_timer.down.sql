-- Rollback for 085_craft_quiet_timer.sql. Returns to 084's behaviour.
--
-- ORDER: roll the app back first (to b7aa317's build, which doesn't call 085's three functions and
-- uses 074's craft_timer), then run this. The ship kit checks that GitHub main and the production deployment don't
-- call 085's functions before it runs this file.
--
-- What it does:
--  * drops 085's three functions, craft_timer_quiet, craft_set_row_gauge and craft_partway_rounds (a read; it stores nothing);
--  * puts 084's craft_rows back byte for byte (same signature, so 084's grants stay; the part-wide 'fix' works again).
-- Kept as they are, so no kept tables: every sitting 085 saved is an ordinary 084 sitting (work_sessions,
-- craft_sitting_details with an ended_by 084 already allows: 'pause', 'switch' or 'break', and cut_minutes), and every
-- row gauge is 084's craft_projects.row_gauge. b7aa317's app reads both.
--
-- Safe to re-run: on 084 a second run changes nothing. It refuses (and changes nothing) where 084 isn't applied, so it
-- never puts an 084 function on an older database. 10 s lock timeout, as 081–084.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('public.craft_count(uuid,uuid,text,text,jsonb,integer)') IS NULL
     OR to_regprocedure('public.craft_rows(uuid,uuid,integer,integer,text,uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION '085 rollback: 084 is not applied here; nothing was changed';
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS craft_timer_quiet(UUID, TEXT, UUID, UUID, INTEGER, TEXT);
DROP FUNCTION IF EXISTS craft_set_row_gauge(UUID, UUID, NUMERIC);
DROP FUNCTION IF EXISTS craft_partway_rounds(UUID, UUID);

-- 084's craft_rows, exactly as 084 defines it.
CREATE OR REPLACE FUNCTION craft_rows(p_user_id UUID, p_part_id UUID, p_expected_row INTEGER, p_to_row INTEGER, p_mode TEXT, p_segment_id UUID DEFAULT NULL,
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

COMMIT;
NOTIFY pgrst, 'reload schema';
