-- 077: child tasks from the API (MCP task edits slice 2, Baseline task 2997fcb1; plan
-- baseline-plans/mcp-task-edits/PM-REVIEW.md #3). Brent 11/25: "Yes, split it"; a parent does NOT also wait
-- on its children (no waits-on links are made here).
--
-- Until now only Break into tasks (066) could write tasks.parent_task_id: 066's guard trigger refuses an
-- INSERT with a parent unless break_task_into_tasks set mission_control.break_umbrella_id for its own
-- transaction, and lets an UPDATE only clear the link. So create_task / update_task could not put a task
-- under a parent. This adds ONE guarded way to set, move or clear a task's parent, and keeps 066's rules
-- for every other write.
--
-- 1. set_task_parent(p_user_id, p_task_id, p_parent_task_id, p_check_only DEFAULT false, p_status DEFAULT NULL)
--    RETURNS JSONB.
--    SECURITY INVOKER (RLS applies; a signed-in user may only pass their own id), lock_timeout 5s.
--    Takes 062's lock protocol (task_date_cascade_lock: the per-user advisory lock that Break into tasks,
--    the cascade and the dependency loop guard also take, then the projects FOR SHARE, then the task and
--    the parent FOR NO KEY UPDATE), so two parent changes can't race into a loop and the parent can't be
--    deleted half-way. Then:
--    - p_parent_task_id NULL clears the link (066 already allows that).
--    - Refused, nothing written ({ ok: false, reason }):
--        not_found            the task isn't this user's (or doesn't exist)
--        self                 a task as its own parent
--        parent_not_found     the parent isn't one of the same user's tasks
--        loop                 the parent is the task itself or one of its children, grandchildren, ...
--        too_deep             the chain (top parent down to the deepest child) would pass 10 tasks
--        recurring_template   either side is a recurring template (Break refuses those as umbrellas too;
--                             generated instances never copy the link)
--        parent_closed        an open task under a Done / Missed / Parked parent (066's reason: a closed
--                             task can't grow open steps, it would stay closed and credited as finished)
--        break_step           a step made by Break into tasks (source_checklist_item_id set) may only sit
--                             under the task whose checklist row it came from (066: "the source row must
--                             be on that parent"); it can still be cleared
--    - The same parent again is { ok: true, changed: false } (no write).
--    - p_check_only: every check above, under the same locks, and no write (the PATCH route checks before
--      it saves its other fields, then sets the parent). p_status (check only; fix round 1): the status the
--      task WILL have once the same PATCH saves, so parent_closed judges the end state ({status: Done,
--      parent: <Done parent>} on an open task passes; {status: Planned, parent: <Done parent>} on a Done
--      task is refused before anything saves). NULL = the task's current status. A real write judges the
--      row as it is (p_status with p_check_only false is a 22023), and an unknown status is a 22023.
--    The move itself is one UPDATE of parent_task_id with the transaction-local setting
--    mission_control.set_task_parent = '<task id>><parent id>' (set right before, cleared right after;
--    no API request can set it, as with 066's setting). source_checklist_item_id is never written.
--
-- 2. tasks_guard_parent_task (066, replaced): 066's body unchanged, plus one allowed UPDATE: a new
--    non-null parent while that setting names exactly this task and this parent, with the same user, not
--    the task itself, the parent one of the same user's tasks, and source_checklist_item_id unchanged and
--    either empty or a row of the new parent. INSERT is untouched: a direct insert with a parent is still
--    refused, and Break into tasks still writes its steps exactly as before (its setting, its checks).
--
-- What does not change: no table, column, index or policy; no existing row is rewritten; Break into tasks
-- and its Undo keep their behaviour (Undo already refuses when a step moved or got children of its own,
-- through its fingerprint and step count). A task that already has children still can't be broken
-- (066's already_broken).
--
-- Deploy order: 077 BEFORE the app (the app calls set_task_parent). Rollback:
-- supabase/rollbacks/077_set_task_parent.down.sql (app first). Idempotent (CREATE OR REPLACE).

BEGIN;
SET LOCAL lock_timeout = '10s';

-- A local draft of 077 (before fix round 1) had a 4-argument set_task_parent; never on production.
DROP FUNCTION IF EXISTS set_task_parent(UUID, UUID, UUID, BOOLEAN);

CREATE OR REPLACE FUNCTION tasks_guard_parent_task()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.parent_task_id IS NULL AND NEW.source_checklist_item_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.parent_task_id IS NOT DISTINCT FROM OLD.parent_task_id
       AND (NEW.source_checklist_item_id IS NULL OR NEW.source_checklist_item_id IS NOT DISTINCT FROM OLD.source_checklist_item_id)
       AND NEW.user_id = OLD.user_id THEN
      RETURN NEW;
    END IF;
    IF NEW.parent_task_id IS NULL
       AND (NEW.source_checklist_item_id IS NULL OR NEW.source_checklist_item_id IS NOT DISTINCT FROM OLD.source_checklist_item_id)
       AND NEW.user_id = OLD.user_id THEN
      RETURN NEW;
    END IF;
    -- 077: set_task_parent moves this task under a new parent (it sets this for its own transaction).
    IF NEW.parent_task_id IS NOT NULL
       AND current_setting('mission_control.set_task_parent', true) = NEW.id::TEXT || '>' || NEW.parent_task_id::TEXT
       AND NEW.id = OLD.id
       AND NEW.user_id = OLD.user_id
       AND NEW.parent_task_id <> NEW.id
       AND NEW.source_checklist_item_id IS NOT DISTINCT FROM OLD.source_checklist_item_id
       AND EXISTS (SELECT 1 FROM public.tasks p WHERE p.id = NEW.parent_task_id AND p.user_id = NEW.user_id)
       AND (NEW.source_checklist_item_id IS NULL OR EXISTS (
         SELECT 1 FROM public.task_checklist_items i
          WHERE i.id = NEW.source_checklist_item_id AND i.task_id = NEW.parent_task_id AND i.user_id = NEW.user_id
       )) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a task''s umbrella can only be cleared, not changed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_parent_task_guard';
  END IF;

  -- INSERT: only break_task_into_tasks makes steps (it sets this for its own transaction).
  IF NEW.parent_task_id IS NULL
     OR current_setting('mission_control.break_umbrella_id', true) IS DISTINCT FROM NEW.parent_task_id::TEXT THEN
    RAISE EXCEPTION 'steps are made only by Break into tasks'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_parent_task_guard';
  END IF;

  IF NEW.parent_task_id = NEW.id THEN
    RAISE EXCEPTION 'a task can''t be its own umbrella'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_parent_task_guard';
  END IF;

  -- Same user's task (under RLS another user's row isn't even visible).
  IF NOT EXISTS (
    SELECT 1 FROM public.tasks p WHERE p.id = NEW.parent_task_id AND p.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'the umbrella task must be one of the same user''s tasks'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_parent_task_guard';
  END IF;

  IF NEW.source_checklist_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.task_checklist_items i
     WHERE i.id = NEW.source_checklist_item_id AND i.task_id = NEW.parent_task_id AND i.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'the source checklist row must be on the umbrella task'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_parent_task_guard';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION set_task_parent(
  p_user_id UUID,
  p_task_id UUID,
  p_parent_task_id UUID,
  p_check_only BOOLEAN DEFAULT false,
  p_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  -- At most this many tasks in one chain, from the top parent down to the deepest child.
  c_max_chain CONSTANT INTEGER := 10;
  v_locked UUID[];
  v_task public.tasks%ROWTYPE;
  v_parent public.tasks%ROWTYPE;
  v_old UUID;
  v_loop BOOLEAN;
  v_up INTEGER;
  v_down INTEGER;
  v_status TEXT;
BEGIN
  IF p_user_id IS NULL OR p_task_id IS NULL THEN
    RAISE EXCEPTION 'user id and task id are required' USING ERRCODE = '22023';
  END IF;
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'cannot change another user''s task' USING ERRCODE = '42501';
  END IF;
  IF p_status IS NOT NULL AND NOT COALESCE(p_check_only, false) THEN
    RAISE EXCEPTION 'p_status is only for a check (p_check_only true)' USING ERRCODE = '22023';
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('Backlog', 'Planned', 'In Progress', 'Blocked/Waiting', 'Parked', 'Missed', 'Done') THEN
    RAISE EXCEPTION 'unknown status' USING ERRCODE = '22023';
  END IF;
  IF p_parent_task_id IS NOT NULL AND p_parent_task_id = p_task_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'self');
  END IF;

  -- 062's lock protocol (advisory lock, projects FOR SHARE, then the task and the parent FOR NO KEY UPDATE).
  v_locked := public.task_date_cascade_lock(
    p_user_id,
    CASE WHEN p_parent_task_id IS NULL THEN ARRAY[p_task_id] ELSE ARRAY[p_task_id, p_parent_task_id] END,
    'all'
  );
  IF NOT (p_task_id = ANY (v_locked)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  SELECT * INTO v_task FROM public.tasks WHERE id = p_task_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  v_old := v_task.parent_task_id;
  -- The status parent_closed judges: the one the caller's PATCH will save (check only), else the row's own.
  v_status := COALESCE(p_status, v_task.status::TEXT);

  -- Clear (066 allows it already; a step keeps its source row id, so the pace forecast still counts the pair once).
  IF p_parent_task_id IS NULL THEN
    IF v_old IS NULL OR p_check_only THEN
      RETURN jsonb_build_object('ok', true, 'changed', v_old IS NOT NULL AND NOT p_check_only, 'check_only', p_check_only,
        'task_id', p_task_id, 'parent_task_id', NULL, 'previous_parent_task_id', v_old);
    END IF;
    UPDATE public.tasks SET parent_task_id = NULL WHERE id = p_task_id AND user_id = p_user_id;
    RETURN jsonb_build_object('ok', true, 'changed', true, 'check_only', false,
      'task_id', p_task_id, 'parent_task_id', NULL, 'previous_parent_task_id', v_old);
  END IF;

  IF NOT (p_parent_task_id = ANY (v_locked)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'parent_not_found');
  END IF;
  SELECT * INTO v_parent FROM public.tasks WHERE id = p_parent_task_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'parent_not_found');
  END IF;

  IF v_old IS NOT DISTINCT FROM p_parent_task_id THEN
    RETURN jsonb_build_object('ok', true, 'changed', false, 'check_only', p_check_only,
      'task_id', p_task_id, 'parent_task_id', p_parent_task_id, 'previous_parent_task_id', v_old);
  END IF;

  IF v_task.is_recurring_template OR v_parent.is_recurring_template THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'recurring_template');
  END IF;
  IF v_parent.status::TEXT IN ('Done', 'Missed', 'Parked') AND v_status NOT IN ('Done', 'Missed', 'Parked') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'parent_closed');
  END IF;
  IF v_task.source_checklist_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.task_checklist_items i
     WHERE i.id = v_task.source_checklist_item_id AND i.task_id = p_parent_task_id AND i.user_id = p_user_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'break_step');
  END IF;

  -- The parent and its parents, up to one past the cap (the walk always ends, even on bad data).
  WITH RECURSIVE up(id, parent_id, depth) AS (
    SELECT t.id, t.parent_task_id, 1 FROM public.tasks t WHERE t.id = p_parent_task_id AND t.user_id = p_user_id
    UNION ALL
    SELECT t.id, t.parent_task_id, up.depth + 1
      FROM public.tasks t JOIN up ON t.id = up.parent_id
     WHERE t.user_id = p_user_id AND up.depth <= c_max_chain
  )
  SELECT COALESCE(bool_or(up.id = p_task_id), false), COALESCE(max(up.depth), 0) INTO v_loop, v_up FROM up;
  IF v_loop THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'loop');
  END IF;

  -- The task and its children, grandchildren, ... (same bound).
  WITH RECURSIVE down(id, depth) AS (
    SELECT p_task_id, 1
    UNION ALL
    SELECT t.id, down.depth + 1
      FROM public.tasks t JOIN down ON t.parent_task_id = down.id
     WHERE t.user_id = p_user_id AND down.depth <= c_max_chain
  )
  SELECT max(down.depth) INTO v_down FROM down;
  IF v_up + v_down > c_max_chain THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_deep', 'max_chain', c_max_chain);
  END IF;

  IF p_check_only THEN
    RETURN jsonb_build_object('ok', true, 'changed', false, 'check_only', true,
      'task_id', p_task_id, 'parent_task_id', p_parent_task_id, 'previous_parent_task_id', v_old);
  END IF;

  PERFORM set_config('mission_control.set_task_parent', p_task_id::TEXT || '>' || p_parent_task_id::TEXT, true);
  UPDATE public.tasks SET parent_task_id = p_parent_task_id WHERE id = p_task_id AND user_id = p_user_id;
  PERFORM set_config('mission_control.set_task_parent', '', true);

  RETURN jsonb_build_object('ok', true, 'changed', true, 'check_only', false,
    'task_id', p_task_id, 'parent_task_id', p_parent_task_id, 'previous_parent_task_id', v_old);
END;
$$;

COMMENT ON FUNCTION set_task_parent(UUID, UUID, UUID, BOOLEAN, TEXT) IS
  'Child tasks (077): set, move or clear (NULL) a task''s parent_task_id under 062''s lock. Refuses another user''s parent, itself, a loop, a chain past 10 tasks, recurring templates, an open task under a closed parent and moving a Break into tasks step away from its source row''s task: {ok:false, reason}. p_check_only checks without writing; p_status (check only) is the status the caller will save.';

COMMENT ON COLUMN tasks.parent_task_id IS
  'The parent task (a child task / step). Written by break_task_into_tasks (066) and set_task_parent (077) only; any other UPDATE may only clear it. ON DELETE SET NULL.';

REVOKE ALL ON FUNCTION set_task_parent(UUID, UUID, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION set_task_parent(UUID, UUID, UUID, BOOLEAN, TEXT) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
