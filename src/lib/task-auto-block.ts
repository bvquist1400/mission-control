/**
 * Auto-block on dependency (Baseline 766ac120; migration 079).
 *
 * The rules live in the database (079's trigger on task_dependencies and 067's
 * waiter): a new link can move the waiting task to Blocked/Waiting and fill its
 * "waiting on" note, and the last open link going away (Done, removed, deleted)
 * puts it back. A route that writes a link reads the waiting task's fields back
 * with `readTaskWaitState` so its reply, and the task window, show what the
 * database did. A failed read never fails the saved link: the reply just leaves
 * `task_state` out.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

/** The fields 079 (and 067's restore) may change on the waiting task. */
export const TASK_WAIT_STATE_FIELDS = [
  'status',
  'blocked_reason',
  'waiting_on',
  'follow_up_at',
  'priority_score',
  'unblocked_at',
] as const;

export type TaskWaitState = {
  status: string;
  blocked_reason: string | null;
  waiting_on: string | null;
  follow_up_at: string | null;
  priority_score: number;
  unblocked_at: string | null;
};

const SELECT = TASK_WAIT_STATE_FIELDS.join(', ');

function isWaitState(value: unknown): value is TaskWaitState {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.status === 'string' && typeof row.priority_score === 'number';
}

/** The waiting task's status, reason, note, follow-up, score and pill as saved; null when it can't be read. */
export async function readTaskWaitState(
  supabase: SupabaseClient,
  userId: string,
  taskId: string
): Promise<TaskWaitState | null> {
  try {
    const { data, error } = await supabase
      .from('tasks')
      .select(SELECT)
      .eq('id', taskId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error || !isWaitState(data)) return null;
    return {
      status: data.status,
      blocked_reason: data.blocked_reason ?? null,
      waiting_on: data.waiting_on ?? null,
      follow_up_at: data.follow_up_at ?? null,
      priority_score: data.priority_score,
      unblocked_at: data.unblocked_at ?? null,
    };
  } catch {
    return null;
  }
}

/** A reply's `task_state`, checked before the task window applies it (anything else is ignored). */
export function parseTaskWaitState(value: unknown): TaskWaitState | null {
  if (!isWaitState(value)) return null;
  const row = value as Record<string, unknown>;
  const text = (key: string): string | null => (typeof row[key] === 'string' ? (row[key] as string) : null);
  return {
    status: row.status as string,
    blocked_reason: text('blocked_reason'),
    waiting_on: text('waiting_on'),
    follow_up_at: text('follow_up_at'),
    priority_score: row.priority_score as number,
    unblocked_at: text('unblocked_at'),
  };
}
