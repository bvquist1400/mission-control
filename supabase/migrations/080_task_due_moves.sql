-- 080: record every due-date move (today-past-weeks fix round 1).
--
-- Brent 12/7 ("Yes, record moves"): Today's other weeks show a faded "Moved"
-- line on the day a task was due before it was moved. Until now only some paths
-- left a record of the old date (the cascade log 061/062, the brief's prior_due
-- 064, the unblock record 067), so the common case, a plain move (board Move to
-- or drag, the panel's Due box, MCP update_task, bulk sets, FamCal), was never
-- shown.
--
-- 1. task_due_moves: an append-only log, one row per change of tasks.due_at:
--    the task, its owner, the due date before and after (either may be NULL:
--    a first date or a cleared one), when (clock_timestamp(): the moment of
--    the change itself, not the transaction's start, so two moves of one task
--    in one transaction keep their order; fix round 2) and a cheap source
--    label. Rows are written only by the trigger
--    below. Owner SELECT; nobody inserts, updates or deletes through the API
--    (policies refuse, and the API roles get SELECT only). The foreign key to
--    tasks is ON DELETE CASCADE, like every other per-task record, so a deleted
--    task's moves go with it (Break into tasks' fingerprint and Undo fence,
--    066, cover it like any table that points at a step).
--
-- 2. trg_tasks_due_moves: AFTER UPDATE OF due_at ON tasks, FOR EACH ROW,
--    WHEN the value actually changed (OLD.due_at IS DISTINCT FROM NEW.due_at).
--    So: every writer at once (API PATCH, the board, bulk sets, MCP, FamCal,
--    the brief's brief_item_transition, the cascade functions and their Undo,
--    067's unblock move, 077, any SQL); never on INSERT (creating a task is
--    not a move); never when an UPDATE leaves the date as it was. A cascade
--    or brief move is therefore recorded here AND in its own older record:
--    the reader (src/lib/today/week-history.ts, dedupeDueChanges) drops the
--    older copy, so no writer had to change.
--    It never blocks or fails a task update: the insert runs in its own
--    exception block (a failure is a WARNING with the task id and SQLSTATE,
--    no row, and the task update goes on), and the function runs with
--    lock_timeout 1s, so a lock held on the log (e.g. someone rolling 080
--    back) makes the insert give up after a second with 55P03, caught as
--    that WARNING, instead of the task update waiting until its statement
--    timeout cancels it (fix round 2). SECURITY DEFINER with a fixed
--    search_path, so the API roles need no write rights on the log.
--    Source (informational only): 'database' when another trigger or
--    database function made the change from inside a trigger (e.g. 067's
--    unblock move), else the request's JWT role ('authenticated' = a signed-in
--    session or MCP over OAuth, 'service_role' = a machine key), else 'sql'.
--
-- No backfill: moves before 080 are known only from the older records, which
-- the app keeps reading. No real data here.
--
-- Rollback: supabase/rollbacks/080_task_due_moves.down.sql (drops the trigger,
-- the function and the log; the app reads a missing log as empty, so the app
-- may stay).

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS task_due_moves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  old_due_at TIMESTAMPTZ,
  new_due_at TIMESTAMPTZ,
  moved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  source TEXT NOT NULL DEFAULT 'sql'
);

-- A copy of the log made by an earlier draft of this file (now()) gets the
-- clock default too; no-op otherwise.
ALTER TABLE task_due_moves ALTER COLUMN moved_at SET DEFAULT clock_timestamp();

COMMENT ON TABLE task_due_moves IS
  '080: one row per change of tasks.due_at (old/new, when, source), written only by trg_tasks_due_moves; append-only, owner SELECT.';

CREATE INDEX IF NOT EXISTS idx_task_due_moves_task_moved ON task_due_moves(task_id, moved_at);
CREATE INDEX IF NOT EXISTS idx_task_due_moves_user_moved ON task_due_moves(user_id, moved_at);
-- Today's week history asks "which moves left a day of this week" (old due in the week).
CREATE INDEX IF NOT EXISTS idx_task_due_moves_user_old_due ON task_due_moves(user_id, old_due_at) WHERE old_due_at IS NOT NULL;

ALTER TABLE task_due_moves ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own task_due_moves" ON task_due_moves;
CREATE POLICY "Users can view own task_due_moves"
  ON task_due_moves FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Only the due-move trigger writes task_due_moves" ON task_due_moves;
CREATE POLICY "Only the due-move trigger writes task_due_moves"
  ON task_due_moves FOR INSERT WITH CHECK (false);
DROP POLICY IF EXISTS "task_due_moves is append-only (no update)" ON task_due_moves;
CREATE POLICY "task_due_moves is append-only (no update)"
  ON task_due_moves FOR UPDATE USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS "task_due_moves is append-only (no delete)" ON task_due_moves;
CREATE POLICY "task_due_moves is append-only (no delete)"
  ON task_due_moves FOR DELETE USING (false);

REVOKE ALL ON task_due_moves FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON task_due_moves TO authenticated, service_role;

CREATE OR REPLACE FUNCTION task_due_moves_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET lock_timeout = '1s'
AS $$
DECLARE
  v_source TEXT := 'sql';
BEGIN
  BEGIN
    IF pg_trigger_depth() > 1 THEN
      v_source := 'database';
    ELSE
      v_source := COALESCE(NULLIF(left(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 40), ''), 'sql');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_source := 'sql';
  END;

  BEGIN
    INSERT INTO task_due_moves (user_id, task_id, old_due_at, new_due_at, source)
    VALUES (NEW.user_id, NEW.id, OLD.due_at, NEW.due_at, v_source);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'task_due_moves: due-date move of task % not recorded (SQLSTATE %)', NEW.id, SQLSTATE;
  END;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION task_due_moves_record() IS
  '080: logs a tasks.due_at change into task_due_moves; never raises (a failed insert, or a lock on the log held over 1s, is a WARNING and the update goes on).';

REVOKE ALL ON FUNCTION task_due_moves_record() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_tasks_due_moves ON tasks;
CREATE TRIGGER trg_tasks_due_moves
  AFTER UPDATE OF due_at ON tasks
  FOR EACH ROW
  WHEN (OLD.due_at IS DISTINCT FROM NEW.due_at)
  EXECUTE FUNCTION task_due_moves_record();

COMMIT;
