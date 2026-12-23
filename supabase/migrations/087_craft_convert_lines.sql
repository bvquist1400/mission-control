-- 087: Craft slice 4 step B (Baseline 416df858; prompts/build-craft-slice4-part2.md, finding F2).
-- Functions only: no table, column, row, type, constraint, index, trigger or policy changes.
--
--  1. craft_convert_lines (new): craft_convert, then each converted section's repeat lines and estimate through
--     craft_section_structure, in one transaction: all of it, or nothing. craft_convert itself is unchanged, and writes
--     one repeat line; a repeat of two or more rows (seed stitch) needs its lines saved with it.
--  2. craft_switch_back_plan and craft_switch_back (084's, same signatures and grants): the rows listed again take the
--     repeat's lines in turn. Before, every one took the first line's words.
--
-- Order: safe either way for the minutes between. The live app on 087 converts and switches back as before (it sends no
-- lines, and a one-line repeat lists the same words). The slice 4 app without 087 converts as before; a repeat with
-- lines or a typed estimate is refused whole, saying so.
--
-- Rollback: supabase/rollbacks/087_craft_convert_lines.down.sql drops the new function and puts 084's two bodies back
-- byte for byte. Sections converted with their lines stay as they are (084's functions read them).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Refuses, changing nothing, unless both Switch back functions are exactly 084's (or already 087's, so a second run is safe).
DO $$
DECLARE v_plan TEXT; v_back TEXT;
BEGIN
  SELECT md5(prosrc) INTO v_plan FROM pg_proc WHERE oid = to_regprocedure('public.craft_switch_back_plan(uuid,uuid)');
  SELECT md5(prosrc) INTO v_back FROM pg_proc WHERE oid = to_regprocedure('public.craft_switch_back(uuid,uuid,text)');
  IF v_plan IS NULL OR v_back IS NULL THEN
    RAISE EXCEPTION '087: 084 is not applied here; nothing was changed';
  END IF;
  IF v_plan NOT IN ('8a25a5e704aa61fa75735bb99f6f168d', 'bdde2be54406c0afc16edecacda484cb')
     OR v_back NOT IN ('4f4ff13e339db4607edffdd14703f0e6', '22f485a6b8ccbd8ec6e7d929f9ed3a9e') THEN
    RAISE EXCEPTION '087: a Switch back function is not the body this file was written against; nothing was changed';
  END IF;
END;
$$;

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
          COALESCE((SELECT l.words FROM craft_repeat_lines l WHERE l.segment_id = v_c.segment_id
            ORDER BY l.line OFFSET (v_rows + g - 1) % GREATEST((SELECT count(*) FROM craft_repeat_lines c WHERE c.segment_id = v_c.segment_id), 1) LIMIT 1), v_c.words), true)) ORDER BY g), '[]'::jsonb)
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
            COALESCE((SELECT l.words FROM craft_repeat_lines l WHERE l.segment_id = v_seg.id
              ORDER BY l.line OFFSET ((v_a->>'n')::int - 1) % GREATEST((SELECT count(*) FROM craft_repeat_lines c WHERE c.segment_id = v_seg.id), 1) LIMIT 1), ''), true),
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

CREATE OR REPLACE FUNCTION craft_convert_lines(p_user_id UUID, p_project_id UUID, p_choices JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_res JSONB;
  v_choice JSONB;
  v_done JSONB;
  v_changes JSONB;
  v_seen JSONB;
  v_saved JSONB;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF jsonb_typeof(p_choices) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'choices must be a list' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_choices) x WHERE jsonb_typeof(x) <> 'object') THEN
    RAISE EXCEPTION 'each choice must be an object' USING ERRCODE = '22023';
  END IF;
  -- craft_convert checks everything else, and refuses or is stale with nothing written.
  v_res := craft_convert(p_user_id, p_project_id,
    (SELECT COALESCE(jsonb_agg(x - 'lines' - 'estimate_repeats' ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(p_choices) WITH ORDINALITY t(x, o)));
  IF v_res->>'status' <> 'ok' THEN RETURN v_res; END IF;
  -- craft_convert answers in the order of the choices. Anything wrong from here on raises, so the whole call rolls back.
  FOR v_choice, v_done IN
    SELECT c.x, d.x FROM jsonb_array_elements(p_choices) WITH ORDINALITY c(x, o)
      JOIN jsonb_array_elements(v_res->'converted') WITH ORDINALITY d(x, o) USING (o) ORDER BY o LOOP
    v_changes := '{}'::jsonb;
    IF v_choice ? 'lines' THEN
      IF jsonb_typeof(v_choice->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(v_choice->'lines') = 0 THEN
        RAISE EXCEPTION 'the repeat needs at least one line' USING ERRCODE = '22023';
      END IF;
      v_changes := v_changes || jsonb_build_object('lines', v_choice->'lines');
    END IF;
    IF v_choice ? 'estimate_repeats' THEN
      v_changes := v_changes || jsonb_build_object('estimate_repeats', v_choice->'estimate_repeats');
    END IF;
    IF v_changes = '{}'::jsonb THEN CONTINUE; END IF;
    v_seen := craft_section_structure(p_user_id, (v_done->>'segment_id')::uuid, 'preview', v_changes);
    IF v_seen->>'status' <> 'ok' THEN
      RAISE EXCEPTION 'the repeat was not accepted: %', COALESCE(v_seen->'errors', v_seen->'message') USING ERRCODE = '22023';
    END IF;
    v_saved := craft_section_structure(p_user_id, (v_done->>'segment_id')::uuid, 'commit', v_changes, v_seen->>'fingerprint');
    IF v_saved->>'status' <> 'ok' THEN
      RAISE EXCEPTION 'CRAFT_BUSY: the section changed while saving; try again' USING ERRCODE = '40001';
    END IF;
  END LOOP;
  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION craft_convert_lines(UUID, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_convert_lines(UUID, UUID, JSONB) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
