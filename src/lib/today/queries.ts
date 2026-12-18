import type { SupabaseClient } from '@supabase/supabase-js';
import {
  normalizeTaskWithRelationsList,
  TASK_WITH_RELATIONS_SELECT,
} from '@/lib/task-relations';
import {
  fetchTaskDependencySummaries,
  type TaskDependencySummary,
} from '@/lib/task-dependencies';
import { buildDayWindows, calculateBusyStats } from '@/lib/calendar';
import { DEFAULT_WORKDAY_CONFIG } from '@/lib/workday';
import { calculateSprintProgressMetrics } from '@/lib/today/sprint-progress';
import {
  filterTasksByScope,
  type TaskScope,
} from '@/lib/personal-exclusion';
import type { TaskWithImplementation } from '@/types/database';
import { addDateOnlyDays, getDateStartInTimeZone } from '@/lib/today/week-board';
import { fetchAllPages } from '@/lib/task-dependency-links';
import { doneInstantOf, finishTimesFromTransitions, type StatusTransitionRow } from '@/lib/today/done-day';

/**
 * Multi-day tasks S2: the Today page's task reads also embed each task's
 * checklist rows (`is_done`, `unit_count`) so the card fill and "3/5 steps"
 * come from the same query (one request, no per-task reads). Exposed on the
 * task as `checklist_rows`.
 *
 * Break into tasks (066): an umbrella's step tasks ride along the same way
 * (`step_tasks`, id/title/status), so its card counts the new tasks instead of
 * its checklist (Brent 10/29: "Today counts the new tasks"; `progressRowsFor`).
 */
export const TODAY_TASK_SELECT = `${TASK_WITH_RELATIONS_SELECT}, checklist_rows:task_checklist_items(is_done, unit_count), step_tasks:tasks!parent_task_id(id, title, status)`;

/** A PostgREST filter value in double quotes (timestamps carry ':' and '.', reserved inside or=()). */
function quotedFilterValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function normalizeTodayTasks(rows: Array<Record<string, unknown>>): TaskWithImplementation[] {
  return normalizeTaskWithRelationsList(rows).map((task) => ({
    ...task,
    checklist_rows: Array.isArray(task.checklist_rows) ? task.checklist_rows : [],
    step_tasks: Array.isArray(task.step_tasks) ? task.step_tasks : [],
  }));
}

/** The last instant of today's ET date (a task whose start is on or before it has started). */
export function endOfEtDay(now: Date, timeZone: string): Date {
  const today = getDateInTimeZone(now, timeZone);
  return new Date(getDateStartInTimeZone(addDateOnlyDays(today, 1), timeZone).getTime() - 1);
}

/**
 * Shared query layer for the Today page and the `/api/tasks?view=...` branches.
 *
 * These functions are the single source of truth for the Today-related task
 * views. `/api/tasks/route.ts` delegates its `view=top3`, `view=weekly_board`,
 * `view=waiting_summary`, and `view=needs_review_count` branches here, and the
 * server-rendered Today page calls them directly. Behavior must stay identical
 * to the original inline route logic so the MCP and other API clients keep
 * working unchanged.
 */

export type WaitingSummaryTask = TaskWithImplementation & {
  dependencies: TaskDependencySummary[];
  dependency_blocked: boolean;
  /** The note 079 wrote, while its block is open (the rail folds that one; a note Brent typed stays listed). */
  auto_waiting_on: string | null;
};

/**
 * 079's open block records for these tasks: task id -> the note it wrote (null when
 * it kept Brent's). Chunks of 100 ids. A failed read gives an empty map, so the rail
 * then folds only task-waits with no note at all (never hides a typed note).
 */
async function fetchAutoBlockNotes(
  supabase: SupabaseClient,
  userId: string,
  taskIds: string[]
): Promise<Map<string, string | null>> {
  const notes = new Map<string, string | null>();
  try {
    for (let i = 0; i < taskIds.length; i += 100) {
      const { data, error } = await supabase
        .from('task_auto_blocks')
        .select('task_id, filled_waiting_on')
        .eq('user_id', userId)
        .is('closed_at', null)
        .in('task_id', taskIds.slice(i, i + 100));
      if (error) return new Map();
      for (const row of (data ?? []) as Array<{ task_id: string; filled_waiting_on: string | null }>) {
        notes.set(row.task_id, row.filled_waiting_on);
      }
    }
  } catch {
    return new Map();
  }
  return notes;
}

export interface TodayCalendarEvent {
  title: string;
  start: string;
  end: string;
  location: string | null;
}

export interface TodayCalendarResult {
  events: TodayCalendarEvent[];
  busyMinutes: number;
}

export interface CurrentSprintChip {
  id: string;
  name: string;
  completedTasks: number;
  totalTasks: number;
  onTrack: boolean;
}

export interface LatestSyncSummary {
  task_ids: string[];
  promoted: number;
  demoted: number;
  skipped_pinned: number;
  synced_at: string;
}

function isMissingSyncEventTable(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const maybeCode = 'code' in error ? String((error as { code?: unknown }).code || '') : '';
  const maybeMessage = 'message' in error ? String((error as { message?: unknown }).message || '') : '';

  return maybeCode === '42P01' || (maybeMessage.includes('today_sync_events') && maybeMessage.includes('not exist'));
}

function getDateInTimeZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;

  if (!year || !month || !day) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  return `${year}-${month}-${day}`;
}

/**
 * Top 3 actionable tasks: Planned/In Progress ordered by priority_score DESC.
 * Mirrors the `view=top3` branch. A multi-day task whose start date is after
 * today (ET) isn't actionable yet and stays out (it shows on the board on its
 * days); tasks without a start date are unaffected. A task due by the end of
 * today is never left out by its start: a start left after the due (an Undo or
 * a FamCal due move, read as a one-day task) is overdue or due today, not a
 * future range.
 */
export async function queryTopThreeTasks(
  supabase: SupabaseClient,
  userId: string,
  scope: TaskScope = 'all',
  now: Date = new Date()
): Promise<TaskWithImplementation[]> {
  const startedBy = endOfEtDay(now, DEFAULT_WORKDAY_CONFIG.timezone).toISOString();
  let query = supabase
    .from('tasks')
    .select(TODAY_TASK_SELECT)
    .eq('user_id', userId)
    .in('status', ['Planned', 'In Progress'])
    .or(`start_at.is.null,start_at.lte.${quotedFilterValue(startedBy)},due_at.lte.${quotedFilterValue(startedBy)}`)
    .order('priority_score', { ascending: false })
    .order('id', { ascending: true });

  query = query.limit(scope === 'all' ? 3 : 1000);
  const { data, error } = await query;

  if (error) {
    throw error;
  }

  return filterTasksByScope(
    normalizeTodayTasks((data || []) as Array<Record<string, unknown>>),
    scope
  ).slice(0, 3);
}

/**
 * Tasks with a due date on or before `weekEnd`, excluding Done/Parked/Missed,
 * plus (multi-day tasks S2) tasks whose start→due range overlaps the week: a
 * start on or before `weekEnd` with the due date later. With `weekStart`, the
 * due date must also be on or after it (so both kinds overlap the week).
 * Mirrors the `view=weekly_board` branch; rows carry `checklist_rows`.
 */
export async function queryWeeklyBoardTasks(
  supabase: SupabaseClient,
  userId: string,
  weekEnd: Date,
  limit = 200,
  weekStart?: Date,
  scope: TaskScope = 'all'
): Promise<TaskWithImplementation[]> {
  const weekEndValue = quotedFilterValue(weekEnd.toISOString());
  let query = supabase
    .from('tasks')
    .select(TODAY_TASK_SELECT)
    .eq('user_id', userId)
    .not('due_at', 'is', null)
    .or(`due_at.lte.${weekEndValue},start_at.lte.${weekEndValue}`)
    .neq('status', 'Done')
    .neq('status', 'Parked')
    .neq('status', 'Missed')
    .order('due_at', { ascending: true })
    .order('priority_score', { ascending: false })
    .order('id', { ascending: true });

  if (weekStart) {
    query = query.gte('due_at', weekStart.toISOString());
  }

  const fetchLimit = scope === 'all' ? limit : 1000;
  const { data, error } = await query.limit(fetchLimit);

  if (error) {
    throw error;
  }

  return filterTasksByScope(
    normalizeTodayTasks((data || []) as Array<Record<string, unknown>>),
    scope
  ).slice(0, limit);
}

/**
 * Plan days (081, step 3): the open tasks planned on or before `to` (and on or
 * after `from` when given), dated or not. The Today preview places a task by
 * its plan, else its due day (Q1), so the week's board also needs the tasks
 * planned in the week whose due date is later (or that have none, Q5), and the
 * tasks whose plan has passed (they roll forward to today, Q3: `from` null).
 * Only the preview calls this (the `view=weekly_board&plans=1` branch and
 * TodayPreviewSection); `/` keeps reading `queryWeeklyBoardTasks` alone.
 * Rows carry `checklist_rows` like the board's.
 */
export async function queryPlannedBoardTasks(
  supabase: SupabaseClient,
  userId: string,
  range: { from: string | null; to: string },
  limit = 200,
  scope: TaskScope = 'all'
): Promise<TaskWithImplementation[]> {
  let query = supabase
    .from('tasks')
    .select(TODAY_TASK_SELECT)
    .eq('user_id', userId)
    .not('plan_day', 'is', null)
    .lte('plan_day', range.to)
    .neq('status', 'Done')
    .neq('status', 'Parked')
    .neq('status', 'Missed')
    .order('plan_day', { ascending: true })
    .order('priority_score', { ascending: false })
    .order('id', { ascending: true });

  if (range.from) {
    query = query.gte('plan_day', range.from);
  }

  const fetchLimit = scope === 'all' ? limit : 1000;
  const { data, error } = await query.limit(fetchLimit);

  if (error) {
    throw error;
  }

  return filterTasksByScope(
    normalizeTodayTasks((data || []) as Array<Record<string, unknown>>),
    scope
  ).slice(0, limit);
}

/** The board's tasks and the planned ones (`queryPlannedBoardTasks`) in one list, each task once (board order first). */
export function mergeBoardAndPlanned(
  board: TaskWithImplementation[],
  planned: TaskWithImplementation[]
): TaskWithImplementation[] {
  const seen = new Set(board.map((task) => task.id));
  return [...board, ...planned.filter((task) => !seen.has(task.id))];
}

/**
 * Today's board: the Done tasks whose line sits in the shown week (`weekStart`
 * to `weekEnd`, both instants), for the struck-through lines on their day and
 * the folded "n done" line. One read for every week, the current one included
 * (Brent 12/7, "Yes, day finished"): a task sits on the day it was FINISHED
 * (its latest move into Done in `task_status_transitions`), else on its due
 * day (`src/lib/today/done-day.ts` has the rules). So a task finished this
 * week but due another week is here, and one due this week but finished in
 * another week is not. Each task comes back with `finished_at` (null = unknown,
 * placed by its due day). Read-only and Today-only (no `/api/tasks` view uses
 * it); the weekly board read above stays exactly as it was.
 */
export async function queryWeekDoneTasks(
  supabase: SupabaseClient,
  userId: string,
  weekStart: Date,
  weekEnd: Date,
  scope: TaskScope = 'all',
  limit = 200
): Promise<TaskWithImplementation[]> {
  const startIso = weekStart.toISOString();
  const endIso = weekEnd.toISOString();
  // Every candidate is read before any is placed, and the caller's `limit`
  // applies last, after placement and the scope (fix round 3, Codex P2): a
  // cap on the due-day read would cut by due date, before anyone knew which
  // of those tasks were finished in another week, and could drop a task whose
  // line falls back to its due day (one with no Done row) behind them.
  // Two rounds of reads, the parts of each in parallel:
  //   1. the Done tasks due in the week, and the Done rows of the week (whatever the task's due day);
  //   2. every status row of all those tasks (when each was last finished), and the tasks finished
  //      in the week but due elsewhere (or undated).
  const [dueInWeek, finishedInWeek] = await Promise.all([
    fetchAllPages<Record<string, unknown> & { id: string }>((afterId, pageSize) => {
      let query = supabase
        .from('tasks')
        .select(TASK_WITH_RELATIONS_SELECT)
        .eq('user_id', userId)
        .eq('status', 'Done')
        .gte('due_at', startIso)
        .lte('due_at', endIso);
      if (afterId) query = query.gt('id', afterId);
      return query.order('id', { ascending: true }).limit(pageSize) as unknown as PromiseLike<{
        data: Array<Record<string, unknown> & { id: string }> | null;
        error: unknown;
      }>;
    }).then((rows) => normalizeTaskWithRelationsList(rows)),
    fetchAllPages<{ id: string; task_id: string }>((afterId, pageSize) => {
      let query = supabase
        .from('task_status_transitions')
        .select('id, task_id')
        .eq('user_id', userId)
        .eq('to_status', 'Done')
        .gte('transitioned_at', startIso)
        .lte('transitioned_at', endIso);
      if (afterId) query = query.gt('id', afterId);
      return query.order('id', { ascending: true }).limit(pageSize) as unknown as PromiseLike<{
        data: Array<{ id: string; task_id: string }> | null;
        error: unknown;
      }>;
    }),
  ]);

  const dueIds = new Set(dueInWeek.map((task) => task.id));
  const extraIds = [...new Set(finishedInWeek.map((row) => row.task_id))].filter((id) => !dueIds.has(id));
  const allIds = [...dueIds, ...extraIds];
  const [transitionGroups, extraGroups] = await Promise.all([
    Promise.all(
      chunked(allIds, DONE_ID_CHUNK).map((ids) =>
        fetchAllPages<StatusTransitionRow & { id: string }>((afterId, pageSize) => {
          let query = supabase
            .from('task_status_transitions')
            .select('id, task_id, from_status, to_status, transitioned_at')
            .eq('user_id', userId)
            .in('task_id', ids);
          if (afterId) query = query.gt('id', afterId);
          return query.order('id', { ascending: true }).limit(pageSize) as unknown as PromiseLike<{
            data: Array<StatusTransitionRow & { id: string }> | null;
            error: unknown;
          }>;
        })
      )
    ),
    Promise.all(
      chunked(extraIds, DONE_ID_CHUNK).map(async (ids) => {
        const { data: rows, error: extraError } = await supabase
          .from('tasks')
          .select(TASK_WITH_RELATIONS_SELECT)
          .eq('user_id', userId)
          .eq('status', 'Done')
          .in('id', ids);
        if (extraError) {
          throw extraError;
        }
        return normalizeTaskWithRelationsList((rows || []) as Array<Record<string, unknown>>);
      })
    ),
  ]);
  const finishTimes = finishTimesFromTransitions(transitionGroups.flat());
  const extraTasks = extraGroups.flat();

  const startMs = weekStart.getTime();
  const endMs = weekEnd.getTime();
  const placed = [...dueInWeek, ...extraTasks]
    .map((task) => ({ ...task, finished_at: finishTimes.get(task.id) ?? null }))
    .filter((task) => {
      const instant = doneInstantOf(task);
      const ms = instant ? Date.parse(instant) : NaN;
      return Number.isFinite(ms) && ms >= startMs && ms <= endMs;
    })
    .sort(compareDoneLines);

  return filterTasksByScope(placed, scope).slice(0, limit);
}

function chunked<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

const DONE_ID_CHUNK = 100;

/** The done read's order: by due time (undated last), then id, as before. */
function compareDoneLines(a: TaskWithImplementation, b: TaskWithImplementation): number {
  const aDue = a.due_at ? Date.parse(a.due_at) : Infinity;
  const bDue = b.due_at ? Date.parse(b.due_at) : Infinity;
  if (aDue !== bDue) return aDue < bDue ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Missed tasks due in [weekStart, weekEnd] (recurring occurrences that were
 * never done, 053): the week-history read of a week other than the current
 * one (`src/lib/today/week-history-queries.ts`). Same shape, order, scope
 * rule and limit (applied last) as `queryWeekDoneTasks`.
 */
export async function queryWeekMissedTasks(
  supabase: SupabaseClient,
  userId: string,
  weekStart: Date,
  weekEnd: Date,
  scope: TaskScope = 'all',
  limit = 200
): Promise<TaskWithImplementation[]> {
  // Every Missed task of the week is read, then the scope, then `limit` (fix
  // round 3, as the done read: no cap before the scope filter can hide the
  // week's in-scope tasks behind out-of-scope ones).
  const rows = await fetchAllPages<Record<string, unknown> & { id: string }>((afterId, pageSize) => {
    let query = supabase
      .from('tasks')
      .select(TASK_WITH_RELATIONS_SELECT)
      .eq('user_id', userId)
      .eq('status', 'Missed')
      .gte('due_at', weekStart.toISOString())
      .lte('due_at', weekEnd.toISOString());
    if (afterId) query = query.gt('id', afterId);
    return query.order('id', { ascending: true }).limit(pageSize) as unknown as PromiseLike<{
      data: Array<Record<string, unknown> & { id: string }> | null;
      error: unknown;
    }>;
  });

  return filterTasksByScope(normalizeTaskWithRelationsList(rows).sort(compareDoneLines), scope).slice(0, limit);
}

/**
 * Blocked/Waiting tasks enriched with unresolved-dependency summaries.
 * Mirrors the `view=waiting_summary` branch.
 *
 * `progress` (the Today preview only, Slice C fix round 1): also embed each
 * task's checklist rows and step tasks, as the board's own read does
 * (TODAY_TASK_SELECT), so Waiting rows show the same real ticks as Overdue and
 * the week. Off by default: `/` and `view=waiting_summary` read exactly as before.
 */
export async function queryWaitingSummary(
  supabase: SupabaseClient,
  userId: string,
  limit = 30,
  scope: TaskScope = 'all',
  options: { progress?: boolean } = {}
): Promise<WaitingSummaryTask[]> {
  const { data, error } = await supabase
    .from('tasks')
    .select(options.progress ? TODAY_TASK_SELECT : TASK_WITH_RELATIONS_SELECT)
    .eq('user_id', userId)
    .eq('status', 'Blocked/Waiting')
    .order('priority_score', { ascending: false })
    .order('id', { ascending: true })
    .limit(scope === 'all' ? limit : 1000);

  if (error) {
    throw error;
  }

  const rows = (data || []) as unknown as Array<Record<string, unknown>>;
  const tasks = filterTasksByScope(
    options.progress ? normalizeTodayTasks(rows) : normalizeTaskWithRelationsList(rows),
    scope
  ).slice(0, limit);
  const taskIds = tasks.map((task) => task.id);
  const [dependencyMap, autoNotes] = await Promise.all([
    fetchTaskDependencySummaries(supabase, userId, taskIds),
    fetchAutoBlockNotes(supabase, userId, taskIds),
  ]);

  return tasks.map((task) => {
    const dependencies = dependencyMap.get(task.id) || [];
    return {
      ...task,
      dependencies,
      dependency_blocked: dependencies.some((dependency) => dependency.unresolved),
      auto_waiting_on: autoNotes.get(task.id) ?? null,
    };
  });
}

/**
 * Count of open tasks flagged needs_review (excluding Done/Parked/Missed).
 * Mirrors the `view=needs_review_count` branch.
 */
export async function queryNeedsReviewCount(
  supabase: SupabaseClient,
  userId: string,
  scope: TaskScope = 'all'
): Promise<number> {
  if (scope !== 'all') {
    const { data, error } = await supabase
      .from('tasks')
      .select('id, tags, project:projects(tags)')
      .eq('user_id', userId)
      .eq('needs_review', true)
      .neq('status', 'Done')
      .neq('status', 'Parked')
      .neq('status', 'Missed')
      .limit(1000);

    if (error) {
      throw error;
    }

    return filterTasksByScope(
      (data || []) as Array<{ id: string; tags?: string[] | null; project?: unknown }>,
      scope
    ).length;
  }

  const { count, error } = await supabase
    .from('tasks')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('needs_review', true)
    .neq('status', 'Done')
    .neq('status', 'Parked')
    .neq('status', 'Missed');

  if (error) {
    throw error;
  }

  return count ?? 0;
}

/**
 * Today's calendar events plus busy minutes, resolved in the given timezone
 * (defaults to ET). Mirrors the inline logic of `/api/calendar/today`.
 */
export async function queryTodayCalendar(
  supabase: SupabaseClient,
  userId: string,
  timeZone: string = DEFAULT_WORKDAY_CONFIG.timezone
): Promise<TodayCalendarResult> {
  const today = getDateInTimeZone(new Date(), timeZone);
  const rangeContext = buildDayWindows(
    { rangeStart: today, rangeEnd: today },
    { ...DEFAULT_WORKDAY_CONFIG, timezone: timeZone }
  );

  const { data, error } = await supabase
    .from('calendar_events')
    .select('start_at, end_at, title')
    .eq('user_id', userId)
    .gte('end_at', rangeContext.utcRangeStart)
    .lt('start_at', rangeContext.utcRangeEndExclusive)
    .order('start_at', { ascending: true });

  if (error) {
    throw error;
  }

  const rows = (data || []) as Array<{ start_at: string; end_at: string; title: string }>;
  const events = rows.map((row) => ({
    title: row.title,
    start: row.start_at,
    end: row.end_at,
    location: null as string | null,
  }));

  const stats = calculateBusyStats(rows, rangeContext.windows);

  return { events, busyMinutes: stats.busyMinutes };
}

/**
 * The sprint containing "today" (in the given timezone), reduced to the fields
 * the Today header chip needs: name, completed/total task counts, and whether
 * it is on track (via `calculateSprintProgressMetrics`). Returns null when no
 * sprint spans today. Matches the current-sprint selection used by the legacy
 * client (`start_date <= today <= end_date`, most recent start wins).
 */
export async function queryCurrentSprintChip(
  supabase: SupabaseClient,
  userId: string,
  timeZone: string = DEFAULT_WORKDAY_CONFIG.timezone,
  holidaySet?: ReadonlySet<string>,
  scope: TaskScope = 'all'
): Promise<CurrentSprintChip | null> {
  const todayDate = getDateInTimeZone(new Date(), timeZone);

  const { data: sprints, error: sprintError } = await supabase
    .from('sprints')
    .select('id, name, start_date, end_date')
    .eq('user_id', userId)
    .lte('start_date', todayDate)
    .gte('end_date', todayDate)
    .order('start_date', { ascending: false })
    .limit(1);

  if (sprintError) {
    throw sprintError;
  }

  const sprint = (sprints || [])[0] as
    | { id: string; name: string; start_date: string; end_date: string }
    | undefined;

  if (!sprint) {
    return null;
  }

  const { data: taskRows, error: tasksError } = await supabase
    .from('tasks')
    .select('status, tags, project:projects(tags)')
    .eq('user_id', userId)
    .eq('sprint_id', sprint.id);

  if (tasksError) {
    throw tasksError;
  }

  const rows = filterTasksByScope(
    (taskRows || []) as Array<{ status: string; tags?: string[] | null; project?: unknown }>,
    scope
  );
  const totalTasks = rows.length;
  const completedTasks = rows.filter((row) => row.status === 'Done').length;

  const metrics = calculateSprintProgressMetrics({
    sprintStartDate: sprint.start_date,
    sprintEndDate: sprint.end_date,
    totalTasks,
    completedTasks,
    todayDate,
    holidaySet,
  });

  return {
    id: sprint.id,
    name: sprint.name,
    completedTasks,
    totalTasks,
    onTrack: metrics.onTrack,
  };
}

/**
 * Most recent today-sync event, or null when none exists / the table is
 * missing. Mirrors the inline logic of `/api/planner/sync-today/latest`.
 */
export async function queryLatestSyncEvent(
  supabase: SupabaseClient,
  userId: string
): Promise<LatestSyncSummary | null> {
  const { data, error } = await supabase
    .from('today_sync_events')
    .select('task_ids, promoted, demoted, skipped_pinned, synced_at')
    .eq('user_id', userId)
    .order('synced_at', { ascending: false })
    .limit(1);

  if (error) {
    if (isMissingSyncEventTable(error)) {
      return null;
    }
    throw error;
  }

  const row = (data?.[0] || null) as
    | {
        task_ids: string[] | null;
        promoted: number | null;
        demoted: number | null;
        skipped_pinned: number | null;
        synced_at: string | null;
      }
    | null;

  if (!row) {
    return null;
  }

  return {
    task_ids: Array.isArray(row.task_ids) ? row.task_ids : [],
    promoted: Number(row.promoted ?? 0),
    demoted: Number(row.demoted ?? 0),
    skipped_pinned: Number(row.skipped_pinned ?? 0),
    synced_at: row.synced_at ?? new Date().toISOString(),
  };
}
