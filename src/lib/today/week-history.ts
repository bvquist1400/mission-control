import { etDate } from '@/lib/task-range';
import { addDateOnlyDays } from '@/lib/today/week-board';
import { stripDateLabel } from '@/lib/today/today-board';
import { mondayOf, parseDayParam } from '@/lib/today/today-day';

/**
 * Today: a week other than the current one (Brent 12/7, Week 49 showed
 * "nothing done" on every day). The current week's board streams its Done
 * tasks from the server; any other week now loads the same story on demand
 * from `GET /api/today/week-history`:
 *
 *   1. Done: Done tasks of that week, drawn as the current week's done lines,
 *      on the same day the current week uses (Brent 12/7, "Yes, day
 *      finished"): the ET day the task was FINISHED, else its due day when the
 *      finish time is unknown (`queryWeekDoneTasks`, `done-day.ts`).
 *   2. Late: the faded late copies keep working (they come from the open tasks
 *      the board already loads; nothing new here).
 *   3. Missed: Missed tasks (recurring occurrences that were never done) due
 *      that week, a faded "Missed" line on their due day.
 *   4. Moved: tasks that were due on a day of that week and whose due date was
 *      moved since, a faded "Moved" line on that day saying where the task is
 *      due now. Read from the due-date move log (`task_due_moves`, migration
 *      080: a trigger records EVERY due-date change, whatever path made it,
 *      from the day 080 is applied; Brent 12/7, "Yes, record moves") and, for
 *      moves made BEFORE it only, the records Baseline already kept: the
 *      cascade log (the edited task and every task it moved), the brief's
 *      Tomorrow / Move (`brief_items.prior_due`) and the unblock record's due
 *      change (`task_unblocks`). From 080's install time on the log is the
 *      one source (`recordsBeforeInstall`), so an edit plus an unblock or a
 *      cascade in one save can't draw a date the log collapsed away; an
 *      older record that the move log also holds (a save made as 080 went
 *      in) is dropped (`dedupeDueChanges`). A task appears once PER WEEK it was moved
 *      out of (Brent 12/7, "Yes, once per week"): on the day its earliest move
 *      out of that week left, so a task rolled forward week to week shows in
 *      every week it passed through.
 *
 * The current week is unchanged: it shows none of this extra data. Everything
 * here is pure and browser-safe; the reads are in `week-history-queries.ts`.
 */

/** Where a date-change record comes from. */
export type DueChangeSource = 'due_move' | 'cascade_root' | 'cascade_move' | 'brief' | 'unblock';

/** One recorded due-date change of a task: it was due `old_due_at` until `at`. */
export interface DueChangeRecord {
  task_id: string;
  old_due_at: string | null;
  new_due_at: string | null;
  /** When the change was made (the record's own time). */
  at: string;
  source: DueChangeSource;
}

/** A moved task's place on the board: due `from_date` before, `to_date` (ET) now (null = no date now). */
export interface MovedPlacement {
  task_id: string;
  from_date: string;
  to_date: string | null;
  moved_at: string;
  source: DueChangeSource;
}

const SOURCE_ORDER: Record<DueChangeSource, number> = { due_move: 0, cascade_root: 1, cascade_move: 2, brief: 3, unblock: 4 };

/** How far apart (ms) an older record and the move log's row for the same change can be timed (separate requests of one save). */
export const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

const sameInstant = (a: string | null, b: string | null): boolean => {
  if (a === null || b === null) return a === b;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  return Number.isFinite(aMs) && aMs === bMs;
};

/**
 * The records with each older record (cascade log, brief, unblock) dropped
 * when the move log (080, source 'due_move') holds the same change: same
 * task, same old and new due instant, timed within DUPLICATE_WINDOW_MS. The
 * trigger logs every due change, so after 080 a cascade, brief or unblock
 * move is recorded twice; the move log's row is kept (it is the one every
 * path writes). Since fix round 4 the older records made after 080's install
 * are dropped first (`recordsBeforeInstall`); this still catches a save that
 * was under way as 080 went in (its older record timed by the transaction's
 * start, just before the install time, its log row just after).
 */
export function dedupeDueChanges(records: ReadonlyArray<DueChangeRecord>): DueChangeRecord[] {
  const logged = new Map<string, DueChangeRecord[]>();
  for (const record of records) {
    if (record.source !== 'due_move') continue;
    const list = logged.get(record.task_id) ?? [];
    list.push(record);
    logged.set(record.task_id, list);
  }
  return records.filter((record) => {
    if (record.source === 'due_move') return true;
    const atMs = Date.parse(record.at);
    return !(logged.get(record.task_id) ?? []).some(
      (row) =>
        sameInstant(row.old_due_at, record.old_due_at) &&
        sameInstant(row.new_due_at, record.new_due_at) &&
        Number.isFinite(atMs) &&
        Math.abs(Date.parse(row.at) - atMs) <= DUPLICATE_WINDOW_MS
    );
  });
}

/**
 * Fix round 4 (Brent 12/7, "yes start the fix round"): once 080 is in, its
 * log is the only source of moves. `installedAt` is when 080 started
 * recording (`task_due_moves_install`, one row for everybody, so it holds for
 * a user with no log rows yet): an older record (cascade, brief, unblock)
 * counts only if it was made before then; the log's own rows always count.
 * The log keeps one row per task per transaction, so a save that edited a
 * task and then unblocked or cascaded it is one row from where the task was
 * before the save, while the older record would name the in-between date.
 * `installedAt` null (080 not applied, or the marker unreadable): every
 * record counts, as before 080. A record with no readable time is dropped
 * when there is a cutoff (it can't be placed on either side of it).
 */
export function recordsBeforeInstall(records: ReadonlyArray<DueChangeRecord>, installedAt: string | null): DueChangeRecord[] {
  if (!installedAt) return [...records];
  const cutoff = recordTimeMicros(installedAt);
  if (!Number.isFinite(cutoff)) return [...records];
  return records.filter((record) => record.source === 'due_move' || recordTimeMicros(record.at) < cutoff);
}

/** The seven ET dates of the week starting `weekStart` (Mon–Sun). */
export function weekDatesOf(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addDateOnlyDays(weekStart, index));
}

/** `?week_start=` for the week-history read: a real date (2000–2099), taken to its Monday. Anything else: null. */
export function parseWeekStartParam(raw: string | string[] | null | undefined): string | null {
  const day = parseDayParam(raw);
  return day ? mondayOf(day) : null;
}

/**
 * The records' earliest change per task (by the record's time; same time: the
 * earlier old due, then the source). With `weekStart`, only records whose old
 * due day (ET) is in that week count: the task's earliest move OUT OF that week.
 */
export function earliestChangeByTask(records: ReadonlyArray<DueChangeRecord>, weekStart?: string): Map<string, DueChangeRecord> {
  const days = weekStart ? new Set(weekDatesOf(weekStart)) : null;
  const byTask = new Map<string, DueChangeRecord>();
  for (const record of records) {
    if (!record.task_id || !record.old_due_at) continue;
    const from = etDate(record.old_due_at);
    if (!from || (days && !days.has(from))) continue;
    const atMs = Date.parse(record.at);
    if (!Number.isFinite(atMs)) continue;
    const current = byTask.get(record.task_id);
    if (!current || compareRecords(record, current) < 0) byTask.set(record.task_id, record);
  }
  return byTask;
}

/**
 * A record time in microseconds since the epoch. The database keeps
 * microseconds (080's moved_at is clock_timestamp(), so two moves of one task
 * in one transaction differ only there) and PostgREST sends them
 * ("…:12.123456+00:00"), but Date.parse keeps milliseconds only.
 */
export function recordTimeMicros(at: string): number {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return NaN;
  const fraction = /T\d{2}:\d{2}:\d{2}\.(\d+)/.exec(at)?.[1] ?? '';
  return ms * 1000 + Number(fraction.slice(3, 6).padEnd(3, '0'));
}

function compareRecords(a: DueChangeRecord, b: DueChangeRecord): number {
  const at = recordTimeMicros(a.at) - recordTimeMicros(b.at);
  if (at !== 0) return at;
  const due = Date.parse(a.old_due_at as string) - Date.parse(b.old_due_at as string);
  if (due !== 0) return due;
  return SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
}

/**
 * The moved tasks to draw in the week starting `weekStart`: one Moved line
 * per task per week it was moved out of (Brent 12/7, "Yes, once per week").
 * Of the task's records whose OLD due day is in this week, the earliest (by
 * when it was made) gives the day; the line sits on that day and says where
 * the task is due now (`currentDueById`: its due_at as it is now, null = no
 * date). Not per hop: a task moved Mon → Wed → Fri inside one week is one line
 * on Mon "to <now>". A task rolled forward Fri 27 Nov → Mon 30 Nov → Mon 7 Dec
 * shows in Week 48 (Fri) and in Week 49 (Mon), both "to Mon 7 Dec". A task
 * now due on that very day again (moved back), or one not in `currentDueById`
 * (deleted, or out of the scope), is not drawn. Sorted by day, then by when it
 * moved.
 */
export function movedInWeek(
  records: ReadonlyArray<DueChangeRecord>,
  currentDueById: ReadonlyMap<string, string | null>,
  weekStart: string
): MovedPlacement[] {
  const placed: MovedPlacement[] = [];
  for (const [taskId, first] of earliestChangeByTask(records, weekStart)) {
    if (!currentDueById.has(taskId)) continue;
    const from = etDate(first.old_due_at);
    if (!from) continue;
    const to = etDate(currentDueById.get(taskId) ?? null);
    if (to === from) continue;
    placed.push({ task_id: taskId, from_date: from, to_date: to, moved_at: first.at, source: first.source });
  }
  return placed.sort((a, b) => (a.from_date === b.from_date ? recordTimeMicros(a.moved_at) - recordTimeMicros(b.moved_at) : a.from_date < b.from_date ? -1 : 1));
}

/** The task ids of records whose old due date falls in the week (the candidates `movedInWeek` may draw). */
export function candidateTaskIds(records: ReadonlyArray<DueChangeRecord>, weekStart: string): string[] {
  const days = new Set(weekDatesOf(weekStart));
  const ids = new Set<string>();
  for (const record of records) {
    const from = etDate(record.old_due_at);
    if (record.task_id && from && days.has(from)) ids.add(record.task_id);
  }
  return [...ids];
}

/** A brief item's `prior_due` (064: [{ id, due_at, applied_due_at }]) as records, timed by when the item was acted on. */
export function briefPriorDueRecords(item: { prior_due: unknown; acted_at: string | null; updated_at: string | null }): DueChangeRecord[] {
  if (!Array.isArray(item.prior_due)) return [];
  const at = item.acted_at ?? item.updated_at;
  if (!at) return [];
  const records: DueChangeRecord[] = [];
  for (const entry of item.prior_due) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, due_at, applied_due_at } = entry as { id?: unknown; due_at?: unknown; applied_due_at?: unknown };
    if (typeof id !== 'string' || typeof due_at !== 'string') continue;
    records.push({ task_id: id, old_due_at: due_at, new_due_at: typeof applied_due_at === 'string' ? applied_due_at : null, at, source: 'brief' });
  }
  return records;
}

/** Tasks by their ET due day within the week (other days dropped). */
export function byDueDay<T extends { due_at: string | null }>(tasks: ReadonlyArray<T>, weekStart: string): Map<string, T[]> {
  const byDay = new Map<string, T[]>(weekDatesOf(weekStart).map((date) => [date, []]));
  for (const task of tasks) {
    const date = etDate(task.due_at);
    if (date && byDay.has(date)) byDay.get(date)!.push(task);
  }
  return byDay;
}

/**
 * The done lines of a week that isn't the current one: the board's own done
 * list (what it streamed plus anything just ticked Done here) and the
 * week-history read's Done tasks, each task once (the board's copy wins). A
 * task the board now holds as open (`openIds`: reopened since the read) is
 * left out, so it is never drawn open and done at once.
 */
export function mergeWeekDone<T extends { id: string }>(boardDone: ReadonlyArray<T>, historyDone: ReadonlyArray<T>, openIds: ReadonlySet<string>): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const task of [...boardDone, ...historyDone]) {
    if (seen.has(task.id) || openIds.has(task.id)) continue;
    seen.add(task.id);
    merged.push(task);
  }
  return merged;
}

/**
 * What the board draws from a week's history: the done lines (see
 * `mergeWeekDone`), the Missed tasks by due day and the moved tasks by their
 * original day. With no history (the current week) the done lines are the
 * board's own, untouched, and there are no missed or moved lines. A task the
 * board now holds as open gets no done or missed line.
 */
export function weekHistoryDays<T extends { id: string; due_at: string | null }, M extends { task_id: string; from_date: string }>(input: {
  weekStart: string;
  boardDone: ReadonlyArray<T>;
  history: { done: ReadonlyArray<T>; missed: ReadonlyArray<T>; moved: ReadonlyArray<M> } | null;
  openIds: ReadonlySet<string>;
}): { done: ReadonlyArray<T>; missedByDate: Map<string, T[]>; movedByDate: Map<string, M[]> } {
  const { weekStart, boardDone, history, openIds } = input;
  const movedByDate = new Map<string, M[]>(weekDatesOf(weekStart).map((date) => [date, []]));
  if (!history) return { done: boardDone, missedByDate: byDueDay<T>([], weekStart), movedByDate };
  for (const item of history.moved) movedByDate.get(item.from_date)?.push(item);
  return {
    done: mergeWeekDone(boardDone, history.done, openIds),
    missedByDate: byDueDay(history.missed.filter((task) => !openIds.has(task.id)), weekStart),
    movedByDate,
  };
}

/** The history copies shown per day before "+ n more" (missed and moved each). */
export const HISTORY_COPY_LIMIT = 3;

/** A Missed copy's accessible name: "Water the plants: missed, was due Mon 30 Nov." */
export function missedCopyLabel(title: string, dueDate: string | null): string {
  return `${title.trim()}: missed${dueDate ? `, was due ${stripDateLabel(dueDate)}` : ''}.`;
}

/** The words after "Moved": "to Wed 2 Dec", or "no date now" for a task with no due date. */
export function movedToText(toDate: string | null): string {
  return toDate ? `to ${stripDateLabel(toDate)}` : 'no date now';
}

/** A Moved copy's accessible name: "Send the export: moved to Wed 2 Dec (was due Mon 30 Nov)." */
export function movedCopyLabel(title: string, fromDate: string, toDate: string | null): string {
  const to = toDate ? `moved to ${stripDateLabel(toDate)}` : 'moved, no due date now';
  return `${title.trim()}: ${to} (was due ${stripDateLabel(fromDate)}).`;
}
