-- 080: record every due-date move (today-past-weeks fix round 1).
--
-- Brent 12/7 ("Yes, record moves"): Today's other weeks show a faded "Moved"
-- line on the day a task was due before it was moved. Until now only some paths
-- left a record of the old date (the cascade log 061/062, the brief's prior_due
-- 064, the unblock record 067), so the common case, a plain move (board Move to
-- or drag, the panel's Due box, MCP update_task, bulk sets, FamCal), was never
-- shown.
--
-- 1. task_due_moves: an append-only log, one row per change of tasks.due_at (per transaction, see below):
--    the task, its owner, the due date before and after (either may be NULL:
--    a first date or a cleared one), when (clock_timestamp(): the moment of
--    the change itself, not the transaction's start; fix round 2), the
--    transaction that made it (xact_id) and a cheap source label. One row per
--    task per transaction (fix round 3): a second move of the same task in
--    the same transaction updates that transaction's row to the newest date
--    (old stays the date the task had when the transaction began, the only
--    one anybody could have seen), and a move back to that date removes the
--    row. So a date the task held only inside one transaction (Mon 30 Nov →
--    Fri 27 Nov → Thu 3 Dec in one save) is never drawn as a day it left, and
--    no two rows of one task can tie on time: rows of one task from different
--    transactions are serialized by the task's row lock, and clock_timestamp()
--    moves on between them. Rows are written only by the trigger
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
--    not a move); never when an UPDATE leaves the date as it was. A cascade,
--    brief or unblock move is therefore recorded here AND in its own older
--    record; from 080's install on the reader takes the log only (3. below),
--    so no writer had to change.
--    What the log write guarantees (fix round 4; Codex / Opus P1; wording
--    12/8, Codex F4 / Opus P3-1): a failure of the write never fails the
--    task update; it never waits on a lock another session holds on the
--    user's row or on the log; and any other lock it might meet (none is
--    known) is given up after 50 ms, then the rest of the transaction's
--    moves are skipped (the exact bound is in the backstop below), so only
--    a statement already within 50 ms of its own statement_timeout at such
--    a wait could be cancelled by it.
--      * A failed write is a WARNING naming the task and the SQLSTATE, no
--        row, and the task update goes on (its own exception block).
--      * Nothing outside the log is locked: the log has no foreign key to
--        auth.users (fix round 4), so a session holding the user's row (a
--        sign-in, an admin edit) is never waited on; user_id is copied from
--        the task, like the cascade log's and the unblock record's, and none
--        of them points at auth.users either (nor does tasks.user_id: the
--        log's rows go with their task). The one outside reference, the
--        task_id foreign key, checks the task row the UPDATE itself already
--        holds, so it can't wait on another session.
--      * The log itself is locked ROW EXCLUSIVE with NOWAIT first: a lock
--        held or queued on it (DDL, someone rolling 080 back) fails at once
--        with 55P03, caught as that WARNING. Ordinary traffic (readers, other
--        task updates, a task delete cascading into the log, autovacuum)
--        never conflicts with ROW EXCLUSIVE.
--      * Backstop for anything unforeseen (an index lock, say): the function
--        runs with lock_timeout 50ms, so any one wait is given up after
--        50 ms, and after such a give-up (55P03) the rest of that
--        transaction's moves are not attempted (WARNING each, no row; a
--        transaction-local flag), so a bulk UPDATE gives up once, never once
--        per task. Not bounded by it: a ROLLBACK TO a savepoint made before
--        the give-up also undoes the flag, so each such rollback allows one
--        more 50 ms wait in the same transaction; and a wait shorter than
--        50 ms that then gets its lock is not counted at all. A wait as
--        long as the caller's statement_timeout would cancel the whole
--        update (a cancel, 57014, is not caught by WHEN OTHERS).
--    SECURITY DEFINER with a fixed search_path, so the API roles need no
--    write rights on the log.
--    Source (informational only): 'database' when another trigger or
--    database function made the change from inside a trigger (e.g. 067's
--    unblock move), else the request's JWT role ('authenticated' = a signed-in
--    session or MCP over OAuth, 'service_role' = a machine key), else 'sql'.
--
-- 3. task_due_moves_install (fix round 4): one row, when this migration was
--    applied (clock_timestamp() after the trigger is in place). From then on
--    the log is the ONLY source of moves the app reads: the older records
--    (cascade log, brief prior_due, unblock record) count only for moves made
--    before it (src/lib/today/week-history.ts, recordsBeforeInstall), so the
--    two can never disagree about one save (an edit and an unblock, or an
--    edit and a cascade, in one transaction are one log row). One row for
--    everybody, so it works for a user with no log rows yet. Re-applying 080
--    keeps the first time (the log keeps its rows); the rollback drops it.
--    Readable by signed-in users and the service role; nobody writes it.
--
-- No backfill: moves before 080 are known only from the older records, which
-- the app keeps reading for that time. No real data here.
--
-- Rollback: supabase/rollbacks/080_task_due_moves.down.sql (drops the trigger,
-- the function, the log and its install marker; the app reads a missing log
-- as empty and a missing marker as "every older record counts", so the app
-- may stay).

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS task_due_moves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  old_due_at TIMESTAMPTZ,
  new_due_at TIMESTAMPTZ,
  moved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  source TEXT NOT NULL DEFAULT 'sql',
  xact_id BIGINT NOT NULL DEFAULT (pg_current_xact_id()::text::bigint)
);

-- A copy of the log made by an earlier draft of this file (now(), no
-- xact_id, a foreign key to auth.users) gets the clock default and the
-- column and loses the key too; no-op otherwise.
ALTER TABLE task_due_moves ALTER COLUMN moved_at SET DEFAULT clock_timestamp();
ALTER TABLE task_due_moves ADD COLUMN IF NOT EXISTS xact_id BIGINT NOT NULL DEFAULT (pg_current_xact_id()::text::bigint);
ALTER TABLE task_due_moves DROP CONSTRAINT IF EXISTS task_due_moves_user_id_fkey;

COMMENT ON TABLE task_due_moves IS
  '080: one row per change of tasks.due_at per transaction (old/new, when, source, transaction), written only by trg_tasks_due_moves; append-only to everyone else, owner SELECT.';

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
SET lock_timeout = '50ms'
AS $$
DECLARE
  v_source TEXT := 'sql';
  v_xact BIGINT;
  v_row UUID;
  v_first_old TIMESTAMPTZ;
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

  -- A lock already given up on in this transaction (55P03 below): don't try
  -- again, so a bulk UPDATE gives up once, not once per task (a ROLLBACK TO
  -- a savepoint made before the give-up clears the flag).
  IF current_setting('task_due_moves.lock_failed', true) = 'on' THEN
    RAISE WARNING 'task_due_moves: due-date move of task % not recorded (SQLSTATE 55P03)', NEW.id;
    RETURN NULL;
  END IF;

  BEGIN
    -- Never wait for the log: a lock held or queued on it fails here at once (55P03).
    LOCK TABLE task_due_moves IN ROW EXCLUSIVE MODE NOWAIT;
    v_xact := pg_current_xact_id()::text::bigint;
    -- One row per task per transaction: a later move in the same transaction
    -- carries that row on to the newest date; back to where it began = no move.
    UPDATE task_due_moves SET new_due_at = NEW.due_at
      WHERE task_id = NEW.id AND xact_id = v_xact
      RETURNING id, old_due_at INTO v_row, v_first_old;
    IF v_row IS NULL THEN
      INSERT INTO task_due_moves (user_id, task_id, old_due_at, new_due_at, source, xact_id)
      VALUES (NEW.user_id, NEW.id, OLD.due_at, NEW.due_at, v_source, v_xact);
    ELSIF v_first_old IS NOT DISTINCT FROM NEW.due_at THEN
      DELETE FROM task_due_moves WHERE id = v_row;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '55P03' THEN
      PERFORM set_config('task_due_moves.lock_failed', 'on', true);
    END IF;
    RAISE WARNING 'task_due_moves: due-date move of task % not recorded (SQLSTATE %)', NEW.id, SQLSTATE;
  END;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION task_due_moves_record() IS
  '080: logs a tasks.due_at change into task_due_moves, one row per task per transaction; never raises; never waits on the user row (no key to auth.users) or the log (NOWAIT); any other lock is given up after 50 ms, and later moves in the same transaction are then skipped (a ROLLBACK TO a savepoint made before it clears that, allowing one more 50 ms wait); a skipped or failed write is a WARNING, no row, and the update goes on.';

REVOKE ALL ON FUNCTION task_due_moves_record() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_tasks_due_moves ON tasks;
CREATE TRIGGER trg_tasks_due_moves
  AFTER UPDATE OF due_at ON tasks
  FOR EACH ROW
  WHEN (OLD.due_at IS DISTINCT FROM NEW.due_at)
  EXECUTE FUNCTION task_due_moves_record();

-- When 080 went in (see 3. above): taken now, after the trigger is in place,
-- so every move from this moment on is in the log.
CREATE TABLE IF NOT EXISTS task_due_moves_install (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  installed_at TIMESTAMPTZ NOT NULL
);
INSERT INTO task_due_moves_install (id, installed_at) VALUES (true, clock_timestamp())
  ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE task_due_moves_install IS
  '080: one row, when task_due_moves started recording; moves from then on are read from the log only, older records only for moves before it.';

ALTER TABLE task_due_moves_install ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Signed-in users can read when the move log started" ON task_due_moves_install;
CREATE POLICY "Signed-in users can read when the move log started"
  ON task_due_moves_install FOR SELECT TO authenticated, service_role USING (true);
REVOKE ALL ON task_due_moves_install FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON task_due_moves_install TO authenticated, service_role;

COMMIT;
