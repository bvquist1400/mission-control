// "Planned for today" for the brief readers (baseline-redesign-v2 step 3, part 3,
// D4): the briefing API, the daily-brief digest and the work-intelligence
// snapshot. Pure; relative imports so every caller (and the tests) can load it.
//
// Brent's answers (ship/planning-date-answers.md):
// - Due today and overdue stay on the due date (Q12 note: their counts do not
//   change). A plan never makes a task late.
// - A task is planned for today when its plan day is today, or its plan day has
//   passed while it is still open: a passed plan quietly rolls forward to today
//   and is never called late or missed (Q3). A task with a plan and no due date
//   counts too (Q5).
// - A task that is overdue no longer follows its old plan (rules draft §3): it
//   is left out of this group.
// - "Overdue" here is the digest's own rule (fix round 1, Fable P3-1): the due
//   INSTANT has passed (task-range isPastDue, as the work-intelligence snapshot's
//   overdue count and the digest's counts.overdue use). A task due at 9:00 AM
//   today, read at 2:00 PM, is overdue in the line and in counts.overdue alike,
//   and is not counted under "due today". One payload, one overdue answer.
//
// The line follows the mock: "1 due today · 2 planned ahead · 1 overdue". "Planned
// ahead" is planned for today but due later (or with no due date), so a task due
// and planned today is counted once, under due today.

import { etDate, isPastDue } from "../task-range";

const CLOSED_STATUSES: ReadonlySet<string> = new Set(["Done", "Parked", "Missed"]);

export interface PlanDayTaskInput {
  id: string;
  status: string;
  due_at: string | null;
  plan_day?: string | null;
}

/** An open task (not Done, Parked or Missed). */
export function isOpenForPlan(task: Pick<PlanDayTaskInput, "status">): boolean {
  return !CLOSED_STATUSES.has(task.status);
}

/**
 * Whether an open task is planned for `today` (YYYY-MM-DD, ET): its plan is
 * today, or its plan has passed and it isn't overdue (it rolls to today). Returns
 * the passed plan day it rolled from (null when planned for today itself), or
 * undefined when the task isn't planned for today.
 */
export function plannedForTodayFrom(task: PlanDayTaskInput, today: string): string | null | undefined {
  if (!isOpenForPlan(task) || !task.plan_day || task.plan_day > today) return undefined;
  const due = etDate(task.due_at);
  if (due !== null && due < today) return undefined;
  return task.plan_day < today ? task.plan_day : null;
}

export type PlanDayTodayTask<T> = T & {
  plan_day: string;
  /** The passed plan day it rolled forward from (Q3), or null when planned for today itself. */
  rolled_from: string | null;
  /** Also due today (counted under "due today", not "planned ahead"). */
  due_today: boolean;
};

export interface PlanDayToday<T> {
  /** Open tasks planned for today (plan today, a passed plan rolled forward, undated planned tasks); overdue ones are left out. */
  tasks: PlanDayTodayTask<T>[];
  /** tasks.length. */
  count: number;
  /** Planned for today but due later or undated (the mock's "planned ahead"). */
  planned_ahead: number;
  /** Open tasks due today and not yet overdue, by the due date only (unchanged by plans). */
  due_today: number;
  /** Open tasks whose due instant has passed: the same rule and number as the digest's counts.overdue. */
  overdue: number;
  /** "1 due today · 2 planned ahead · 1 overdue". */
  line: string;
}

/**
 * The planned-for-today group and the mock's line for `today` (YYYY-MM-DD, ET)
 * at `now`. Overdue is the due instant before `now` (the digest's rule); "due
 * today" is the rest of today's due dates; an overdue task is not in the group.
 */
export function buildPlanDayToday<T extends PlanDayTaskInput>(tasks: T[], today: string, now: Date): PlanDayToday<T> {
  const planned: PlanDayTodayTask<T>[] = [];
  let dueToday = 0;
  let overdue = 0;
  for (const task of tasks) {
    if (!isOpenForPlan(task)) continue;
    const due = etDate(task.due_at);
    const late = isPastDue(task.due_at, now);
    if (late) overdue += 1;
    else if (due === today) dueToday += 1;
    if (late) continue;
    const rolledFrom = plannedForTodayFrom(task, today);
    if (rolledFrom === undefined) continue;
    planned.push({ ...task, plan_day: task.plan_day as string, rolled_from: rolledFrom, due_today: due === today });
  }
  const plannedAhead = planned.filter((task) => !task.due_today).length;
  return {
    tasks: planned,
    count: planned.length,
    planned_ahead: plannedAhead,
    due_today: dueToday,
    overdue,
    line: `${dueToday} due today · ${plannedAhead} planned ahead · ${overdue} overdue`,
  };
}
