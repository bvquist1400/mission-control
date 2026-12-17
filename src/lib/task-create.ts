/**
 * The manual "New Task" form's defaults and the body it POSTs to /api/tasks,
 * in one place (baseline-redesign-v2 Slice C). The current board's day "+ add"
 * (TaskCreateForm in a modal, due that day) and the Today preview's quick add
 * both build their request here, so a task added either way gets exactly the
 * same fields: status Backlog, type Task, 30 minutes (manual estimate), not
 * sent to review, no sprint, no blocker, the day's due date (the end of that
 * day on this device, as the form always did), the scope's tags (Personal:
 * `personal`; Work and All: none) and, outside Personal, the "Admin"
 * application when there is one. There is no plan date: the create path can
 * only set a due date. Pure (no React, no fetch).
 */
import type { ImplementationSummary, TaskStatus, TaskType } from '../types/database';
import { localDateInputToEndOfDayIso } from '../components/utils/dates';

export interface ManualTaskDraft {
  title: string;
  description: string;
  implementationId: string;
  sprintId: string;
  estimatedMinutes: number;
  dueDate: string;
  status: TaskStatus;
  taskType: TaskType;
  blocker: boolean;
  sendToTriage: boolean;
  waitingOn: string;
}

/** The "Admin" application's id (the form's default outside Personal), or "" when there is none. */
export function adminImplementationId(implementations: ReadonlyArray<Pick<ImplementationSummary, 'id' | 'name'>>): string {
  const match = implementations.find((impl) => impl.name.toLowerCase() === 'admin');
  return match?.id ?? '';
}

/** A fresh manual draft: what the New Task form starts with. */
export function initialManualTaskDraft(
  defaultNeedsReview: boolean,
  implementations: ReadonlyArray<Pick<ImplementationSummary, 'id' | 'name'>>,
  defaultDueDate = '',
  personal = false
): ManualTaskDraft {
  return {
    title: '',
    description: '',
    implementationId: personal ? '' : adminImplementationId(implementations),
    sprintId: '',
    estimatedMinutes: 30,
    dueDate: defaultDueDate,
    status: 'Backlog',
    taskType: 'Task',
    blocker: false,
    sendToTriage: defaultNeedsReview,
    waitingOn: '',
  };
}

export interface ManualTaskCreateBody {
  title: string;
  description: string | null;
  implementation_id: string | null;
  sprint_id: string | null;
  estimated_minutes: number;
  estimate_source: 'manual';
  due_at: string | null;
  status: TaskStatus;
  blocker: boolean;
  needs_review: boolean;
  task_type: TaskType;
  waiting_on: string | null;
  tags: string[];
  source_type: 'Manual';
}

/** The POST /api/tasks body for a manual draft (the form's "Create Task"). */
export function manualTaskCreateBody(draft: ManualTaskDraft, tags: readonly string[]): ManualTaskCreateBody {
  return {
    title: draft.title.trim(),
    description: draft.description.trim() || null,
    implementation_id: draft.implementationId || null,
    sprint_id: draft.sprintId || null,
    estimated_minutes: draft.estimatedMinutes,
    estimate_source: 'manual',
    due_at: draft.dueDate ? localDateInputToEndOfDayIso(draft.dueDate) : null,
    status: draft.status,
    blocker: draft.blocker,
    needs_review: draft.sendToTriage,
    task_type: draft.taskType,
    waiting_on: draft.status === 'Blocked/Waiting' ? draft.waitingOn.trim() : null,
    tags: [...tags],
    source_type: 'Manual',
  };
}

/** The tags the board's day "+ add" gives a new task in a scope (Personal: `personal`; Work and All: none). */
export function createTagsForScope(scope: 'work' | 'personal' | 'all'): string[] {
  return scope === 'personal' ? ['personal'] : [];
}

/**
 * The quick add's request (the Today preview, Slice C): the board's day add
 * with only a title typed, untouched otherwise. Never carries a plan date.
 */
export function quickAddTaskBody(input: {
  title: string;
  dueDate: string;
  scope: 'work' | 'personal' | 'all';
  implementations: ReadonlyArray<Pick<ImplementationSummary, 'id' | 'name'>>;
}): ManualTaskCreateBody {
  const tags = createTagsForScope(input.scope);
  const draft = initialManualTaskDraft(false, input.implementations, input.dueDate, tags.includes('personal'));
  return manualTaskCreateBody({ ...draft, title: input.title }, tags);
}
