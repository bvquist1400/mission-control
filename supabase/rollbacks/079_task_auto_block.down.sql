-- Rollback for 079_task_auto_block.sql: drops the trigger
-- trg_task_dependencies_wait_sync with task_auto_block_on_link, the functions
-- task_auto_block_apply, task_auto_block_settle, task_auto_block_text,
-- task_auto_block_refresh_note, the trigger trg_tasks_auto_block_reopen with
-- task_auto_block_on_reopen, the
-- task_auto_blocks table (block records), and puts back 067's
-- task_unblock_process_waiter body exactly as 067 wrote it.
--
-- ORDER: roll the app back to a build without auto-block FIRST (its add/remove
-- replies read the task back, which still works, so this is a courtesy), then run
-- this.
--
-- Data: every status, reason, waiting_on, follow-up, priority, comment and
-- status-history row 079 wrote STAYS as it is (ordinary task data). Only the
-- record of what each block changed is lost, so a task still auto-blocked keeps
-- its Blocked/Waiting status and note after the rollback: when its last item is
-- done, 067's own rule applies (Blocked/Waiting with reason 'prerequisite' ->
-- Planned, the note stays); removing its last link changes nothing. Re-running is
-- safe.
--
-- Busy tables: same protection as 079 (10s lock timeout; re-run on 55P03).

BEGIN;

SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS trg_task_dependencies_wait_sync ON task_dependencies;
DROP FUNCTION IF EXISTS task_auto_block_on_link();
DROP FUNCTION IF EXISTS task_auto_block_apply(UUID, UUID, BOOLEAN, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS task_auto_block_settle(UUID, UUID, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS task_auto_block_refresh_note(UUID, UUID);
DROP TRIGGER IF EXISTS trg_tasks_auto_block_reopen ON tasks;
DROP FUNCTION IF EXISTS task_auto_block_on_reopen();
DROP FUNCTION IF EXISTS task_auto_block_text(UUID, UUID);
DROP TABLE IF EXISTS task_auto_blocks;

-- 067's waiter, verbatim (supabase/migrations/067_task_unblocks.sql, section 3).
CREATE OR REPLACE FUNCTION task_unblock_process_waiter(
  p_type TEXT,
  p_target_id UUID,
  p_user_id UUID,
  p_waiting_id UUID,
  p_entered_done BOOLEAN,
  p_now TIMESTAMPTZ
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_task tasks%ROWTYPE;
  v_row task_unblocks%ROWTYPE;
  v_open_blockers INT;
  v_waited_tasks UUID[];
  v_waited_commitments UUID[];
  v_recurring BOOLEAN;
  v_personal BOOLEAN;
  v_landing DATE;
  v_new_status TEXT;
  v_new_due TIMESTAMPTZ;
  v_status_changed BOOLEAN;
  v_due_changed BOOLEAN;
  v_new_priority INT;
  v_new_token UUID;
  v_comment TEXT;
  v_comment_id UUID;
  v_status_back BOOLEAN;
  v_due_back BOOLEAN;
  v_restore_priority INT;
BEGIN
  IF current_setting('mission_control.unblock_writer', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'only the unblock trigger and retry call this' USING ERRCODE = '42501';
  END IF;

  -- Lock the waiting task BEFORE reading its links again (see the header, 3a).
  SELECT * INTO v_task
    FROM public.tasks t
   WHERE t.id = p_waiting_id AND t.user_id = p_user_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'none';
  END IF;

  IF p_entered_done THEN
    -- ── a. Unblock ──
    IF v_task.status::TEXT NOT IN ('Backlog', 'Planned', 'In Progress', 'Blocked/Waiting') THEN
      RETURN 'none';
    END IF;
    IF v_task.unblocked_at IS NOT NULL THEN
      RETURN 'none';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.task_unblocks u WHERE u.task_id = v_task.id AND u.cleared_at IS NULL
    ) THEN
      RETURN 'none';
    END IF;

    -- Every active link must point at a Done item (a fresh read after the lock).
    SELECT count(*) INTO v_open_blockers
      FROM public.task_dependencies d
      LEFT JOIN public.tasks bt ON bt.id = d.depends_on_task_id
      LEFT JOIN public.commitments bc ON bc.id = d.depends_on_commitment_id
     WHERE d.task_id = v_task.id
       AND d.user_id = p_user_id
       AND d.is_resolved = false
       AND COALESCE(bt.status::TEXT, bc.status::TEXT, '') <> 'Done';
    IF v_open_blockers > 0 THEN
      RETURN 'none';
    END IF;

    SELECT COALESCE(array_agg(DISTINCT d.depends_on_task_id) FILTER (WHERE d.depends_on_task_id IS NOT NULL), '{}'),
           COALESCE(array_agg(DISTINCT d.depends_on_commitment_id) FILTER (WHERE d.depends_on_commitment_id IS NOT NULL), '{}')
      INTO v_waited_tasks, v_waited_commitments
      FROM public.task_dependencies d
     WHERE d.task_id = v_task.id AND d.user_id = p_user_id AND d.is_resolved = false;

    v_recurring := COALESCE(v_task.is_recurring_template, false) OR v_task.recurring_template_id IS NOT NULL;
    v_personal := 'personal' = ANY (COALESCE(v_task.tags, '{}'))
      OR EXISTS (
        SELECT 1 FROM public.projects p
         WHERE p.id = v_task.project_id AND p.user_id = p_user_id AND 'personal' = ANY (COALESCE(p.tags, '{}'))
      );
    v_landing := task_unblock_landing_date(p_now, v_personal);

    v_new_status := v_task.status::TEXT;
    v_new_due := v_task.due_at;
    IF NOT v_recurring THEN
      IF v_task.status::TEXT = 'Blocked/Waiting'
         AND (NULLIF(btrim(COALESCE(v_task.waiting_on, '')), '') IS NULL
              OR v_task.blocked_reason::TEXT IS NOT DISTINCT FROM 'prerequisite') THEN
        v_new_status := 'Planned';
      END IF;
      IF v_task.due_at IS NULL
         OR (v_task.due_at AT TIME ZONE 'America/New_York')::DATE < v_landing THEN
        v_new_due := task_unblock_end_of_day(v_landing);
      END IF;
    END IF;
    v_status_changed := v_new_status IS DISTINCT FROM v_task.status::TEXT;
    v_due_changed := v_new_due IS DISTINCT FROM v_task.due_at;

    -- Recalculated from the base and the real boosts, never by adding to the
    -- stored (clamped) score. Nothing changed: the score isn't touched.
    v_new_priority := v_task.priority_score;
    IF v_status_changed OR v_due_changed THEN
      v_new_priority := task_unblock_priority(
        p_user_id, v_task.base_priority, v_task.priority_score, v_task.title,
        v_task.stakeholder_mentions, v_new_status, v_new_due, p_now
      );
    END IF;

    UPDATE public.tasks
       SET status = v_new_status::task_status,
           due_at = v_new_due,
           priority_score = v_new_priority,
           unblocked_at = p_now
     WHERE id = v_task.id
    RETURNING due_change_id INTO v_new_token;

    IF v_status_changed THEN
      INSERT INTO public.task_status_transitions (user_id, task_id, from_status, to_status, transitioned_at)
      VALUES (p_user_id, v_task.id, v_task.status::TEXT, v_new_status, p_now);
    END IF;

    -- No titles, ever (FamCal-safe): only this task's own status and dates.
    v_comment := 'Now unblocked: everything it waited on is done.';
    IF v_status_changed THEN
      v_comment := v_comment || ' Moved from Waiting to Planned.';
    ELSIF v_task.status::TEXT = 'Blocked/Waiting' AND NOT v_recurring THEN
      v_comment := v_comment || ' Still marked Waiting, since it also waits on something else.';
    END IF;
    IF v_due_changed THEN
      IF v_task.due_at IS NULL THEN
        v_comment := v_comment || ' Due date set to ' || task_unblock_day_label(v_landing) || '.';
      ELSE
        v_comment := v_comment || ' Due date moved from '
          || task_unblock_day_label((v_task.due_at AT TIME ZONE 'America/New_York')::DATE)
          || ' to ' || task_unblock_day_label(v_landing) || '.';
      END IF;
    END IF;
    IF v_status_changed OR v_due_changed THEN
      v_comment := v_comment || ' Reopening what it waited on within 7 days puts this back.';
    END IF;

    INSERT INTO public.task_comments (user_id, task_id, content, source)
    VALUES (p_user_id, v_task.id, v_comment, 'system')
    RETURNING id INTO v_comment_id;

    INSERT INTO public.task_unblocks (
      user_id, task_id, blocker_type, blocker_task_id, blocker_commitment_id,
      waited_on_task_ids, waited_on_commitment_ids, unblocked_at, landing_date, is_recurring,
      prior_status, new_status, status_changed, prior_due_at, new_due_at, due_changed,
      new_due_change_id, prior_priority_score, new_priority_score, comment_id
    ) VALUES (
      p_user_id, v_task.id, p_type,
      CASE WHEN p_type = 'task' THEN p_target_id END,
      CASE WHEN p_type = 'commitment' THEN p_target_id END,
      v_waited_tasks, v_waited_commitments, p_now, v_landing, v_recurring,
      v_task.status::TEXT, v_new_status, v_status_changed, v_task.due_at, v_new_due, v_due_changed,
      CASE WHEN v_due_changed THEN v_new_token END, v_task.priority_score, v_new_priority, v_comment_id
    );

  ELSE
    -- ── b. Reopen ──
    -- (Every writer of a task's unblock rows holds the task's row lock, taken above.)
    SELECT * INTO v_row
      FROM public.task_unblocks u
     WHERE u.task_id = v_task.id AND u.user_id = p_user_id AND u.reverted_at IS NULL
     ORDER BY u.unblocked_at DESC, u.created_at DESC
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN 'none';
    END IF;

    IF v_row.unblocked_at <= p_now - INTERVAL '7 days' THEN
      -- Too old to undo: only the pill goes (it would contradict "Blocked by dependency").
      IF v_row.cleared_at IS NULL THEN
        UPDATE public.task_unblocks SET cleared_at = p_now, cleared_reason = 'reopened' WHERE id = v_row.id;
        UPDATE public.tasks SET unblocked_at = NULL WHERE id = v_task.id AND unblocked_at IS NOT NULL;
        RETURN 'changed';
      END IF;
      RETURN 'none';
    END IF;

    -- A closed task (Done, Parked, Missed) is Brent's: nothing on it changes and
    -- no comment lands on it. Only the bookkeeping closes (the row, and a pill
    -- if one is somehow left, so unblocked_at and the open row stay in step).
    IF v_task.status::TEXT NOT IN ('Backlog', 'Planned', 'In Progress', 'Blocked/Waiting') THEN
      UPDATE public.task_unblocks
         SET reverted_at = p_now, reverted_by_type = p_type, reverted_by_id = p_target_id,
             revert_status_restored = false, revert_due_restored = false,
             cleared_at = COALESCE(cleared_at, p_now),
             cleared_reason = COALESCE(cleared_reason, 'reopened')
       WHERE id = v_row.id;
      UPDATE public.tasks SET unblocked_at = NULL WHERE id = v_task.id AND unblocked_at IS NOT NULL;
      RETURN 'changed';
    END IF;

    -- Pill already gone (Brent acted) and the unblock changed nothing: just
    -- record the revert, no task write and no comment.
    IF v_row.cleared_at IS NOT NULL AND NOT v_row.status_changed AND NOT v_row.due_changed THEN
      UPDATE public.task_unblocks
         SET reverted_at = p_now, reverted_by_type = p_type, reverted_by_id = p_target_id,
             revert_status_restored = false, revert_due_restored = false
       WHERE id = v_row.id;
      RETURN 'changed';
    END IF;

    -- Compare-and-set, field by field (like the cascade's Undo).
    v_status_back := v_row.status_changed AND v_task.status::TEXT = v_row.new_status;
    v_due_back := v_row.due_changed
      AND v_task.due_change_id IS NOT DISTINCT FROM v_row.new_due_change_id
      AND v_task.due_at IS NOT DISTINCT FROM v_row.new_due_at;

    v_restore_priority := v_task.priority_score;
    IF (v_status_back OR v_due_back) THEN
      IF v_status_back = v_row.status_changed AND v_due_back = v_row.due_changed
         AND v_task.priority_score IS NOT DISTINCT FROM v_row.new_priority_score THEN
        v_restore_priority := COALESCE(v_row.prior_priority_score, v_task.priority_score);
      ELSE
        v_restore_priority := task_unblock_priority(
          p_user_id, v_task.base_priority, v_task.priority_score, v_task.title, v_task.stakeholder_mentions,
          CASE WHEN v_status_back THEN v_row.prior_status ELSE v_task.status::TEXT END,
          CASE WHEN v_due_back THEN v_row.prior_due_at ELSE v_task.due_at END,
          p_now
        );
      END IF;
    END IF;

    UPDATE public.tasks
       SET status = CASE WHEN v_status_back THEN v_row.prior_status::task_status ELSE status END,
           due_at = CASE WHEN v_due_back THEN v_row.prior_due_at ELSE due_at END,
           priority_score = v_restore_priority,
           unblocked_at = NULL
     WHERE id = v_task.id;

    IF v_status_back THEN
      INSERT INTO public.task_status_transitions (user_id, task_id, from_status, to_status, transitioned_at)
      VALUES (p_user_id, v_task.id, v_row.new_status, v_row.prior_status, p_now);
    END IF;

    v_comment := CASE WHEN v_row.cleared_at IS NULL
      THEN 'Something it waited on was reopened, so it is no longer marked Now unblocked.'
      ELSE 'Something it waited on was reopened.' END;
    IF v_status_back THEN
      v_comment := v_comment || ' Back to Waiting.';
    END IF;
    IF v_due_back THEN
      IF v_row.prior_due_at IS NULL THEN
        v_comment := v_comment || ' Due date cleared again.';
      ELSE
        v_comment := v_comment || ' Due date back to '
          || task_unblock_day_label((v_row.prior_due_at AT TIME ZONE 'America/New_York')::DATE) || '.';
      END IF;
    END IF;
    IF (v_row.status_changed AND NOT v_status_back) OR (v_row.due_changed AND NOT v_due_back) THEN
      v_comment := v_comment || ' Its status or due date changed since, so that was left as it is.';
    END IF;

    INSERT INTO public.task_comments (user_id, task_id, content, source)
    VALUES (p_user_id, v_task.id, v_comment, 'system')
    RETURNING id INTO v_comment_id;

    UPDATE public.task_unblocks
       SET reverted_at = p_now,
           reverted_by_type = p_type,
           reverted_by_id = p_target_id,
           revert_status_restored = v_status_back,
           revert_due_restored = v_due_back,
           revert_comment_id = v_comment_id,
           cleared_at = COALESCE(cleared_at, p_now),
           cleared_reason = COALESCE(cleared_reason, 'reopened')
     WHERE id = v_row.id;
  END IF;

  RETURN 'changed';
END;
$$;

REVOKE ALL ON FUNCTION task_unblock_process_waiter(TEXT, UUID, UUID, UUID, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION task_unblock_process_waiter(TEXT, UUID, UUID, UUID, BOOLEAN, TIMESTAMPTZ) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
