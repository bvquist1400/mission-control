import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeTaskWithRelationsList, TASK_WITH_RELATIONS_SELECT } from '@/lib/task-relations';
import { filterTasksByScope, type TaskScope } from '@/lib/personal-exclusion';
import { fetchAllPages } from '@/lib/task-dependency-links';
import { DEFAULT_WORKDAY_CONFIG } from '@/lib/workday';
import { addDateOnlyDays, getDateStartInTimeZone } from '@/lib/today/week-board';
import { queryWeekDoneTasks, queryWeekMissedTasks } from '@/lib/today/queries';
import {
  briefPriorDueRecords,
  candidateTaskIds,
  dedupeDueChanges,
  movedInWeek,
  recordsBeforeInstall,
  type DueChangeRecord,
  type MovedPlacement,
} from '@/lib/today/week-history';
import type { TaskWithImplementation } from '@/types/database';

const TIME_ZONE = DEFAULT_WORKDAY_CONFIG.timezone;
const ID_CHUNK = 100;

export interface MovedTask extends MovedPlacement {
  task: TaskWithImplementation;
}

/** `GET /api/today/week-history`: what a week other than the current one shows beyond its open tasks. */
export interface WeekHistory {
  week_start: string;
  week_end: string;
  done: TaskWithImplementation[];
  missed: TaskWithImplementation[];
  moved: MovedTask[];
  /** A part that couldn't be read (the others still come back; the board says part didn't load). */
  failed: Array<'done' | 'missed' | 'moved'>;
}

/** Monday 00:00 to Sunday 23:59:59.999 ET of the week starting `weekStart`, as instants (same as the current week's bounds). */
export function weekBoundsOf(weekStart: string): { start: Date; end: Date } {
  return {
    start: getDateStartInTimeZone(weekStart, TIME_ZONE),
    end: new Date(getDateStartInTimeZone(addDateOnlyDays(weekStart, 7), TIME_ZONE).getTime() - 1),
  };
}

function chunks<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

// A narrow view of the PostgREST builder the paged reads chain.
interface PageQuery {
  eq(column: string, value: unknown): PageQuery;
  gt(column: string, value: unknown): PageQuery;
  gte(column: string, value: unknown): PageQuery;
  lte(column: string, value: unknown): PageQuery;
  in(column: string, values: unknown[]): PageQuery;
  not(column: string, operator: string, value: unknown): PageQuery;
  order(column: string, options: { ascending: boolean }): PageQuery;
  limit(count: number): PromiseLike<{ data: Array<Record<string, unknown>> | null; error: unknown }>;
}

/** Every row of `table` for the user matching `apply`, keyset-paged on id (no row cap can cut it short). */
async function readAll(
  supabase: SupabaseClient,
  table: string,
  select: string,
  userId: string,
  apply: (query: PageQuery) => PageQuery
): Promise<Array<Record<string, unknown> & { id: string }>> {
  return fetchAllPages<Record<string, unknown> & { id: string }>((afterId, limit) => {
    let query = apply((supabase.from(table).select(select) as unknown as PageQuery).eq('user_id', userId));
    if (afterId) query = query.gt('id', afterId);
    return query.order('id', { ascending: true }).limit(limit) as PromiseLike<{
      data: Array<Record<string, unknown> & { id: string }> | null;
      error: unknown;
    }>;
  });
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** 080's move log (or its install marker) not there yet (the app deployed before the migration): read as no rows, the older records still count. */
function isMissingMoveLog(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code ?? '');
  const message = String((error as { message?: unknown }).message ?? '');
  return code === '42P01' || ((code === 'PGRST205' || code === 'PGRST200' || message.includes('does not exist')) && message.includes('task_due_moves'));
}

/** The move log (080: every due-date change since it was applied), within the bounds; none before 080. */
async function readMoveLog(supabase: SupabaseClient, userId: string, apply: (query: PageQuery) => PageQuery): Promise<DueChangeRecord[]> {
  try {
    const rows = await readAll(supabase, 'task_due_moves', 'id, task_id, old_due_at, new_due_at, moved_at', userId, (query) => apply(query.not('old_due_at', 'is', null)));
    return rows.map((row) => ({ task_id: String(row.task_id), old_due_at: text(row.old_due_at), new_due_at: text(row.new_due_at), at: String(row.moved_at), source: 'due_move' as const }));
  } catch (error) {
    if (isMissingMoveLog(error)) return [];
    throw error;
  }
}

/**
 * When 080 started recording (`task_due_moves_install`, one row, not per
 * user): moves from then on are read from the log only. Null when 080 isn't
 * applied yet (every older record then counts, as before).
 */
async function readMoveLogInstall(supabase: SupabaseClient): Promise<string | null> {
  const { data, error } = await (supabase.from('task_due_moves_install').select('installed_at') as unknown as PageQuery).limit(1);
  if (error) {
    if (isMissingMoveLog(error)) return null;
    throw error;
  }
  return text(data?.[0]?.installed_at);
}

/** The move log (080), the cascade log (061/062: the edited task and each task it moved) and the unblock record (067) whose old due is within the week's bounds. */
async function readLogRecords(supabase: SupabaseClient, userId: string, bounds: { start: Date; end: Date }): Promise<DueChangeRecord[]> {
  const within = (column: string) => (query: PageQuery) => query.gte(column, bounds.start.toISOString()).lte(column, bounds.end.toISOString());
  const [logged, moves, roots, unblocks] = await Promise.all([
    readMoveLog(supabase, userId, within('old_due_at')),
    readAll(supabase, 'task_date_cascade_moves', 'id, task_id, old_due_at, new_due_at, created_at', userId, within('old_due_at')),
    readAll(supabase, 'task_date_cascades', 'id, root_task_id, root_old_due_at, root_new_due_at, created_at', userId, (query) =>
      within('root_old_due_at')(query.not('root_old_due_at', 'is', null))
    ),
    readAll(supabase, 'task_unblocks', 'id, task_id, prior_due_at, new_due_at, unblocked_at', userId, (query) =>
      within('prior_due_at')(query.eq('due_changed', true).not('prior_due_at', 'is', null))
    ),
  ]);
  const records: DueChangeRecord[] = [...logged];
  for (const row of moves) {
    records.push({ task_id: String(row.task_id), old_due_at: text(row.old_due_at), new_due_at: text(row.new_due_at), at: String(row.created_at), source: 'cascade_move' });
  }
  for (const row of roots) {
    records.push({ task_id: String(row.root_task_id), old_due_at: text(row.root_old_due_at), new_due_at: text(row.root_new_due_at), at: String(row.created_at), source: 'cascade_root' });
  }
  for (const row of unblocks) {
    records.push({ task_id: String(row.task_id), old_due_at: text(row.prior_due_at), new_due_at: text(row.new_due_at), at: String(row.unblocked_at), source: 'unblock' });
  }
  return records;
}

/** The brief's Tomorrow / Move snapshots (064 `brief_items.prior_due`); JSON, so read whole and filtered here. */
async function readBriefRecords(supabase: SupabaseClient, userId: string): Promise<DueChangeRecord[]> {
  const rows = await readAll(supabase, 'brief_items', 'id, prior_due, acted_at, updated_at', userId, (query) => query.not('prior_due', 'is', null));
  return rows.flatMap((row) => briefPriorDueRecords({ prior_due: row.prior_due, acted_at: text(row.acted_at), updated_at: text(row.updated_at) }));
}

/** Tasks by id (chunked), the board's relation select, in the scope. */
async function readTasks(supabase: SupabaseClient, userId: string, ids: string[], scope: TaskScope): Promise<TaskWithImplementation[]> {
  const tasks: TaskWithImplementation[] = [];
  for (const group of chunks(ids, ID_CHUNK)) {
    const { data, error } = await supabase.from('tasks').select(TASK_WITH_RELATIONS_SELECT).eq('user_id', userId).in('id', group);
    if (error) throw error;
    tasks.push(...normalizeTaskWithRelationsList((data || []) as Array<Record<string, unknown>>));
  }
  return filterTasksByScope(tasks, scope);
}

/**
 * Moved tasks of the week (see `movedInWeek`): the records whose old due day
 * is in the week (each task's earliest of them gives its line; records of
 * other weeks can't change it, so they are not read), and the tasks as they
 * are now for where they are due.
 */
export async function queryWeekMovedTasks(
  supabase: SupabaseClient,
  userId: string,
  weekStart: string,
  scope: TaskScope = 'all'
): Promise<MovedTask[]> {
  const { start, end } = weekBoundsOf(weekStart);
  const [allWeekLog, allBrief, installedAt] = await Promise.all([
    readLogRecords(supabase, userId, { start, end }),
    readBriefRecords(supabase, userId),
    readMoveLogInstall(supabase),
  ]);
  // From 080's install on, the move log is the only source (recordsBeforeInstall).
  const weekLog = recordsBeforeInstall(allWeekLog, installedAt);
  const brief = recordsBeforeInstall(allBrief, installedAt);
  const candidates = candidateTaskIds([...weekLog, ...brief], weekStart);
  if (candidates.length === 0) return [];
  const tasks = await readTasks(supabase, userId, candidates, scope);
  const candidateSet = new Set(candidates);
  const records = dedupeDueChanges([...weekLog, ...brief.filter((record) => candidateSet.has(record.task_id))]);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const currentDue = new Map(tasks.map((task) => [task.id, task.due_at ?? null]));
  return movedInWeek(records, currentDue, weekStart).flatMap((placement) => {
    const task = byId.get(placement.task_id);
    return task ? [{ ...placement, task }] : [];
  });
}

/** The week-history read: Done, Missed and Moved for the week starting `weekStart`, each failing on its own. */
export async function queryWeekHistory(
  supabase: SupabaseClient,
  userId: string,
  weekStart: string,
  scope: TaskScope = 'all'
): Promise<WeekHistory> {
  const { start, end } = weekBoundsOf(weekStart);
  const [done, missed, moved] = await Promise.allSettled([
    queryWeekDoneTasks(supabase, userId, start, end, scope),
    queryWeekMissedTasks(supabase, userId, start, end, scope),
    queryWeekMovedTasks(supabase, userId, weekStart, scope),
  ]);
  const failed: WeekHistory['failed'] = [];
  if (done.status === 'rejected') {
    failed.push('done');
    console.error("Failed to load a week's done tasks:", done.reason);
  }
  if (missed.status === 'rejected') {
    failed.push('missed');
    console.error("Failed to load a week's missed tasks:", missed.reason);
  }
  if (moved.status === 'rejected') {
    failed.push('moved');
    console.error("Failed to load a week's moved tasks:", moved.reason);
  }
  return {
    week_start: weekStart,
    week_end: addDateOnlyDays(weekStart, 6),
    done: done.status === 'fulfilled' ? done.value : [],
    missed: missed.status === 'fulfilled' ? missed.value : [],
    moved: moved.status === 'fulfilled' ? moved.value : [],
    failed,
  };
}
