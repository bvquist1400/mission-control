/**
 * Plan days (baseline-redesign-v2 step 3, migration 081): the pure rules for
 * `tasks.plan_day`, the New York day Brent means to work on a task. No
 * database, no React: the API, MCP and the Today preview read the same answers
 * from here.
 *
 * Brent's answers (12/17, ship/planning-date-answers.md):
 * - A task sits on its plan day, else its due day (Q1). The plan is a plain
 *   calendar day; it is never after the due day (Q2) and never in the past
 *   when set (a passed plan just rolls forward on the board, Q3).
 * - A task with a plan and no due date is placed by its plan (Q5).
 * - A multi-day task has no plan (Q7): its start date says when work begins.
 * - Parked tasks and repeating patterns hold no plan (Q6, Q16).
 * - Setting a plan never changes the status (Q15), the due date, any other
 *   task or the priority; the database keeps the rules true on every other
 *   write (081's trg_tasks_plan_day_rules pulls the plan along when the due
 *   date moves earlier and clears it for multi-day / Parked / patterns).
 * - The AI assistant may set plans too (Q13); the plan log records which
 *   (`planSourceForAuth`).
 */
import { RANGE_TIME_ZONE, etDate } from './task-range';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const PLAN_DAY_TIME_ZONE = RANGE_TIME_ZONE;

/** The header the API sets on its own plan writes so the plan log can say who planned (081). */
export const PLAN_SOURCE_HEADER = 'x-baseline-plan-source';
export type PlanSource = 'user' | 'agent' | 'famcal';

/** Who a request's plan change is recorded as: the signed-in app is the user; machine keys and MCP are the AI assistant. */
export function planSourceForAuth(authSource: string | null | undefined): PlanSource {
  if (authSource === 'session' || authSource === 'bearer') return 'user';
  if (authSource === 'famcal_api_key') return 'famcal';
  return 'agent';
}

/**
 * Puts the plan-source header on one PostgREST call (a query or an RPC), so the plan log (081) says who
 * changed a plan the call moves: the PATCH, Park, repeat and the date-change Undo / switch / Try again.
 * A builder without headers (a test double) is returned as it is.
 */
/**
 * 081: marks the due-date Undo's own SQL call (062 undo_task_date_cascade). Putting back "no due date" on a task
 * already in the Backlog is then not a Backlog action, so tasks_plan_day_rules keeps its plan (Q4 + Q5); a
 * status move into the Backlog still clears it (Q16).
 */
export const DUE_UNDO_HEADER = 'x-baseline-due-undo';
export function withDueUndoMarker<T>(builder: T): T {
  const call = builder as unknown as { setHeader?: (name: string, value: string) => T };
  return typeof call.setHeader === 'function' ? call.setHeader(DUE_UNDO_HEADER, '1') : builder;
}

export function withPlanSource<T>(builder: T, authSource: string | null | undefined): T {
  const call = builder as unknown as { setHeader?: (name: string, value: string) => T };
  return typeof call.setHeader === 'function' ? call.setHeader(PLAN_SOURCE_HEADER, planSourceForAuth(authSource)) : builder;
}

/** A real calendar date written YYYY-MM-DD. */
export function isPlanDayString(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_ONLY.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** "Thu 17" for a YYYY-MM-DD day. */
export function planDayLabel(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return `${WEEKDAY_SHORT[date.getUTCDay()]} ${date.getUTCDate()}`;
}

/** The fields the plan rules read: the row after the write (current row merged with the PATCH). */
export interface PlanTaskInput {
  due_at?: string | null;
  start_at?: string | null;
  status?: string | null;
  is_recurring_template?: boolean | null;
}

/** A task whose start ET day is before its due ET day (063's multi-day task). */
export function isMultiDayTask(task: Pick<PlanTaskInput, 'due_at' | 'start_at'>): boolean {
  const start = etDate(task.start_at ?? null);
  const due = etDate(task.due_at ?? null);
  return Boolean(start && due && start < due);
}

export type PlanDayParse = { ok: true; value: string | null } | { ok: false; error: string };

/** Reads a plan_day from a request body: a YYYY-MM-DD day, or null / "" to clear it. */
export function parsePlanDayInput(value: unknown): PlanDayParse {
  if (value === null || value === '') return { ok: true, value: null };
  if (isPlanDayString(value)) return { ok: true, value };
  return { ok: false, error: 'plan_day must be a calendar day (YYYY-MM-DD) or null' };
}

/**
 * Why a plan day can't be saved on this task, or null when it can. `planDay`
 * null (clearing a plan) is always allowed. `today` is the ET date of now.
 */
export function planDayError(planDay: string | null, task: PlanTaskInput, today: string): string | null {
  if (planDay === null) return null;
  if (!isPlanDayString(planDay)) return 'plan_day must be a calendar day (YYYY-MM-DD) or null';
  if (task.is_recurring_template) return "A repeating task's pattern has no plan day; plan the repeat itself";
  if (task.status === 'Parked') return 'A parked task has no plan day; move it back to the board first';
  if (isMultiDayTask(task)) return 'A multi-day task has no plan day; its start date says when work begins';
  if (planDay < today) return `Can't plan for a day that has passed (${planDayLabel(planDay)})`;
  const due = etDate(task.due_at ?? null);
  if (due && planDay > due) return `Can't plan for a day after it's due (${planDayLabel(due)}); move the due date instead`;
  return null;
}

/**
 * The plan to put back on Undo (Backlog / Park): the plan itself, today when
 * it has passed (where the board showed it), or null for an overdue task or
 * no plan. The API refuses a plan in the past, so a passed one can't go back.
 */
export function restorablePlanDay(planDay: string | null, dueAt: string | null | undefined, today: string): string | null {
  if (!planDay) return null;
  if (planDay >= today) return planDay;
  const due = etDate(dueAt ?? null);
  if (due && due < today) return null;
  return today;
}

/** The day a task sits on: its plan, else its due ET day (Q1, Q5); null when it has neither. */
export function boardDayOf(task: { plan_day?: string | null; due_at?: string | null }): string | null {
  return task.plan_day ?? etDate(task.due_at ?? null);
}

/** One row of the plan log (081's task_plan_moves) as GET /api/tasks/[id]/plan-moves returns it. */
export interface PlanMove {
  old_plan_day: string | null;
  new_plan_day: string | null;
  moved_at: string;
  source: string;
  reason: string;
}

/**
 * A quiet history line for one plan move (Q11): "Planned for Wed 16 (was Tue
 * 15)", "Plan cleared (was Tue 15) · parked", with "(agent)" when the AI
 * assistant made it.
 */
export function planMoveLine(move: PlanMove): string {
  const was = move.old_plan_day ? ` (was ${planDayLabel(move.old_plan_day)})` : '';
  const head = move.new_plan_day ? `Planned for ${planDayLabel(move.new_plan_day)}${was}` : `Plan cleared${was}`;
  const why: Record<string, string> = {
    due_earlier: 'due date moved earlier',
    multi_day: 'now a multi-day task',
    parked: 'parked',
    backlog: 'moved to Backlog',
    repeat_pattern: 'made a repeating task',
  };
  const reason = why[move.reason] ? ` · ${why[move.reason]}` : '';
  const who = move.source === 'agent' ? ' (agent)' : '';
  return `${head}${reason}${who}`;
}
