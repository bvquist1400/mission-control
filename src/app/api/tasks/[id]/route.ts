import { NextRequest, NextResponse } from 'next/server';
import { taskDeleteRefusalText } from '@/lib/checklist-input';
import {
  ProjectSectionServiceError,
  resolveTaskProjectSectionState,
  validateTaskSectionAssignment,
} from '@/lib/project-sections';
import { normalizeTaskTags } from '@/lib/task-tags';
import {
  normalizeTaskWithRelations,
  TASK_WITH_RELATIONS_SELECT,
} from '@/lib/task-relations';
import { queueTaskStatusTransition } from '@/lib/task-status-transitions';
import { getHighPriorityStakeholderNames, recalculateTaskPriority } from '@/lib/priority';
import { requireAuthenticatedRoute } from '@/lib/supabase/route-auth';
import {
  addFamcalTaskComment,
  checkFamcalStatusTransition,
  FAMCAL_ELIGIBLE_FIELD,
  FAMCAL_REQUIRED_TAG,
  fetchFamcalVisibleTask,
  isFamcalEligibleRow,
  parseFamcalTaskPatch,
  projectTaskForFamcal,
} from '@/lib/famcal-api-key';
import { validateOptionalTimestamp } from '@/lib/validate';
import {
  etToday,
  expectedOtherDate,
  isStartAfterDueViolation,
  sameInstant,
  START_AFTER_DUE_ERROR,
  startIsAfterDue,
  TASK_DATES_CHANGED_ERROR,
} from '@/lib/task-range';
import { DependencyReadIncompleteError, fetchTaskDependencyLinks } from '@/lib/task-dependency-links';
import { parsePlanDayInput, planDayError, planSourceForAuth, PLAN_SOURCE_HEADER } from '@/lib/task-plan-day';
import {
  applyTaskDateCascade,
  buildCascadeReply,
  CASCADE_CONFIRM_THRESHOLD,
  cascadeFailureReason,
  cascadeRootNotice,
  cascadeTrigger,
  DEFAULT_CASCADE_MODE,
  fetchCascadeProjects,
  loadCascadeGraph,
  parseCascadeOptions,
  planTaskDateCascade,
  prepareCascadeApplyMoves,
  projectFlagsForMoves,
  publicProjectFlag,
  rootPastTargetCandidate,
  type CascadeApplyMove,
  type CascadeRootForFlag,
  type CascadeOptions,
  type CascadePlan,
  type CascadeReply,
} from '@/lib/task-date-cascade';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  externalSourceConflictPayload,
  isTaskExternalSourceUniqueViolation,
  normalizeExternalSourceId,
  normalizeExternalSourceValue,
} from '@/lib/task-external-source';
import type { Task, TaskStatus, TaskType, BlockedReason } from '@/types/database';
import { parseTaskOwnerFields } from '@/lib/task-owner';
import { normalizeUnitCount, normalizeWorkType } from '@/lib/pace';
import { loadTaskSteps } from '@/lib/break-into-tasks-service';
import { parseParentTaskIdInput, setTaskParent } from '@/lib/task-parent';

const VALID_STATUSES: TaskStatus[] = ['Backlog', 'Planned', 'In Progress', 'Blocked/Waiting', 'Parked', 'Missed', 'Done'];
const VALID_TASK_TYPES: TaskType[] = ['Task', 'Ticket', 'MeetingPrep', 'FollowUp', 'Admin', 'Build'];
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

function asStringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const TASK_MOVE_WITH_LINKED_WORK_ERROR =
  "This task has sittings or craft rows, so it can't move to another project.";

// GET /api/tasks/[id] - Get a single task
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) {
      return auth.response as NextResponse;
    }

    const { supabase, userId } = auth.context;
    const { id } = await params;

    const isFamcalKey = auth.context.authSource === 'famcal_api_key';
    let query = supabase
      .from('tasks')
      .select(TASK_WITH_RELATIONS_SELECT)
      .eq('id', id)
      .eq('user_id', userId);
    if (isFamcalKey) {
      // FamCal-eligible only (personal tag; standalone or in a personal project; no sprint).
      query = query.contains('tags', [FAMCAL_REQUIRED_TAG]).eq(FAMCAL_ELIGIBLE_FIELD, true);
    }
    const { data, error } = await query.single();

    if (error) {
      if (error.code === 'PGRST116') {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }
      throw error;
    }

    // The FamCal key sees only eligible personal tasks; anything else looks missing.
    // What it does see is the FamCal projection: no work project, application,
    // sprint or section (src/lib/famcal-api-key.ts, projectTaskForFamcal).
    if (auth.context.authSource === 'famcal_api_key') {
      if (!isFamcalEligibleRow(data as Record<string, unknown>)) {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }
      // Linked tasks the key can't read by id come back as "Another task" placeholders.
      const famcalLinks = await fetchTaskDependencyLinks(supabase, userId, id, { famcal: true });
      return NextResponse.json({ ...projectTaskForFamcal(data as Record<string, unknown>), ...famcalLinks });
    }

    const links = await fetchTaskDependencyLinks(supabase, userId, id, { famcal: false });
    // Break into tasks (066): the umbrella this task came from and its own steps.
    // Never for the FamCal key (returned above, with its own projection).
    // A failed read only leaves these fields out; the task itself still comes back.
    const steps = await loadTaskSteps(supabase, userId, id, (data as { parent_task_id?: string | null }).parent_task_id ?? null).catch(
      (stepsError: unknown) => {
        console.error('Error loading task steps:', stepsError);
        return {};
      }
    );
    return NextResponse.json({ ...normalizeTaskWithRelations(data as Record<string, unknown>), ...links, ...steps });
  } catch (error) {
    if (error instanceof DependencyReadIncompleteError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    console.error('Error fetching task:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH /api/tasks/[id] - Update a task
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) {
      return auth.response as NextResponse;
    }

    const { supabase, userId } = auth.context;
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;

    // The FamCal key may only close/reopen a personal task or move its dates.
    // A status change is validated against the status read here, and the UPDATE
    // below only lands while the task still has that status (else 409).
    const isFamcalKey = auth.context.authSource === 'famcal_api_key';
    let famcalExpectedStatus: TaskStatus | null = null;
    if (isFamcalKey) {
      const famcalPatch = parseFamcalTaskPatch(body);
      if (!famcalPatch.ok) {
        return NextResponse.json({ error: famcalPatch.error }, { status: 400 });
      }

      const visibleTask = await fetchFamcalVisibleTask(supabase, userId, id);
      if (!visibleTask) {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }

      if (typeof famcalPatch.value.status === 'string') {
        const transitionError = checkFamcalStatusTransition(visibleTask.status, famcalPatch.value.status);
        if (transitionError) {
          return NextResponse.json({ error: transitionError }, { status: 400 });
        }
        famcalExpectedStatus = visibleTask.status;
      }
    }

    // Cascade due dates (S1): who waits on this task moves too when its due date
    // moves later. The FamCal key can't send these keys (its allowlist refuses
    // them); it always gets the default same-gap cascade over FamCal-eligible
    // tasks, and its reply stays projectTaskForFamcal.
    let cascadeOptions: CascadeOptions = { cascade: true, mode: DEFAULT_CASCADE_MODE, confirm: false, quiet: false };
    if (!isFamcalKey) {
      const parsedCascade = parseCascadeOptions(body);
      if (!parsedCascade.ok) {
        return NextResponse.json({ error: parsedCascade.error }, { status: 400 });
      }
      cascadeOptions = parsedCascade.value;
    }

    const allowedFields = [
      'title',
      'description',
      'implementation_id',
      'project_id',
      'section_id',
      'sprint_id',
      'status',
      'task_type',
      'estimated_minutes',
      'actual_minutes',
      'estimate_source',
      'start_at',
      'due_at',
      'needs_review',
      'blocker',
      'waiting_on',
      'blocked_reason',
      'follow_up_at',
      'tags',
      'stakeholder_mentions',
      'priority_score',
      'pinned_excerpt',
      'pinned',
      'source_type',
      'source_url',
      'external_source_system',
      'external_source_id',
      'unit_count',
      'work_type',
      'is_sample',
    ];

    // owner / owner_label / status_line are validated together (migration 056).
    const ownerFields = parseTaskOwnerFields(body);
    if (!ownerFields.ok) {
      return NextResponse.json({ error: ownerFields.error }, { status: 400 });
    }

    // Child tasks (077): parent_task_id sets, moves or (null) clears the parent through set_task_parent,
    // never through the UPDATE below (066's guard would refuse it). The FamCal key can't send it.
    let parentInput: { value: string | null } | null = null;
    if (!isFamcalKey && 'parent_task_id' in body && body.parent_task_id !== undefined) {
      const parsedParent = parseParentTaskIdInput(body.parent_task_id);
      if (!parsedParent.ok) {
        return NextResponse.json({ error: parsedParent.error }, { status: 400 });
      }
      parentInput = { value: parsedParent.value };
    }

    const updates: Record<string, unknown> = { ...ownerFields.value };
    for (const field of allowedFields) {
      if (!(field in body)) {
        continue;
      }

      const value = body[field];
      if (field === 'implementation_id') {
        updates[field] = asStringOrNull(value);
      } else if (field === 'project_id') {
        updates[field] = asStringOrNull(value);
      } else if (field === 'section_id') {
        updates[field] = asStringOrNull(value);
      } else if (field === 'sprint_id') {
        updates[field] = asStringOrNull(value);
      } else if (field === 'waiting_on') {
        updates[field] = asStringOrNull(value);
      } else if (field === 'blocked_reason') {
        updates[field] = asStringOrNull(value);
      } else if (field === 'description') {
        updates[field] = asStringOrNull(value);
      } else if (field === 'source_type') {
        const sourceType = normalizeExternalSourceValue(value);
        if (!sourceType) {
          return NextResponse.json({ error: 'source_type cannot be empty' }, { status: 400 });
        }
        updates[field] = sourceType;
      } else if (
        field === 'source_url'
        || field === 'external_source_system'
      ) {
        updates[field] = normalizeExternalSourceValue(value);
      } else if (field === 'external_source_id') {
        updates[field] = normalizeExternalSourceId(value);
      } else if (field === 'start_at' || field === 'due_at' || field === 'follow_up_at') {
        const result = validateOptionalTimestamp(value, field);
        if (!result.ok) {
          return NextResponse.json({ error: result.error }, { status: 400 });
        }
        updates[field] = result.value;
      } else if (field === 'unit_count') {
        const unitCount = normalizeUnitCount(value);
        if (!unitCount.ok) {
          return NextResponse.json({ error: unitCount.error }, { status: 400 });
        }
        updates[field] = unitCount.value;
      } else if (field === 'work_type') {
        const workType = normalizeWorkType(value);
        if (!workType.ok) {
          return NextResponse.json({ error: workType.error }, { status: 400 });
        }
        updates[field] = workType.value;
      } else if (field === 'is_sample') {
        if (typeof value !== 'boolean') {
          return NextResponse.json({ error: 'is_sample must be true or false' }, { status: 400 });
        }
        updates[field] = value;
      } else if (field === 'tags') {
        updates[field] = normalizeTaskTags(value);
      } else if (field === 'stakeholder_mentions') {
        if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
          return NextResponse.json({ error: 'stakeholder_mentions must be an array of strings' }, { status: 400 });
        }
        updates[field] = (value as string[]).map((item) => item.trim()).filter(Boolean);
      } else if (field === 'priority_score') {
        // Caller-supplied priority becomes the new un-boosted base; the stored
        // priority_score is recomputed below with boosts applied on top.
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
          return NextResponse.json({ error: 'priority_score must be a number from 0 to 100' }, { status: 400 });
        }
        updates.base_priority = Math.round(value);
      } else if (field === 'title' && typeof value === 'string') {
        updates[field] = value.trim();
      } else {
        updates[field] = value;
      }
    }

    // Plan day (081): the day Brent means to work on it. Only the app and the AI
    // assistant's keys send it (FamCal's allowlist refuses it, Q14). Checked
    // below against the task as it will be saved.
    if (!isFamcalKey && 'plan_day' in body && body.plan_day !== undefined) {
      const parsedPlan = parsePlanDayInput(body.plan_day);
      if (!parsedPlan.ok) {
        return NextResponse.json({ error: parsedPlan.error }, { status: 400 });
      }
      updates.plan_day = parsedPlan.value;
    }

    if (Object.keys(updates).length === 0 && !parentInput) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 });
    }

    if ('title' in updates && (typeof updates.title !== 'string' || updates.title.length === 0)) {
      return NextResponse.json({ error: 'title cannot be empty' }, { status: 400 });
    }

    if ('description' in updates && typeof updates.description === 'string' && updates.description.length > 8000) {
      return NextResponse.json({ error: 'description must be 8000 characters or fewer' }, { status: 400 });
    }

    if ('status' in updates) {
      const status = updates.status;
      if (typeof status !== 'string' || !isValidStatus(status)) {
        return NextResponse.json(
          { error: `Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}` },
          { status: 400 }
        );
      }
    }

    if ('blocked_reason' in updates && updates.blocked_reason !== null) {
      const blockedReason = updates.blocked_reason;
      if (typeof blockedReason !== 'string' || !isValidBlockedReason(blockedReason)) {
        return NextResponse.json(
          { error: `Invalid blocked_reason. Must be one of: ${VALID_BLOCKED_REASONS.join(', ')}` },
          { status: 400 }
        );
      }
    }

    if ('task_type' in updates) {
      const taskType = updates.task_type;
      if (typeof taskType !== 'string' || !isValidTaskType(taskType)) {
        return NextResponse.json(
          { error: `Invalid task_type. Must be one of: ${VALID_TASK_TYPES.join(', ')}` },
          { status: 400 }
        );
      }
    }

    if ('actual_minutes' in updates) {
      const actualMinutes = updates.actual_minutes;
      if (
        actualMinutes !== null &&
        (typeof actualMinutes !== 'number' || !Number.isFinite(actualMinutes) || Math.round(actualMinutes) < 0)
      ) {
        return NextResponse.json({ error: 'actual_minutes must be a non-negative integer or null' }, { status: 400 });
      }

      if (typeof actualMinutes === 'number') {
        updates.actual_minutes = Math.round(actualMinutes);
      }
    }

    if ('pinned' in updates && typeof updates.pinned !== 'boolean') {
      return NextResponse.json({ error: 'pinned must be a boolean' }, { status: 400 });
    }

    let currentTask: Task | null = null;
    const needsCurrentTask =
      'project_id' in updates
      || 'section_id' in updates
      || 'status' in updates
      || 'start_at' in updates
      || 'due_at' in updates
      || 'base_priority' in updates
      || 'stakeholder_mentions' in updates
      || 'external_source_system' in updates
      || 'external_source_id' in updates
      || 'plan_day' in updates;

    if (needsCurrentTask) {
      const { data: fetchedTask, error: fetchError } = await supabase
        .from('tasks')
        .select('*')
        .eq('id', id)
        .eq('user_id', userId)
        .single();

      if (fetchError) {
        if (fetchError.code === 'PGRST116') {
          return NextResponse.json({ error: 'Task not found' }, { status: 404 });
        }
        throw fetchError;
      }

      currentTask = fetchedTask as Task;
    }

    if (currentTask && ('external_source_system' in updates || 'external_source_id' in updates)) {
      const externalSourceSystem = ('external_source_system' in updates
        ? updates.external_source_system
        : currentTask.external_source_system) as string | null;
      const externalSourceId = ('external_source_id' in updates
        ? updates.external_source_id
        : currentTask.external_source_id) as string | null;

      if (externalSourceId && !externalSourceSystem) {
        return NextResponse.json(
          { error: 'external_source_system is required when external_source_id is provided' },
          { status: 400 }
        );
      }

      if (externalSourceSystem && externalSourceId) {
        const { data: conflictingTask, error: conflictLookupError } = await supabase
          .from('tasks')
          .select('id, title')
          .eq('user_id', userId)
          .eq('external_source_system', externalSourceSystem)
          .eq('external_source_id', externalSourceId)
          .neq('id', id)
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
    }

    const implementationId = updates.implementation_id;
    if (typeof implementationId === 'string') {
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

    const projectId = updates.project_id;
    if (typeof projectId === 'string') {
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

    if (currentTask) {
      const hasProjectInput = 'project_id' in updates;
      const hasSectionInput = 'section_id' in updates;
      const nextTaskSectionState = resolveTaskProjectSectionState({
        current_project_id: typeof currentTask.project_id === 'string' ? currentTask.project_id : null,
        current_section_id: typeof currentTask.section_id === 'string' ? currentTask.section_id : null,
        has_project_input: hasProjectInput,
        project_id_input: (updates.project_id as string | null | undefined) ?? null,
        has_section_input: hasSectionInput,
        section_id_input: (updates.section_id as string | null | undefined) ?? null,
      });

      if (
        hasProjectInput
        && nextTaskSectionState.project_id !== (typeof currentTask.project_id === 'string' ? currentTask.project_id : null)
        && !hasSectionInput
      ) {
        updates.section_id = null;
      }

      try {
        await validateTaskSectionAssignment(supabase, userId, nextTaskSectionState);
      } catch (error) {
        if (error instanceof ProjectSectionServiceError) {
          return NextResponse.json({ error: error.message }, { status: error.status });
        }
        throw error;
      }
    }

    const sprintId = updates.sprint_id;
    if (typeof sprintId === 'string') {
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

    // Multi-day tasks (063): the start date can't end up after the due date,
    // whether this PATCH moves the start or the due date. The FamCal key can't
    // send start_at and its due-date moves keep their contract (a start left
    // after the due reads as a one-day task, task-range.ts); 063's trigger
    // refuses any write that sets the start after the due.
    if (!isFamcalKey && currentTask && ('start_at' in updates || 'due_at' in updates)) {
      const nextStartAt = ('start_at' in updates ? updates.start_at : currentTask.start_at) as string | null;
      const nextDueAt = ('due_at' in updates ? updates.due_at : currentTask.due_at) as string | null;
      if (startIsAfterDue(nextStartAt, nextDueAt)) {
        return NextResponse.json({ error: START_AFTER_DUE_ERROR }, { status: 400 });
      }
    }

    // Plan day (081): never after the due day, never in the past, never on a
    // multi-day task, a Parked task or a repeating pattern, checked on the row
    // as this PATCH will save it. Clearing it (null) is always allowed. A plan
    // never changes the status (Q15), the due date or any other task: a
    // plan-only PATCH has no due_at, so no cascade, no priority recalculation,
    // no due_change_id and no due-move row.
    if ('plan_day' in updates && currentTask) {
      const nextTask = { ...currentTask, ...updates } as Task;
      const planError = planDayError(updates.plan_day as string | null, nextTask, etToday(new Date()));
      if (planError) {
        return NextResponse.json({ error: planError }, { status: 400 });
      }
    }

    // Plan the cascade before anything is written, so a preview or a refusal
    // (too many moves) leaves the task untouched.
    let cascadeReply: CascadeReply | null = null;
    let cascadePending: {
      plan: CascadePlan;
      moves: CascadeApplyMove[];
      rootTitle: string;
      rootWasVisible: boolean;
      plannedFromDueAt: string | null;
    } | null = null;
    let famcalRootNotice: Parameters<typeof cascadeRootNotice>[0] | null = null;
    if ('due_at' in updates && currentTask) {
      const mode = cascadeOptions.mode;
      const rootDates = { old_due_at: currentTask.due_at ?? null, new_due_at: (updates.due_at as string | null) ?? null };
      if (cascadeOptions.cascade === false) {
        cascadeReply = buildCascadeReply({ status: 'off', mode, reason: 'off', root: rootDates });
      } else {
        const trigger = cascadeTrigger(currentTask, { ...currentTask, ...updates } as Task, mode);
        if (!trigger.run) {
          if (cascadeOptions.cascade === 'preview') {
            // A preview never saves, even when nothing would cascade.
            return NextResponse.json({
              preview: true,
              task_id: id,
              due_at: updates.due_at,
              cascade: buildCascadeReply({ status: 'preview', mode, reason: trigger.reason, root: rootDates }),
            });
          }
          cascadeReply = buildCascadeReply({ status: 'not_applicable', mode, reason: trigger.reason, root: rootDates });
        } else {
          let plan: CascadePlan | null = null;
          let graph: Awaited<ReturnType<typeof loadCascadeGraph>> | null = null;
          try {
            graph = await loadCascadeGraph(supabase, userId, id, { famcal: isFamcalKey });
            plan = planTaskDateCascade({
              graph,
              mode,
              deltaWorkdays: trigger.deltaWorkdays,
              rootOldDueAt: currentTask.due_at,
              rootNewDueAt: updates.due_at as string,
            });
          } catch (planError) {
            if (!isFamcalKey) {
              if (planError instanceof DependencyReadIncompleteError) {
                return NextResponse.json(
                  { error: "Couldn't read all the tasks that wait on this one, so nothing was saved. Try again, or send cascade: false to move only this task." },
                  { status: 503 }
                );
              }
              throw planError;
            }
            // FamCal: the date move itself still goes through; say so on the task.
            console.error('Cascade planning failed (FamCal key):', planError);
            famcalRootNotice = 'unreadable';
          }

          if (plan && graph) {
            const overCap = plan.moves.length > CASCADE_CONFIRM_THRESHOLD;
            if (cascadeOptions.cascade === 'preview' || ((plan.tooLarge || (overCap && !cascadeOptions.confirm)) && !isFamcalKey)) {
              const merged = { ...currentTask, ...updates } as Task;
              const projects = await fetchCascadeProjects(supabase, userId, [...plan.moves.map((move) => move.project_id ?? ''), merged.project_id ?? '']);
              const status = cascadeOptions.cascade === 'preview' ? 'preview' : plan.tooLarge ? 'too_large' : 'needs_confirm';
              // The warning also counts the edited task itself when it lands past its own project's target.
              const rootForFlag = isFamcalKey ? null : rootForTargetFlag(merged, currentTask.due_at ?? null);
              const reply = buildCascadeReply({ status, mode, plan, projectFlags: projectFlagsForMoves(plan.moves, projects, rootForFlag) });
              if (status === 'preview') {
                return NextResponse.json({ preview: true, task_id: id, due_at: updates.due_at, cascade: reply });
              }
              return NextResponse.json({ error: reply.message, cascade: reply }, { status: 409 });
            }
            // Only the FamCal key gets here with tooLarge or over the cap (others
            // were refused above unless they confirmed).
            if (plan.tooLarge) {
              famcalRootNotice = 'too_large';
            } else if (overCap && !cascadeOptions.confirm) {
              // FamCal can't confirm: only the task it moved moves.
              famcalRootNotice = 'too_many';
            } else if (plan.moves.length > 0) {
              // Comments name the task as this PATCH saves it (a rename in the
              // same edit must never publish the old title).
              const rootTitle = String(('title' in updates ? updates.title : currentTask.title) ?? '');
              const moves = await prepareCascadeApplyMoves(supabase, userId, { rootTitle, plan, graph });
              // Could FamCal read this task BEFORE the edit? (Read before the
              // save; the function also checks it again under its locks.)
              const rootWasVisible = isFamcalKey ? true : await isFamcalVisibleNow(supabase, userId, id);
              cascadePending = { plan, moves, rootTitle, rootWasVisible, plannedFromDueAt: currentTask.due_at ?? null };
            } else {
              cascadeReply = buildCascadeReply({ status: 'nothing_to_move', mode, plan });
            }
          }
        }
      }
    } else if (cascadeOptions.cascade === 'preview') {
      return NextResponse.json({ error: 'cascade: "preview" needs a due_at to preview' }, { status: 400 });
    }

    const needsPriorityRecalc =
      'status' in updates
      || 'due_at' in updates
      || 'base_priority' in updates
      || 'stakeholder_mentions' in updates;

    if (needsPriorityRecalc && currentTask) {
      const mergedTask = { ...currentTask, ...updates };
      const highPriorityStakeholderNames = await getHighPriorityStakeholderNames(supabase, userId);
      updates.priority_score = recalculateTaskPriority(mergedTask, highPriorityStakeholderNames);
    }

    if ('estimated_minutes' in updates && !('estimate_source' in updates)) {
      updates.estimate_source = 'manual';
    }

    // The parent: with nothing else to save it is the whole PATCH (one call, then the task as saved).
    // With other fields, every 077 check runs first (check only, nothing written) on the status this
    // PATCH will save (fix round 1), so a refused parent saves nothing; the parent is then set right
    // after the other fields save (below).
    if (parentInput) {
      if (Object.keys(updates).length === 0) {
        const result = await setTaskParent(supabase, userId, id, parentInput.value);
        if (!result.ok) {
          return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });
        }
        const { data: saved, error: readError } = await supabase
          .from('tasks')
          .select(TASK_WITH_RELATIONS_SELECT)
          .eq('id', id)
          .eq('user_id', userId)
          .single();
        if (readError) {
          if (readError.code === 'PGRST116') {
            return NextResponse.json({ error: 'Task not found' }, { status: 404 });
          }
          throw readError;
        }
        return NextResponse.json(normalizeTaskWithRelations(saved as Record<string, unknown>));
      }
      const check = await setTaskParent(supabase, userId, id, parentInput.value, {
        checkOnly: true,
        status: typeof updates.status === 'string' ? updates.status : null,
      });
      if (!check.ok) {
        return NextResponse.json({ error: check.error, reason: check.reason }, { status: check.status });
      }
    }

    let updateQuery = supabase
      .from('tasks')
      .update(updates)
      .eq('id', id)
      .eq('user_id', userId);
    if (isFamcalKey) {
      // Re-assert the personal tag in the UPDATE itself: a tag removed after the
      // guard's read matches no row, which becomes the PGRST116 → 404 below.
      updateQuery = updateQuery.contains('tags', [FAMCAL_REQUIRED_TAG]).eq(FAMCAL_ELIGIBLE_FIELD, true);
      // Compare-and-set on the status the transition was validated against: a
      // status changed by someone else meanwhile matches no row (→ 409 below).
      if (famcalExpectedStatus) {
        updateQuery = updateQuery.eq('status', famcalExpectedStatus);
      }
    }
    // Multi-day tasks (063), compare-and-set on the date this PATCH doesn't write:
    // the start/due check above used it as read, and 063's guard can't see a
    // due-only UPDATE. A due move keys on the start as read, a start move on the
    // due as read (null-aware); another edit of that date meanwhile matches no
    // row (→ 409 below, nothing saved). A PATCH carrying both dates writes the
    // pair it checked. The FamCal key keeps its contract (it can't see the start);
    // cascade apply, Undo and switch are SQL functions and never come here.
    const dateCas = expectedOtherDate(isFamcalKey ? null : currentTask, updates);
    // A plan is checked against the dates as read: a due or start date this
    // PATCH doesn't write, edited meanwhile, matches no row (→ 409 below).
    if (!isFamcalKey && currentTask && typeof updates.plan_day === 'string') {
      for (const column of ['due_at', 'start_at'] as const) {
        if (column in updates || dateCas.some(([c]) => c === column)) continue;
        dateCas.push([column, currentTask[column] ?? null]);
      }
    }
    for (const [column, expected] of dateCas) {
      updateQuery = expected === null ? updateQuery.is(column, null) : updateQuery.eq(column, expected);
    }
    if (cascadePending) {
      // Compare-and-set on the due date the cascade was planned from: if another
      // edit moved this task meanwhile, its later tasks may already have moved,
      // and this plan's gap would be applied on top (→ 409 below, nothing saved).
      const plannedFrom = cascadePending.plannedFromDueAt;
      updateQuery = plannedFrom ? updateQuery.eq('due_at', plannedFrom) : updateQuery.is('due_at', null);
    }
    // Who planned it, for the plan log (081): the app is the user, machine keys and MCP the AI assistant.
    updateQuery = updateQuery.setHeader(PLAN_SOURCE_HEADER, planSourceForAuth(auth.context.authSource));
    const { data, error } = await updateQuery
      .select(TASK_WITH_RELATIONS_SELECT)
      .single();

    if (error) {
      // Pace tracking (migration 059): the DB guard trg_tasks_guard_project_move
      // rejects moving a task whose sessions or linked rows live in its project.
      // It runs under the task's row lock, so it also covers a session logged at
      // the same moment; no pre-check here (it would race and build long URLs).
      if (error.code === '55006') {
        return NextResponse.json({ error: TASK_MOVE_WITH_LINKED_WORK_ERROR }, { status: 409 });
      }
      // 063's guard: the start date was saved after the due date (a race with
      // another edit of the due date since the check above).
      if (isStartAfterDueViolation(error)) {
        return NextResponse.json({ error: START_AFTER_DUE_ERROR }, { status: 400 });
      }
      if (isTaskExternalSourceUniqueViolation(error)) {
        const externalSourceSystem = (updates.external_source_system ?? currentTask?.external_source_system) as string | null;
        const externalSourceId = (updates.external_source_id ?? currentTask?.external_source_id) as string | null;
        if (externalSourceSystem && externalSourceId) {
          const { data: conflictingTask } = await supabase
            .from('tasks')
            .select('id, title')
            .eq('user_id', userId)
            .eq('external_source_system', externalSourceSystem)
            .eq('external_source_id', externalSourceId)
            .neq('id', id)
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
      }
      if (error.code === 'PGRST116' && cascadePending) {
        let dueQuery = supabase.from('tasks').select('id, due_at').eq('id', id).eq('user_id', userId);
        if (isFamcalKey) dueQuery = dueQuery.contains('tags', [FAMCAL_REQUIRED_TAG]).eq(FAMCAL_ELIGIBLE_FIELD, true);
        const { data: nowRow } = await dueQuery.maybeSingle();
        const nowDue = (nowRow as { due_at?: string | null } | null)?.due_at ?? null;
        const plannedFrom = cascadePending.plannedFromDueAt;
        const moved = nowRow && (nowDue === null || plannedFrom === null ? nowDue !== plannedFrom : Date.parse(nowDue) !== Date.parse(plannedFrom));
        if (moved) {
          return NextResponse.json(
            { error: "The task's due date changed since it was read, so nothing was saved; reload it and try again" },
            { status: 409 }
          );
        }
      }
      if (error.code === 'PGRST116' && dateCas.length > 0) {
        const { data: nowRow } = await supabase
          .from('tasks')
          .select('id, start_at, due_at')
          .eq('id', id)
          .eq('user_id', userId)
          .maybeSingle();
        const now = nowRow as { start_at?: string | null; due_at?: string | null } | null;
        if (now && dateCas.some(([column, expected]) => !sameInstant(now[column] ?? null, expected))) {
          return NextResponse.json({ error: TASK_DATES_CHANGED_ERROR }, { status: 409 });
        }
      }
      if (error.code === 'PGRST116') {
        // FamCal: nothing was written. Say 409 only when the task is still
        // personal and its status moved away from the one validated; a task that
        // lost `personal` (or is gone) stays an indistinguishable 404.
        if (isFamcalKey && famcalExpectedStatus) {
          const now = await fetchFamcalVisibleTask(supabase, userId, id);
          if (now && now.status !== famcalExpectedStatus) {
            return NextResponse.json(
              { error: 'The task changed since it was read; reload it and try again' },
              { status: 409 }
            );
          }
        }
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }
      throw error;
    }

    const fromStatus = famcalExpectedStatus ?? currentTask?.status;
    if (currentTask && fromStatus && typeof updates.status === 'string' && updates.status !== fromStatus) {
      queueTaskStatusTransition(supabase, {
        userId,
        taskId: id,
        fromStatus,
        toStatus: updates.status as typeof currentTask.status,
      });
    }

    // Apply the planned cascade now that the task's own date is saved. This is
    // a second statement: if it fails, the task's date stands, the reply says
    // cascade.status "failed" and a system comment on the task says the later
    // tasks were not moved.
    const savedDueAt = (data as { due_at?: string | null }).due_at ?? null;
    // The change token this save gave the task (062's trigger sets due_change_id in
    // the same UPDATE that wrote due_at). The function moves nothing when the task
    // carries another token by the time it runs (another save since), and replays,
    // instead of logging a second one, a cascade another session logged for this
    // same token (an id-less Try again, a switch). Undo / switch / Try again send
    // it back (cascade.change_id).
    const rootChangeId = (data as { due_change_id?: string | null }).due_change_id ?? null;
    if (cascadeReply) cascadeReply = { ...cascadeReply, change_id: rootChangeId };
    if (cascadePending && savedDueAt) {
      const { plan, moves, rootTitle, rootWasVisible } = cascadePending;
      try {
        const applied = await applyTaskDateCascade(supabase, {
          userId,
          rootTaskId: id,
          rootOldDueAt: plan.rootOldDueAt,
          rootNewDueAt: savedDueAt,
          mode: plan.mode,
          deltaWorkdays: plan.deltaWorkdays,
          scope: isFamcalKey ? 'famcal' : 'all',
          source: auth.context.authSource,
          moves,
          rootTitle,
          rootWasVisible,
          rootChangeId,
        });
        cascadeReply = buildCascadeReply({
          status: applied.status === 'superseded' ? 'superseded' : 'moved',
          mode: plan.mode,
          plan,
          applied,
          changeId: rootChangeId,
        });
      } catch (cascadeError) {
        // The database text stays in the server log; replies carry only the plain
        // reason ("busy" for a lock wait, deadlock or retry, else "error").
        console.error('Cascade apply failed after the task saved:', cascadeError);
        cascadeReply = buildCascadeReply({ status: 'failed', mode: plan.mode, plan, reason: cascadeFailureReason(cascadeError), changeId: rootChangeId });
        await postCascadeRootNotice(supabase, userId, id, isFamcalKey, cascadeRootNotice('failed'));
      }
    } else if (famcalRootNotice && isFamcalKey) {
      await postCascadeRootNotice(supabase, userId, id, true, cascadeRootNotice(famcalRootNotice));
    }

    // The edited task itself past its project's target date with nothing else to
    // move, or "just this task" (Brent 10/20, "Warn in the popup and turn the
    // project Yellow, same as when linked tasks move."): the 062 function applies
    // the same Green → Yellow rule, root comment and log row (Undo restores health
    // from it). A cascade that moved tasks already did this itself. Bulk date sets
    // (cascade_quiet) and the FamCal key stay quiet. A failure here is logged; the
    // date stands and the reply just carries no flag.
    if (
      !isFamcalKey
      && cascadeReply
      && !cascadePending
      && !cascadeOptions.quiet
      && savedDueAt
      && currentTask
      && (cascadeReply.status === 'off' || cascadeReply.status === 'not_applicable' || cascadeReply.status === 'nothing_to_move')
    ) {
      const saved = data as unknown as Task;
      const rootForFlag = rootForTargetFlag(saved, currentTask.due_at ?? null);
      if (rootForFlag.project_id) {
        try {
          const [project] = await fetchCascadeProjects(supabase, userId, [rootForFlag.project_id]);
          if (rootPastTargetCandidate(rootForFlag, project?.target_date)) {
            const flagged = await applyTaskDateCascade(supabase, {
              userId,
              rootTaskId: id,
              rootOldDueAt: currentTask.due_at ?? null,
              rootNewDueAt: savedDueAt,
              mode: cascadeReply.mode,
              deltaWorkdays: cascadeReply.delta_workdays ?? 0,
              scope: 'all',
              source: auth.context.authSource,
              moves: [],
              rootTitle: String(saved.title ?? ''),
              rootWasVisible: false,
              rootChangeId,
            });
            if (flagged.cascade_id && flagged.adopted) {
              // Another session handled this same change first (e.g. a switch that
              // moved the waiting tasks): the reply is that cascade, described by
              // its own log row (mode, moves, flags), not this PATCH's choice.
              const replayed = buildCascadeReply({
                status: flagged.moved.length > 0 ? 'moved' : cascadeReply.status,
                mode: cascadeReply.mode,
                reason: flagged.moved.length > 0 ? null : cascadeReply.reason,
                root: { old_due_at: cascadeReply.root_old_due_at, new_due_at: cascadeReply.root_new_due_at },
                applied: flagged,
                changeId: rootChangeId,
              });
              cascadeReply = { ...replayed, planned_moves: cascadeReply.planned_moves, depth_limited: cascadeReply.depth_limited };
            } else if (flagged.cascade_id) {
              cascadeReply = { ...cascadeReply, cascade_id: flagged.cascade_id, project_flags: flagged.project_flags.map(publicProjectFlag) };
            }
          }
        } catch (flagError) {
          console.error('Flagging the project for the edited task failed after the task saved:', flagError);
        }
      }
    }

    // Plan days (081, Brent Q4 / rule 5): a due date moved before the plan pulled the plan along in the
    // same UPDATE. The reply says so (the toast reads it: "plan moved to Wed 16 too"), and the due-change
    // Undo puts that plan back with the due date (task-date-cascade-undo.ts). Not for the FamCal key.
    if (!isFamcalKey && cascadeReply && currentTask && 'due_at' in updates && !('plan_day' in updates)) {
      const planBefore = (currentTask as { plan_day?: string | null }).plan_day ?? null;
      const planAfter = (data as { plan_day?: string | null }).plan_day ?? null;
      if (planBefore && planAfter && planAfter < planBefore) {
        cascadeReply = { ...cascadeReply, plan_moved: { from: planBefore, to: planAfter } };
      }
    }

    // The parent, now that the other fields (and any cascade) are saved (checked above against the
    // status just saved). Refused only by another edit that landed in between (the parent deleted or
    // closed, a loop made by another move): the reply says the other changes stand and the parent
    // didn't change.
    if (parentInput) {
      let parentResult: Awaited<ReturnType<typeof setTaskParent>>;
      try {
        parentResult = await setTaskParent(supabase, userId, id, parentInput.value);
      } catch (parentError) {
        console.error('Setting the parent failed after the task saved:', parentError);
        parentResult = { ok: false, reason: 'error', status: 500, error: 'The parent could not be changed.' };
      }
      if (!parentResult.ok) {
        return NextResponse.json(
          {
            error: `Your other changes were saved, but parent_task_id was not changed: ${parentResult.error}`,
            reason: parentResult.reason,
            task: cascadeReply
              ? { ...normalizeTaskWithRelations(data as Record<string, unknown>), cascade: cascadeReply }
              : normalizeTaskWithRelations(data as Record<string, unknown>),
          },
          { status: parentResult.status === 500 ? 500 : 409 }
        );
      }
      (data as Record<string, unknown>).parent_task_id = parentInput.value;
    }

    if (isFamcalKey) {
      return NextResponse.json(projectTaskForFamcal(data as Record<string, unknown>));
    }

    const task = normalizeTaskWithRelations(data as Record<string, unknown>);
    return NextResponse.json(cascadeReply ? { ...task, cascade: cascadeReply } : task);
  } catch (error) {
    console.error('Error updating task:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/** The edited task as the target-date flag reads it (after this PATCH's changes). */
function rootForTargetFlag(task: Task, oldDueAt: string | null): CascadeRootForFlag {
  return {
    project_id: task.project_id ?? null,
    new_due_at: task.due_at ?? null,
    old_due_at: oldDueAt,
    status: String(task.status),
    is_recurring_template: task.is_recurring_template,
    recurring_template_id: task.recurring_template_id,
  };
}

/** Whether the FamCal key could read this task right now (one eligibility-filtered read). */
async function isFamcalVisibleNow(supabase: SupabaseClient, userId: string, taskId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('tasks')
    .select('id')
    .eq('id', taskId)
    .eq('user_id', userId)
    .contains('tags', [FAMCAL_REQUIRED_TAG])
    .eq(FAMCAL_ELIGIBLE_FIELD, true)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/**
 * A system comment on the edited task saying the later tasks did not move. For
 * the FamCal key it goes through the FamCal comment function (eligibility under
 * the row lock). A failure here is logged, never turned into an error: the
 * task's own date is already saved.
 */
async function postCascadeRootNotice(
  supabase: SupabaseClient,
  userId: string,
  taskId: string,
  famcal: boolean,
  content: string
): Promise<void> {
  try {
    if (famcal) {
      await addFamcalTaskComment(supabase, userId, taskId, content, 'system');
      return;
    }
    const { error } = await supabase.from('task_comments').insert({ task_id: taskId, user_id: userId, content, source: 'system' });
    if (error) throw error;
  } catch (noticeError) {
    console.error('Failed to record the cascade notice on the task:', noticeError);
  }
}

// DELETE /api/tasks/[id] - Delete a task
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) {
      return auth.response as NextResponse;
    }

    const { supabase, userId } = auth.context;
    const { id } = await params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }
    // Craft S4 (A): one call to 075's delete_task_checked, which refuses a task with ticked craft rows or
    // sittings unless ?force=true (the MCP delete_task passes force through).
    const forceParam = new URL(request.url).searchParams.get('force');
    if (forceParam !== null && forceParam !== 'true' && forceParam !== 'false') {
      return NextResponse.json({ error: 'force must be true or false' }, { status: 400 });
    }
    const { data, error } = await supabase.rpc('delete_task_checked', {
      p_user_id: userId, p_task_id: id.toLowerCase(), p_force: forceParam === 'true',
    });

    if (error) {
      if (error.code === '55P03' || error.code === '40P01') {
        return NextResponse.json({ error: 'The task or its craft screen was busy and nothing was deleted. Try again in a moment.', reason: 'busy' }, { status: 409 });
      }
      throw error;
    }

    const reply = (data ?? {}) as { status?: string; ticked_craft_rows?: number; sittings?: number };
    if (reply.status === 'not_found') {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }
    if (reply.status === 'refused') {
      return NextResponse.json({
        error: taskDeleteRefusalText(reply.ticked_craft_rows ?? 0, reply.sittings ?? 0),
        reason: 'craft_history', ticked_craft_rows: reply.ticked_craft_rows ?? 0, sittings: reply.sittings ?? 0,
      }, { status: 409 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting task:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
