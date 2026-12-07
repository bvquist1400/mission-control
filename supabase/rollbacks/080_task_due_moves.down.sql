-- Rollback for 080_task_due_moves.sql: drops the trigger trg_tasks_due_moves,
-- its function task_due_moves_record() and the move log task_due_moves.
--
-- ORDER: any order. The app reads a missing move log as empty (Today's other
-- weeks then show only the moves the older records kept: cascade log, brief
-- prior_due, unblock record), so it may stay deployed.
--
-- Data: every recorded due-date move is lost (task due dates themselves are
-- untouched). Re-applying 080 starts an empty log. Re-running this is safe.
--
-- Busy tables: same protection as 080 (10s lock timeout; re-run on 55P03).

BEGIN;

SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS trg_tasks_due_moves ON tasks;
DROP FUNCTION IF EXISTS task_due_moves_record();
DROP TABLE IF EXISTS task_due_moves;

COMMIT;
