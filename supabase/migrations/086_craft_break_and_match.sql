-- 086: Craft slice 4, two functions (Baseline 416df858; prompts/build-craft-slice4-part2.md; Brent's yes, 12/22).
-- Functions only: no table, column, row, type, constraint, index, trigger or policy changes.
--
--  1. craft_break_minutes (084's, same signature and grants):
--     * F4: the "usual round" counts a sitting the timer ended at the break time up to its last tap, as
--       src/lib/work-sessions/speed-minutes.ts does for Pace; all of it once Add back is in effect. Before, the wait
--       after the last tap made the usual round, and so the break time itself, longer each time.
--     * F8: multiplies before it divides (three times a 25-minute round is 75 minutes, not 76).
--  2. craft_match (084's, same signature and grants): F7, a section's name is compared without its own piece's name in
--     front ("Mitten 1 · Hand: …" and "Mitten 2 · Hand: …" are the same section), the app's matchName.
--
-- Order: safe either way for the minutes between. The live app on 086 calls both as before; the slice 4 app on 085
-- (without 086) keeps 084's break time and is refused a match between prefixed names in plain words.
--
-- Rollback: supabase/rollbacks/086_craft_break_and_match.down.sql puts 084's two bodies back byte for byte. Matches
-- made under 086 stay (craft_unmatch, 084's, removes them).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Refuses, changing nothing, unless both functions are exactly 084's (or already 086's, so a second run is safe):
-- a body someone changed since is never overwritten.
DO $$
DECLARE v_break TEXT; v_match TEXT;
BEGIN
  SELECT md5(prosrc) INTO v_break FROM pg_proc WHERE oid = to_regprocedure('public.craft_break_minutes(uuid,uuid,uuid,integer)');
  SELECT md5(prosrc) INTO v_match FROM pg_proc WHERE oid = to_regprocedure('public.craft_match(uuid,uuid,uuid)');
  IF v_break IS NULL OR v_match IS NULL THEN
    RAISE EXCEPTION '086: 084 is not applied here; nothing was changed';
  END IF;
  IF v_break NOT IN ('28ef7bef245ddfab20ee5a06f979e3ae', '8dcfb7055358aef95a3dfa483ed65927')
     OR v_match NOT IN ('018603fb93888e8a7c23b85f594d755a', '958acb4bd30b5c17ae072c2174bb3f1b') THEN
    RAISE EXCEPTION '086: craft_break_minutes or craft_match is not the body this file was written against; nothing was changed';
  END IF;
END;
$$;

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
  -- 086 (F4, speed-minutes.ts's rule): a sitting the timer ended at the break time counts up to its last tap; the wait
  -- after it is not knitting, until Add back. With no tap left in it, it counts as it is.
  SELECT COALESCE(sum(CASE WHEN tap.at IS NULL THEN s.minutes
                           ELSE LEAST(s.minutes, GREATEST(1, round(extract(epoch FROM (tap.at - span.began))::numeric / 60))) END), 0) INTO v_min
    FROM work_sessions s
    CROSS JOIN LATERAL (SELECT COALESCE(s.started_at, s.ended_at - make_interval(mins => s.minutes)) AS began) AS span
    LEFT JOIN LATERAL (
      SELECT max(t.at) AS at FROM (
        SELECT i.completed_at AS at FROM task_checklist_items i JOIN craft_parts c ON c.id = i.craft_part_id AND c.user_id = p_user_id
          WHERE i.user_id = p_user_id AND c.project_id = p_project_id AND i.is_done AND i.completed_at BETWEEN span.began AND s.ended_at
        UNION ALL
        SELECT g.created_at FROM craft_counter_changes g
          WHERE g.user_id = p_user_id AND g.project_id = p_project_id AND g.kind IN ('next', 'minus', 'plus', 'fix')
            AND g.created_at BETWEEN span.began AND s.ended_at
      ) AS t
      WHERE (s.source_ref LIKE 'client:quiet:%' OR s.source_ref LIKE 'client:cut:%')
        AND EXISTS (SELECT 1 FROM craft_sitting_details d WHERE d.session_id = s.id AND d.user_id = p_user_id AND d.ended_by = 'break')
        AND NOT EXISTS (SELECT 1 FROM craft_counter_changes b WHERE b.user_id = p_user_id AND b.project_id = p_project_id
                        AND b.kind = 'add_back' AND b.undone_at IS NULL AND b.details->>'session_id' = s.id::text)
    ) AS tap ON true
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
    -- 086 (F8): three times the usual round, multiplied before divided (25 minutes gives 75, not 76).
    v_usual := CASE WHEN v_units > 0 AND v_here IS NOT NULL THEN 3 * v_min * v_here / v_units ELSE 3 * v_min / v_rows END;
  END IF;
  RETURN GREATEST(v_base, COALESCE(ceil(v_usual)::int, 0));
END;
$$;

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
  v_name TEXT; v_other TEXT; v_piece TEXT;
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
  -- 086 (F7, matchName in measured.ts): a section's name is compared without its own piece's name in front of it
  -- ("Mitten 1 · Hand" and "Mitten 2 · Hand" are both "hand").
  v_name := lower(btrim(v_seg.name));
  v_piece := lower(btrim(v_p.name));
  IF v_piece <> '' AND left(v_name, length(v_piece)) = v_piece AND substr(v_name, length(v_piece) + 1) ~ '^\s*[·:|–—-]\s*.' THEN
    v_name := regexp_replace(substr(v_name, length(v_piece) + 1), '^\s*[·:|–—-]\s*', '');
  END IF;
  v_other := lower(btrim(v_m.name));
  v_piece := lower(btrim(v_mp.name));
  IF v_piece <> '' AND left(v_other, length(v_piece)) = v_piece AND substr(v_other, length(v_piece) + 1) ~ '^\s*[·:|–—-]\s*.' THEN
    v_other := regexp_replace(substr(v_other, length(v_piece) + 1), '^\s*[·:|–—-]\s*', '');
  END IF;
  IF v_mp.project_id <> v_p.project_id OR v_m.part_id = v_seg.part_id OR v_other <> v_name THEN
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

COMMIT;
NOTIFY pgrst, 'reload schema';
