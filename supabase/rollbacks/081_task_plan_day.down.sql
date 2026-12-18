-- Rollback for 081_task_plan_day.sql: drops the triggers trg_tasks_plan_moves
-- and trg_tasks_plan_day_rules, their functions task_plan_moves_record() and
-- tasks_plan_day_rules(), the Undo's restore_pulled_plan(), the plan log task_plan_moves, the index
-- idx_tasks_user_plan_day and the column tasks.plan_day. The schema is then as
-- it was at 080.
--
-- ORDER: roll the app back first. The app selects and PATCHes tasks.plan_day
-- (and reads task_plan_moves for the task panel's history), so an app that
-- still sends plan_day would get "column does not exist" after this.
--
-- Data: every plan and every recorded plan move is lost; due dates, start
-- dates, statuses and the due-date move log (080) are untouched, so every
-- task goes back to sitting on its due day. Re-applying 081 starts with no
-- plans and an empty log. Re-running this is safe.
--
-- Busy tables: same protection as 081 (10s lock timeout; re-run on 55P03).

BEGIN;

SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS restore_pulled_plan(UUID, UUID, UUID, DATE, DATE, TIMESTAMPTZ);
DROP TRIGGER IF EXISTS trg_tasks_plan_moves ON tasks;
DROP TRIGGER IF EXISTS trg_tasks_plan_day_rules ON tasks;
DROP FUNCTION IF EXISTS task_plan_moves_record();
DROP FUNCTION IF EXISTS tasks_plan_day_rules();
DROP TABLE IF EXISTS task_plan_moves;
DROP INDEX IF EXISTS idx_tasks_user_plan_day;
ALTER TABLE tasks DROP COLUMN IF EXISTS plan_day;

COMMIT;
