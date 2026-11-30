-- Removes only 077 (child tasks from the API): drops set_task_parent and puts back 066's guard trigger
-- function body and column comment byte for byte (the trigger itself is 066's and stays).
-- Roll the app back first: the 077 app calls set_task_parent from POST /api/tasks and PATCH /api/tasks/[id].
-- Data stays as it is: tasks given a parent through 077 keep it (066's guard lets any later UPDATE keep or
-- clear it, never point it somewhere new). Re-running is safe.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS set_task_parent(UUID, UUID, UUID, BOOLEAN, TEXT);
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

COMMENT ON COLUMN tasks.parent_task_id IS
  'Break into tasks (066): the umbrella task this step was broken out of. Written only by break_task_into_tasks; an UPDATE may only clear it. ON DELETE SET NULL.';

COMMIT;

NOTIFY pgrst, 'reload schema';
