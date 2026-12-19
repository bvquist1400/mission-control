// Brief Tomorrow / Move and plan days (baseline-redesign-v2 step 3, part 3;
// migration 082). Pure and browser-safe: the service, the page and the tests
// read the same answers from here.
//
// Brent 12/17, Q12: the brief's Tomorrow moves the plan, not the due date.
// Brent 12/18, D1 (option a): each task of a carry row moves its PLAN when the
// picked day is on or before its due day, or when it has no due date. Otherwise
// it moves its DUE DATE, exactly as Tomorrow always has (no later-tasks review,
// no cascade), and its plan is cleared in the same write so the task sits on its
// new due day. A plan is never after the due day (Q2). Neither kind ever
// cascades: the brief's write path has never run the date cascade.

import { etDate } from "@/lib/task-range";
import { isMultiDayTask, planDayLabel } from "@/lib/task-plan-day";
import type { BriefDeferral, BriefPriorDue } from "@/lib/briefs/types";

export type CarryMoveKind = "plan" | "due";

/** The task fields the choice reads. */
export interface CarryMoveTask {
  due_at: string | null;
  start_at?: string | null;
  status?: string | null;
  is_recurring_template?: boolean | null;
}

/**
 * What a brief Tomorrow / Move to `day` (YYYY-MM-DD, ET) changes on one task:
 * the plan when the day is on or before its due ET day or it has no due date,
 * else the due date. A task that can't hold a plan (multi-day, Parked, a
 * repeating pattern: Q7, Q16, Q6) keeps the old behaviour, a due move, so the
 * row never says "moved" while 081's rules clear the plan it just set.
 */
export function carryMoveKind(task: CarryMoveTask, day: string): CarryMoveKind {
  if (task.status === "Parked" || task.is_recurring_template) return "due";
  if (isMultiDayTask(task)) return "due";
  const due = etDate(task.due_at);
  return due === null || day <= due ? "plan" : "due";
}

/** A snapshot entry saved by 082 (it carries the plan keys); entries saved before 082 have none. */
export function hasPlanKeys(entry: BriefPriorDue): boolean {
  return Object.prototype.hasOwnProperty.call(entry, "applied_plan_day");
}

function sameInstant(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return !left && !right;
  return Date.parse(left) === Date.parse(right);
}

/** Which change a saved entry made: the due date moved (then the plan was cleared with it), else the plan. */
export function entryMoveKind(entry: BriefPriorDue): CarryMoveKind {
  return sameInstant(entry.due_at, entry.applied_due_at) ? "plan" : "due";
}

/** The ET day a saved entry moved its task to: the plan it set, else the due date's day. */
export function entryMovedTo(entry: BriefPriorDue | undefined): string | null {
  if (!entry) return null;
  if (hasPlanKeys(entry) && entryMoveKind(entry) === "plan" && entry.applied_plan_day) return entry.applied_plan_day;
  return entry.applied_due_at ? etDate(entry.applied_due_at) : null;
}

/**
 * What the page and the API learn of a deferral: the day and which tasks had
 * their plan moved and which their due date. Null for an item saved before 082
 * (its row keeps saying "Due …").
 */
export function deferralSummary(priorDue: BriefPriorDue[] | null | undefined): BriefDeferral | null {
  if (!Array.isArray(priorDue) || priorDue.length === 0 || !priorDue.every(hasPlanKeys)) return null;
  const day = entryMovedTo(priorDue[0]);
  if (!day) return null;
  const planned: string[] = [];
  const dueMoved: string[] = [];
  for (const entry of priorDue) (entryMoveKind(entry) === "plan" ? planned : dueMoved).push(entry.id);
  return { day, planned_task_ids: planned, due_moved_task_ids: dueMoved };
}

/**
 * The line a handled carry row shows after Tomorrow / Move (D1): "Planned for
 * Sat 19 · Due Mon 21" (or "Planned for Sat 19" with no due date) when the plan
 * moved, "Due moved to Sat 19" when the due date did. A group says how many of
 * each. `taskDue` gives a task's current due_at.
 */
export function deferralText(
  deferral: BriefDeferral,
  taskIds: string[],
  taskDue: (taskId: string) => string | null | undefined
): string {
  const day = planDayLabel(deferral.day);
  const planned = deferral.planned_task_ids.length;
  const dueMoved = deferral.due_moved_task_ids.length;
  if (taskIds.length <= 1) {
    if (planned) {
      const due = etDate(taskDue(deferral.planned_task_ids[0]) ?? null);
      return due ? `Planned for ${day} · Due ${planDayLabel(due)}` : `Planned for ${day}`;
    }
    return `Due moved to ${day}`;
  }
  if (!dueMoved) return `All ${planned} planned for ${day}`;
  if (!planned) return `All ${dueMoved} due moved to ${day}`;
  return `${planned} planned for ${day} · ${dueMoved} due moved to ${day}`;
}
