-- 081: plan days (baseline-redesign-v2 step 3, parts 1 + 2).
--
-- Brent 12/17 answered the 16 planning-date questions (all as recommended;
-- pm/builds/baseline-redesign-v2/ship/planning-date-answers.md): "Plan for" is
-- the day he means to work on a task, "Due" is the day he promised it. They
-- are two separate things: moving the plan never moves the due date, never
-- moves a task that waits on this one, and is never counted as late.
--
-- 1. tasks.plan_day DATE NULL: a plain New York calendar day (Q2), no time.
--    No default and no backfill, so every task keeps sitting on its due day
--    until a plan is set (Q1): on day one nothing on the board moves. The name
--    is deliberately not planned_* or plan_date (the Planned status and
--    plans.plan_date already mean other things). A partial index on
--    (user_id, plan_day) serves the board's "planned in this week" read.
--
-- 2. trg_tasks_plan_day_rules: BEFORE INSERT OR UPDATE OF due_at, start_at,
--    plan_day, status, is_recurring_template, only while a plan is set. It
--    keeps the plan rules true whatever path writes the row (the API, the
--    cascade functions and their Undo 061/062, 067's unblock move, the
--    brief's brief_item_transition, the FamCal key, any SQL), which is why it
--    is a trigger and not app code (063 uses a trigger for the same reason):
--      * the due date moved to an ET day before the plan: the plan moves to
--        that day (Q4, rule 5). A later due date never touches the plan;
--      * a start date that makes the task multi-day (start ET day before the
--        due ET day): the plan is cleared (Q7, rule 8);
--      * a Parked task holds no plan (Q16; every park path: the board, the
--        panel, POST /api/tasks/park, MCP park_task, FamCal);
--      * a task moved to the Backlog with no date holds no plan (Q16): an
--        UPDATE that leaves it Backlog with no due date when it was not
--        before (status moved to Backlog, or its date cleared there). Every
--        path (the board's Move to…, MCP / API PATCH, the brief). Not when
--        the same UPDATE sets the plan itself (Park's Undo of an undated
--        Backlog task puts its plan back that way; a caller that names a plan
--        keeps it), and not for the due-date Undo's own write that puts
--        back "no due date" on a task already in the Backlog (the app marks
--        062's Undo call with the x-baseline-due-undo header; a status move
--        into the Backlog clears even then). A Backlog task without a date
--        can still be planned afterwards on purpose (Q5);
--      * a repeating task's pattern holds no plan (Q6, rule 7).
--    It changes plan_day only. The API refuses each of these up front
--    (a plan after the due day, in the past, on a multi-day task, a Parked
--    task or a pattern), so for API writes the trigger only ever pulls a plan
--    along with a due date or clears it.
--
-- 3. task_plan_moves: an append-only log, one row per change of
--    tasks.plan_day per transaction, modelled on 080's task_due_moves: the
--    task, its owner, the plan before and after (either may be NULL), when
--    (clock_timestamp()), the transaction (xact_id), a source and a reason.
--    One row per task per transaction (a later change in the same transaction
--    carries that row on to the newest day; back to where it began removes
--    it). Owner SELECT only; nobody inserts, updates or deletes through the
--    API. The foreign key to tasks is ON DELETE CASCADE (a deleted task takes
--    its rows); there is no key to auth.users (like 080, so the write never
--    waits on the user's row).
--      * source: 'database' when another trigger made the change (067's
--        unblock move pulling the plan along), else the request header
--        x-baseline-plan-source that the API sets on its own writes ('user'
--        for a signed-in session, 'agent' for the AI assistant's machine
--        keys / MCP, 'famcal' for the FamCal key; the task PATCH, Park,
--        repeat, and the date-change Undo / switch / Try again functions),
--        else the request's JWT role ('authenticated', 'service_role'), else
--        'sql'. Informational only (it labels a history line "agent"; it
--        grants nothing).
--      * reason: 'plan' (set, moved or cleared directly; also the plan the
--        due-date Undo puts back, see below), 'due_earlier' (the
--        due date moved before it and pulled it along), 'multi_day' (a start
--        date made the task multi-day), 'parked', 'backlog' (moved to the
--        Backlog with no date), 'repeat_pattern'.
--
-- 4. trg_tasks_plan_moves: AFTER UPDATE ON tasks FOR EACH ROW WHEN the plan
--    actually changed. Deliberately NOT "AFTER UPDATE OF plan_day": a column
--    trigger fires only when the column is in the UPDATE's SET list, and
--    changes made by a BEFORE trigger (the pull-along and clears in 2.) are
--    not considered, so they would never be logged. Never on INSERT (creating
--    a task with a plan is not a move). The write never fails the task update
--    and never waits: the same protections as 080 (its own exception block, a
--    WARNING and no row on failure; the log locked ROW EXCLUSIVE NOWAIT;
--    lock_timeout 50ms on the function and, after one give-up, the rest of
--    that transaction's plan changes are not attempted). SECURITY DEFINER with
--    a fixed search_path, so the API roles need no write rights on the log.
--
-- Undo (Q4, rule 5: "the same Undo puts both back"): the date-change Undo
-- (POST /api/tasks/[id]/date-cascade, MCP undo_date_cascade) finds the plan
-- this change pulled along (the newest task_plan_moves row is 'due_earlier'
-- and shares its transaction with the newest task_due_moves row, which is the
-- change being undone) and, once 062's function has put the due date back,
-- calls restore_pulled_plan (section 5): under the task lock, plan_day only,
-- while the plan and the restored due date (NULL too) are unchanged and that
-- 'due_earlier' row is still the newest plan move, so a later re-plan is never
-- overwritten; logged here as 'plan'; nothing cascades.

-- Untouched: 080's due-move trigger fires only AFTER UPDATE OF due_at, so a
-- plan-only write never reaches it; 062's due_change_id token changes only
-- when due_at changes; 067's "Now unblocked" pill clears only on a due-date or
-- status change; priority is computed from the due date only. FamCal's field
-- lists don't include plan_day (Q14): it can't read or write a plan.
--
-- Rollback: supabase/rollbacks/081_task_plan_day.down.sql (drops both
-- triggers, the three functions, the log, the index and the column; every plan and
-- every plan move is lost; due dates are untouched). Order: the app that
-- reads/writes plan_day must be rolled back first (it selects and PATCHes the
-- column). Deploy order: 081 before the app.

BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── 1. The column ───────────────────────────────────────────────────────

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS plan_day DATE;

COMMENT ON COLUMN tasks.plan_day IS
  '081: the New York day the owner plans to work on the task (NULL = sits on its due day). Never after the due ET day, never on a multi-day task, a Parked task or a repeating pattern (trg_tasks_plan_day_rules). Moving it never moves due_at or any other task.';

CREATE INDEX IF NOT EXISTS idx_tasks_user_plan_day ON tasks(user_id, plan_day) WHERE plan_day IS NOT NULL;

-- ── 2. The rules ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION tasks_plan_day_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_due DATE;
  v_start DATE;
  v_due_undo BOOLEAN := false;
BEGIN
  IF NEW.plan_day IS NULL THEN
    RETURN NEW;
  END IF;

  -- A Parked task (Q16) or a repeating pattern (Q6) holds no plan.
  IF NEW.status = 'Parked' OR NEW.is_recurring_template THEN
    NEW.plan_day := NULL;
    RETURN NEW;
  END IF;

  -- Moved to the Backlog with no date (Q16): the plan goes with the date. Only
  -- on the move itself, so an undated Backlog task can be planned afterwards,
  -- and only when the same UPDATE doesn't set the plan itself: an Undo that
  -- puts a plan back (Park's Undo of an undated Backlog task sends status
  -- Backlog + its plan) or a caller that names a plan keeps that plan.
  -- Not for the due-date Undo's own write either: 062's Undo putting back "no
  -- due date" on a task that was already in the Backlog is not a Backlog
  -- action (Q4 + Q5: the same Undo puts the plan back). The app marks that call
  -- with the x-baseline-due-undo header; it only skips the date-cleared half
  -- (a status move into the Backlog always clears).
  IF TG_OP = 'UPDATE' AND NEW.status = 'Backlog' AND NEW.due_at IS NULL
     AND (OLD.status IS DISTINCT FROM 'Backlog' OR OLD.due_at IS NOT NULL)
     AND NEW.plan_day IS NOT DISTINCT FROM OLD.plan_day THEN
    IF OLD.status = 'Backlog' THEN
      BEGIN
        v_due_undo := COALESCE(NULLIF(current_setting('request.headers', true), '')::json ->> 'x-baseline-due-undo', '') = '1';
      EXCEPTION WHEN OTHERS THEN
        v_due_undo := false;
      END;
    END IF;
    IF NOT v_due_undo THEN
      NEW.plan_day := NULL;
      RETURN NEW;
    END IF;
  END IF;

  v_due := CASE WHEN NEW.due_at IS NULL THEN NULL ELSE (NEW.due_at AT TIME ZONE 'America/New_York')::date END;
  v_start := CASE WHEN NEW.start_at IS NULL THEN NULL ELSE (NEW.start_at AT TIME ZONE 'America/New_York')::date END;

  -- A multi-day task (start ET day before the due ET day) has no plan (Q7): its start says when work begins.
  IF v_start IS NOT NULL AND v_due IS NOT NULL AND v_start < v_due THEN
    NEW.plan_day := NULL;
    RETURN NEW;
  END IF;

  -- Never after the due day (Q2): a due date moved before the plan pulls the plan along (Q4).
  IF v_due IS NOT NULL AND v_due < NEW.plan_day THEN
    NEW.plan_day := v_due;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION tasks_plan_day_rules() IS
  '081: keeps tasks.plan_day on or before the due ET day (pulls it along when the due date moves earlier) and clears it on a multi-day task, a Parked task, a repeating pattern and a move to the Backlog with no date. Changes plan_day only.';

DROP TRIGGER IF EXISTS trg_tasks_plan_day_rules ON tasks;
CREATE TRIGGER trg_tasks_plan_day_rules
  BEFORE INSERT OR UPDATE OF due_at, start_at, plan_day, status, is_recurring_template ON tasks
  FOR EACH ROW
  WHEN (NEW.plan_day IS NOT NULL)
  EXECUTE FUNCTION tasks_plan_day_rules();

-- ── 3. The plan log ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS task_plan_moves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  old_plan_day DATE,
  new_plan_day DATE,
  moved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  source TEXT NOT NULL DEFAULT 'sql',
  reason TEXT NOT NULL DEFAULT 'plan'
    CONSTRAINT task_plan_moves_reason_check CHECK (reason IN ('plan', 'due_earlier', 'multi_day', 'parked', 'backlog', 'repeat_pattern')),
  xact_id BIGINT NOT NULL DEFAULT (pg_current_xact_id()::text::bigint)
);

COMMENT ON TABLE task_plan_moves IS
  '081: one row per change of tasks.plan_day per transaction (old/new day, when, source, reason, transaction), written only by trg_tasks_plan_moves; append-only to everyone else, owner SELECT.';

CREATE INDEX IF NOT EXISTS idx_task_plan_moves_task_moved ON task_plan_moves(task_id, moved_at);
CREATE INDEX IF NOT EXISTS idx_task_plan_moves_user_moved ON task_plan_moves(user_id, moved_at);

ALTER TABLE task_plan_moves ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own task_plan_moves" ON task_plan_moves;
CREATE POLICY "Users can view own task_plan_moves"
  ON task_plan_moves FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Only the plan-move trigger writes task_plan_moves" ON task_plan_moves;
CREATE POLICY "Only the plan-move trigger writes task_plan_moves"
  ON task_plan_moves FOR INSERT WITH CHECK (false);
DROP POLICY IF EXISTS "task_plan_moves is append-only (no update)" ON task_plan_moves;
CREATE POLICY "task_plan_moves is append-only (no update)"
  ON task_plan_moves FOR UPDATE USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS "task_plan_moves is append-only (no delete)" ON task_plan_moves;
CREATE POLICY "task_plan_moves is append-only (no delete)"
  ON task_plan_moves FOR DELETE USING (false);

REVOKE ALL ON task_plan_moves FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON task_plan_moves TO authenticated, service_role;

-- ── 4. The log trigger ──────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION task_plan_moves_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '50ms'
AS $$
DECLARE
  v_source TEXT := 'sql';
  v_header TEXT;
  v_reason TEXT := 'plan';
  v_xact BIGINT;
  v_row UUID;
  v_first_old DATE;
  v_old_due DATE;
  v_new_due DATE;
  v_old_start DATE;
  v_new_start DATE;
BEGIN
  -- Who: another trigger (067's unblock move) first, then the API's own header, then the JWT role.
  BEGIN
    IF pg_trigger_depth() > 1 THEN
      v_source := 'database';
    ELSE
      v_header := lower(NULLIF(current_setting('request.headers', true), '')::json ->> 'x-baseline-plan-source');
      IF v_header IN ('user', 'agent', 'famcal') THEN
        v_source := v_header;
      ELSE
        v_source := COALESCE(NULLIF(left(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 40), ''), 'sql');
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_source := 'sql';
  END;

  -- Why: the rule that changed it (trg_tasks_plan_day_rules), else a direct plan change.
  BEGIN
    v_old_due := CASE WHEN OLD.due_at IS NULL THEN NULL ELSE (OLD.due_at AT TIME ZONE 'America/New_York')::date END;
    v_new_due := CASE WHEN NEW.due_at IS NULL THEN NULL ELSE (NEW.due_at AT TIME ZONE 'America/New_York')::date END;
    v_old_start := CASE WHEN OLD.start_at IS NULL THEN NULL ELSE (OLD.start_at AT TIME ZONE 'America/New_York')::date END;
    v_new_start := CASE WHEN NEW.start_at IS NULL THEN NULL ELSE (NEW.start_at AT TIME ZONE 'America/New_York')::date END;
    -- A pattern first: making a task repeat also parks it (the recur route), and the pattern is why.
    IF NEW.plan_day IS NULL AND NEW.is_recurring_template AND NOT OLD.is_recurring_template THEN
      v_reason := 'repeat_pattern';
    ELSIF NEW.plan_day IS NULL AND NEW.status = 'Parked' AND OLD.status IS DISTINCT FROM 'Parked' THEN
      v_reason := 'parked';
    ELSIF NEW.plan_day IS NULL
      AND v_new_start IS NOT NULL AND v_new_due IS NOT NULL AND v_new_start < v_new_due
      AND NOT (v_old_start IS NOT NULL AND v_old_due IS NOT NULL AND v_old_start < v_old_due) THEN
      v_reason := 'multi_day';
    ELSIF NEW.plan_day IS NULL AND NEW.status = 'Backlog' AND NEW.due_at IS NULL
      AND (OLD.due_at IS NOT NULL OR OLD.status IS DISTINCT FROM 'Backlog') THEN
      v_reason := 'backlog';
    ELSIF NEW.plan_day IS NOT NULL AND OLD.plan_day IS NOT NULL AND NEW.plan_day < OLD.plan_day
      AND v_new_due IS NOT NULL AND v_new_due IS DISTINCT FROM v_old_due AND v_new_due = NEW.plan_day THEN
      v_reason := 'due_earlier';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_reason := 'plan';
  END;

  -- A lock already given up on in this transaction: don't try again (one give-up per transaction, as 080).
  IF current_setting('task_plan_moves.lock_failed', true) = 'on' THEN
    RAISE WARNING 'task_plan_moves: plan change of task % not recorded (SQLSTATE 55P03)', NEW.id;
    RETURN NULL;
  END IF;

  BEGIN
    -- Never wait for the log: a lock held or queued on it fails here at once (55P03).
    LOCK TABLE task_plan_moves IN ROW EXCLUSIVE MODE NOWAIT;
    v_xact := pg_current_xact_id()::text::bigint;
    -- One row per task per transaction: a later change in the same transaction
    -- carries that row on to the newest day; back to where it began = no move.
    UPDATE task_plan_moves SET new_plan_day = NEW.plan_day, reason = v_reason, source = v_source
      WHERE task_id = NEW.id AND xact_id = v_xact
      RETURNING id, old_plan_day INTO v_row, v_first_old;
    IF v_row IS NULL THEN
      INSERT INTO task_plan_moves (user_id, task_id, old_plan_day, new_plan_day, source, reason, xact_id)
      VALUES (NEW.user_id, NEW.id, OLD.plan_day, NEW.plan_day, v_source, v_reason, v_xact);
    ELSIF v_first_old IS NOT DISTINCT FROM NEW.plan_day THEN
      DELETE FROM task_plan_moves WHERE id = v_row;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '55P03' THEN
      PERFORM set_config('task_plan_moves.lock_failed', 'on', true);
    END IF;
    RAISE WARNING 'task_plan_moves: plan change of task % not recorded (SQLSTATE %)', NEW.id, SQLSTATE;
  END;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION task_plan_moves_record() IS
  '081: logs a tasks.plan_day change into task_plan_moves (source, reason), one row per task per transaction; never raises; never waits on the log (NOWAIT); any other lock is given up after 50 ms and later changes in the same transaction are then skipped; a skipped or failed write is a WARNING, no row, and the update goes on.';

REVOKE ALL ON FUNCTION task_plan_moves_record() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tasks_plan_day_rules() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_tasks_plan_moves ON tasks;
CREATE TRIGGER trg_tasks_plan_moves
  AFTER UPDATE ON tasks
  FOR EACH ROW
  WHEN (OLD.plan_day IS DISTINCT FROM NEW.plan_day)
  EXECUTE FUNCTION task_plan_moves_record();

-- ── 5. Putting back a plan a due date pulled (the due-date Undo, Q4) ──────
-- The app's due-date Undo restores the due date through 062's
-- undo_task_date_cascade, then calls this to put back the plan that change
-- pulled earlier. It locks the task, and puts the plan back only while the
-- task still has the pulled plan and the restored due date (NULL matches NULL:
-- an undated task, Q5) AND the newest task_plan_moves row is still the one the
-- pull wrote (p_move_id): a re-plan since, even one that lands back on the
-- same day, has a newer row and is never overwritten. Changes plan_day only
-- (logged 'plan' by trg_tasks_plan_moves, user or agent from the API's
-- header); never due_at or another task, so nothing cascades. SECURITY
-- INVOKER: a session only reaches its own tasks and log rows (RLS).

CREATE OR REPLACE FUNCTION restore_pulled_plan(
  p_user_id UUID,
  p_task_id UUID,
  p_move_id UUID,
  p_from DATE,
  p_to DATE,
  p_due_at TIMESTAMPTZ
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_plan DATE;
  v_due TIMESTAMPTZ;
  v_latest UUID;
  v_new DATE;
BEGIN
  SELECT plan_day, due_at INTO v_plan, v_due
    FROM tasks WHERE id = p_task_id AND user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found', 'plan_day', NULL);
  END IF;
  IF v_plan IS DISTINCT FROM p_from OR v_due IS DISTINCT FROM p_due_at THEN
    RETURN jsonb_build_object('status', 'changed', 'plan_day', v_plan);
  END IF;
  -- Read after the lock: a plan change committed before it has its log row by now.
  SELECT id INTO v_latest
    FROM task_plan_moves WHERE task_id = p_task_id AND user_id = p_user_id
    ORDER BY moved_at DESC, id DESC
    LIMIT 1;
  IF v_latest IS DISTINCT FROM p_move_id THEN
    RETURN jsonb_build_object('status', 'changed', 'plan_day', v_plan);
  END IF;
  UPDATE tasks SET plan_day = p_to
    WHERE id = p_task_id AND user_id = p_user_id
    RETURNING plan_day INTO v_new;
  RETURN jsonb_build_object('status', CASE WHEN v_new IS NOT DISTINCT FROM p_to THEN 'restored' ELSE 'changed' END, 'plan_day', v_new);
END;
$$;

COMMENT ON FUNCTION restore_pulled_plan(UUID, UUID, UUID, DATE, DATE, TIMESTAMPTZ) IS
  '081: the due-date Undo puts back the plan its change pulled earlier: under the task lock, only while the plan and due date are as that Undo left them and the newest plan-log row is still the pull (p_move_id). plan_day only; returns {status: restored|changed|not_found, plan_day}.';

REVOKE ALL ON FUNCTION restore_pulled_plan(UUID, UUID, UUID, DATE, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION restore_pulled_plan(UUID, UUID, UUID, DATE, DATE, TIMESTAMPTZ) TO authenticated, service_role;

COMMIT;
