import { etDate } from '../task-range';

/**
 * Today: the day a Done task's line sits on (Brent 12/7, "Yes, day finished":
 * option (b) of the today-past-weeks build, for every week including the
 * current one).
 *
 *   - A Done task sits on the ET day it was FINISHED: the time of its latest
 *     move into Done in `task_status_transitions` (`finished_at`).
 *   - When that time is unknown it sits on its ET DUE day, as before: no
 *     transition row (tasks finished before the log, or a fire-and-forget
 *     write that never landed), or its latest Done row was followed by a row
 *     that took it out of Done again (it was re-done by a path that left no
 *     row, so the old finish time would be wrong).
 *   - Reopened and done again: the latest Done row wins. Reopened and still
 *     open: not a done line at all (the reads only take status Done).
 *
 * Pure and browser-safe: the reads are `queryWeekDoneTasks` (queries.ts); the
 * board (WeekBoard) and the day list (`groupDayList`) place lines with
 * `doneDayOf`.
 */

/** One `task_status_transitions` row, as the done read selects it. */
export interface StatusTransitionRow {
  task_id: string;
  from_status: string | null;
  to_status: string;
  transitioned_at: string;
}

/**
 * Each task's finish time from its status rows: the latest row into Done, or
 * null when a later row took the task out of Done (finish time unknown). Tasks
 * with no Done row are absent. Same time: a Done row counts as the later one
 * (an API PATCH that writes Done twice keeps its time).
 */
export function finishTimesFromTransitions(rows: ReadonlyArray<StatusTransitionRow>): Map<string, string | null> {
  const latest = new Map<string, { doneMs: number; doneAt: string } | null>();
  const leftAfter = new Map<string, number>();
  for (const row of rows) {
    const ms = Date.parse(row.transitioned_at);
    if (!row.task_id || !Number.isFinite(ms)) continue;
    if (row.to_status === 'Done') {
      const current = latest.get(row.task_id);
      if (!current || ms >= current.doneMs) latest.set(row.task_id, { doneMs: ms, doneAt: row.transitioned_at });
    } else {
      leftAfter.set(row.task_id, Math.max(leftAfter.get(row.task_id) ?? -Infinity, ms));
    }
  }
  const out = new Map<string, string | null>();
  for (const [taskId, done] of latest) {
    if (!done) continue;
    const left = leftAfter.get(taskId);
    out.set(taskId, left !== undefined && left > done.doneMs ? null : new Date(done.doneMs).toISOString());
  }
  return out;
}

/** The instant a Done task's line is placed by: its finish time, else its due time (null = on no day). */
export function doneInstantOf(task: { due_at: string | null; finished_at?: string | null }): string | null {
  return task.finished_at ?? task.due_at ?? null;
}

/** The ET day a Done task's line sits on (see the rules above); null = on no day. */
export function doneDayOf(task: { due_at: string | null; finished_at?: string | null }): string | null {
  return etDate(doneInstantOf(task));
}
