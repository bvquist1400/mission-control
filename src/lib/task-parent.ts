/**
 * Child tasks from the API (MCP task edits slice 2, Baseline task 2997fcb1; migration 077).
 *
 * `parent_task_id` on POST /api/tasks and PATCH /api/tasks/[id] (MCP create_task / update_task) goes
 * through ONE database function, `set_task_parent` (077): same user, not itself, no loop, a chain of at
 * most 10 tasks, no recurring templates, no open task under a closed parent, and a Break into tasks step
 * only under the task it was broken out of. Null clears. A parent never waits on its children (Brent
 * 11/25): no dependency links are made here.
 *
 * Owner inherit (Brent 11/25): a new task with a parent and no owner takes the parent's owner; without a
 * parent the default stays "agent" (the column default).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { CASCADE_BUSY_CODES, withCascadeRetry } from './task-date-cascade';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** At most this many tasks in one parent → child chain (077's c_max_chain). */
export const MAX_TASK_CHAIN = 10;

export const PARENT_TASK_ID_ERROR = 'parent_task_id must be a task id, or null to clear it';

export type ParentInput = { ok: true; value: string | null } | { ok: false; error: string };

/** Reads parent_task_id from a body: a task uuid (stored lower case), or null / "" to clear. */
export function parseParentTaskIdInput(value: unknown): ParentInput {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: PARENT_TASK_ID_ERROR };
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!UUID_RE.test(trimmed)) return { ok: false, error: PARENT_TASK_ID_ERROR };
  return { ok: true, value: trimmed.toLowerCase() };
}

export const CLOSED_PARENT_STATUSES: ReadonlyArray<string> = ['Done', 'Missed', 'Parked'];

/** 077's refusal reasons in plain words (and the HTTP status the routes answer with). */
export function parentRefusal(reason: string): { status: number; error: string } {
  switch (reason) {
    case 'not_found':
      return { status: 404, error: 'Task not found' };
    case 'self':
      return { status: 400, error: "A task can't be its own parent (parent_task_id)." };
    case 'parent_not_found':
      return { status: 400, error: 'parent_task_id is invalid: no task with that id.' };
    case 'loop':
      return { status: 400, error: 'That parent is already under this task (its child or further down), so it would make a loop. Pick another parent.' };
    case 'too_deep':
      return { status: 400, error: `That would make a chain of more than ${MAX_TASK_CHAIN} tasks (parent, child, grandchild …). Pick a parent higher up.` };
    case 'recurring_template':
      return { status: 400, error: "A repeating task template can't be a parent task or a child task." };
    case 'parent_closed':
      return { status: 409, error: 'That parent task is Done, Missed or Parked, so an open task can’t go under it. Reopen the parent first, or pick another.' };
    case 'break_step':
      return { status: 409, error: 'This task was made by Break into tasks, so it can only sit under the task it was broken out of, or have no parent (null).' };
    case 'busy':
      return { status: 503, error: 'Baseline is busy with another change to these tasks. Try again in a moment.' };
    default:
      return { status: 409, error: 'The parent could not be changed. Try again.' };
  }
}

export interface SetParentOk {
  ok: true;
  changed: boolean;
  parent_task_id: string | null;
  previous_parent_task_id: string | null;
}
export interface SetParentRefused {
  ok: false;
  reason: string;
  status: number;
  error: string;
}
export type SetParentResult = SetParentOk | SetParentRefused;

/**
 * One call to 077's set_task_parent (retried like the cascade calls on a lock timeout / deadlock / MC062).
 * `checkOnly` runs every check under the same locks and writes nothing; with it, `status` is the status
 * the caller is about to save (fix round 1: parent_closed judges the end state, not the row as it is).
 * A database error that isn't a busy code is thrown (the route's 500).
 */
export async function setTaskParent(
  supabase: SupabaseClient,
  userId: string,
  taskId: string,
  parentTaskId: string | null,
  options: { checkOnly?: boolean; status?: string | null } = {}
): Promise<SetParentResult> {
  const { data, error } = await withCascadeRetry(() =>
    supabase.rpc('set_task_parent', {
      p_user_id: userId,
      p_task_id: taskId,
      // NULL clears; the generated Args type marks every argument non-null.
      p_parent_task_id: parentTaskId ?? (null as unknown as string),
      p_check_only: options.checkOnly === true,
      ...(options.checkOnly === true && options.status ? { p_status: options.status } : {}),
    })
  );
  if (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && CASCADE_BUSY_CODES.includes(code)) {
      return { ok: false, reason: 'busy', ...parentRefusal('busy') };
    }
    throw error;
  }
  const result = (data ?? {}) as Record<string, unknown>;
  if (result.ok !== true) {
    const reason = String(result.reason ?? 'refused');
    return { ok: false, reason, ...parentRefusal(reason) };
  }
  return {
    ok: true,
    changed: result.changed === true,
    parent_task_id: (result.parent_task_id as string | null) ?? null,
    previous_parent_task_id: (result.previous_parent_task_id as string | null) ?? null,
  };
}
