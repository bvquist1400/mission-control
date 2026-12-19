-- 082: brief Tomorrow / Move and plan days (baseline-redesign-v2 step 3, part 3).
--
-- Brent 12/17 (Q12, ship/planning-date-answers.md): the brief's Tomorrow moves the
-- plan, not the due date. Brent 12/18 (D1, option a): each task of a carry row
-- moves its PLAN when the picked day is on or before its due day (or it has no
-- due date); otherwise it moves its DUE DATE as Tomorrow always has (no later-
-- tasks review, no cascade) and its plan is cleared in the same write, so the
-- task sits on its new due day. A plan is never after the due day (Q2).
--
-- brief_item_transition (same signature, SECURITY INVOKER, search_path, grants,
-- locking and compare-and-set as 064; nothing else changes):
--   - a task update may carry plan_day (a YYYY-MM-DD day, or null to clear it);
--   - the row lock and read that 064 took for a due_at write are also taken for
--     a plan_day write and for an update that carries expect_due_at or
--     expect_plan_day (Undo);
--   - the prior_due entry 064 saves gains plan_day (the plan before the write)
--     and applied_plan_day (the plan as the write left it, after 081's rules).
--     It is saved for a due_at or a plan_day write; applied_due_at is the
--     unchanged due date when only the plan moved;
--   - Undo sends expect_plan_day beside expect_due_at. If the task's plan is no
--     longer the one the move left, the whole call is refused with SQLSTATE
--     MC082 and everything rolls back (064's MC064 still covers the due date).
--     A plan-only Undo sends expect_due_at without due_at, so a due date set
--     since is refused too;
--   - Tomorrow / Move send expect_task with every task: the fields the app's
--     plan-or-due choice read (due_at, plan_day, start_at, status,
--     is_recurring_template). They are compared under the same row lock; if any
--     differs, the task changed after the app read it, and the whole call is
--     refused with SQLSTATE MC82S and rolls back, so a choice is never applied
--     to a task it wasn't made for (fix round 1);
--   - an update with no write (only id and expectations: a task of a group the
--     brief refused because it can't hold a plan, or that task's Undo) writes
--     nothing to the task and saves no snapshot entry for it. With no
--     expectation either (the Undo of a refused task) the task may since have
--     been deleted: the move never touched it, so its absence doesn't block the
--     Undo of the tasks that did move (fix round 2). For the same reason the
--     item's created_task_id is written only by an Accept that has a task, so
--     055's ownership trigger (which re-checks every task_ids entry whenever an
--     UPDATE names created_task_id) no longer runs on other transitions;
--   - a task update may carry clear_unblock: true (a Recently unblocked row's
--     Keep, or a Tomorrow / Move that leaves the due date alone, so 067's
--     trigger won't clear the pill itself). The pill is cleared HERE, through
--     067's own clear_task_unblock(user, task, 'brief') (the same record and
--     reason as before), after the expect checks passed and in the same
--     transaction as the move: a refused or stale call (MC82S, any error, or a
--     row that changed state) leaves the pill, unblocked_at and the unblock
--     record exactly as they were (fix round 2, Codex P2-3);
--   - a call with task updates returns the snapshot it saved as 'applied'
--     (the plan as 081's rules left it), so the app reports what was applied.
-- Items saved before 082 have no plan keys: their Undo is 064's (due date only).
-- 081's triggers still run on every write here: the rules trigger (a due date
-- before the plan pulls it along; Parked clears it) and the plan log (source
-- from the API's x-baseline-plan-source header: 'user' from the brief page,
-- 'agent' from act_on_brief_items).
--
-- Idempotent (CREATE OR REPLACE). Rollback: supabase/rollbacks/082_brief_plan_day.down.sql
-- (064's exact function). Deploy order: 082 before the app (the app sends
-- plan_day and expect_plan_day; 064's function would ignore them, so a Tomorrow
-- would mark the card moved while the plan stays put).

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION brief_item_transition(
  p_user_id UUID,
  p_item_id UUID,
  p_expected_state TEXT,
  p_state TEXT,
  p_fields JSONB DEFAULT '{}'::jsonb,
  p_task JSONB DEFAULT NULL,
  p_task_updates JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_item brief_items%ROWTYPE;
  v_task_id UUID;
  v_inserted BOOLEAN := false;
  v_update JSONB;
  v_update_id UUID;
  v_updated UUID[] := '{}';
  v_due_at TIMESTAMPTZ;
  v_old_due TIMESTAMPTZ;
  v_old_plan DATE;
  v_old_start TIMESTAMPTZ;
  v_old_status TEXT;
  v_old_recurring BOOLEAN;
  v_expect JSONB;
  v_new_plan DATE;
  v_snapshot JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'brief item belongs to another user' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_item
  FROM brief_items
  WHERE id = p_item_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF v_item.state <> p_expected_state THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'conflict',
      'state', v_item.state,
      'created_task_id', v_item.created_task_id,
      'choice', v_item.choice
    );
  END IF;

  IF p_task IS NOT NULL THEN
    IF v_item.kind <> 'proposed_task' OR p_state <> 'accepted' THEN
      RAISE EXCEPTION 'only accepting a proposed_task creates a task' USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(p_task->'due_at') IS NOT NULL AND jsonb_typeof(p_task->'due_at') <> 'null' THEN
      IF jsonb_typeof(p_task->'due_at') <> 'string'
        OR (p_task->>'due_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$' THEN
        RAISE EXCEPTION 'p_task.due_at must be an ISO 8601 timestamp with an offset' USING ERRCODE = '22023';
      END IF;
      BEGIN
        v_due_at := (p_task->>'due_at')::timestamptz;
      EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_time_zone_displacement_value THEN
        RAISE EXCEPTION 'p_task.due_at must be a valid timestamp' USING ERRCODE = '22023';
      END;
    END IF;

    INSERT INTO tasks (
      user_id, title, description, status, task_type, base_priority, priority_score,
      estimated_minutes, estimate_source, needs_review, blocker, stakeholder_mentions,
      tags, source_type, source_url, external_source_system, external_source_id,
      owner, due_at
    )
    VALUES (
      p_user_id,
      p_task->>'title',
      p_task->>'description',
      'Backlog',
      'Task',
      COALESCE(ROUND((p_task->>'base_priority')::numeric)::int, 50),
      COALESCE(ROUND((p_task->>'priority_score')::numeric)::int, 50),
      30,
      'default',
      false,
      false,
      '{}',
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_task->'tags', '[]'::jsonb))),
      COALESCE(p_task->>'source_type', 'Meeting'),
      p_task->>'source_url',
      'eod_proposal',
      v_item.item_key,
      'brent',
      v_due_at
    )
    ON CONFLICT (user_id, external_source_system, external_source_id)
      WHERE external_source_id IS NOT NULL
      DO NOTHING
    RETURNING id INTO v_task_id;

    IF v_task_id IS NULL THEN
      SELECT id INTO v_task_id
      FROM tasks
      WHERE user_id = p_user_id
        AND external_source_system = 'eod_proposal'
        AND external_source_id = v_item.item_key;
    ELSE
      v_inserted := true;
    END IF;
  END IF;

  IF p_task_updates IS NOT NULL THEN
    IF v_item.kind NOT IN ('carry_over', 'carry_group') THEN
      RAISE EXCEPTION 'only carry items update tasks' USING ERRCODE = '22023';
    END IF;

    FOR v_update IN SELECT * FROM jsonb_array_elements(p_task_updates) LOOP
      v_update_id := (v_update->>'id')::uuid;
      IF NOT (v_update_id = ANY (v_item.task_ids)) THEN
        RAISE EXCEPTION 'task % is not part of this item', v_update_id USING ERRCODE = '22023';
      END IF;

      -- A due-date or plan write (Tomorrow, Move, or Undo) first reads the date and
      -- plan it is about to replace, under the row lock the UPDATE below would take anyway.
      --   - the old date and plan go into the snapshot saved with the item (below), so
      --     Undo can put them back exactly, including "no due date" / "no plan";
      --   - an update carrying expect_due_at or expect_plan_day (Undo) is refused, and
      --     the whole call rolls back, if the task's date (MC064) or plan (MC082) is
      --     no longer the one the move left. A plan-only Undo sends expect_due_at
      --     without due_at, so a due date set since is caught too.
      --   - a Tomorrow / Move carries expect_task, the fields the app's plan-or-due choice
      --     read; any difference means the task changed after that read (MC82S, all rolled back).
      IF (v_update ? 'due_at') OR (v_update ? 'plan_day')
        OR (v_update ? 'expect_due_at') OR (v_update ? 'expect_plan_day') OR (v_update ? 'expect_task') THEN
        SELECT due_at, plan_day, start_at, status::text, COALESCE(is_recurring_template, false)
        INTO v_old_due, v_old_plan, v_old_start, v_old_status, v_old_recurring
        FROM tasks
        WHERE id = v_update_id AND user_id = p_user_id
        FOR NO KEY UPDATE;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'task % no longer exists', v_update_id USING ERRCODE = 'P0002';
        END IF;

        IF (v_update ? 'expect_due_at')
          AND v_old_due IS DISTINCT FROM (v_update->>'expect_due_at')::timestamptz THEN
          RAISE EXCEPTION 'task % has a different due date than the move set; refusing to overwrite it', v_update_id
            USING ERRCODE = 'MC064';
        END IF;

        IF (v_update ? 'expect_plan_day')
          AND v_old_plan IS DISTINCT FROM (v_update->>'expect_plan_day')::date THEN
          RAISE EXCEPTION 'task % has a different plan day than the move left; refusing to overwrite it', v_update_id
            USING ERRCODE = 'MC082';
        END IF;

        IF v_update ? 'expect_task' THEN
          v_expect := v_update->'expect_task';
          IF jsonb_typeof(v_expect) IS DISTINCT FROM 'object'
            OR NOT (v_expect ?& ARRAY['due_at', 'plan_day', 'start_at', 'status', 'is_recurring_template']) THEN
            RAISE EXCEPTION 'expect_task must carry due_at, plan_day, start_at, status and is_recurring_template' USING ERRCODE = '22023';
          END IF;
          IF v_old_due IS DISTINCT FROM (v_expect->>'due_at')::timestamptz
            OR v_old_plan IS DISTINCT FROM (v_expect->>'plan_day')::date
            OR v_old_start IS DISTINCT FROM (v_expect->>'start_at')::timestamptz
            OR v_old_status IS DISTINCT FROM (v_expect->>'status')
            OR v_old_recurring IS DISTINCT FROM COALESCE((v_expect->>'is_recurring_template')::boolean, false) THEN
            RAISE EXCEPTION 'task % changed after the move was decided; refusing a stale move', v_update_id
              USING ERRCODE = 'MC82S';
          END IF;
        END IF;
      END IF;

      -- An update with nothing to write (a refused task of a group, its Undo, or a Keep) leaves the
      -- task alone. Its existence isn't required: a task with an expectation was already locked and
      -- read above (P0002 if gone), and one with none (the Undo of a refused task) was never moved.
      IF (v_update ? 'status') OR (v_update ? 'due_at') OR (v_update ? 'plan_day') OR (v_update ? 'priority_score') THEN
        UPDATE tasks SET
          status = CASE WHEN v_update ? 'status' THEN (v_update->>'status')::task_status ELSE status END,
          due_at = CASE WHEN v_update ? 'due_at' THEN (v_update->>'due_at')::timestamptz ELSE due_at END,
          plan_day = CASE WHEN v_update ? 'plan_day' THEN (v_update->>'plan_day')::date ELSE plan_day END,
          priority_score = CASE
            WHEN v_update ? 'priority_score' THEN ROUND((v_update->>'priority_score')::numeric)::int
            ELSE priority_score
          END
        WHERE id = v_update_id AND user_id = p_user_id
        RETURNING plan_day INTO v_new_plan;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'task % no longer exists', v_update_id USING ERRCODE = 'P0002';
        END IF;
      END IF;

      -- A Recently unblocked row's pill (Keep, or a move that leaves the due date alone): cleared in
      -- this transaction, after the checks above, with 067's own function (record and reason 'brief').
      -- Anything that refuses the call afterwards rolls this back too.
      IF (v_update->'clear_unblock') = 'true'::jsonb THEN
        PERFORM clear_task_unblock(p_user_id, v_update_id, 'brief');
      END IF;

      -- The snapshot: 064's entry, plus the plan before and the plan as the write
      -- left it (after 081's rules: a due date moved before the plan pulls it along).
      IF (v_update ? 'due_at') OR (v_update ? 'plan_day') THEN
        v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
          'id', v_update_id,
          'due_at', v_old_due,
          'applied_due_at', CASE WHEN v_update ? 'due_at' THEN (v_update->>'due_at')::timestamptz ELSE v_old_due END,
          'plan_day', v_old_plan,
          'applied_plan_day', v_new_plan
        ));
      END IF;
      v_updated := array_append(v_updated, v_update_id);
    END LOOP;

    -- All of the item's tasks, or none: a partial list is a caller bug.
    IF EXISTS (SELECT 1 FROM unnest(v_item.task_ids) AS t(id) WHERE NOT (t.id = ANY (v_updated))) THEN
      RAISE EXCEPTION 'every task of the item must be updated together' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE brief_items SET
    state = p_state,
    acted_at = CASE WHEN p_fields ? 'acted_at' THEN (p_fields->>'acted_at')::timestamptz ELSE acted_at END,
    dismissed_reason = CASE WHEN p_fields ? 'dismissed_reason' THEN p_fields->>'dismissed_reason' ELSE dismissed_reason END,
    dismissed_note = CASE WHEN p_fields ? 'dismissed_note' THEN p_fields->>'dismissed_note' ELSE dismissed_note END,
    choice = CASE WHEN p_fields ? 'choice' THEN p_fields->>'choice' ELSE choice END,
    -- Saved with the move itself (same transaction); cleared when the item reopens.
    prior_due = CASE
      WHEN p_state = 'open' THEN NULL
      WHEN p_state = 'deferred' AND jsonb_array_length(v_snapshot) > 0 THEN v_snapshot
      ELSE prior_due
    END
  WHERE id = p_item_id AND user_id = p_user_id;

  -- created_task_id is written only when Accept created or found a task. 055's ownership
  -- trigger fires on any UPDATE that names created_task_id, and re-checks every task_ids entry:
  -- naming it on every transition made the Undo of a partly refused group fail once the
  -- refused (never moved) task was deleted (fix round 2, Fable P3). The trigger still runs for
  -- every insert, every task_ids change and every Accept; no transition changes task_ids.
  IF v_task_id IS NOT NULL THEN
    UPDATE brief_items SET created_task_id = v_task_id
    WHERE id = p_item_id AND user_id = p_user_id;
  END IF;

  -- 082: with task updates, also what was applied (the snapshot entries, after 081's rules).
  RETURN jsonb_build_object(
    'ok', true,
    'state', p_state,
    'created_task_id', COALESCE(v_task_id, v_item.created_task_id),
    'task_inserted', v_inserted
  ) || CASE WHEN p_task_updates IS NOT NULL THEN jsonb_build_object('applied', v_snapshot) ELSE '{}'::jsonb END;
END;
$$;

REVOKE ALL ON FUNCTION brief_item_transition(UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION brief_item_transition(UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB) TO authenticated, service_role;

COMMIT;
