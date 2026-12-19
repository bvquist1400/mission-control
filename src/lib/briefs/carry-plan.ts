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
//
// Brent 12/18 (fix round 1, "Use you recommendations"): a task that can't hold a
// plan (multi-day, Parked, a repeating pattern: Q7, Q16, Q6) is REFUSED when the
// picked day is on or before its due day or it has no due date: the brief never
// pulls a deadline earlier and never invents one. After its due day it moves its
// due date like any task. In a carry_group the other tasks still follow their
// own rule; the refused ones are left exactly as they were (see deferralSummary).

import { etDate } from "@/lib/task-range";
import { isMultiDayTask, planDayLabel } from "@/lib/task-plan-day";
import type { BriefDeferral, BriefPriorDue } from "@/lib/briefs/types";

/** What a Tomorrow / Move does to one task: move its plan, move its due date, or refuse it. */
export type CarryMoveKind = "plan" | "due" | "refused";

/** The task fields the choice reads (082 checks every one of them again under the task lock). */
export interface CarryMoveTask {
  due_at: string | null;
  plan_day?: string | null;
  start_at?: string | null;
  status?: string | null;
  is_recurring_template?: boolean | null;
}

/** The message for a task the brief refuses to plan (Brent 12/18). */
export const CARRY_REFUSED_MESSAGE = "This task can't be planned. Change its due date in the task.";

/** A task that can't hold a plan: Parked (Q16), a repeating pattern (Q6) or multi-day (Q7); 081 clears a plan on each. */
export function cannotHoldPlan(task: CarryMoveTask): boolean {
  return task.status === "Parked" || Boolean(task.is_recurring_template) || isMultiDayTask(task);
}

/**
 * What a brief Tomorrow / Move to `day` (YYYY-MM-DD, ET) does to one task:
 *   - "due": the day is after its due ET day. Its due date moves (any task).
 *   - "refused": the day is on or before its due day, or it has no due date,
 *     and it can't hold a plan. Nothing changes on it.
 *   - "plan": otherwise. Only its plan moves.
 */
export function carryMoveKind(task: CarryMoveTask, day: string): CarryMoveKind {
  const due = etDate(task.due_at);
  if (due !== null && day > due) return "due";
  return cannotHoldPlan(task) ? "refused" : "plan";
}

/**
 * The fields the choice read, as the service read them. A Tomorrow / Move sends
 * them with every task (082's `expect_task`); the database compares them under
 * the task lock and refuses the whole call (SQLSTATE MC82S, nothing changed) if
 * any differs, so the choice is never applied to a task that changed since.
 */
export function carryExpectation(task: CarryMoveTask) {
  return {
    due_at: task.due_at ?? null,
    plan_day: task.plan_day ?? null,
    start_at: task.start_at ?? null,
    status: task.status ?? null,
    is_recurring_template: Boolean(task.is_recurring_template),
  };
}

/** A snapshot entry saved by 082 (it carries the plan keys); entries saved before 082 have none. */
export function hasPlanKeys(entry: BriefPriorDue): boolean {
  return Object.prototype.hasOwnProperty.call(entry, "applied_plan_day");
}

function sameInstant(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return !left && !right;
  return Date.parse(left) === Date.parse(right);
}

/** What a saved entry actually changed on its task. */
export type EntryMoveKind = "plan" | "due" | "none";

/**
 * What a saved entry actually changed, read from what the write left:
 *   - "due": the due date moved (the plan was cleared with it);
 *   - "plan": the due date stayed and a plan is stored (the day the plan is on);
 *   - "none": the due date stayed and no plan is stored, so nothing moved the
 *     task (a write that 081 undid, or a due date written to the same instant).
 * An entry saved before 082 has no plan keys: it is "due" when its date moved.
 */
export function entryMoveKind(entry: BriefPriorDue): EntryMoveKind {
  if (!sameInstant(entry.due_at, entry.applied_due_at)) return "due";
  if (!hasPlanKeys(entry)) return "none";
  return entry.applied_plan_day ? "plan" : "none";
}

/** The ET day a saved entry moved its task to: the plan it set, the due date's day, or null when it moved nothing. */
export function entryMovedTo(entry: BriefPriorDue | undefined): string | null {
  if (!entry) return null;
  const kind = entryMoveKind(entry);
  if (kind === "plan") return entry.applied_plan_day ?? null;
  if (kind === "due") return entry.applied_due_at ? etDate(entry.applied_due_at) : null;
  // Saved before 082, written to the same instant: it still says where Tomorrow sent it.
  if (!hasPlanKeys(entry) && entry.applied_due_at) return etDate(entry.applied_due_at);
  return null;
}

/** The day a deferred item moved its tasks to: the first entry that moved something. */
export function priorDueMovedTo(priorDue: BriefPriorDue[] | null | undefined): string | null {
  if (!Array.isArray(priorDue)) return null;
  for (const entry of priorDue) {
    const day = entryMovedTo(entry);
    if (day) return day;
  }
  return null;
}

/**
 * What the page and the API learn of a deferral, from the snapshot the database
 * saved (so the act result, the row and a reload all say the same, and all
 * report what was applied): the day, and which tasks had their plan moved, which
 * their due date, and which were not moved. A task of the item with no entry is
 * one the brief refused (082 snapshots every task it writes); an entry that
 * changed nothing counts as not moved too. Null for an item saved before 082
 * (its row keeps saying "Due …") or one that moved nothing.
 */
export function deferralSummary(priorDue: BriefPriorDue[] | null | undefined, taskIds: string[] = []): BriefDeferral | null {
  if (!Array.isArray(priorDue) || priorDue.length === 0 || !priorDue.every(hasPlanKeys)) return null;
  const day = priorDueMovedTo(priorDue);
  if (!day) return null;
  const planned: string[] = [];
  const dueMoved: string[] = [];
  const unmoved: string[] = [];
  const seen = new Set<string>();
  for (const entry of priorDue) {
    seen.add(entry.id);
    const kind = entryMoveKind(entry);
    (kind === "plan" ? planned : kind === "due" ? dueMoved : unmoved).push(entry.id);
  }
  for (const id of new Set(taskIds)) if (!seen.has(id)) unmoved.push(id);
  return { day, planned_task_ids: planned, due_moved_task_ids: dueMoved, unmoved_task_ids: unmoved };
}

/**
 * The line a handled carry row shows after Tomorrow / Move (D1): "Planned for
 * Sat 19 · Due Mon 21" (or "Planned for Sat 19" with no due date) when the plan
 * moved, "Due moved to Sat 19" when the due date did. A group says how many of
 * each, and how many were not moved (a task that can't hold a plan, refused).
 * `taskDue` gives a task's current due_at.
 */
export function deferralText(
  deferral: BriefDeferral,
  taskIds: string[],
  taskDue: (taskId: string) => string | null | undefined
): string {
  const day = planDayLabel(deferral.day);
  const planned = deferral.planned_task_ids.length;
  const dueMoved = deferral.due_moved_task_ids.length;
  const unmoved = (deferral.unmoved_task_ids ?? []).length;
  if (taskIds.length <= 1) {
    if (planned) {
      const due = etDate(taskDue(deferral.planned_task_ids[0]) ?? null);
      return due ? `Planned for ${day} · Due ${planDayLabel(due)}` : `Planned for ${day}`;
    }
    if (dueMoved) return `Due moved to ${day}`;
    return "Not moved (can't be planned)";
  }
  if (!unmoved && !dueMoved) return `All ${planned} planned for ${day}`;
  if (!unmoved && !planned) return `All ${dueMoved} due moved to ${day}`;
  const parts: string[] = [];
  if (planned) parts.push(`${planned} planned for ${day}`);
  if (dueMoved) parts.push(`${dueMoved} due moved to ${day}`);
  if (unmoved) parts.push(`${unmoved} not moved (can't be planned)`);
  return parts.join(" · ");
}
