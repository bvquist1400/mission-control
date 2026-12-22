-- 085: Craft slice 2, Astra's counter: the quiet timer, the row gauge and the end of the old part-wide Fix count
-- (Baseline 416df858; prompts/build-craft-slice2.md, Part A; ship/craft-rules-draft.md rules 5 and 6 and slice plan
-- item 2; ship/craft-answers.md Q14–Q17 as recommended). Builds on 084 (live at c97dc8a); it does not redo or fork it.
-- Functions only: no table, column, constraint, index, trigger or policy changes.
--
-- Why a migration: 084 stores what a cut needs (ended_by, cut_minutes, break_minutes), but only a Next cuts
-- (craft_timer_cut). Nothing saves a sitting on pause, on a project switch or on coming back past the break time:
-- 074's craft_timer pause only banks seconds, and two calls from the app can't be one transaction.
--
-- What it adds or changes:
--  1. craft_timer_quiet(p_user_id, p_action, p_project_id, p_part_id, p_expected_version, p_client_key): the quiet
--     timer (rule 6). Actions start | pause | settle | switch, one transaction each, 074's lock order (the timer's project's
--     tasks in id order, its craft project, its pieces in id order, then the timer: craft_save_sitting's own order).
--     The sitting is saved through 084's craft_save_sitting (its timer path), so the rows it links, the corrections it
--     skips (rule 14) and the partway link are 074/084's own. A repeated key answers the first reply.
--  2. craft_set_row_gauge(p_user_id, p_project_id, p_rows_per_inch): the project's row gauge (084's column), so
--     craft_section_facts' so_far gives "about 16 in so far". NULL clears it; 0 < value ≤ 1000.
--  3. craft_rows (084's, same signature and grants): the old part-wide p_mode 'fix' is refused in plain words
--     ("Fix count works on one section now. …"); every other mode is 084's body byte for byte.
--  4. craft_partway_rounds(p_user_id, p_project_id): which round a quiet sitting's minutes belong to, when it was saved
--     with no row on an open measured section (fix round 1). A read; Pace adds the minutes to that round's speed.
-- 074's craft_timer stays as it is (the slice 1 app uses it while the new app deploys); the slice 2 screen never calls it.
--
-- Rollback: supabase/rollbacks/085_craft_quiet_timer.down.sql (roll the app back first). It drops the three functions and
-- puts 084's craft_rows back byte for byte. Every sitting 085 saved is an ordinary 084 sitting (an ended_by 084 already
-- allows) and every row gauge is 084's column, so nothing needs a kept table.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── 1. The quiet timer (rule 6; Q14–Q17) ────────────────────────────────────
-- One timer per user (071's craft_timers). p_client_key: the call's one-time key (1–180 characters, fresh per tap; a
-- retry sends the same one). The sitting a call saves carries it ('client:quiet:<key>'), so the same key again answers
-- that sitting and changes nothing more; a call that saves nothing only changes the timer, and its repeat finds the
-- timer already where the first left it (start: running here; pause: none; settle: nothing past the break).
--  * start: this project's timer already running → nothing changes. Another project's running timer → its sitting is
--    saved first (ended_by 'switch'; past its break time it is cut, 'break'), then this one starts. A paused timer
--    (slice 1's pause banks seconds) → saved first, ending at its paused_at ('pause'). Then a new timer starts on
--    p_part_id (else the screen's piece, craft_screen_part) at its current row.
--  * pause: this project's timer is saved now (ended_by 'pause') and cleared. Past the break time it ends at the last
--    tap + the break time instead ('break'), with the minutes after that kept as cut_minutes (craft_timer_cut's
--    arithmetic; only Add back gives them back). p_expected_version, when sent, must be the timer's version, else
--    'stale' and nothing changes. No timer on this project → 'none'.
--  * settle: this project's timer running past the break time (last tap + break < now) → saved as 'break' and
--    cleared; otherwise nothing. The screen sends it when it loads and when it is visible again (a GET never writes).
--  * switch (fix round 1): p_project_id is the project the knitter chose to open. A running timer on another project →
--    its sitting is saved ('switch', or 'break' past its break time), as start does, but no timer starts. A timer on
--    p_project_id, a paused one (slice 1's; start saves it) or none → nothing. Only a choice in the app sends it, never
--    a page that loads, refreshes or comes back.
-- The last tap is the latest row of the project's pieces ticked in this sitting, else when the sitting started or
-- resumed. The break time is craft_break_minutes' (the project's, by craft when unset, never under 3× the usual round
-- here); 0 ("only when I pause") never cuts.
-- Rows linked: what craft_save_sitting's timer path links (rows finished since the sitting began, never a correction).
-- Time but no finished round: on a listed (fixed) section the current round is linked partway (074's in-progress link).
-- On an open measured section, and on a finished piece, the minutes are saved with no row, whether or not the round has
-- a saved row (a − or an Undo leaves one): a link to an unticked round would stop Mark reached (084's in_sitting).
-- craft_partway_rounds gives those minutes to their round once it is finished. Under 1 minute with no finished round: nothing is saved (the timer still clears).
-- The sitting is saved on p_part_id when the timer is this project's, else the project's last tapped piece, else the
-- timer's. Replies: { status ok | none | stale, action, project_id, server_now, saved (the sitting, or null), timer
-- (craft_timer_state, or null), today_minutes (this project's minutes saved today, ET) }, plus duplicate: true.
CREATE OR REPLACE FUNCTION craft_timer_quiet(p_user_id UUID, p_action TEXT, p_project_id UUID, p_part_id UUID DEFAULT NULL,
  p_expected_version INTEGER DEFAULT NULL, p_client_key TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  c_tz CONSTANT TEXT := 'America/New_York';
  v_key TEXT := btrim(p_client_key);
  v_ref TEXT;
  v_session UUID := NULL;
  v_dup BOOLEAN := false;
  v_status TEXT := 'ok';
  v_seen craft_timers%ROWTYPE;
  v_had BOOLEAN;
  v_t craft_timers%ROWTYPE;
  v_found BOOLEAN;
  v_save BOOLEAN := false;
  v_start_new BOOLEAN := false;
  v_tasks UUID[];
  v_part craft_parts%ROWTYPE;
  v_pos JSONB;
  v_cur INTEGER;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_last TIMESTAMPTZ;
  v_break INTEGER;
  v_ended_by TEXT;
  v_end TIMESTAMPTZ := NULL;
  v_start TIMESTAMPTZ;
  v_secs INTEGER;
  v_minutes INTEGER;
  v_cut INTEGER := NULL;
  v_partway BOOLEAN;
  v_saved JSONB := NULL;
  v_new craft_parts%ROWTYPE;
  v_row INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_project_id IS NULL OR p_action IS NULL OR p_action NOT IN ('start', 'pause', 'settle', 'switch') THEN
    RAISE EXCEPTION 'project id and an action (start, pause, settle, switch) are required' USING ERRCODE = '22023';
  END IF;
  IF v_key IS NULL OR char_length(v_key) NOT BETWEEN 1 AND 180 THEN
    RAISE EXCEPTION 'a one-time key (1 to 180 characters) is required' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM craft_projects WHERE project_id = p_project_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF p_part_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM craft_parts WHERE id = p_part_id AND project_id = p_project_id AND user_id = p_user_id) THEN
    RAISE EXCEPTION 'CRAFT_PART_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  v_ref := 'client:quiet:' || v_key;
  -- The same call sent twice: the sitting it saved answers; nothing more happens.
  SELECT id INTO v_session FROM work_sessions WHERE user_id = p_user_id AND source_ref = v_ref;
  v_dup := v_session IS NOT NULL;

  IF NOT v_dup THEN
    -- What to do, from the timer as it is (read without a lock; checked again under the locks below).
    SELECT * INTO v_seen FROM craft_timers WHERE user_id = p_user_id;
    v_had := FOUND;
    IF p_action = 'start' THEN
      v_start_new := NOT (v_had AND v_seen.project_id = p_project_id AND v_seen.running_since IS NOT NULL);
      v_save := v_had AND v_start_new;
    ELSIF p_action = 'switch' THEN
      v_save := v_had AND v_seen.project_id <> p_project_id AND v_seen.running_since IS NOT NULL;
    ELSIF NOT v_had OR v_seen.project_id <> p_project_id THEN
      v_status := CASE WHEN p_action = 'pause' THEN 'none' ELSE 'ok' END;
    ELSIF p_action = 'pause' THEN
      IF p_expected_version IS NOT NULL AND p_expected_version <> v_seen.version THEN
        v_status := 'stale';
      ELSE
        v_save := true;
      END IF;
    ELSE
      v_save := v_seen.running_since IS NOT NULL;
    END IF;
  END IF;

  IF v_save THEN
    -- The piece the sitting is saved on: the screen's (this project's timer), else the project's last tapped piece,
    -- else the timer's, else its first.
    SELECT * INTO v_part FROM craft_parts WHERE user_id = p_user_id AND project_id = v_seen.project_id
      AND id = COALESCE(CASE WHEN v_seen.project_id = p_project_id THEN p_part_id END,
                        (SELECT c.active_part_id FROM craft_projects c WHERE c.project_id = v_seen.project_id AND c.user_id = p_user_id),
                        v_seen.part_id);
    IF NOT FOUND THEN
      SELECT * INTO v_part FROM craft_parts WHERE user_id = p_user_id AND project_id = v_seen.project_id ORDER BY sort_order, id LIMIT 1;
    END IF;
    IF p_action = 'settle' THEN
      -- Settle only when past the break time (checked again under the locks): most loads change nothing and lock nothing.
      SELECT GREATEST(v_seen.sitting_started_at, v_seen.running_since, max(i.completed_at)) INTO v_last
        FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
        WHERE cp.project_id = v_seen.project_id AND cp.user_id = p_user_id AND i.user_id = p_user_id AND i.is_done
          AND i.completed_at >= v_seen.sitting_started_at;
      v_break := CASE WHEN v_part.id IS NULL THEN 0
        ELSE craft_break_minutes(p_user_id, v_seen.project_id, v_part.id, craft_current_row(p_user_id, v_part.id, v_part.total_rows)) END;
      v_save := v_break > 0 AND v_last + make_interval(mins => v_break) < clock_timestamp();
    END IF;
  END IF;

  IF v_save THEN
    -- Locks, 074's order (craft_save_sitting's with the timer on another piece): every task of the timer's project's
    -- pieces in id order, the craft project, its pieces in id order, then the timer.
    SELECT COALESCE(array_agg(DISTINCT x), '{}'::uuid[]) INTO v_tasks FROM (
      SELECT i.task_id AS x FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
        WHERE cp.project_id = v_seen.project_id AND cp.user_id = p_user_id AND i.user_id = p_user_id
      UNION
      SELECT s.task_id FROM craft_segments s JOIN craft_parts cp ON cp.id = s.part_id
        WHERE cp.project_id = v_seen.project_id AND cp.user_id = p_user_id AND s.user_id = p_user_id AND s.task_id IS NOT NULL
    ) s;
    PERFORM work_sessions_lock_tasks(p_user_id, v_tasks);
    PERFORM 1 FROM craft_projects WHERE project_id = v_seen.project_id AND user_id = p_user_id FOR NO KEY UPDATE;
    PERFORM 1 FROM craft_parts WHERE project_id = v_seen.project_id AND user_id = p_user_id ORDER BY id FOR UPDATE;
    SELECT * INTO v_t FROM craft_timers WHERE user_id = p_user_id FOR UPDATE;
    v_found := FOUND;
    SELECT id INTO v_session FROM work_sessions WHERE user_id = p_user_id AND source_ref = v_ref;
    IF v_session IS NOT NULL THEN
      -- The same call, sent twice at once, finished while this one waited: answer with its sitting.
      v_dup := true;
      v_save := false;
      v_start_new := false;
    ELSIF NOT v_found OR v_t.project_id <> v_seen.project_id OR v_t.version <> v_seen.version THEN
      RAISE EXCEPTION 'CRAFT_BUSY: the timer changed while saving; try again' USING ERRCODE = '40001';
    END IF;
  END IF;

  IF v_save AND v_part.id IS NULL THEN
    -- A project with no piece left: nothing to save the time on.
    DELETE FROM craft_timers WHERE user_id = p_user_id;
    v_save := false;
  END IF;

  IF v_save THEN
    v_now := clock_timestamp();
    SELECT * INTO v_part FROM craft_parts WHERE id = v_part.id;
    v_cur := craft_current_row(p_user_id, v_part.id, v_part.total_rows);
    v_pos := craft_position(p_user_id, v_part.id);
    SELECT GREATEST(v_t.sitting_started_at, v_t.running_since, max(i.completed_at)) INTO v_last
      FROM task_checklist_items i JOIN craft_parts cp ON cp.id = i.craft_part_id
      WHERE cp.project_id = v_t.project_id AND cp.user_id = p_user_id AND i.user_id = p_user_id AND i.is_done
        AND i.completed_at >= v_t.sitting_started_at;
    v_break := craft_break_minutes(p_user_id, v_t.project_id, v_part.id, v_cur);
    v_ended_by := CASE WHEN v_t.running_since IS NOT NULL AND v_t.project_id <> p_project_id THEN 'switch' ELSE 'pause' END;
    IF v_t.running_since IS NOT NULL AND v_break > 0 AND v_last + make_interval(mins => v_break) < v_now THEN
      -- Past the break time: the sitting ends at the last tap + the break time; the rest is kept for Add back.
      v_end := v_last + make_interval(mins => v_break);
      v_ended_by := 'break';
      v_cut := floor(extract(epoch FROM v_now - v_end) / 60.0)::int;
    ELSIF p_action = 'settle' THEN
      -- A tap came in while this call waited: nothing to settle.
      v_save := false;
    END IF;
  END IF;

  IF v_save THEN
    v_end := COALESCE(v_end, CASE WHEN v_t.running_since IS NOT NULL THEN v_now ELSE COALESCE(v_t.paused_at, v_now) END);
    v_start := v_t.sitting_started_at - make_interval(secs => GREATEST(0, v_t.adjust_seconds));
    v_secs := craft_timer_elapsed(v_t.banked_seconds, v_t.adjust_seconds, v_t.running_since, v_end);
    v_minutes := LEAST(GREATEST(round(v_secs / 60.0)::int, 1), 1440, GREATEST(1, floor(extract(epoch FROM v_end - v_start) / 60.0)::int));
    -- The timer becomes a pause at the sitting's end, so craft_save_sitting's timer path ends the sitting there.
    IF v_t.running_since IS NOT NULL THEN
      UPDATE craft_timers SET banked_seconds = craft_timer_elapsed(banked_seconds, 0, running_since, v_end), running_since = NULL,
        paused_at = v_end, version = version + 1
        WHERE user_id = p_user_id RETURNING * INTO v_t;
    END IF;
    -- First as a sitting of the rounds finished in it. With none, that try is taken back whole (its savepoint) and the
    -- time is saved with the current round partway, or with no row; under a minute, not at all.
    BEGIN
      v_saved := craft_save_sitting(p_user_id, v_part.id, true, v_t.version, v_minutes, NULL, NULL, NULL, NULL,
        LEAST(v_cur - 1, v_part.total_rows), 0, v_cur, NULL, 'quiet:' || v_key, false);
      IF v_saved->>'status' = 'ok' AND COALESCE((v_saved->>'rows_linked')::int, 0) = 0 THEN
        RAISE EXCEPTION 'no round finished in this sitting' USING ERRCODE = 'CQ001';
      END IF;
    EXCEPTION WHEN SQLSTATE 'CQ001' THEN
      v_saved := NULL;
    END;
    IF v_saved IS NULL THEN
      IF v_secs < 60 THEN
        DELETE FROM craft_timers WHERE user_id = p_user_id;
      ELSE
        v_partway := NOT COALESCE((v_pos->>'finished')::boolean, false) AND NOT COALESCE((v_pos->>'virtual')::boolean, true)
          AND COALESCE(v_pos->>'kind', 'fixed') = 'fixed';
        v_saved := craft_save_sitting(p_user_id, v_part.id, true, v_t.version, v_minutes, NULL, NULL, NULL, NULL,
          LEAST(v_cur - 1, v_part.total_rows), 0, v_cur, NULL, 'quiet:' || v_key, v_partway);
      END IF;
    END IF;
    IF v_saved IS NOT NULL THEN
      IF v_saved->>'status' IS DISTINCT FROM 'ok' THEN
        RAISE EXCEPTION 'CRAFT_BUSY: the sitting could not be saved (%); try again', v_saved->>'status' USING ERRCODE = '40001';
      END IF;
      v_session := (v_saved->>'session_id')::uuid;
      UPDATE craft_sitting_details SET ended_by = v_ended_by, cut_minutes = v_cut WHERE session_id = v_session AND user_id = p_user_id;
    END IF;
  END IF;

  IF v_start_new THEN
    IF p_part_id IS NOT NULL THEN
      SELECT * INTO v_new FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
    ELSE
      SELECT * INTO v_new FROM craft_parts WHERE project_id = p_project_id AND user_id = p_user_id
        ORDER BY (id IS NOT DISTINCT FROM craft_screen_part(p_user_id, p_project_id)) DESC, sort_order, id LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'this project has no craft parts' USING ERRCODE = '22023';
      END IF;
    END IF;
    v_row := craft_current_row(p_user_id, v_new.id, v_new.total_rows);
    v_now := clock_timestamp();
    INSERT INTO craft_timers (user_id, project_id, part_id, sitting_started_at, running_since, paused_at, banked_seconds,
      adjust_seconds, start_row, start_quarter, version)
    VALUES (p_user_id, p_project_id, v_new.id, v_now, v_now, NULL, 0, 0, GREATEST(1, LEAST(v_row, v_new.total_rows)),
      CASE WHEN v_new.quarters AND v_new.quarter_row = v_row THEN v_new.quarter ELSE 0 END,
      COALESCE(v_t.version, v_seen.version, 0) + 1)
    ON CONFLICT (user_id) DO NOTHING;
    IF NOT FOUND THEN
      -- Another screen started a timer at the same moment: this one shows it.
      v_status := CASE WHEN EXISTS (SELECT 1 FROM craft_timers WHERE user_id = p_user_id AND project_id = p_project_id AND running_since IS NOT NULL)
        THEN 'ok' ELSE 'stale' END;
    END IF;
  END IF;

  v_now := clock_timestamp();
  RETURN jsonb_build_object('status', v_status, 'action', p_action, 'project_id', p_project_id, 'server_now', v_now,
    'saved', (SELECT jsonb_build_object('session_id', w.id, 'project_id', w.project_id,
        'project_name', (SELECT p.name FROM projects p WHERE p.id = w.project_id AND p.user_id = p_user_id), 'part_id', d.part_id, 'session_date', w.session_date,
        'minutes', w.minutes, 'started_at', w.started_at, 'ended_at', w.ended_at, 'ended_by', d.ended_by, 'cut_minutes', d.cut_minutes,
        'rows', (SELECT count(*) FROM work_session_items x WHERE x.session_id = w.id AND NOT x.in_progress),
        'partway', EXISTS (SELECT 1 FROM work_session_items x WHERE x.session_id = w.id AND x.in_progress))
      FROM work_sessions w LEFT JOIN craft_sitting_details d ON d.session_id = w.id
      WHERE w.id = v_session AND w.user_id = p_user_id),
    'timer', craft_timer_state(p_user_id, v_now),
    'today_minutes', (SELECT COALESCE(sum(s.minutes), 0) FROM work_sessions s
      WHERE s.user_id = p_user_id AND s.project_id = p_project_id AND s.session_date = (v_now AT TIME ZONE c_tz)::date))
    || CASE WHEN v_dup THEN jsonb_build_object('duplicate', true) ELSE '{}'::jsonb END;
END;
$$;

-- Fix round 1 (Codex P2-2, Fable P2): the round each quiet sitting saved with no row was spent on, once that round is
-- finished. A read: no link is stored, so nothing here can stop Mark reached, make up a round or change a count.
-- The sitting's details keep its place (to_row = the last row before the current one; 084 moves it with the rows), so
-- its section is the one holding to_row + 1. The round is the first one of that section knitted after the sitting ended
-- (never a correction: rule 14), and only while it is ticked and a saved sitting finished it; its units are that
-- sitting's, so this one adds minutes and no units, as a partway link does on a listed row. No row when:
--  * the sitting has rows of its own, or wasn't saved by craft_timer_quiet;
--  * no round of that section was knitted since (Mark reached, say): the minutes stay in the totals, with no speed;
--  * that round was finished with no sitting (the timer was off): it has no time of its own to add to;
--  * the place was ripped back since (craft_frog takes a listed row's partway link out the same way).
CREATE OR REPLACE FUNCTION craft_partway_rounds(p_user_id UUID, p_project_id UUID)
RETURNS TABLE (session_id UUID, item_id UUID)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  RETURN QUERY
  SELECT s.id, r.id
  FROM work_sessions s
  JOIN craft_sitting_details d ON d.session_id = s.id AND d.user_id = p_user_id
  JOIN craft_parts p ON p.id = d.part_id AND p.user_id = p_user_id AND p.project_id = p_project_id
  JOIN LATERAL (
    SELECT g.id, g.from_row, g.to_row FROM craft_segments g
    WHERE g.part_id = d.part_id AND g.user_id = p_user_id AND d.to_row + 1 BETWEEN g.from_row AND g.to_row
      -- Measured, or listed again by Switch back.
      AND (g.kind = 'measured' OR EXISTS (SELECT 1 FROM craft_conversions c WHERE c.segment_id = g.id AND c.user_id = p_user_id))
    ORDER BY g.sort_order, g.from_row, g.id LIMIT 1) sg ON true
  JOIN LATERAL (
    SELECT i.id FROM task_checklist_items i
    WHERE i.craft_part_id = d.part_id AND i.user_id = p_user_id AND i.craft_row BETWEEN sg.from_row AND sg.to_row
      AND i.is_done AND i.completed_at > COALESCE(s.ended_at, s.created_at) AND NOT craft_tick_is_correction(p_user_id, i.id)
    ORDER BY i.completed_at, i.craft_row LIMIT 1) r ON true
  WHERE s.user_id = p_user_id AND s.project_id = p_project_id AND s.source_ref LIKE 'client:quiet:%'
    AND NOT EXISTS (SELECT 1 FROM work_session_items w WHERE w.session_id = s.id)
    AND EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = r.id AND w.user_id = p_user_id AND NOT w.in_progress)
    AND NOT EXISTS (SELECT 1 FROM craft_frogs f WHERE f.part_id = d.part_id AND f.user_id = p_user_id
                    AND f.created_at > COALESCE(s.ended_at, s.created_at) AND f.from_row <= d.to_row + 1);
END;
$$;

-- ── 2. The row gauge (rule 3's measuring cue: "about 16 in so far") ──────────
-- The project's rows (or rounds) per inch: craft_section_facts' measure.so_far is the section's rows done ÷ this, to
-- one place. NULL clears it; otherwise more than 0 and at most 1000 (084's check on craft_projects.row_gauge).
CREATE OR REPLACE FUNCTION craft_set_row_gauge(p_user_id UUID, p_project_id UUID, p_rows_per_inch NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_rows_per_inch IS NOT NULL AND NOT (p_rows_per_inch > 0 AND p_rows_per_inch <= 1000) THEN
    RAISE EXCEPTION 'row gauge must be more than 0 and at most 1000 rows per inch' USING ERRCODE = '22023';
  END IF;
  UPDATE craft_projects SET row_gauge = p_rows_per_inch WHERE project_id = p_project_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'row_gauge', p_rows_per_inch);
END;
$$;

-- ── 3. The old part-wide Fix count is retired (carried from slice 1) ────────
-- 084's craft_rows with one change: p_mode 'fix' (074's part-wide Fix count) is refused before anything is read or
-- locked. Fix count… on the counter is mode 'correct' on one section (084's craft_count). Every other line is 084's.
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
  -- 085: the old part-wide Fix count (074's 'fix') is retired. Fix count… works on one section ('correct').
  IF p_mode = 'fix' THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'fix_retired', 'part_id', p_part_id,
      'message', 'Fix count works on one section now. Use Fix count… in the ⋯ menu. Nothing was changed.');
  END IF;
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
-- 084's grants on craft_rows are kept (CREATE OR REPLACE, same signature).

-- ── Rights ─────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION craft_timer_quiet(UUID, TEXT, UUID, UUID, INTEGER, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_set_row_gauge(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_partway_rounds(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_timer_quiet(UUID, TEXT, UUID, UUID, INTEGER, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_set_row_gauge(UUID, UUID, NUMERIC) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_partway_rounds(UUID, UUID) TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
