import { NextRequest, NextResponse } from 'next/server';
import {
  ProjectSectionServiceError,
  validateTaskSectionAssignment,
} from '@/lib/project-sections';
import { normalizeTaskTag, normalizeTaskTags } from '@/lib/task-tags';
import {
  normalizeTaskWithRelations,
  normalizeTaskWithRelationsList,
  TASK_WITH_RELATIONS_SELECT,
} from '@/lib/task-relations';
import { queueTaskStatusTransition } from '@/lib/task-status-transitions';
import { calculateFinalPriorityScore, calculatePriorityBoosts, getHighPriorityStakeholderNames } from '@/lib/priority';
import { readTaskWaitState } from '@/lib/task-auto-block';
import { requireAuthenticatedRoute } from '@/lib/supabase/route-auth';
import {
  famcalListRequiredTags,
  FAMCAL_ELIGIBLE_FIELD,
  famcalListParamError,
  projectTaskForFamcal,
  redactDependencyForFamcalList,
} from '@/lib/famcal-api-key';
import { fetchTaskDependencySummaries } from '@/lib/task-dependencies';
import { DependencyReadIncompleteError, fetchFamcalVisibleLinkedTasks } from '@/lib/task-dependency-links';
import {
  mergeBoardAndPlanned,
  queryNeedsReviewCount,
  queryPlannedBoardTasks,
  queryTopThreeTasks,
  queryWaitingSummary,
  queryWeeklyBoardTasks,
} from '@/lib/today/queries';
import { addDateOnlyDays, getDateStartInTimeZone } from '@/lib/today/week-board';
import { DEFAULT_WORKDAY_CONFIG } from '@/lib/workday';
import { filterTasksByScope, normalizeTaskScope } from '@/lib/personal-exclusion';
import { validateOptionalTimestamp } from '@/lib/validate';
import { etToday, isStartAfterDueViolation, START_AFTER_DUE_ERROR, startIsAfterDue } from '@/lib/task-range';
import { isPlanDayString, parsePlanDayInput, planDayError } from '@/lib/task-plan-day';
import { isPostgrestNotFound } from '@/lib/supabase/errors';
import {
  externalSourceConflictPayload,
  isTaskExternalSourceUniqueViolation,
  normalizeExternalSourceId,
  normalizeExternalSourceValue,
} from '@/lib/task-external-source';
import type { TaskStatus, TaskType, EstimateSource, BlockedReason } from '@/types/database';
import { normalizeTaskOwner, parseTaskOwnerFields, TASK_OWNERS } from '@/lib/task-owner';
import { normalizeUnitCount, normalizeWorkType } from '@/lib/pace';
import { parseInitialChecklist } from '@/lib/checklist-input';
import {
  CLOSED_PARENT_STATUSES,
  parentRefusal,
  parseParentTaskIdInput,
  setTaskParent,
} from '@/lib/task-parent';

const VALID_STATUSES: TaskStatus[] = ['Backlog', 'Planned', 'In Progress', 'Blocked/Waiting', 'Parked', 'Missed', 'Done'];
const VALID_TASK_TYPES: TaskType[] = ['Task', 'Ticket', 'MeetingPrep', 'FollowUp', 'Admin', 'Build'];
const VALID_ESTIMATE_SOURCES: EstimateSource[] = ['default', 'llm', 'manual'];
const VALID_BLOCKED_REASONS: BlockedReason[] = ['prerequisite', 'need_info', 'decision', 'approval', 'external', 'other'];
function isValidStatus(value: string): value is TaskStatus {
  return VALID_STATUSES.includes(value as TaskStatus);
}

function isValidBlockedReason(value: string): value is BlockedReason {
  return VALID_BLOCKED_REASONS.includes(value as BlockedReason);
}

function isValidTaskType(value: string): value is TaskType {
  return VALID_TASK_TYPES.includes(value as TaskType);
}

function isValidEstimateSource(value: string): value is EstimateSource {
  return VALID_ESTIMATE_SOURCES.includes(value as EstimateSource);
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean);
}

function asStringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// Plain errors for a create whose extra parts failed (see failCreate in POST).
const CREATE_PART_FAILED: Record<string, string> = {
  'blocked_by_task_id link':
    'The task could not be linked to blocked_by_task_id, so it was not created. Nothing was saved; try again.',
  initial_comment: 'The task\'s initial_comment could not be saved, so the task was not created. Nothing was saved; try again.',
  initial_checklist: 'The task\'s initial_checklist could not be saved, so the task was not created. Nothing was saved; try again.',
  parent_task_id: 'The task could not be put under parent_task_id, so it was not created. Nothing was saved; try again.',
};
const CREATE_PART_ROLLBACK_FAILED: Record<string, string> = {
  'blocked_by_task_id link':
    'The task was created, but it could not be linked to blocked_by_task_id and could not be removed. Add the link with add_task_dependency, or delete the task.',
  initial_comment:
    'The task was created, but its initial_comment could not be saved and the task could not be removed. Add the comment with add_task_comment, or delete the task.',
  initial_checklist:
    'The task was created, but its initial_checklist could not be saved and the task could not be removed. Add the items with update_task_checklist, or delete the task.',
  parent_task_id:
    'The task was created, but it could not be put under parent_task_id and could not be removed. Set the parent with update_task, or delete the task.',
};

// GET /api/tasks - List tasks with optional filters
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) {
      return auth.response as NextResponse;
    }

    const { supabase, userId } = auth.context;
    // The FamCal key only ever lists tasks tagged `personal` (see src/lib/famcal-api-key.ts).
    const isFamcalKey = auth.context.authSource === 'famcal_api_key';
    const { searchParams } = new URL(request.url);

    const needsReview = searchParams.get('needs_review');
    const status = searchParams.get('status');
    const implementationId = searchParams.get('implementation_id');
    const sprintId = searchParams.get('sprint_id');
    const tag = normalizeTaskTag(searchParams.get('tag') ?? '');
    const dueSoon = searchParams.get('due_soon');
    const sectionId = searchParams.get('section_id');
    const externalSourceSystem = normalizeExternalSourceValue(searchParams.get('external_source_system'));
    const externalSourceId = normalizeExternalSourceValue(searchParams.get('external_source_id'));
    const ownerParam = searchParams.get('owner');
    const owner = ownerParam ? normalizeTaskOwner(ownerParam) : null;
    if (ownerParam && !owner) {
      return NextResponse.json(
        { error: `Invalid owner. Must be one of: ${TASK_OWNERS.join(', ')}` },
        { status: 400 }
      );
    }
    const planDayFilter = searchParams.get('plan_day');
    if (planDayFilter !== null && !isPlanDayString(planDayFilter)) {
      return NextResponse.json({ error: 'plan_day must be a calendar day (YYYY-MM-DD)' }, { status: 400 });
    }
    const includeDone = searchParams.get('include_done') === 'true';
    const includeParked = searchParams.get('include_parked') === 'true';
    const includeMissed = searchParams.get('include_missed') === 'true';
    const view = searchParams.get('view');
    const scope = normalizeTaskScope(searchParams.get('scope'), 'all');
    const rawLimit = Number.parseInt(searchParams.get('limit') || '100', 10);
    const rawOffset = Number.parseInt(searchParams.get('offset') || '0', 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 100;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

    // Strict allowlist of list parameters for the FamCal key (FAMCAL_LIST_PARAMS):
    // anything else (views, work-relation and external-source filters, …) is a
    // 400 whenever present, even empty or repeated.
    if (isFamcalKey) {
      const paramError = famcalListParamError(searchParams);
      if (paramError) {
        return NextResponse.json({ error: paramError }, { status: 400 });
      }
    }

    if (view === 'needs_review_count') {
      const count = await queryNeedsReviewCount(supabase, userId, scope);
      return NextResponse.json({ count });
    }

    if (view === 'top3') {
      const tasks = await queryTopThreeTasks(supabase, userId, scope);
      return NextResponse.json(tasks);
    }

    if (view === 'due_soon') {
      const now = new Date();
      const in48h = new Date(now.getTime() + 48 * 60 * 60 * 1000);
      const dueSoonLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 6;

      const topThreeTasks = await queryTopThreeTasks(supabase, userId, scope);
      const topThreeIds = new Set(topThreeTasks.map((task) => task.id));
      const fetchLimit = scope === 'all'
        ? Math.min(dueSoonLimit + topThreeIds.size, 100)
        : 1000;

      const { data, error } = await supabase
        .from('tasks')
        .select(TASK_WITH_RELATIONS_SELECT)
        .eq('user_id', userId)
        .not('due_at', 'is', null)
        .lte('due_at', in48h.toISOString())
        .neq('status', 'Done')
        .neq('status', 'Parked')
        .neq('status', 'Missed')
        .order('due_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(fetchLimit);

      if (error) {
        throw error;
      }

      const filtered = filterTasksByScope(
        normalizeTaskWithRelationsList((data || []) as Array<Record<string, unknown>>),
        scope
      )
        .filter((task) => !topThreeIds.has(task.id))
        .slice(0, dueSoonLimit);
      return NextResponse.json(filtered);
    }

    if (view === 'weekly_board') {
      const dateOnlyPattern = /^\d{4}-\d{2}-\d{2}$/;
      const weekStartDate = searchParams.get('week_start_date');
      const weekEndDate = searchParams.get('week_end_date');
      const weekEndParam = searchParams.get('week_end');
      const parsedWeekEnd = weekEndParam ? new Date(weekEndParam) : null;
      const selectedWeekStart = weekStartDate && dateOnlyPattern.test(weekStartDate)
        ? getDateStartInTimeZone(weekStartDate, DEFAULT_WORKDAY_CONFIG.timezone)
        : undefined;
      const selectedWeekEnd = weekEndDate && dateOnlyPattern.test(weekEndDate)
        ? new Date(
          getDateStartInTimeZone(
            addDateOnlyDays(weekEndDate, 1),
            DEFAULT_WORKDAY_CONFIG.timezone
          ).getTime() - 1
        )
        : null;
      const weekEnd = selectedWeekEnd
        ?? (parsedWeekEnd && Number.isFinite(parsedWeekEnd.getTime())
          ? parsedWeekEnd
          : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
      const weeklyLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 300) : 200;

      const tasks = await queryWeeklyBoardTasks(
        supabase,
        userId,
        weekEnd,
        weeklyLimit,
        selectedWeekStart,
        scope
      );
      // Plan days (081): the Today preview (plans=1) also needs the tasks planned
      // in the week (and, for a week reaching today, the passed plans that roll
      // forward). Without plans=1 the reply is exactly the board's, as before.
      if (searchParams.get('plans') === '1' && !isFamcalKey) {
        const planTo = weekEndDate && dateOnlyPattern.test(weekEndDate) ? weekEndDate : null;
        if (!planTo) {
          return NextResponse.json({ error: 'plans=1 needs week_end_date (YYYY-MM-DD)' }, { status: 400 });
        }
        const today = etToday(new Date());
        // A week already over holds no planned task: a passed plan rolls forward to today, never into that week.
        if (planTo < today) return NextResponse.json(tasks);
        const planFrom = weekStartDate && dateOnlyPattern.test(weekStartDate) && weekStartDate > today ? weekStartDate : null;
        const planned = await queryPlannedBoardTasks(supabase, userId, { from: planFrom, to: planTo }, weeklyLimit, scope);
        return NextResponse.json(mergeBoardAndPlanned(tasks, planned));
      }
      return NextResponse.json(tasks);
    }

    if (view === 'waiting_summary') {
      const waitingLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 30;
      const enrichedTasks = await queryWaitingSummary(supabase, userId, waitingLimit, scope);
      return NextResponse.json(enrichedTasks);
    }

    let query = supabase
      .from('tasks')
      .select(TASK_WITH_RELATIONS_SELECT)
      .eq('user_id', userId)
      .order('priority_score', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);

    if (needsReview === 'true') {
      query = query.eq('needs_review', true);
    }

    if (status) {
      query = query.eq('status', status);
    }

    if (implementationId) {
      query = query.eq('implementation_id', implementationId);
    }

    if (sprintId) {
      query = query.eq('sprint_id', sprintId);
    }

    if (isFamcalKey) {
      // Eligibility is in the query itself, so limit/offset page over eligible tasks only.
      query = query.contains('tags', famcalListRequiredTags(tag)).eq(FAMCAL_ELIGIBLE_FIELD, true);
    } else if (tag) {
      query = query.contains('tags', [tag]);
    }

    if (owner) {
      query = query.eq('owner', owner);
    }

    const projectId = searchParams.get('project_id');
    if (projectId) {
      query = query.eq('project_id', projectId);
    }

    if (sectionId) {
      query = query.eq('section_id', sectionId);
    }

    // Plan days (081): the tasks planned for one day (MCP list_tasks plan_day).
    if (planDayFilter) {
      query = query.eq('plan_day', planDayFilter);
    }

    if (externalSourceSystem) {
      query = query.eq('external_source_system', externalSourceSystem);
    }

    if (externalSourceId) {
      query = query.eq('external_source_id', externalSourceId);
    }

    if (dueSoon === 'true') {
      const now = new Date();
      const in48h = new Date(now.getTime() + 48 * 60 * 60 * 1000);
      query = query
        .not('due_at', 'is', null)
        .lte('due_at', in48h.toISOString())
        .neq('status', 'Done')
        .neq('status', 'Parked')
        .neq('status', 'Missed');
    }

    if (!includeDone && status !== 'Done') {
      query = query.neq('status', 'Done');
    }

    if (!includeParked && status !== 'Parked') {
      query = query.neq('status', 'Parked');
    }

    if (!includeMissed && status !== 'Missed') {
      query = query.neq('status', 'Missed');
    }

    const { data, error } = await query;

    if (error) {
      throw error;
    }

    const rows = (data || []) as Array<Record<string, unknown>>;
    // The FamCal key gets its own projection (no work relations); others the full rows.
    const tasks = isFamcalKey ? rows.map(projectTaskForFamcal) : normalizeTaskWithRelationsList(rows);
    const taskIds = tasks.map((task) => task.id);
    const dependencyMap = await fetchTaskDependencySummaries(supabase, userId, taskIds);

    // FamCal: prerequisite tasks it may read by id keep their fields (as on the
    // task detail); those come from one eligibility-filtered read.
    let famcalVisible = new Map<string, { title: string; status: string }>();
    if (isFamcalKey) {
      const linkedTaskIds = [...dependencyMap.values()]
        .flat()
        .map((dependency) => dependency.depends_on_task_id)
        .filter((value): value is string => Boolean(value));
      const visibleRows = await fetchFamcalVisibleLinkedTasks(supabase, userId, linkedTaskIds);
      famcalVisible = new Map(visibleRows.map((row) => [row.id, { title: row.title, status: row.status }]));
    }

    const enrichedTasks = tasks.map((task) => {
      const rawDependencies = dependencyMap.get(task.id) || [];
      const dependencies = isFamcalKey
        ? rawDependencies.map((dependency) => redactDependencyForFamcalList(dependency, famcalVisible))
        : rawDependencies;
      return {
        ...task,
        dependencies,
        dependency_blocked: dependencies.some((dependency) => dependency.unresolved),
      };
    });

    return NextResponse.json(enrichedTasks);
  } catch (error) {
    if (error instanceof DependencyReadIncompleteError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    console.error('Error fetching tasks:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST /api/tasks - Create a new task
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) {
      return auth.response as NextResponse;
    }

    const { supabase, userId } = auth.context;
    const body = (await request.json()) as Record<string, unknown>;

    const externalSourceSystem = normalizeExternalSourceValue(body.external_source_system);
    const externalSourceId = normalizeExternalSourceId(body.external_source_id);
    if (externalSourceId && !externalSourceSystem) {
      return NextResponse.json(
        { error: 'external_source_system is required when external_source_id is provided' },
        { status: 400 }
      );
    }

    if (typeof body.title !== 'string' || body.title.trim().length === 0) {
      return NextResponse.json({ error: 'title is required' }, { status: 400 });
    }

    if (body.title.length > 500) {
      return NextResponse.json({ error: 'title must be 500 characters or fewer' }, { status: 400 });
    }

    if (typeof body.description === 'string' && body.description.length > 8000) {
      return NextResponse.json({ error: 'description must be 8000 characters or fewer' }, { status: 400 });
    }

    if (typeof body.pinned_excerpt === 'string' && body.pinned_excerpt.length > 2000) {
      return NextResponse.json({ error: 'pinned_excerpt must be 2000 characters or fewer' }, { status: 400 });
    }

    const ownerFields = parseTaskOwnerFields(body);
    if (!ownerFields.ok) {
      return NextResponse.json({ error: ownerFields.error }, { status: 400 });
    }

    // Child tasks (077): parent_task_id puts the new task under a parent (null or "" = none).
    let parentTaskId: string | null = null;
    if ('parent_task_id' in body && body.parent_task_id !== undefined) {
      const parsedParent = parseParentTaskIdInput(body.parent_task_id);
      if (!parsedParent.ok) {
        return NextResponse.json({ error: parsedParent.error }, { status: 400 });
      }
      parentTaskId = parsedParent.value;
    }

    // Pace tracking (migration 059): task-level units, work type, sample flag.
    // Craft S4 (G): rows as text or { text, unit_count?, work_type? }, all checked before the task is made.
    const initialChecklistInput = parseInitialChecklist(body.initial_checklist);
    if (!initialChecklistInput.ok) {
      return NextResponse.json({ error: initialChecklistInput.error }, { status: 400 });
    }
    const unitCount = normalizeUnitCount(body.unit_count);
    if (!unitCount.ok) {
      return NextResponse.json({ error: unitCount.error }, { status: 400 });
    }
    const workType = normalizeWorkType(body.work_type);
    if (!workType.ok) {
      return NextResponse.json({ error: workType.error }, { status: 400 });
    }
    if (body.is_sample !== undefined && typeof body.is_sample !== 'boolean') {
      return NextResponse.json({ error: 'is_sample must be true or false' }, { status: 400 });
    }

    // Validate status if provided
    const statusInput = asStringOrNull(body.status);
    let status: TaskStatus = 'Backlog';
    if (statusInput) {
      if (!isValidStatus(statusInput)) {
        return NextResponse.json(
          { error: `Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}` },
          { status: 400 }
        );
      }
      status = statusInput;
    }

    // Validate task_type if provided
    const taskTypeInput = asStringOrNull(body.task_type);
    let taskType: TaskType = 'Admin';
    if (taskTypeInput) {
      if (!isValidTaskType(taskTypeInput)) {
        return NextResponse.json(
          { error: `Invalid task_type. Must be one of: ${VALID_TASK_TYPES.join(', ')}` },
          { status: 400 }
        );
      }
      taskType = taskTypeInput;
    }

    // Validate estimate_source if provided
    const estimateSourceInput = asStringOrNull(body.estimate_source);
    let estimateSource: EstimateSource = 'default';
    if (estimateSourceInput) {
      if (!isValidEstimateSource(estimateSourceInput)) {
        return NextResponse.json(
          { error: `Invalid estimate_source. Must be one of: ${VALID_ESTIMATE_SOURCES.join(', ')}` },
          { status: 400 }
        );
      }
      estimateSource = estimateSourceInput;
    }

    // Validate and clamp numeric values
    const priorityScore = typeof body.priority_score === 'number'
      ? clampNumber(Math.round(body.priority_score), 0, 100)
      : 50;
    const estimatedMinutes = typeof body.estimated_minutes === 'number'
      ? clampNumber(Math.round(body.estimated_minutes), 1, 480)
      : 30;

    const dueAtResult = validateOptionalTimestamp(body.due_at, 'due_at');
    if (!dueAtResult.ok) {
      return NextResponse.json({ error: dueAtResult.error }, { status: 400 });
    }

    const followUpAtResult = validateOptionalTimestamp(body.follow_up_at, 'follow_up_at');
    if (!followUpAtResult.ok) {
      return NextResponse.json({ error: followUpAtResult.error }, { status: 400 });
    }

    // Multi-day tasks (063): an optional start date, never after the due date.
    const startAtResult = validateOptionalTimestamp(body.start_at, 'start_at');
    if (!startAtResult.ok) {
      return NextResponse.json({ error: startAtResult.error }, { status: 400 });
    }
    if (startIsAfterDue(startAtResult.value, dueAtResult.value)) {
      return NextResponse.json({ error: START_AFTER_DUE_ERROR }, { status: 400 });
    }

    // Plan day (081): optional, the same checks as a PATCH (never after the due
    // day, never in the past, never on a multi-day or Parked task). Creating a
    // task with a plan is not a plan move (the log starts at the first change).
    let planDay: string | null = null;
    if ('plan_day' in body && body.plan_day !== undefined) {
      const parsedPlan = parsePlanDayInput(body.plan_day);
      if (!parsedPlan.ok) {
        return NextResponse.json({ error: parsedPlan.error }, { status: 400 });
      }
      planDay = parsedPlan.value;
      const planError = planDayError(planDay, { due_at: dueAtResult.value, start_at: startAtResult.value, status, is_recurring_template: false }, etToday(new Date()));
      if (planError) {
        return NextResponse.json({ error: planError }, { status: 400 });
      }
    }

    // Validate blocked_reason if provided
    const blockedReasonInput = asStringOrNull(body.blocked_reason);
    let blockedReason: BlockedReason | null = null;
    if (blockedReasonInput) {
      if (!isValidBlockedReason(blockedReasonInput)) {
        return NextResponse.json(
          { error: `Invalid blocked_reason. Must be one of: ${VALID_BLOCKED_REASONS.join(', ')}` },
          { status: 400 }
        );
      }
      blockedReason = blockedReasonInput;
    }

    const implementationId = asStringOrNull(body.implementation_id);
    if (implementationId) {
      const { data: implementation, error: implementationError } = await supabase
        .from('implementations')
        .select('id')
        .eq('id', implementationId)
        .eq('user_id', userId)
        .single();

      if (implementationError || !implementation) {
        return NextResponse.json({ error: 'application is invalid (implementation_id)' }, { status: 400 });
      }
    }

    const projectId = asStringOrNull(body.project_id);
    if (projectId) {
      const { data: project, error: projectError } = await supabase
        .from('projects')
        .select('id')
        .eq('id', projectId)
        .eq('user_id', userId)
        .single();

      if (projectError || !project) {
        return NextResponse.json({ error: 'project_id is invalid' }, { status: 400 });
      }
    }

    const sectionId = asStringOrNull(body.section_id);
    try {
      await validateTaskSectionAssignment(supabase, userId, {
        project_id: projectId,
        section_id: sectionId,
      });
    } catch (error) {
      if (error instanceof ProjectSectionServiceError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }

    const sprintId = asStringOrNull(body.sprint_id);
    if (sprintId) {
      const { data: sprint, error: sprintError } = await supabase
        .from('sprints')
        .select('id')
        .eq('id', sprintId)
        .eq('user_id', userId)
        .single();

      if (sprintError || !sprint) {
        return NextResponse.json({ error: 'sprint_id is invalid' }, { status: 400 });
      }
    }

    // Validate blocked_by_task_id if provided (for creating with dependency)
    const blockedByTaskId = asStringOrNull(body.blocked_by_task_id);
    if (blockedByTaskId) {
      const { data: blockerTask, error: blockerError } = await supabase
        .from('tasks')
        .select('id')
        .eq('id', blockedByTaskId)
        .eq('user_id', userId)
        .single();

      if (blockerError && !isPostgrestNotFound(blockerError)) {
        throw blockerError;
      }

      if (blockerError || !blockerTask) {
        return NextResponse.json({ error: 'blocked_by_task_id is invalid' }, { status: 400 });
      }
    }

    // The parent, read before anything is written so the usual refusals create nothing. 077's
    // set_task_parent re-checks everything under its locks after the insert; a refusal there removes
    // the new task again (failCreate). Owner inherit (Brent 11/25): no owner given = the parent's owner.
    // An owner_label sent without an owner names the agent that holds it, so it means owner "agent"
    // (as for a task with no parent) and nothing is inherited (fix round 1, LOW-2).
    if (parentTaskId) {
      const { data: parentTask, error: parentError } = await supabase
        .from('tasks')
        .select('id, owner, status, is_recurring_template')
        .eq('id', parentTaskId)
        .eq('user_id', userId)
        .maybeSingle();
      if (parentError) throw parentError;
      const refuse = (reason: string) => {
        const refusal = parentRefusal(reason);
        return NextResponse.json({ error: refusal.error, reason }, { status: refusal.status });
      };
      if (!parentTask) return refuse('parent_not_found');
      if (parentTask.is_recurring_template) return refuse('recurring_template');
      if (CLOSED_PARENT_STATUSES.includes(String(parentTask.status)) && !CLOSED_PARENT_STATUSES.includes(status)) {
        return refuse('parent_closed');
      }
      const parentOwner = normalizeTaskOwner(parentTask.owner);
      const labelSent = typeof ownerFields.value.owner_label === 'string';
      if (ownerFields.value.owner === undefined && !labelSent && parentOwner) {
        ownerFields.value.owner = parentOwner;
      }
    }

    const stakeholderMentions = toStringArray(body.stakeholder_mentions);
    const highPriorityStakeholderNames = await getHighPriorityStakeholderNames(supabase, userId);
    const priorityBoosts = calculatePriorityBoosts(
      stakeholderMentions,
      dueAtResult.value,
      body.title.trim(),
      status,
      highPriorityStakeholderNames
    );

    if (externalSourceSystem && externalSourceId) {
      const { data: conflictingTask, error: conflictLookupError } = await supabase
        .from('tasks')
        .select('id, title')
        .eq('user_id', userId)
        .eq('external_source_system', externalSourceSystem)
        .eq('external_source_id', externalSourceId)
        .maybeSingle();

      if (conflictLookupError) throw conflictLookupError;
      if (conflictingTask) {
        return NextResponse.json(
          externalSourceConflictPayload({
            external_source_system: externalSourceSystem,
            external_source_id: externalSourceId,
            task: conflictingTask,
          }),
          { status: 409 }
        );
      }
    }

    const { data, error } = await supabase
      .from('tasks')
      .insert({
        user_id: userId,
        title: body.title.trim(),
        description: asStringOrNull(body.description),
        implementation_id: implementationId,
        project_id: projectId,
        section_id: sectionId,
        sprint_id: sprintId,
        status,
        task_type: taskType,
        base_priority: priorityScore,
        priority_score: calculateFinalPriorityScore(priorityScore, priorityBoosts),
        estimated_minutes: estimatedMinutes,
        estimate_source: estimateSource,
        start_at: startAtResult.value,
        due_at: dueAtResult.value,
        ...(planDay ? { plan_day: planDay } : {}),
        follow_up_at: followUpAtResult.value,
        needs_review: typeof body.needs_review === 'boolean' ? body.needs_review : false,
        blocker: typeof body.blocker === 'boolean' ? body.blocker : false,
        waiting_on: asStringOrNull(body.waiting_on),
        blocked_reason: blockedReason,
        stakeholder_mentions: stakeholderMentions,
        tags: normalizeTaskTags(body.tags),
        source_type: asStringOrNull(body.source_type) || 'Manual',
        source_url: asStringOrNull(body.source_url),
        external_source_system: externalSourceSystem,
        external_source_id: externalSourceId,
        pinned_excerpt: asStringOrNull(body.pinned_excerpt),
        unit_count: unitCount.value,
        work_type: workType.value,
        is_sample: body.is_sample === true,
        ...ownerFields.value,
      })
      .select(TASK_WITH_RELATIONS_SELECT)
      .single();

    if (error) {
      if (isStartAfterDueViolation(error)) {
        return NextResponse.json({ error: START_AFTER_DUE_ERROR }, { status: 400 });
      }
      if (isTaskExternalSourceUniqueViolation(error) && externalSourceSystem && externalSourceId) {
        const { data: conflictingTask } = await supabase
          .from('tasks')
          .select('id, title')
          .eq('user_id', userId)
          .eq('external_source_system', externalSourceSystem)
          .eq('external_source_id', externalSourceId)
          .maybeSingle();

        if (conflictingTask) {
          return NextResponse.json(
            externalSourceConflictPayload({
              external_source_system: externalSourceSystem,
              external_source_id: externalSourceId,
              task: conflictingTask,
            }),
            { status: 409 }
          );
        }
      }
      throw error;
    }

    // Everything the caller asked to create with the task (the blocked_by_task_id
    // link, initial_comment, initial_checklist) must land, or the call fails: a
    // failed write removes the new task (nothing else has been written for it,
    // and its link/comment/checklist rows go with it) and reports the error, so a
    // retry is clean and never leaves a task silently missing what was asked for.
    const failCreate = async (
      what: string,
      writeError: unknown,
      refusal?: { status: number; error: string; reason: string }
    ): Promise<NextResponse> => {
      if (refusal) {
        console.warn(`A new task's ${what} was refused (${refusal.reason}); removing the task.`);
      } else {
        console.error(`Failed to save ${what} for a new task:`, writeError);
      }
      const { error: rollbackError } = await supabase
        .from('tasks')
        .delete()
        .eq('id', data.id)
        .eq('user_id', userId);

      if (rollbackError) {
        console.error(`Failed to remove task after its ${what} failed:`, rollbackError);
        return NextResponse.json(
          {
            error: CREATE_PART_ROLLBACK_FAILED[what] ?? `The task was created, but its ${what} could not be saved and the task could not be removed. Fix it by hand, or delete the task.`,
            task_id: data.id,
          },
          { status: 500 }
        );
      }

      if (refusal) {
        return NextResponse.json(
          { error: `${refusal.error} The task was not created; nothing was saved.`, reason: refusal.reason },
          { status: refusal.status }
        );
      }

      return NextResponse.json(
        {
          error: CREATE_PART_FAILED[what] ?? `The task's ${what} could not be saved, so the task was not created. Nothing was saved; try again.`,
        },
        { status: 500 }
      );
    };

    // The parent first (077, its own transaction under the task-graph lock): a refusal or an error
    // removes the new task, so a refused parent never leaves a task behind.
    if (parentTaskId && data) {
      let parentResult: Awaited<ReturnType<typeof setTaskParent>>;
      try {
        parentResult = await setTaskParent(supabase, userId, data.id, parentTaskId);
      } catch (parentError) {
        return failCreate('parent_task_id', parentError);
      }
      if (!parentResult.ok) {
        return failCreate('parent_task_id', null, parentResult);
      }
      (data as Record<string, unknown>).parent_task_id = parentTaskId;
    }

    if (blockedByTaskId && data) {
      const { error: linkError } = await supabase.from('task_dependencies').insert({
        user_id: userId,
        task_id: data.id,
        depends_on_task_id: blockedByTaskId,
        depends_on_commitment_id: null,
      });

      if (linkError) {
        return failCreate('blocked_by_task_id link', linkError);
      }

      // 079 moves a new task that waits on an open task to Blocked/Waiting and
      // fills its note: reply with the task as saved.
      const waitState = await readTaskWaitState(supabase, userId, data.id);
      if (waitState) Object.assign(data as Record<string, unknown>, waitState);
    }

    // Create initial comment if provided (useful for "blocked - reason" workflow)
    const initialComment = asStringOrNull(body.initial_comment);
    if (initialComment && data) {
      const { error: commentError } = await supabase.from('task_comments').insert({
        user_id: userId,
        task_id: data.id,
        content: initialComment,
        source: 'manual',
      });

      if (commentError) {
        return failCreate('initial_comment', commentError);
      }
    }

    // Create initial checklist items if provided (from Quick Capture LLM extraction)
    const initialChecklist = initialChecklistInput.rows;

    if (initialChecklist.length > 0 && data) {
      const { error: checklistError } = await supabase
        .from('task_checklist_items')
        .insert(
          initialChecklist.map((row, index) => ({
            user_id: userId,
            task_id: data.id,
            text: row.text,
            is_done: false,
            sort_order: index,
            unit_count: row.unit_count,
            work_type: row.work_type,
          }))
        );

      if (checklistError) {
        return failCreate('initial_checklist', checklistError);
      }
    }

    if (data) {
      queueTaskStatusTransition(supabase, {
        userId,
        taskId: data.id,
        fromStatus: null,
        toStatus: status,
        // The creation row sorts before 079's "-> Blocked/Waiting" row.
        transitionedAt: blockedByTaskId ? String((data as Record<string, unknown>).created_at ?? '') || undefined : undefined,
      });
    }

    return NextResponse.json(normalizeTaskWithRelations(data as Record<string, unknown>), { status: 201 });
  } catch (error) {
    console.error('Error creating task:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
