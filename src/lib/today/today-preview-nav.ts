/**
 * Baseline redesign v2, Slice B: how the Today preview moves around (design
 * packet `pm/builds/baseline-redesign-v2`, renders today-panel.png and
 * today-phone.png). Pure rules only, so `npm run test:today-preview` pins them
 * without a browser:
 *
 *   - which view shows: a day as a list (from `?day=`, or today on a phone,
 *     as the current board does) or the week;
 *   - how the board lays out beside the open task panel (grouped rows by day
 *     when the row is tight; the CSS picks between the two at its width);
 *   - where ↑ / ↓ move focus between cards (the panel's own order is
 *     `inlinePanelOrder` in task-panel.ts: what is shown, in page order);
 *   - the sample week's panel: open, close, move, and close when its task
 *     leaves the shown scope (a local reducer; the sample never mounts a
 *     real task and never touches the URL's `?task`).
 *
 * The current board's own day rules (`today-day.ts`) are reused, never re-derived.
 */
import { neighbourTaskId } from '../task-panel';
import { etDate } from '../task-range';
import { addDateOnlyDays } from './week-board';
import { stepDay, viewedDay } from './today-day';
import { previewDayLabel } from './today-preview';

/** Phones get the day list first (the current board's breakpoint). */
export const PREVIEW_PHONE_QUERY = '(max-width: 767px)';

export interface DayBounds {
  /** First and last day the view can show (the sample week); none for real tasks. */
  start: string;
  end: string;
}

export interface PreviewView {
  mode: 'week' | 'day';
  /** The day shown as a list (Day view), else null. */
  day: string | null;
}

const within = (day: string, bounds?: DayBounds) => !bounds || (day >= bounds.start && day <= bounds.end);

/**
 * Which view the preview shows. A `?day=` link opens that day (inside the
 * bounds, for the sample week); with none, a phone lands on today's list
 * (today-phone.png) until "Week" is picked; anything else is the week.
 */
export function previewView(input: { dayParam: string | null; phone: boolean; phoneWeek: boolean; todayDate: string; bounds?: DayBounds }): PreviewView {
  const dayParam = input.dayParam && within(input.dayParam, input.bounds) ? input.dayParam : null;
  const day = viewedDay({ dayParam, phone: input.phone, phoneWeek: input.phoneWeek, todayDate: input.todayDate });
  return day && within(day, input.bounds) ? { mode: 'day', day } : { mode: 'week', day: null };
}

/** The day "Day" opens from the week: today when the shown week holds it, else that week's Monday. */
export function dayToOpen(weekStart: string, todayDate: string): string {
  return todayDate >= weekStart && todayDate <= addDateOnlyDays(weekStart, 6) ? todayDate : weekStart;
}

/** The day ‹ / › goes to from the Day view, or null at the bounds (the sample week's ends). */
export function previewStepDay(day: string, direction: 'prev' | 'next', bounds?: DayBounds): string | null {
  const next = stepDay(day, direction);
  return within(next, bounds) ? next : null;
}

export type BoardLayout = 'week' | 'grouped' | 'day';

/**
 * The board's layout. With a task open beside the week, the week compacts to
 * grouped rows by day (today-panel.png); the page renders the week as well and
 * its CSS keeps the columns when the row is wide enough for them.
 */
export function previewBoardLayout(input: { mode: 'week' | 'day'; panelOpen: boolean }): BoardLayout {
  if (input.mode === 'day') return 'day';
  return input.panelOpen ? 'grouped' : 'week';
}

/** The card ↑ / ↓ moves focus to on the board (no wrap), or null at an end. */
export function cardKeyTarget(order: readonly string[], currentId: string | null, key: string): string | null {
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null;
  return neighbourTaskId(order, currentId, key === 'ArrowDown' ? 'down' : 'up');
}

// ── The sample week's panel ───────────────────────────────────────────────

export interface SamplePanelState {
  /** The sample task shown in the panel, or null (closed). */
  open: string | null;
  /** When it was opened by a click (the panel slides in and takes focus only then). */
  openedAt: number;
  /** The page's scroll when the panel opened (closing puts the page back there, as the real panel does). */
  scrollY: number;
}

export type SamplePanelAction =
  | { type: 'open'; id: string; at: number; scrollY?: number }
  | { type: 'close' }
  | { type: 'visible'; ids: readonly string[] };

export const SAMPLE_PANEL_CLOSED: SamplePanelState = { open: null, openedAt: 0, scrollY: 0 };

/**
 * The sample week's panel selection. Opening another task while one is open
 * keeps the panel (and its slide-in moment; the panel's ↑ / ↓ open the next
 * shown task the same way); a task no longer shown (another scope) closes it.
 */
export function samplePanelReducer(state: SamplePanelState, action: SamplePanelAction): SamplePanelState {
  switch (action.type) {
    case 'open':
      if (state.open === action.id) return state;
      return state.open
        ? { open: action.id, openedAt: state.openedAt, scrollY: state.scrollY }
        : { open: action.id, openedAt: action.at, scrollY: action.scrollY ?? 0 };
    case 'close':
      return state.open === null ? state : SAMPLE_PANEL_CLOSED;
    case 'visible':
      return state.open !== null && !action.ids.includes(state.open) ? SAMPLE_PANEL_CLOSED : state;
  }
}

// ── Slice C: quick add, checklist progress on cards ──────────────────────

/**
 * What the quick add line says the new task gets: "Due Wed 16". The app's
 * create path can only set a due date (no plan date exists), so the words are
 * never "Plan for".
 */
export function quickAddDueText(date: string): string {
  return `Due ${previewDayLabel(date)}`;
}

/** Whether a day offers quick add: today and later (as the board's "+ add"). */
export function canQuickAdd(date: string, todayDate: string): boolean {
  return date >= todayDate;
}

/** A checklist row as a card counts it (the board's read: `task_checklist_items(is_done, unit_count)`). */
export interface ChecklistRowLike {
  is_done: boolean;
  unit_count?: number | null;
}

/**
 * The page's tasks after the panel changed one task's checklist (a tick, an
 * add, an edit, a delete): that task's `checklist_rows` become the panel's
 * rows, so its card's ticks and "3/5" follow at once (the save itself is the
 * panel's own; a reload reads the same rows). Other tasks, and a task the
 * page doesn't show, are left as they are (the same array back when nothing
 * changed).
 */
export function withChecklistRows<T extends { id: string; checklist_rows?: ReadonlyArray<ChecklistRowLike> | null }>(
  tasks: T[],
  taskId: string,
  rows: ReadonlyArray<ChecklistRowLike>
): T[] {
  if (!tasks.some((task) => task.id === taskId)) return tasks;
  const next = rows.map((row) => ({ is_done: Boolean(row.is_done), unit_count: row.unit_count ?? null }));
  return tasks.map((task) => (task.id === taskId ? { ...task, checklist_rows: next } : task));
}

/** The real preview's own rows (the board read, Waiting, this week's done lines). */
export interface PreviewLists<T> {
  tasks: T[];
  waiting: T[];
  done: T[];
}

type ListTask = { id: string; status: string; finished_at?: string | null; due_at?: string | null; plan_day?: string | null };

function replaceIn<T extends { id: string }>(list: T[], id: string, next: T): T[] {
  return list.map((task) => (task.id === id ? next : task));
}

/**
 * The preview's rows after a save in the task panel (Slice C), so the board
 * shows it at once instead of after the page re-reads: a changed due date
 * moves the card (off the week too), Done makes it a done line on today
 * (as the card's own circle does), Parked and Missed take it off the board, a
 * reopened done line is open again. Anything else is merged into the row
 * where it is. A task the page doesn't hold is left alone.
 */
export function listsAfterPanelSave<T extends ListTask>(lists: PreviewLists<T>, taskId: string, updates: Partial<T>, nowIso: string): PreviewLists<T> {
  const inTasks = lists.tasks.find((task) => task.id === taskId);
  const inWaiting = lists.waiting.find((task) => task.id === taskId);
  const inDone = lists.done.find((task) => task.id === taskId);
  const current = inTasks ?? inWaiting ?? inDone;
  if (!current) return lists;
  const merged = { ...current, ...updates } as T;
  const without = (list: T[]) => list.filter((task) => task.id !== taskId);
  if (merged.status === 'Done') {
    const line = current.status === 'Done' ? merged : ({ ...merged, finished_at: nowIso } as T);
    return { tasks: without(lists.tasks), waiting: without(lists.waiting), done: inDone ? replaceIn(lists.done, taskId, line) : [...lists.done, line] };
  }
  if (merged.status === 'Parked' || merged.status === 'Missed') {
    return { tasks: without(lists.tasks), waiting: without(lists.waiting), done: without(lists.done) };
  }
  if (inTasks) return { tasks: replaceIn(lists.tasks, taskId, merged), waiting: without(lists.waiting), done: without(lists.done) };
  if (inWaiting) return { tasks: lists.tasks, waiting: replaceIn(lists.waiting, taskId, merged), done: without(lists.done) };
  // A done line opened again: it is an open task on the board.
  return { tasks: [merged, ...lists.tasks], waiting: lists.waiting, done: without(lists.done) };
}

/** The preview's rows without a task deleted in the panel (its card goes at once). */
export function listsWithoutTask<T extends { id: string }>(lists: PreviewLists<T>, taskId: string): PreviewLists<T> {
  if (![lists.tasks, lists.waiting, lists.done].some((list) => list.some((task) => task.id === taskId))) return lists;
  const without = (list: T[]) => list.filter((task) => task.id !== taskId);
  return { tasks: without(lists.tasks), waiting: without(lists.waiting), done: without(lists.done) };
}

/** The preview's rows after other tasks' due dates changed (a cascade, its "How far" switch, its Undo). */
export function listsAfterDateChanges<T extends ListTask>(
  lists: PreviewLists<T>,
  changes: ReadonlyArray<{ task_id: string; due_at: string | null; plan_day?: string | null }>
): PreviewLists<T> {
  if (changes.length === 0) return lists;
  const dueById = new Map(changes.map((change) => [change.task_id, change.due_at]));
  // A plan the server says it put back (the due-change Undo, Q4) is taken as it is.
  const planById = new Map(changes.filter((change) => "plan_day" in change).map((change) => [change.task_id, change.plan_day ?? null]));
  // A due date moved before the plan pulls the plan along, as 081's trigger does on the server (Q4).
  const moved = (task: T): T => {
    const due_at = dueById.get(task.id) ?? null;
    if (planById.has(task.id)) return { ...task, due_at, plan_day: planById.get(task.id) ?? null } as T;
    const dueDay = etDate(due_at);
    const plan_day = task.plan_day && dueDay && dueDay < task.plan_day ? dueDay : task.plan_day;
    return (task.plan_day === undefined ? { ...task, due_at } : { ...task, due_at, plan_day }) as T;
  };
  const apply = (list: T[]) => (list.some((task) => dueById.has(task.id)) ? list.map((task) => (dueById.has(task.id) ? moved(task) : task)) : list);
  const next = { tasks: apply(lists.tasks), waiting: apply(lists.waiting), done: apply(lists.done) };
  return next.tasks === lists.tasks && next.waiting === lists.waiting && next.done === lists.done ? lists : next;
}
