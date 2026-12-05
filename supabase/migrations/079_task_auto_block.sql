-- 079: auto-block on dependency (Baseline task 766ac120, "Auto-block 1/4").
--
-- Brent 11/6: "when a dependancy is added to a task if not already, the parent
-- task status should automatically update to block/waiting, and the waiting on
-- box should populate with the dependancy task name" ... "yea option a".
--
-- The agreed shape, points 1-3 (point 4, the Today Waiting rail fold, is app code):
--
-- 1. Block. A new ACTIVE task -> task link to a task that is not Done, on a waiting
--    task W that is Backlog, Planned or In Progress: W becomes Blocked/Waiting with
--    blocked_reason 'prerequisite', and waiting_on becomes the open item's title
--    ("Title + n more" when it waits on several open items). A waiting_on Brent
--    typed is never overwritten: it stays, and only status and reason change.
--    No change for: a Done/Parked/Missed W, a Done target, a W already
--    Blocked/Waiting that 079 did not block (Brent's own hold), recurring tasks
--    (template or instance: like 067 and the cascade, the automatic paths never
--    move a recurring task's status), and commitment links (point 1 names tasks;
--    a commitment still counts as something W waits on, below).
--    priority_score is recalculated on the new status (067's task_unblock_priority,
--    the app's recalculateTaskPriority rule). One task_status_transitions row and
--    one system comment that names no titles (FamCal-safe). 049's trigger stamps
--    follow_up_at as it does for any move into Blocked/Waiting; the stamp is
--    remembered so the restore can take it back.
--    FamCal: waiting_on is a FamCal field (FAMCAL_TASK_FIELDS). When W is
--    famcal_eligible and an open item is not (a work task, any commitment), its
--    title is written as "Another task" / "A commitment", 066's rule for words that
--    cross that boundary.
--
-- 2. Restore. When nothing W waits on is open any more (the last open item became
--    Done, or its link was removed or deleted), W goes back:
--    - status back to what it was before the block, and blocked_reason and
--      follow_up_at with it, only while W is still as 079 left it: Blocked/Waiting,
--      reason 'prerequisite', and waiting_on still 079's note (or Brent's earlier
--      note that 079 kept), or emptied. Brent's hand edits win (rule "his edit
--      wins"): a status he changed stays; a waiting_on he retyped means it now
--      waits on something else, so it stays Waiting (067's "Pill, but stay
--      Waiting" rule for the Done path);
--    - waiting_on is cleared only while it is still exactly the note 079 wrote;
--    - Done path: 067's task_unblock_process_waiter (replaced below) does it in the
--      same write as the pill, the due-date rule and its comment ("Moved from
--      Waiting back to In Progress."), and the 067 record now has the real prior
--      status as new_status, so 067's reopen Undo (within 7 days) puts W back to
--      Waiting; 079 then fills the note again and opens a new block record;
--    - removal path (a Remove, a deleted target, a re-pointed link): no pill and no
--      due-date change (067: a hand-removed link is not an unblock), one comment
--      when something changed;
--    - while other items stay open, 079's note follows them ("Title + n more"),
--      also when an item it waited on is reopened (fix round 1);
--    - a task Brent closes (Done, Parked, Missed) while 079 holds it gets no
--      write while closed (067's rule); when he reopens it and nothing it waits
--      on is open, trg_tasks_auto_block_reopen takes back 079's own note and the
--      reason 'prerequisite' in that same write (fix round 1), so un-parking it
--      shows no stale note;
--    - a reopen that puts the task back to Waiting always sets reason
--      'prerequisite' (fix round 1; the record keeps the reason from before);
--    - no 079 path ever writes a closed task (fix round 2: the note refresh
--      skips Done/Parked/Missed);
--    - a restore that leaves a status Brent changed by hand (Planned / In
--      Progress) still puts back the reason from before the block while it is
--      'prerequisite' (fix round 2; no comment for that alone).
--
-- 3. In the database. Every link write goes through task_dependencies, so the
--    trigger below covers the app's panel, MCP add_task_dependency /
--    remove_task_dependency, create_task blocked_by_task_id, Break into tasks'
--    "each step waits on the one before" (066) and any SQL. The Done path rides on
--    067's trigger, so the task API, MCP, FamCal, brief_item_transition and the
--    067 retry cron all restore the same way.
--
-- Records: task_auto_blocks (new): one row per block, at most one open row per
-- task (closed_at IS NULL): the status, reason, note and follow-up before the
-- block, the note 079 wrote (NULL when Brent's note was kept), the follow-up the
-- block stamped, and how it closed (done / removed / closed / superseded). Owner
-- SELECT; rows are written only by 079's functions and 067's waiter (RLS checks
-- the transaction-local mission_control.auto_block_writer or 067's
-- mission_control.unblock_writer, which no API request can set). It has a
-- foreign key to tasks (ON DELETE CASCADE), so Break into tasks' fingerprint and
-- Undo fence (066) cover it like every other row pointing at a step.
--
-- Lock order (067's): the link's target FOR SHARE (067's link trigger already took
-- it), then the waiting task FOR NO KEY UPDATE. The removal path locks only the
-- waiting task and reads targets without locks, so it can't deadlock with a Done
-- (target, then waiting task): whichever is second re-reads after the first
-- commits. Trigger order: AFTER triggers on one event fire by name, so
-- trg_task_dependencies_wait_sync runs after 067's
-- trg_task_dependencies_unblock_reblock (the pill is cleared as 'reblocked' first).
--
-- NO BACKFILL: applying 079 changes no existing task; only links written after it
-- block anything.
--
-- The functions: SECURITY INVOKER (RLS applies; the machine keys' service-role
-- client bypasses it and every statement is scoped by user_id), search_path
-- public, lock_timeout 5s on the trigger (a busy target or waiting task fails the
-- link write with 55P03, the add route's 503, like 067).
--
-- Deploy order: 079 before the app (the app's add/remove replies read the task
-- back). Rollback: supabase/rollbacks/079_task_auto_block.down.sql (puts back
-- 067's waiter; statuses and notes already written stay). Never re-run 067 after
-- 079 without re-applying 079 (067's CREATE OR REPLACE would put back its waiter).
-- Idempotent. Busy tables: SET LOCAL lock_timeout = '10s' (067's ship-script rule).

BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── 1. The block record ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS task_auto_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  blocked_at TIMESTAMPTZ NOT NULL,
  prior_status TEXT NOT NULL CHECK (prior_status IN ('Backlog', 'Planned', 'In Progress')),
  prior_blocked_reason TEXT,
  prior_waiting_on TEXT,
  filled_waiting_on TEXT,
  prior_follow_up_at TIMESTAMPTZ,
  block_follow_up_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  closed_reason TEXT CHECK (closed_reason IS NULL OR closed_reason IN ('done', 'removed', 'closed', 'superseded')),
  restored_status BOOLEAN,
  cleared_waiting_on BOOLEAN,
  -- The 067 unblock that restored it (task_unblocks.id), for the reopen Undo. No
  -- foreign key: a second relationship path is not needed and 067's rollback
  -- drops that table.
  unblock_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT task_auto_blocks_closed_has_reason CHECK ((closed_at IS NULL) = (closed_reason IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_task_auto_blocks_one_open
  ON task_auto_blocks(task_id)
  WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_task_auto_blocks_unblock
  ON task_auto_blocks(unblock_id)
  WHERE unblock_id IS NOT NULL;

COMMENT ON TABLE task_auto_blocks IS
  'Auto-block (079): one row per automatic Blocked/Waiting on a new task link: what the task was before (status, reason, note, follow-up) and the note 079 wrote, so the restore puts back only what is still 079''s. Written only by 079''s functions and 067''s waiter.';

REVOKE ALL ON task_auto_blocks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON task_auto_blocks TO authenticated, service_role;
ALTER TABLE task_auto_blocks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own task_auto_blocks" ON task_auto_blocks;
CREATE POLICY "Users can view own task_auto_blocks"
  ON task_auto_blocks FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Auto-block functions write own task_auto_blocks" ON task_auto_blocks;
CREATE POLICY "Auto-block functions write own task_auto_blocks"
  ON task_auto_blocks FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND (current_setting('mission_control.auto_block_writer', true) = 'on'
         OR current_setting('mission_control.unblock_writer', true) = 'on')
  );
DROP POLICY IF EXISTS "Auto-block functions update own task_auto_blocks" ON task_auto_blocks;
CREATE POLICY "Auto-block functions update own task_auto_blocks"
  ON task_auto_blocks FOR UPDATE
  USING (
    auth.uid() = user_id
    AND (current_setting('mission_control.auto_block_writer', true) = 'on'
         OR current_setting('mission_control.unblock_writer', true) = 'on')
  )
  WITH CHECK (
    auth.uid() = user_id
    AND (current_setting('mission_control.auto_block_writer', true) = 'on'
         OR current_setting('mission_control.unblock_writer', true) = 'on')
  );

-- ── 2. The note ───────────────────────────────────────────────────────────

-- "Title + n more": every ACTIVE link of the task whose target is not Done (a
-- Dropped commitment still blocks, as in 067), oldest link first. NULL when none.
-- FamCal-safe words when the task is famcal_eligible and the item is not.
CREATE OR REPLACE FUNCTION task_auto_block_text(p_user_id UUID, p_task_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_task tasks%ROWTYPE;
  v_visible BOOLEAN;
  v_first TEXT;
  v_count INT;
BEGIN
  SELECT * INTO v_task FROM public.tasks t WHERE t.id = p_task_id AND t.user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_visible := COALESCE(public.famcal_eligible(v_task), false);

  SELECT count(*)::INT, (array_agg(x.label ORDER BY x.created_at, x.id))[1]
    INTO v_count, v_first
    FROM (
      SELECT d.id, d.created_at,
             CASE
               WHEN d.depends_on_task_id IS NOT NULL THEN
                 CASE WHEN v_visible AND NOT COALESCE(public.famcal_eligible(bt), false) THEN 'Another task'
                      ELSE COALESCE(NULLIF(btrim(bt.title), ''), 'Another task') END
               ELSE
                 CASE WHEN v_visible THEN 'A commitment'
                      ELSE COALESCE(NULLIF(btrim(bc.title), ''), 'A commitment') END
             END AS label
        FROM public.task_dependencies d
        LEFT JOIN public.tasks bt ON bt.id = d.depends_on_task_id
        LEFT JOIN public.commitments bc ON bc.id = d.depends_on_commitment_id
       WHERE d.task_id = p_task_id
         AND d.user_id = p_user_id
         AND d.is_resolved = false
         AND COALESCE(bt.status::TEXT, bc.status::TEXT, '') <> 'Done'
    ) x;

  IF COALESCE(v_count, 0) = 0 THEN
    RETURN NULL;
  END IF;
  RETURN v_first || CASE WHEN v_count > 1 THEN ' + ' || (v_count - 1)::TEXT || ' more' ELSE '' END;
END;
$$;

-- ── 2b. Shared helpers (fix round 1) ──────────────────────────────────────

-- 079's own note follows what is still open ("Title + n more"). The caller holds
-- the task's row lock. Only on an open task, while the note is still exactly the
-- one 079 wrote and something is still open. Returns true when it wrote.
CREATE OR REPLACE FUNCTION task_auto_block_refresh_note(p_user_id UUID, p_task_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_rec task_auto_blocks%ROWTYPE;
  v_note TEXT;
  v_text TEXT;
BEGIN
  IF current_setting('mission_control.auto_block_writer', true) IS DISTINCT FROM 'on'
     AND current_setting('mission_control.unblock_writer', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'only the auto-block trigger and the unblock waiter call this' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_rec FROM public.task_auto_blocks b
   WHERE b.task_id = p_task_id AND b.user_id = p_user_id AND b.closed_at IS NULL;
  IF NOT FOUND OR v_rec.filled_waiting_on IS NULL THEN
    RETURN false;
  END IF;
  -- Fix round 2: never a closed task (Done, Parked, Missed): 067's rule, and a Done
  -- task's updated_at feeds the briefs' "done today". Its record stays open; the
  -- reopen trigger or the next settle handles it once the task is open again.
  SELECT t.waiting_on INTO v_note FROM public.tasks t
   WHERE t.id = p_task_id AND t.user_id = p_user_id
     AND t.status::TEXT IN ('Backlog', 'Planned', 'In Progress', 'Blocked/Waiting');
  IF NOT FOUND OR v_note IS DISTINCT FROM v_rec.filled_waiting_on THEN
    RETURN false;
  END IF;
  v_text := task_auto_block_text(p_user_id, p_task_id);
  IF v_text IS NULL OR v_text = v_note THEN
    RETURN false;
  END IF;
  UPDATE public.tasks SET waiting_on = v_text WHERE id = p_task_id AND user_id = p_user_id;
  UPDATE public.task_auto_blocks SET filled_waiting_on = v_text WHERE id = v_rec.id;
  RETURN true;
END;
$$;

-- A task Brent closed (Done, Parked, Missed) while 079 held it is his: nothing is
-- written to it while it stays closed (067's rule: no write, no comment; a Done
-- task's updated_at feeds the briefs' "done today"), and its block record stays
-- open. When he reopens it (any closed -> open status change) and nothing it waits
-- on is open any more, this BEFORE trigger takes back, in that same write, what is
-- still 079's: its note (exactly as written) and the reason 'prerequisite' (back to
-- the one before the block; kept when he reopens it straight into Blocked/Waiting),
-- and closes the record ('closed'). So un-parking shows no stale note (fix round 1).
-- Something still open: the record stays, the next Done/removal settles it.
CREATE OR REPLACE FUNCTION task_auto_block_on_reopen()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_rec task_auto_blocks%ROWTYPE;
  v_ours BOOLEAN;
  v_prev_writer TEXT;
BEGIN
  SELECT * INTO v_rec FROM public.task_auto_blocks b
   WHERE b.task_id = NEW.id AND b.user_id = NEW.user_id AND b.closed_at IS NULL;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF task_auto_block_text(NEW.user_id, NEW.id) IS NOT NULL THEN
    RETURN NEW;
  END IF;
  v_ours := v_rec.filled_waiting_on IS NOT NULL AND NEW.waiting_on IS NOT DISTINCT FROM v_rec.filled_waiting_on;
  IF v_ours THEN
    NEW.waiting_on := NULL;
  END IF;
  IF NEW.status::TEXT <> 'Blocked/Waiting' AND NEW.blocked_reason::TEXT IS NOT DISTINCT FROM 'prerequisite' THEN
    NEW.blocked_reason := v_rec.prior_blocked_reason::blocked_reason;
  END IF;
  v_prev_writer := current_setting('mission_control.auto_block_writer', true);
  PERFORM set_config('mission_control.auto_block_writer', 'on', true);
  UPDATE public.task_auto_blocks
     SET closed_at = now(), closed_reason = 'closed', restored_status = false, cleared_waiting_on = v_ours
   WHERE id = v_rec.id;
  PERFORM set_config('mission_control.auto_block_writer', COALESCE(v_prev_writer, ''), true);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tasks_auto_block_reopen ON tasks;
CREATE TRIGGER trg_tasks_auto_block_reopen
  BEFORE UPDATE OF status ON tasks
  FOR EACH ROW
  WHEN (OLD.status IN ('Done', 'Parked', 'Missed') AND NEW.status IN ('Backlog', 'Planned', 'In Progress', 'Blocked/Waiting'))
  EXECUTE FUNCTION task_auto_block_on_reopen();

-- ── 3. Block (a new link) ─────────────────────────────────────────────────

-- The waiting task, after a new active link. p_block: the link points at a task
-- (only task links block; a commitment link only refreshes 079's own note).
-- Called by the link trigger under mission_control.auto_block_writer, with the
-- target already locked. Returns 'blocked', 'refreshed' or 'none'.
CREATE OR REPLACE FUNCTION task_auto_block_apply(
  p_user_id UUID,
  p_task_id UUID,
  p_block BOOLEAN,
  p_now TIMESTAMPTZ
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_task tasks%ROWTYPE;
  v_rec task_auto_blocks%ROWTYPE;
  v_has_rec BOOLEAN;
  v_text TEXT;
  v_ours BOOLEAN;
  v_new_waiting TEXT;
  v_filled TEXT;
  v_prior_waiting TEXT;
  v_follow TIMESTAMPTZ;
  v_priority INT;
BEGIN
  IF current_setting('mission_control.auto_block_writer', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'only the auto-block trigger calls this' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_task
    FROM public.tasks t
   WHERE t.id = p_task_id AND t.user_id = p_user_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'none';
  END IF;
  IF COALESCE(v_task.is_recurring_template, false) OR v_task.recurring_template_id IS NOT NULL THEN
    RETURN 'none';
  END IF;
  IF v_task.status::TEXT NOT IN ('Backlog', 'Planned', 'In Progress', 'Blocked/Waiting') THEN
    RETURN 'none';
  END IF;

  v_text := task_auto_block_text(p_user_id, v_task.id);
  IF v_text IS NULL THEN
    RETURN 'none';
  END IF;

  SELECT * INTO v_rec FROM public.task_auto_blocks b WHERE b.task_id = v_task.id AND b.closed_at IS NULL;
  v_has_rec := FOUND;
  v_ours := v_has_rec AND v_rec.filled_waiting_on IS NOT NULL
    AND v_task.waiting_on IS NOT DISTINCT FROM v_rec.filled_waiting_on;

  IF v_task.status::TEXT = 'Blocked/Waiting' OR NOT p_block THEN
    -- Already waiting (079's block or Brent's own hold), or a commitment link:
    -- the status stays; only 079's own note follows the open items.
    IF v_ours AND v_task.waiting_on IS DISTINCT FROM v_text THEN
      UPDATE public.tasks SET waiting_on = v_text WHERE id = v_task.id;
      UPDATE public.task_auto_blocks SET filled_waiting_on = v_text WHERE id = v_rec.id;
      RETURN 'refreshed';
    END IF;
    RETURN 'none';
  END IF;

  -- Backlog / Planned / In Progress: block. A note Brent typed stays; 079's own
  -- note from an earlier block (he moved the task out of Waiting since) is replaced.
  IF NULLIF(btrim(COALESCE(v_task.waiting_on, '')), '') IS NULL OR v_ours THEN
    v_new_waiting := v_text;
    v_filled := v_text;
  ELSE
    v_new_waiting := v_task.waiting_on;
    v_filled := NULL;
  END IF;
  v_prior_waiting := CASE WHEN v_ours THEN v_rec.prior_waiting_on ELSE v_task.waiting_on END;
  v_priority := task_unblock_priority(
    p_user_id, v_task.base_priority, v_task.priority_score, v_task.title,
    v_task.stakeholder_mentions, 'Blocked/Waiting', v_task.due_at, p_now
  );

  UPDATE public.tasks
     SET status = 'Blocked/Waiting'::task_status,
         blocked_reason = 'prerequisite'::blocked_reason,
         waiting_on = v_new_waiting,
         priority_score = v_priority
   WHERE id = v_task.id
  RETURNING follow_up_at INTO v_follow;

  INSERT INTO public.task_status_transitions (user_id, task_id, from_status, to_status, transitioned_at)
  VALUES (p_user_id, v_task.id, v_task.status::TEXT, 'Blocked/Waiting', p_now);

  -- No titles (FamCal-safe).
  INSERT INTO public.task_comments (user_id, task_id, content, source)
  VALUES (
    p_user_id, v_task.id,
    'Moved to Waiting: it now waits on another task. It goes back to ' || v_task.status::TEXT
      || ' when everything it waits on is done or unlinked.',
    'system'
  );

  IF v_has_rec THEN
    -- A block from before Brent moved it out of Waiting by hand: that one is over.
    UPDATE public.task_auto_blocks
       SET closed_at = p_now, closed_reason = 'superseded', restored_status = false, cleared_waiting_on = false
     WHERE id = v_rec.id;
  END IF;

  INSERT INTO public.task_auto_blocks (
    user_id, task_id, blocked_at, prior_status, prior_blocked_reason, prior_waiting_on,
    filled_waiting_on, prior_follow_up_at, block_follow_up_at
  ) VALUES (
    p_user_id, v_task.id, p_now, v_task.status::TEXT, v_task.blocked_reason::TEXT, v_prior_waiting,
    v_filled, v_task.follow_up_at, v_follow
  );

  RETURN 'blocked';
END;
$$;

-- ── 4. Settle (a link removed, deleted or re-pointed) ─────────────────────

-- Lock the waiting task only (targets are read without locks; see the header).
-- Returns 'restored', 'refreshed', 'closed' or 'none'.
CREATE OR REPLACE FUNCTION task_auto_block_settle(
  p_user_id UUID,
  p_task_id UUID,
  p_now TIMESTAMPTZ
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_task tasks%ROWTYPE;
  v_rec task_auto_blocks%ROWTYPE;
  v_text TEXT;
  v_ours BOOLEAN;
  v_status_back BOOLEAN;
  v_reason_back BOOLEAN;
  v_new_status TEXT;
  v_new_reason TEXT;
  v_new_waiting TEXT;
  v_new_follow TIMESTAMPTZ;
  v_priority INT;
  v_comment TEXT;
BEGIN
  IF current_setting('mission_control.auto_block_writer', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'only the auto-block trigger calls this' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_task
    FROM public.tasks t
   WHERE t.id = p_task_id AND t.user_id = p_user_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'none';
  END IF;
  SELECT * INTO v_rec FROM public.task_auto_blocks b WHERE b.task_id = v_task.id AND b.closed_at IS NULL;
  IF NOT FOUND THEN
    RETURN 'none';
  END IF;

  IF v_task.status::TEXT NOT IN ('Backlog', 'Planned', 'In Progress', 'Blocked/Waiting') THEN
    -- Closed by Brent: nothing is written to it; the record stays open and
    -- trg_tasks_auto_block_reopen settles it if he reopens the task (fix round 1).
    RETURN 'none';
  END IF;

  v_ours := v_rec.filled_waiting_on IS NOT NULL AND v_task.waiting_on IS NOT DISTINCT FROM v_rec.filled_waiting_on;
  v_text := task_auto_block_text(p_user_id, v_task.id);
  IF v_text IS NOT NULL THEN
    IF v_ours AND v_task.waiting_on IS DISTINCT FROM v_text THEN
      UPDATE public.tasks SET waiting_on = v_text WHERE id = v_task.id;
      UPDATE public.task_auto_blocks SET filled_waiting_on = v_text WHERE id = v_rec.id;
      RETURN 'refreshed';
    END IF;
    RETURN 'none';
  END IF;

  -- Nothing it waits on is open: put back what is still 079's (header, 2).
  v_status_back := v_task.status::TEXT = 'Blocked/Waiting'
    AND v_task.blocked_reason::TEXT IS NOT DISTINCT FROM 'prerequisite'
    AND (NULLIF(btrim(COALESCE(v_task.waiting_on, '')), '') IS NULL
         OR v_task.waiting_on IS NOT DISTINCT FROM COALESCE(v_rec.filled_waiting_on, v_rec.prior_waiting_on));
  v_new_status := CASE WHEN v_status_back THEN v_rec.prior_status ELSE v_task.status::TEXT END;
  -- Fix round 2: a status Brent changed by hand (Planned / In Progress) stays his, but
  -- the reason 079 set goes back to the one before the block while it is still 079's.
  v_reason_back := NOT v_status_back
    AND v_task.status::TEXT <> 'Blocked/Waiting'
    AND v_task.blocked_reason::TEXT IS NOT DISTINCT FROM 'prerequisite'
    AND v_rec.prior_blocked_reason IS DISTINCT FROM 'prerequisite';
  v_new_reason := CASE WHEN v_status_back OR v_reason_back THEN v_rec.prior_blocked_reason ELSE v_task.blocked_reason::TEXT END;
  v_new_waiting := CASE WHEN v_ours THEN NULL ELSE v_task.waiting_on END;
  v_new_follow := CASE
    WHEN v_status_back AND v_task.follow_up_at IS NOT DISTINCT FROM v_rec.block_follow_up_at THEN v_rec.prior_follow_up_at
    ELSE v_task.follow_up_at END;

  IF v_status_back OR v_ours OR v_reason_back THEN
    v_priority := v_task.priority_score;
    IF v_status_back THEN
      v_priority := task_unblock_priority(
        p_user_id, v_task.base_priority, v_task.priority_score, v_task.title,
        v_task.stakeholder_mentions, v_new_status, v_task.due_at, p_now
      );
    END IF;

    UPDATE public.tasks
       SET status = v_new_status::task_status,
           blocked_reason = v_new_reason::blocked_reason,
           waiting_on = v_new_waiting,
           follow_up_at = v_new_follow,
           priority_score = v_priority
     WHERE id = v_task.id;

    v_comment := NULL;
    IF v_status_back THEN
      INSERT INTO public.task_status_transitions (user_id, task_id, from_status, to_status, transitioned_at)
      VALUES (p_user_id, v_task.id, v_task.status::TEXT, v_new_status, p_now);
      v_comment := 'Nothing it waits on is open any more, so it is back to ' || v_new_status || '.';
    ELSIF v_ours THEN
      v_comment := 'Nothing it waits on is open any more, so the Waiting on note was cleared.';
    END IF;
    -- (A reason put back alone gets no comment: nothing Brent sees changed.)
    IF v_comment IS NOT NULL THEN
      INSERT INTO public.task_comments (user_id, task_id, content, source)
      VALUES (p_user_id, v_task.id, v_comment, 'system');
    END IF;
  END IF;

  UPDATE public.task_auto_blocks
     SET closed_at = p_now, closed_reason = 'removed', restored_status = v_status_back, cleared_waiting_on = v_ours
   WHERE id = v_rec.id;
  RETURN CASE WHEN v_status_back OR v_ours OR v_reason_back THEN 'restored' ELSE 'closed' END;
END;
$$;

-- ── 5. The link trigger ───────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION task_auto_block_on_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_old_active BOOLEAN := TG_OP IN ('UPDATE', 'DELETE') AND NOT OLD.is_resolved;
  v_new_active BOOLEAN := TG_OP IN ('INSERT', 'UPDATE') AND NOT NEW.is_resolved;
  v_same BOOLEAN := false;
  v_target_done BOOLEAN;
  v_prev_writer TEXT;
  v_now TIMESTAMPTZ := now();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_same := OLD.task_id = NEW.task_id
      AND OLD.user_id = NEW.user_id
      AND OLD.depends_on_task_id IS NOT DISTINCT FROM NEW.depends_on_task_id
      AND OLD.depends_on_commitment_id IS NOT DISTINCT FROM NEW.depends_on_commitment_id;
  END IF;
  IF v_old_active AND v_new_active AND v_same THEN
    RETURN NULL;
  END IF;
  IF NOT v_old_active AND NOT v_new_active THEN
    RETURN NULL;
  END IF;

  v_prev_writer := current_setting('mission_control.auto_block_writer', true);
  PERFORM set_config('mission_control.auto_block_writer', 'on', true);

  -- The new link first (a re-pointed link keeps the block and only refreshes it).
  IF v_new_active THEN
    -- 067's order: the target FOR SHARE (already held from 067's link trigger),
    -- read from that lock, then the waiting task.
    IF NEW.depends_on_task_id IS NOT NULL THEN
      SELECT t.status::TEXT = 'Done' INTO v_target_done FROM public.tasks t WHERE t.id = NEW.depends_on_task_id FOR SHARE;
    ELSE
      SELECT c.status::TEXT = 'Done' INTO v_target_done FROM public.commitments c WHERE c.id = NEW.depends_on_commitment_id FOR SHARE;
    END IF;
    IF NOT COALESCE(v_target_done, false) THEN
      PERFORM task_auto_block_apply(NEW.user_id, NEW.task_id, NEW.depends_on_task_id IS NOT NULL, v_now);
    END IF;
  END IF;

  IF v_old_active THEN
    PERFORM task_auto_block_settle(OLD.user_id, OLD.task_id, v_now);
  END IF;

  PERFORM set_config('mission_control.auto_block_writer', COALESCE(v_prev_writer, ''), true);
  RETURN NULL;
END;
$$;

-- AFTER 067's trg_task_dependencies_unblock_reblock (AFTER triggers fire by name).
DROP TRIGGER IF EXISTS trg_task_dependencies_wait_sync ON task_dependencies;
CREATE TRIGGER trg_task_dependencies_wait_sync
  AFTER INSERT OR UPDATE OF is_resolved, task_id, depends_on_task_id, depends_on_commitment_id, user_id OR DELETE
  ON task_dependencies
  FOR EACH ROW
  EXECUTE FUNCTION task_auto_block_on_link();

-- ── 6. The Done path: 067's waiter, with the restore ──────────────────────
--
-- Same signature and rules as 067 (see 067's header, 3a/3b), plus:
-- a. unblock of a task with an open 079 block: the status goes back to the one
--    before the block (not 067's Planned) while it is still 079's (header, 2);
--    otherwise a Blocked/Waiting task stays Waiting with the pill; 079's note is
--    cleared; reason and follow-up go back with the status; the record closes
--    ('done', with the task_unblocks id). A closed task's record closes. Other
--    items still open: 079's note follows them.
-- b. reopen within 7 days that puts the status back to Waiting: 079's block comes
--    back (the note, if empty; reason 'prerequisite'; a new open record with the
--    same "before").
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
  -- 079
  v_ab task_auto_blocks%ROWTYPE;
  v_has_ab BOOLEAN := false;
  v_ab_status_back BOOLEAN := false;
  v_ab_ours BOOLEAN := false;
  v_new_reason TEXT;
  v_new_waiting TEXT;
  v_new_follow TIMESTAMPTZ;
  v_unblock_id UUID;
  v_text TEXT;
  v_fill BOOLEAN;
  v_follow TIMESTAMPTZ;
BEGIN
  IF current_setting('mission_control.unblock_writer', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'only the unblock trigger and retry call this' USING ERRCODE = '42501';
  END IF;

  -- Lock the waiting task BEFORE reading its links again (067's header, 3a).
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
      -- 079: nothing is written to a closed task (067's rule); its record stays open and
      -- trg_tasks_auto_block_reopen settles it if Brent reopens the task (fix round 1).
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

    SELECT * INTO v_ab FROM public.task_auto_blocks b WHERE b.task_id = v_task.id AND b.closed_at IS NULL;
    v_has_ab := FOUND;
    IF v_has_ab THEN
      v_ab_ours := v_ab.filled_waiting_on IS NOT NULL AND v_task.waiting_on IS NOT DISTINCT FROM v_ab.filled_waiting_on;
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
      -- 079: its own note follows what is still open ("Title + n more").
      IF v_ab_ours THEN
        v_text := task_auto_block_text(p_user_id, v_task.id);
        IF v_text IS NOT NULL AND v_text IS DISTINCT FROM v_task.waiting_on THEN
          UPDATE public.tasks SET waiting_on = v_text WHERE id = v_task.id;
          UPDATE public.task_auto_blocks SET filled_waiting_on = v_text WHERE id = v_ab.id;
        END IF;
      END IF;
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
    v_new_reason := v_task.blocked_reason::TEXT;
    v_new_waiting := v_task.waiting_on;
    v_new_follow := v_task.follow_up_at;
    IF NOT v_recurring THEN
      IF v_has_ab THEN
        -- 079 (header, 2): back to the status before the block while it is still 079's.
        v_ab_status_back := v_task.status::TEXT = 'Blocked/Waiting'
          AND v_task.blocked_reason::TEXT IS NOT DISTINCT FROM 'prerequisite'
          AND (NULLIF(btrim(COALESCE(v_task.waiting_on, '')), '') IS NULL
               OR v_task.waiting_on IS NOT DISTINCT FROM COALESCE(v_ab.filled_waiting_on, v_ab.prior_waiting_on));
        IF NOT v_ab_status_back
           AND v_task.status::TEXT <> 'Blocked/Waiting'
           AND v_task.blocked_reason::TEXT IS NOT DISTINCT FROM 'prerequisite'
           AND v_ab.prior_blocked_reason IS DISTINCT FROM 'prerequisite' THEN
          -- Fix round 2: a status Brent changed by hand stays; 079's reason goes back.
          v_new_reason := v_ab.prior_blocked_reason;
        END IF;
        IF v_ab_status_back THEN
          v_new_status := v_ab.prior_status;
          v_new_reason := v_ab.prior_blocked_reason;
          IF v_task.follow_up_at IS NOT DISTINCT FROM v_ab.block_follow_up_at THEN
            v_new_follow := v_ab.prior_follow_up_at;
          END IF;
        END IF;
        IF v_ab_ours THEN
          v_new_waiting := NULL;
        END IF;
      ELSIF v_task.status::TEXT = 'Blocked/Waiting'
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
           blocked_reason = v_new_reason::blocked_reason,
           waiting_on = v_new_waiting,
           follow_up_at = v_new_follow,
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
      v_comment := v_comment || CASE WHEN v_has_ab
        THEN ' Moved from Waiting back to ' || v_new_status || '.'
        ELSE ' Moved from Waiting to Planned.' END;
    ELSIF v_task.status::TEXT = 'Blocked/Waiting' AND NOT v_recurring THEN
      v_comment := v_comment || ' Still marked Waiting, since it also waits on something else.';
    END IF;
    IF v_ab_ours AND NOT v_status_changed THEN
      v_comment := v_comment || ' The Waiting on note it filled in was cleared.';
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
    )
    RETURNING id INTO v_unblock_id;

    IF v_has_ab THEN
      UPDATE public.task_auto_blocks
         SET closed_at = p_now, closed_reason = 'done', restored_status = v_ab_status_back,
             cleared_waiting_on = v_ab_ours, unblock_id = v_unblock_id
       WHERE id = v_ab.id;
    END IF;

  ELSE
    -- ── b. Reopen ──
    -- 079 (fix round 1): a task still blocked by 079 waits on the reopened item again,
    -- so 079's own note names it again ("Title + n more").
    PERFORM task_auto_block_refresh_note(p_user_id, v_task.id);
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

    -- 079 (b): back to Waiting after a 079 restore: the block comes back.
    IF v_status_back AND v_row.prior_status = 'Blocked/Waiting' THEN
      SELECT * INTO v_ab
        FROM public.task_auto_blocks b
       WHERE b.task_id = v_task.id AND b.unblock_id = v_row.id AND b.closed_reason = 'done'
       ORDER BY b.closed_at DESC
       LIMIT 1;
      IF FOUND AND NOT EXISTS (
        SELECT 1 FROM public.task_auto_blocks b WHERE b.task_id = v_task.id AND b.closed_at IS NULL
      ) THEN
        v_text := task_auto_block_text(p_user_id, v_task.id);
        IF v_text IS NOT NULL THEN
          SELECT * INTO v_task FROM public.tasks t WHERE t.id = p_waiting_id;
          v_fill := NULLIF(btrim(COALESCE(v_task.waiting_on, '')), '') IS NULL;
          UPDATE public.tasks
             SET waiting_on = CASE WHEN v_fill THEN v_text ELSE waiting_on END,
                 -- 079 blocks it, so the reason is 079's (fix round 1: a leftover reason
                 -- from an earlier hold made the next Done leave it Waiting); the
                 -- record keeps the reason from before the block.
                 blocked_reason = 'prerequisite'::blocked_reason
           WHERE id = v_task.id
          RETURNING follow_up_at INTO v_follow;
          INSERT INTO public.task_auto_blocks (
            user_id, task_id, blocked_at, prior_status, prior_blocked_reason, prior_waiting_on,
            filled_waiting_on, prior_follow_up_at, block_follow_up_at
          ) VALUES (
            p_user_id, v_task.id, p_now, v_ab.prior_status, v_ab.prior_blocked_reason,
            CASE WHEN v_fill THEN v_ab.prior_waiting_on ELSE v_task.waiting_on END,
            CASE WHEN v_fill THEN v_text END, v_ab.prior_follow_up_at, v_follow
          );
        END IF;
      END IF;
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

-- ── Grants ────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION task_auto_block_refresh_note(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION task_auto_block_refresh_note(UUID, UUID) TO authenticated, service_role;
REVOKE ALL ON FUNCTION task_auto_block_text(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION task_auto_block_text(UUID, UUID) TO authenticated, service_role;
REVOKE ALL ON FUNCTION task_auto_block_apply(UUID, UUID, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION task_auto_block_apply(UUID, UUID, BOOLEAN, TIMESTAMPTZ) TO authenticated, service_role;
REVOKE ALL ON FUNCTION task_auto_block_settle(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION task_auto_block_settle(UUID, UUID, TIMESTAMPTZ) TO authenticated, service_role;
REVOKE ALL ON FUNCTION task_unblock_process_waiter(TEXT, UUID, UUID, UUID, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION task_unblock_process_waiter(TEXT, UUID, UUID, UUID, BOOLEAN, TIMESTAMPTZ) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
