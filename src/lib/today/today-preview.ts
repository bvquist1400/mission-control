/**
 * Baseline redesign v2, Slice A: the opt-in preview of the new Today at
 * `/preview/today` (Brent 12/15, "Yea start slice a"; design packet
 * `pm/builds/baseline-redesign-v2`, reference `mock/today.html`). Pure rules
 * only, so they are tested without a browser (`npm run test:today-preview`):
 *
 *   - where the preview lives and how to get back to the current board;
 *   - the week's column widths, computed from the date (the reference's
 *     Tuesday is .79 / 1.25 / 1 / 1 / 1);
 *   - which earlier done work folds to one "n done" line;
 *   - the week model: every task once where it can be acted on (Waiting,
 *     Overdue, a day, or the multi-day lane), plus the faded late copies;
 *   - the small deadline label a card shows only when it adds something;
 *   - checklist ticks only when a checklist really exists;
 *   - plan days (step 3, migration 081): a task sits on its plan day, else its
 *     due day; a passed plan rolls forward to today ("from Tue", never late);
 *     what "Plan for…" offers, what a drop does, and the words after a move.
 *
 * The board's own rules (`today-board.ts`, `multi-day-board.ts`,
 * `done-day.ts`) are reused, never re-derived. Nothing here writes.
 */
import { etDate, isPastDue } from '../task-range';
import { restorablePlanDay } from '../task-plan-day';
import { addDateOnlyDays } from './week-board';
import { doneDayOf } from './done-day';
import { placeWeekTasks, type LanePlacement } from './multi-day-board';
import {
  dueTimeText,
  gridTracks,
  isOverdueForRail,
  lateCopiesByDay,
  splitTodayBoard,
  weekdayOf,
  type BoardTaskLike,
  type DayTense,
} from './today-board';
import { normalizeTaskScope, TASK_SCOPE_VALUES, type TaskScope } from '../personal-exclusion';

// ── Where the preview lives ───────────────────────────────────────────────

export const TODAY_PREVIEW_PATH = '/preview/today';
/** `?sample=1`: the labelled sample week (client-side only, nothing is saved). */
export const SAMPLE_PARAM = 'sample';

/** True on the preview route (with or without a trailing slash). */
export function isTodayPreviewPath(pathname: string | null | undefined): boolean {
  const path = (pathname ?? '').split(/[?#]/)[0].replace(/\/+$/, '');
  return path === TODAY_PREVIEW_PATH;
}

/** `?sample=1` (exactly one value, "1"). Anything else is the real board. */
export function isSampleRequest(value: string | string[] | null | undefined): boolean {
  if (Array.isArray(value)) return value.length === 1 && value[0] === '1';
  return value === '1';
}

/** The current board for a scope ("Back to the current board"): `/`, `/?mode=personal`, `/?mode=all`. */
export function currentBoardHref(mode: TaskScope): string {
  return mode === 'work' ? '/' : `/?mode=${mode}`;
}

/** The preview for a scope ("Try the new Today"), optionally the sample week. */
export function previewHref(mode: TaskScope, sample = false): string {
  const params = new URLSearchParams();
  if (mode !== 'work') params.set('mode', mode);
  if (sample) params.set(SAMPLE_PARAM, '1');
  const query = params.toString();
  return query ? `${TODAY_PREVIEW_PATH}?${query}` : TODAY_PREVIEW_PATH;
}

export const SCOPE_NAMES: Record<TaskScope, string> = { work: 'Work', personal: 'Personal', all: 'All' };

export interface PreviewScopeOption {
  value: TaskScope;
  label: string;
  href: string;
  active: boolean;
}

/**
 * The Work selector on the preview: the same scope the current board has
 * (`?mode`, default work; the same reads and the same privacy rules). Other
 * parameters stay (the sample week stays the sample week); an open task
 * (`?task`) is dropped, since it may not be in the other scope.
 */
export function previewScopeOptions(search: string): PreviewScopeOption[] {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const current = normalizeTaskScope(params.getAll('mode')[0] ?? null, 'work');
  return TASK_SCOPE_VALUES.map((value) => {
    const next = new URLSearchParams(params.toString());
    next.delete('mode');
    next.delete('task');
    if (value !== 'work') next.set('mode', value);
    const query = next.toString();
    return { value, label: SCOPE_NAMES[value], href: query ? `${TODAY_PREVIEW_PATH}?${query}` : TODAY_PREVIEW_PATH, active: value === current };
  });
}

// ── Words ─────────────────────────────────────────────────────────────────

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const dayOfMonth = (date: string) => Number(date.slice(8, 10));
const monthIndex = (date: string) => Number(date.slice(5, 7)) - 1;

/** The serif date at the top: "Tuesday, December 15". */
export function heroDateLabel(date: string): string {
  return `${WEEKDAY_LONG[weekdayOf(date)]}, ${MONTH_LONG[monthIndex(date)]} ${dayOfMonth(date)}`;
}

/** "Tue 15" (a day in the shown week). */
export function previewDayLabel(date: string): string {
  return `${WEEKDAY_SHORT[weekdayOf(date)]} ${dayOfMonth(date)}`;
}

/** "Tuesday 15" (the Day view's heading). */
export function previewLongDayLabel(date: string): string {
  return `${WEEKDAY_LONG[weekdayOf(date)]} ${dayOfMonth(date)}`;
}

/** The week picker: "Dec 14 – 20", "Nov 30 – Dec 6", "Dec 28 – Jan 3". */
export function weekPickerLabel(weekStart: string): string {
  const end = addDateOnlyDays(weekStart, 6);
  const sm = MONTH_SHORT[monthIndex(weekStart)];
  const em = MONTH_SHORT[monthIndex(end)];
  return sm === em ? `${sm} ${dayOfMonth(weekStart)} – ${dayOfMonth(end)}` : `${sm} ${dayOfMonth(weekStart)} – ${em} ${dayOfMonth(end)}`;
}

// ── The week's columns ────────────────────────────────────────────────────

/**
 * Column weights from the date (reference: on a Tuesday .79 / 1.25 / 1 / 1 / 1).
 * Earlier days are narrower, today is the widest, later days are even. A week
 * that doesn't hold today (paging back or ahead) is even.
 */
export const PREVIEW_WEIGHTS: Readonly<Record<DayTense, number>> = { past: 0.79, today: 1.25, future: 1 };

export function previewTense(date: string, todayDate: string): DayTense {
  if (date < todayDate) return 'past';
  if (date === todayDate) return 'today';
  return 'future';
}

export function weekHoldsToday(weekStart: string, todayDate: string): boolean {
  return todayDate >= weekStart && todayDate <= addDateOnlyDays(weekStart, 6);
}

/** Mon–Fri weights for the week starting `weekStart`. */
export function previewWeights(weekStart: string, todayDate: string): number[] {
  const holds = weekHoldsToday(weekStart, todayDate);
  return [0, 1, 2, 3, 4].map((index) => (holds ? PREVIEW_WEIGHTS[previewTense(addDateOnlyDays(weekStart, index), todayDate)] : 1));
}

/** The CSS grid track list for the weights ("minmax(0,0.79fr) minmax(0,1.25fr) …"). */
export function previewGridTracks(weekStart: string, todayDate: string): string {
  return gridTracks(previewWeights(weekStart, todayDate));
}

export interface PreviewColumnHead {
  date: string;
  tense: DayTense;
  /** "Today" on today's column, else "Mon", "Tue" … */
  heading: string;
  day: number;
  /** "3 open"; null when nothing is open (the reference leaves it blank). */
  openText: string | null;
}

export function previewColumnHead(date: string, todayDate: string, openCount: number): PreviewColumnHead {
  const tense = previewTense(date, todayDate);
  return {
    date,
    tense,
    heading: tense === 'today' ? 'Today' : WEEKDAY_SHORT[weekdayOf(date)],
    day: dayOfMonth(date),
    openText: openCount > 0 ? `${openCount} open` : null,
  };
}

// ── Earlier done work folds ───────────────────────────────────────────────

export type DoneFold =
  | { kind: 'none' }
  /** One "n done" line that expands. */
  | { kind: 'folded'; count: number; text: string }
  /** The done cards are shown; `canFold` adds "Hide done" (an earlier day that was expanded). */
  | { kind: 'shown'; count: number; canFold: boolean };

/**
 * Earlier days fold their done work into "n done" (it expands on demand and
 * starts folded on every visit). Today's own done work and later days' are
 * always shown, under the open cards.
 */
export function doneFold(tense: DayTense, doneCount: number, expanded: boolean): DoneFold {
  if (doneCount <= 0) return { kind: 'none' };
  if (tense !== 'past') return { kind: 'shown', count: doneCount, canFold: false };
  if (!expanded) return { kind: 'folded', count: doneCount, text: `${doneCount} done` };
  return { kind: 'shown', count: doneCount, canFold: true };
}

// ── The week model ────────────────────────────────────────────────────────

export interface PreviewTaskLike extends BoardTaskLike {
  finished_at?: string | null;
  /** Plan day (081): the ET day Brent means to work on it; null = it sits on its due day. */
  plan_day?: string | null;
}

// ── Plan days (step 3) ────────────────────────────────────────────────────

/**
 * The day a one-day task sits on in the preview: its plan day, else its due
 * day (Q1; a plan with no due date is placed by the plan, Q5). A plan that has
 * passed on an open task rolls forward to today, with `from` the day it was
 * planned for (Q3): the stored plan is never rewritten and it is never late.
 */
export function previewPlacedDay(task: { plan_day?: string | null; due_at?: string | null }, todayDate: string): { date: string | null; from: string | null } {
  const plan = task.plan_day ?? null;
  if (plan) return plan < todayDate ? { date: todayDate, from: plan } : { date: plan, from: null };
  return { date: etDate(task.due_at ?? null), from: null };
}

/** "from Tue" on a rolled-forward card ("from Dec 2" when it was planned more than a week ago). */
export function planFromText(from: string, todayDate: string): string {
  return `from ${dueWords(from, todayDate)}`;
}

/** The words after a plan move (Q9): "Planned for Wed 16 · Due Thu 17", or "Planned for Wed 16" with no due date. */
export function planMessage(planDay: string | null, dueAt: string | null | undefined): string {
  const due = etDate(dueAt ?? null);
  if (!planDay) return due ? `Not planned · sits on its due day, ${previewDayLabel(due)}` : 'Not planned';
  return due ? `Planned for ${previewDayLabel(planDay)} · Due ${previewDayLabel(due)}` : `Planned for ${previewDayLabel(planDay)}`;
}

/** The handlers a plan save hands to `useTaskMutation().updateTaskWithUndo`. */
export interface PlanSaveHandlers {
  message: string;
  failureMessage: string;
  undoFailureMessage: string;
  onOptimistic: () => void;
  onRollback: () => void;
  onUndo: () => void;
  onUndoFailed: () => void;
}

export type PlanSaveMutation = (
  taskId: string,
  updates: { plan_day: string | null },
  undoUpdates: { plan_day: string | null },
  handlers: PlanSaveHandlers
) => Promise<boolean>;

/**
 * Plan a task for a day, or clear its plan, from anywhere on the preview: a drag, the card's Plan for… menu and
 * the task panel's Plan for field (Brent Q9, Q11: "Undo in the message every time"). The PATCH carries
 * `plan_day` and nothing else (the due date, the tasks after it, priority and status never move). The message
 * says where it is planned and when it is due, with Undo (a passed plan comes back as today, see
 * restorablePlanDay). `apply` shows a plan on screen: the new one at once, the old one when the save fails or
 * is undone, and the new one again when the Undo fails (the message then says so). The same day: nothing sent.
 */
export function savePlanWithUndo(input: {
  taskId: string;
  before: string | null;
  planDay: string | null;
  dueAt: string | null | undefined;
  todayDate: string;
  apply: (planDay: string | null) => void;
  mutate: PlanSaveMutation;
}): Promise<boolean> {
  const { taskId, before, planDay, dueAt, todayDate, apply, mutate } = input;
  if (before === planDay) return Promise.resolve(true);
  const undoPlan = restorablePlanDay(before, dueAt, todayDate);
  return mutate(taskId, { plan_day: planDay }, { plan_day: undoPlan }, {
    message: planMessage(planDay, dueAt),
    failureMessage: "Couldn't change the plan.",
    undoFailureMessage: planDay ? `Couldn't undo: it's still planned for ${previewDayLabel(planDay)}.` : "Couldn't undo: it's still not planned.",
    onOptimistic: () => apply(planDay),
    onRollback: () => apply(before),
    onUndo: () => apply(undoPlan),
    onUndoFailed: () => apply(planDay),
  });
}

export interface PlanChoice {
  date: string;
  /** "Today", "Tomorrow", "Wed 16". */
  label: string;
  /** The day it is planned for (or sits on) now. */
  current: boolean;
  disabled: boolean;
  /** Why a day is off: "after it's due (Thu 17)" (Q2). */
  reason: string | null;
}

/**
 * What "Plan for…" offers a card (Q2, Q9): today and the next six days. A
 * day after the due day is shown but off, with the reason, so the way to a
 * later day is "Move due date…" (the due-date path, unchanged). A task with no
 * due date can go on any of them. The day it sits on now is marked current.
 */
export function planChoices(input: { dueAt: string | null | undefined; planDay: string | null | undefined; todayDate: string; days?: number }): PlanChoice[] {
  const due = etDate(input.dueAt ?? null);
  const placed = previewPlacedDay({ plan_day: input.planDay ?? null, due_at: input.dueAt ?? null }, input.todayDate).date;
  const count = input.days ?? 7;
  return Array.from({ length: count }, (_, index) => {
    const date = addDateOnlyDays(input.todayDate, index);
    const after = Boolean(due && date > due);
    return {
      date,
      label: index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : previewDayLabel(date),
      current: date === placed,
      disabled: after,
      reason: after && due ? `after it's due (${previewDayLabel(due)})` : null,
    };
  });
}

export type PlanDrop =
  | { kind: 'plan'; date: string }
  | { kind: 'same' }
  /** An Overdue task: a drop asks for a new due date through the due-date path (Q10). */
  | { kind: 'due'; date: string }
  | { kind: 'refuse'; message: string };

/**
 * What dropping a card on a day does (Q9, Q10): plan it there (today through
 * its due day); nothing when it is already there; an Overdue task asks for a
 * new due date instead; a day before today or after the due day is refused
 * with the reference's words (the plan is never moved past the deadline).
 */
export function planDropOutcome(task: PreviewTaskLike, date: string, todayDate: string, now: Date): PlanDrop {
  const due = etDate(task.due_at ?? null);
  if (date < todayDate) return { kind: 'refuse', message: 'Pick a day from today on. A plan is never in the past.' };
  if (isOverdueForRail(task, todayDate, now)) return { kind: 'due', date };
  if (due && date > due) return { kind: 'refuse', message: `Pick a day from today through the deadline (${previewDayLabel(due)}). You can move the due date in the task.` };
  if (previewPlacedDay(task, todayDate).date === date && (task.plan_day ?? null) !== null) return { kind: 'same' };
  if (!task.plan_day && due === date) return { kind: 'same' };
  return { kind: 'plan', date };
}

export interface PreviewDay<T> {
  date: string;
  tense: DayTense;
  /** Open one-day tasks due that day: the cards you act on. */
  open: T[];
  /** Done tasks finished that day (else due that day), under the open cards. */
  done: T[];
  /** Faded copies of Overdue tasks originally due that day: they only open the task. */
  late: T[];
  /** Multi-day tasks running through that day (the lane on the week, rows on the Day view). */
  running: T[];
}

export interface PreviewWeekModel<T> {
  weekStart: string;
  /** Mon … Sun. */
  days: PreviewDay<T>[];
  /** Multi-day tasks in the lane, spanning the weekday columns they cover. */
  lane: LanePlacement<T>[];
  /** The one actionable copy of each overdue task (oldest first). */
  overdue: T[];
  /** Every Blocked/Waiting task, once. */
  waiting: T[];
}

/**
 * Each task has one home where it can be acted on (the current board's rule,
 * `splitTodayBoard`): Waiting, Overdue, the multi-day lane, or the day it is
 * due. Done tasks sit on the day they were finished. An overdue task due on a
 * day of the shown week also leaves a faded copy there (never counted, never
 * a second place to act on it).
 */
export function previewWeekModel<T extends PreviewTaskLike>(input: {
  tasks: ReadonlyArray<T>;
  waiting: ReadonlyArray<T>;
  done: ReadonlyArray<T>;
  weekStart: string;
  todayDate: string;
  now: Date;
  /** The board's one-day rule (due date in this week, ET). */
  isInWeek: (task: T) => boolean;
  compare?: (a: T, b: T) => number;
}): PreviewWeekModel<T> {
  const { weekStart, todayDate, now } = input;
  const split = splitTodayBoard({ tasks: input.tasks, waiting: input.waiting, todayDate, now });
  // A planned task is in this week when its plan (rolled forward to today once passed) is; Overdue still goes by
  // the due date alone (splitTodayBoard above), so a plan never hides a late task.
  const weekEnd = addDateOnlyDays(weekStart, 6);
  const inWeek = (task: T) => {
    if (!task.plan_day) return input.isInWeek(task);
    const date = previewPlacedDay(task, todayDate).date;
    return Boolean(date && date >= weekStart && date <= weekEnd);
  };
  const placement = placeWeekTasks(split.board, weekStart, inWeek);
  const late = lateCopiesByDay(split.overdue, weekStart);
  const actionable = new Set<string>([...split.overdue, ...split.waiting, ...split.board].map((task) => task.id));
  const days: PreviewDay<T>[] = Array.from({ length: 7 }, (_, index) => {
    const date = addDateOnlyDays(weekStart, index);
    return { date, tense: previewTense(date, todayDate), open: [], done: [], late: late.get(date) ?? [], running: [] };
  });
  const byDate = new Map(days.map((day) => [day.date, day]));

  for (const task of placement.single) {
    const date = previewPlacedDay(task, todayDate).date;
    if (date) byDate.get(date)?.open.push(task);
  }
  for (const item of placement.lane) {
    for (const day of days) {
      if (day.date >= item.startDate && day.date <= item.dueDate) day.running.push(item.task);
    }
  }
  for (const task of placement.weekendRanges) {
    const start = etDate(task.start_at ?? null);
    const due = etDate(task.due_at);
    for (const day of days.slice(5)) {
      if (start && due && start <= day.date && due >= day.date) day.running.push(task);
    }
  }
  for (const task of input.done) {
    // A task the board now holds open (reopened since) is not also a done line.
    if (actionable.has(task.id)) continue;
    const date = doneDayOf(task);
    const day = date ? byDate.get(date) : undefined;
    if (day && !day.done.some((item) => item.id === task.id)) day.done.push(task);
  }
  if (input.compare) for (const day of days) day.open.sort(input.compare);
  return { weekStart, days, lane: placement.lane, overdue: split.overdue, waiting: split.waiting };
}

/**
 * The day a multi-day card in the lane belongs to (Slice C fix 3), so closing the panel can land on that day's
 * Add task when the card is gone (deleted, moved off the week): its due day when this week shows it (a weekday
 * column or the weekend), else the last weekday its span covers here.
 */
export function laneReturnDay(placement: { dueDate: string; endCol: number }, weekStart: string): string {
  return placement.dueDate <= addDateOnlyDays(weekStart, 6) ? placement.dueDate : addDateOnlyDays(weekStart, placement.endCol);
}

/** Every task id the model offers an action on (cards, lane, Overdue, Waiting), with how many times. */
export function actionableCounts<T extends { id: string }>(model: PreviewWeekModel<T>): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (task: T) => counts.set(task.id, (counts.get(task.id) ?? 0) + 1);
  for (const day of model.days) day.open.forEach(add);
  model.lane.forEach((item) => add(item.task));
  // A weekend-only range is drawn on its weekend days, but it is one task: count it once.
  const weekendRanges = new Set<string>();
  for (const day of model.days.slice(5)) {
    for (const task of day.running) {
      if (model.lane.some((item) => item.task.id === task.id) || weekendRanges.has(task.id)) continue;
      weekendRanges.add(task.id);
      add(task);
    }
  }
  model.overdue.forEach(add);
  model.waiting.forEach(add);
  return counts;
}

// ── Labels on a card ──────────────────────────────────────────────────────

export interface DeadlineLabel {
  text: string;
  tone: 'normal' | 'late' | 'done';
}

/**
 * The small label at the right of a card, only when it adds something:
 *   - a done card says "Done";
 *   - a passed deadline says it is late ("Late · was due 9 AM", "Late · was due Mon");
 *   - a deadline later than the day the card sits on ("Due Thu", "Due Thu 2 PM",
 *     "Due Dec 28" more than a week out);
 *   - a timed deadline on that day ("Due 2 PM").
 * An end-of-day deadline on the card's own day says nothing (the column says it).
 */
export function deadlineLabel(input: {
  columnDate: string;
  dueAt: string | null | undefined;
  todayDate: string;
  now: Date;
  done?: boolean;
  /**
   * The task's stored plan (081). A plan rolled forward onto a later column (Q3) is still compared with the
   * due day from the day it was planned, as the mock's planTag does: planned Tue, due Thu, shown on Thu = "Due Thu".
   */
  planDate?: string | null;
}): DeadlineLabel | null {
  if (input.done) return { text: 'Done', tone: 'done' };
  const dueAt = input.dueAt ?? null;
  const dueDate = etDate(dueAt);
  if (!dueAt || !dueDate) return null;
  const time = dueTimeText(dueAt);
  if (isPastDue(dueAt, input.now)) {
    if (dueDate === input.todayDate) return { text: time ? `Late · was due ${time}` : 'Late', tone: 'late' };
    return { text: `Late · was due ${dueWords(dueDate, input.todayDate)}`, tone: 'late' };
  }
  const from = input.planDate && input.planDate < input.columnDate ? input.planDate : input.columnDate;
  if (dueDate > from) {
    const words = dueDate > addDateOnlyDays(from, 6) ? `${MONTH_SHORT[monthIndex(dueDate)]} ${dayOfMonth(dueDate)}` : WEEKDAY_SHORT[weekdayOf(dueDate)];
    return { text: time ? `Due ${words} ${time}` : `Due ${words}`, tone: 'normal' };
  }
  if (time) return { text: `Due ${time}`, tone: 'normal' };
  return null;
}

/** "Mon" within the last week, "Dec 2" before that. */
function dueWords(dueDate: string, todayDate: string): string {
  if (dueDate >= addDateOnlyDays(todayDate, -6)) return WEEKDAY_SHORT[weekdayOf(dueDate)];
  return `${MONTH_SHORT[monthIndex(dueDate)]} ${dayOfMonth(dueDate)}`;
}

// ── Checklist ticks ───────────────────────────────────────────────────────

/** A card draws this many ticks at most; a longer checklist fills them in proportion. */
export const MAX_TICKS = 8;

/**
 * The small progress ticks and "1/3" count, only when a checklist (or step
 * tasks) really exists. No checklist, no ticks: no invented progress.
 */
export function progressTicks(rows: ReadonlyArray<{ is_done: boolean }> | null | undefined, max = MAX_TICKS): { ticks: boolean[]; text: string; label: string } | null {
  const total = rows?.length ?? 0;
  if (!rows || total === 0) return null;
  const done = rows.filter((row) => row.is_done).length;
  const count = Math.min(total, max);
  // A long checklist is drawn as `max` ticks in proportion (Slice C): any progress shows at least one tick, and
  // only a finished list fills them all, so "1/20" never reads as nothing done and "19/20" never as finished.
  const filled = total <= max ? done : done === 0 ? 0 : done === total ? max : Math.min(max - 1, Math.max(1, Math.round((done / total) * max)));
  const ticks = Array.from({ length: count }, (_, index) => (total <= max ? Boolean(rows[index]?.is_done) : index < filled));
  // Ticks show how far along it is, left to right.
  if (total <= max) ticks.sort((a, b) => Number(b) - Number(a));
  return { ticks, text: `${done}/${total}`, label: `${done} of ${total} checklist items done` };
}

// ── Meetings line ─────────────────────────────────────────────────────────

export interface MeetingLike {
  title: string;
  start: string;
  end: string;
}

/**
 * The one meeting line under the date: the meeting under way or next, and
 * how many more are left today (the "· n more" that unfolds the list).
 */
export function meetingLine<T extends MeetingLike>(events: ReadonlyArray<T>, nowMs: number): { next: T | null; now: boolean; more: number; total: number } {
  const sorted = [...events].filter((event) => Number.isFinite(Date.parse(event.start))).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const upcoming = sorted.filter((event) => Date.parse(event.end) > nowMs);
  const next = upcoming[0] ?? null;
  const now = Boolean(next && Date.parse(next.start) <= nowMs);
  return { next, now, more: Math.max(0, upcoming.length - 1), total: sorted.length };
}
