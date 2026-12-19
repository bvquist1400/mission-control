import type { Task, CapacityConfig, CapacityResult, RagStatus } from '../types/database';
import { getDateOnlyInTimeZone } from './date-only';
import { etDate } from './task-range';
import { DEFAULT_WORKDAY_CONFIG } from './workday';

export const CAPACITY_TIMEZONE = DEFAULT_WORKDAY_CONFIG.timezone;

/**
 * Which day capacity counts (redesign v2 step 3, part 3, D5): `today` as a
 * YYYY-MM-DD New York day, else the New York day of `now` (default: the clock).
 * Never the server's local midnight: on a UTC server that put a task due at the
 * end of Tuesday (ET) on Wednesday from 8 PM ET on. `now` also says which day
 * is really today, where a passed plan rolls to (a day computed ahead, such as
 * tomorrow or a later weekday, gets no rolled plans).
 */
export interface CapacityDayOptions {
  today?: string;
  now?: Date;
}

function realToday(options: CapacityDayOptions): string {
  return getDateOnlyInTimeZone(CAPACITY_TIMEZONE, options.now ?? new Date());
}

export function capacityToday(options: CapacityDayOptions = {}): string {
  return options.today ?? realToday(options);
}

/**
 * Whether a task's work counts on `day` (D5; Brent's Q1, Q3, Q5):
 *   - its plan day is `day`;
 *   - its plan day has passed and `day` is really today (the New York day of
 *     `now`): a passed plan rolls forward to today, unless the task's due day
 *     has passed too (an overdue task's old plan no longer matters, rules §3);
 *   - it has no plan and is due on `day` (New York day).
 * A task planned for another day does not count on `day`, whatever its due date:
 * a task due Fri and planned Wed counts on Wed, not Fri (only when Fri comes
 * with the task still open does its passed plan roll to Fri).
 * Status is the caller's test (open tasks only).
 */
export function countsForCapacityDay(
  task: Pick<Task, 'due_at'> & { plan_day?: string | null },
  day: string,
  today: string = day
): boolean {
  const due = etDate(task.due_at);
  if (task.plan_day) {
    if (task.plan_day === day) return true;
    if (day === today && task.plan_day < today) return !(due !== null && due < today);
    return false;
  }
  return due === day;
}

// Default capacity configuration from spec Section B
export const DEFAULT_CAPACITY_CONFIG: CapacityConfig = {
  work_minutes: 510, // 8:00 AM - 4:30 PM
  lunch_minutes: 30,
  daily_overhead_minutes: 90, // Context switching, pings, admin
  max_buffer_minutes: 60, // Cap on buffer time
  buffer_per_task: 10, // 10 minutes between focus blocks
};

/**
 * Calculate buffer minutes based on number of focus tasks
 * Buffer = 10 * (focus_task_count - 1), capped at 60
 */
export function calculateBufferMinutes(
  focusTaskCount: number,
  config: CapacityConfig = DEFAULT_CAPACITY_CONFIG
): number {
  if (focusTaskCount <= 1) return 0;

  const buffer = config.buffer_per_task * (focusTaskCount - 1);
  return Math.min(buffer, config.max_buffer_minutes);
}

/**
 * Calculate available focus minutes for the day
 * available = work - lunch - overhead - buffers - meetings
 */
export function calculateAvailableMinutes(
  focusTaskCount: number,
  meetingMinutes: number = 0,
  config: CapacityConfig = DEFAULT_CAPACITY_CONFIG
): number {
  const bufferMinutes = calculateBufferMinutes(focusTaskCount, config);

  return (
    config.work_minutes -
    config.lunch_minutes -
    config.daily_overhead_minutes -
    bufferMinutes -
    meetingMinutes
  );
}

/**
 * Calculate required minutes from tasks
 * Sum of estimated_minutes for:
 * - Tasks whose work counts today (planned for today, a passed plan, or no plan and due today; New York day)
 * - Top 3 priority tasks (even if not due today)
 */
export function calculateRequiredMinutes(
  tasks: Task[],
  topTaskIds: Set<string> = new Set(),
  options: CapacityDayOptions = {}
): number {
  const day = capacityToday(options);
  const today = realToday(options);

  return tasks
    .filter((task) => {
      if (task.status === 'Done' || task.status === 'Parked' || task.status === 'Missed') return false;

      // Include if in top 3
      if (topTaskIds.has(task.id)) return true;

      // Include if it counts today (plan, else due date)
      return countsForCapacityDay(task, day, today);
    })
    .reduce((sum, task) => sum + task.estimated_minutes, 0);
}

/**
 * Determine RAG status based on capacity
 * Green: required <= available
 * Yellow: 1-60 minutes over
 * Red: >60 minutes over
 */
export function determineRagStatus(
  requiredMinutes: number,
  availableMinutes: number
): RagStatus {
  const overage = requiredMinutes - availableMinutes;

  if (overage <= 0) {
    return 'Green';
  } else if (overage <= 60) {
    return 'Yellow';
  } else {
    return 'Red';
  }
}

function calculateEstimationAccuracy(tasks: Task[]): number | null {
  const completedWithActuals = tasks.filter(
    (task) => task.status === 'Done' && typeof task.actual_minutes === 'number' && task.estimated_minutes > 0
  );

  if (completedWithActuals.length === 0) {
    return null;
  }

  const { actualTotal, estimatedTotal } = completedWithActuals.reduce(
    (totals, task) => ({
      actualTotal: totals.actualTotal + (task.actual_minutes || 0),
      estimatedTotal: totals.estimatedTotal + task.estimated_minutes,
    }),
    { actualTotal: 0, estimatedTotal: 0 }
  );

  if (estimatedTotal <= 0) {
    return null;
  }

  return Math.round((actualTotal / estimatedTotal) * 100) / 100;
}

/**
 * Calculate full capacity result for Today view
 */
export function calculateCapacity(
  tasks: Task[],
  topTaskIds: Set<string>,
  meetingMinutes: number = 0,
  config: CapacityConfig = DEFAULT_CAPACITY_CONFIG,
  options: CapacityDayOptions = {}
): CapacityResult {
  // Count focus tasks (planned/in-progress tasks for today, New York day)
  const day = capacityToday(options);
  const today = realToday(options);

  const focusTasks = tasks.filter((task) => {
    if (task.status !== 'Planned' && task.status !== 'In Progress') return false;
    if (topTaskIds.has(task.id)) return true;
    return countsForCapacityDay(task, day, today);
  });

  const focusTaskCount = focusTasks.length;
  const bufferMinutes = calculateBufferMinutes(focusTaskCount, config);
  const availableMinutes = calculateAvailableMinutes(focusTaskCount, meetingMinutes, config);
  const requiredMinutes = calculateRequiredMinutes(tasks, topTaskIds, options);
  const rag = determineRagStatus(requiredMinutes, availableMinutes);
  const estimationAccuracy = calculateEstimationAccuracy(tasks);

  return {
    available_minutes: availableMinutes,
    required_minutes: requiredMinutes,
    rag,
    breakdown: {
      work_minutes: config.work_minutes,
      lunch_minutes: config.lunch_minutes,
      daily_overhead_minutes: config.daily_overhead_minutes,
      buffer_minutes: bufferMinutes,
      meeting_minutes: meetingMinutes,
      estimation_accuracy: estimationAccuracy,
    },
  };
}

/**
 * Format capacity for display
 */
export function formatCapacityDisplay(result: CapacityResult): string {
  const { available_minutes, required_minutes } = result;
  const diff = available_minutes - required_minutes;

  if (diff >= 0) {
    return `${required_minutes}/${available_minutes} min (${diff} min buffer)`;
  } else {
    return `${required_minutes}/${available_minutes} min (${Math.abs(diff)} min over)`;
  }
}

/**
 * Get capacity breakdown as human-readable lines
 * For tooltip/expandable display
 */
export function getCapacityBreakdown(result: CapacityResult): string[] {
  const { breakdown, available_minutes, required_minutes } = result;

  return [
    `Work day: ${breakdown.work_minutes} min`,
    `Lunch: -${breakdown.lunch_minutes} min`,
    `Overhead: -${breakdown.daily_overhead_minutes} min`,
    `Buffers: -${breakdown.buffer_minutes} min`,
    breakdown.meeting_minutes > 0 ? `Meetings: -${breakdown.meeting_minutes} min` : null,
    breakdown.estimation_accuracy !== null
      ? `Estimate accuracy: ${breakdown.estimation_accuracy.toFixed(2)}x actual vs estimate`
      : null,
    `= Available: ${available_minutes} min`,
    `Required: ${required_minutes} min`,
  ].filter(Boolean) as string[];
}

/**
 * Calculate capacity for multiple days (future use)
 */
export function calculateWeekCapacity(
  tasksByDay: Map<string, Task[]>,
  config: CapacityConfig = DEFAULT_CAPACITY_CONFIG
): Map<string, CapacityResult> {
  const results = new Map<string, CapacityResult>();

  for (const [dateStr, tasks] of tasksByDay) {
    // For weekly view, use top 3 from each day's tasks
    const sortedTasks = [...tasks]
      .filter((task) => task.status === 'Planned' || task.status === 'In Progress')
      .sort((a, b) => b.priority_score - a.priority_score);
    const topTaskIds = new Set(sortedTasks.slice(0, 3).map((t) => t.id));

    results.set(dateStr, calculateCapacity(tasks, topTaskIds, 0, config, { today: dateStr }));
  }

  return results;
}
