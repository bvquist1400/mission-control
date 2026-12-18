import { NextRequest, NextResponse } from 'next/server';
import { getHighPriorityStakeholderNames, recalculateTaskPriority } from '@/lib/priority';
import {
  normalizeTaskWithRelations,
  TASK_WITH_RELATIONS_SELECT,
} from '@/lib/task-relations';
import { queueTaskStatusTransition } from '@/lib/task-status-transitions';
import { requireAuthenticatedRoute } from '@/lib/supabase/route-auth';
import { withPlanSource } from '@/lib/task-plan-day';
import { FAMCAL_ELIGIBLE_FIELD, FAMCAL_REQUIRED_TAG, isFamcalVisibleTask, projectTaskForFamcal } from '@/lib/famcal-api-key';

// POST /api/tasks/park/[id] - Convenience endpoint to move a task into Parked
export async function POST(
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
    let currentQuery = supabase
      .from('tasks')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId);
    if (isFamcalKey) {
      // FamCal-eligible only; an ineligible task is the same 404 as a missing one.
      currentQuery = currentQuery.contains('tags', [FAMCAL_REQUIRED_TAG]).eq(FAMCAL_ELIGIBLE_FIELD, true);
    }
    const { data: currentTask, error: fetchError } = await currentQuery.single();

    if (fetchError) {
      if (fetchError.code === 'PGRST116') {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }

      throw fetchError;
    }

    // The FamCal key parks only tasks tagged `personal`; anything else looks missing.
    if (auth.context.authSource === 'famcal_api_key' && !isFamcalVisibleTask(currentTask as { tags?: string[] | null })) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }

    const highPriorityStakeholderNames = await getHighPriorityStakeholderNames(supabase, userId);
    const priorityScore = recalculateTaskPriority(
      {
        ...currentTask,
        status: 'Parked',
      },
      highPriorityStakeholderNames
    );

    // Parking clears a plan (081); the plan log says who parked it (the AI assistant's keys are the agent).
    let updateQuery = withPlanSource(
      supabase
        .from('tasks')
        .update({
          status: 'Parked',
          priority_score: priorityScore,
        })
        .eq('id', id)
        .eq('user_id', userId),
      auth.context.authSource
    );
    if (auth.context.authSource === 'famcal_api_key') {
      // Re-assert the personal tag in the UPDATE itself (no row → PGRST116 → 404).
      updateQuery = updateQuery.contains('tags', [FAMCAL_REQUIRED_TAG]).eq(FAMCAL_ELIGIBLE_FIELD, true);
    }
    const { data, error } = await updateQuery
      .select(TASK_WITH_RELATIONS_SELECT)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }

      throw error;
    }

    if (currentTask.status !== 'Parked') {
      queueTaskStatusTransition(supabase, {
        userId,
        taskId: id,
        fromStatus: currentTask.status,
        toStatus: 'Parked',
      });
    }

    if (auth.context.authSource === 'famcal_api_key') {
      return NextResponse.json(projectTaskForFamcal(data as Record<string, unknown>));
    }

    return NextResponse.json(normalizeTaskWithRelations(data as Record<string, unknown>));
  } catch (error) {
    console.error('Error parking task:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
