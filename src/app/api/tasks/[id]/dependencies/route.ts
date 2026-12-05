import { NextRequest, NextResponse } from 'next/server';
import { isPostgrestNotFound } from '@/lib/supabase/errors';
import { fetchTaskDependenciesForTask } from '@/lib/task-dependencies';
import {
  DependencyGraphTooLargeError,
  DependencyReadIncompleteError,
  describeDependencyCycle,
  fetchTaskDependencyLinks,
  findDependencyPath,
  makeWaitsOnLoader,
  TASK_DEPENDENCY_LOOP_SQLSTATE,
  type BlocksLink,
} from '@/lib/task-dependency-links';
import { requireAuthenticatedRoute } from '@/lib/supabase/route-auth';
import { readTaskWaitState } from '@/lib/task-auto-block';
import type { CommitmentStatus, TaskStatus } from '@/types/database';

function asStringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// GET /api/tasks/[id]/dependencies - Get dependencies for a task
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

    const { data: task, error: taskError } = await supabase
      .from('tasks')
      .select('id')
      .eq('id', id)
      .eq('user_id', userId)
      .single();

    if (taskError && !isPostgrestNotFound(taskError)) {
      throw taskError;
    }

    if (taskError || !task) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }

    const dependencies = await fetchTaskDependenciesForTask(supabase, userId, id);

    // Cascade S2: the tasks that wait on this one (the task window's "Blocks"
    // list). Null when they can't all be read; the dependencies still load.
    // (Not reachable with the FamCal key: its allowlist excludes this route.)
    let blocks: BlocksLink[] | null = null;
    if (auth.context.authSource !== 'famcal_api_key') {
      try {
        blocks = (await fetchTaskDependencyLinks(supabase, userId, id, { famcal: false })).blocks;
      } catch (blocksError) {
        if (!(blocksError instanceof DependencyReadIncompleteError)) throw blocksError;
        console.error('Blocks list could not be read completely:', blocksError);
      }
    }

    return NextResponse.json({ dependencies, blocks });
  } catch (error) {
    console.error('Error fetching dependencies:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST /api/tasks/[id]/dependencies - Add a dependency (task or commitment)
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
    const body = (await request.json()) as Record<string, unknown>;

    const { data: task, error: taskError } = await supabase
      .from('tasks')
      .select('id, title')
      .eq('id', id)
      .eq('user_id', userId)
      .single();

    if (taskError && !isPostgrestNotFound(taskError)) {
      throw taskError;
    }

    if (taskError || !task) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }

    const requestedType = asStringOrNull(body.type);
    const dependsOnTaskId = asStringOrNull(body.depends_on_task_id ?? body.blocker_task_id);
    const dependsOnCommitmentId = asStringOrNull(body.depends_on_commitment_id);

    const providedTargetCount = Number(Boolean(dependsOnTaskId)) + Number(Boolean(dependsOnCommitmentId));
    if (providedTargetCount !== 1) {
      return NextResponse.json(
        { error: 'Provide exactly one dependency target: depends_on_task_id or depends_on_commitment_id' },
        { status: 400 }
      );
    }

    let type: 'task' | 'commitment' | null = null;
    if (requestedType === 'task' || requestedType === 'commitment') {
      type = requestedType;
    } else if (dependsOnTaskId) {
      type = 'task';
    } else if (dependsOnCommitmentId) {
      type = 'commitment';
    }

    if (!type) {
      return NextResponse.json({ error: 'type must be task or commitment' }, { status: 400 });
    }

    if (type === 'task' && !dependsOnTaskId) {
      return NextResponse.json({ error: 'depends_on_task_id is required for task dependencies' }, { status: 400 });
    }

    if (type === 'commitment' && !dependsOnCommitmentId) {
      return NextResponse.json(
        { error: 'depends_on_commitment_id is required for commitment dependencies' },
        { status: 400 }
      );
    }

    let targetTitle = '';
    let targetStatus: TaskStatus | CommitmentStatus = 'Done';

    if (type === 'task' && dependsOnTaskId) {
      if (dependsOnTaskId === id) {
        return NextResponse.json({ error: 'A task cannot depend on itself' }, { status: 400 });
      }

      const { data: dependencyTask, error: dependencyTaskError } = await supabase
        .from('tasks')
        .select('id, title, status')
        .eq('id', dependsOnTaskId)
        .eq('user_id', userId)
        .single();

      if (dependencyTaskError && !isPostgrestNotFound(dependencyTaskError)) {
        throw dependencyTaskError;
      }

      if (dependencyTaskError || !dependencyTask) {
        return NextResponse.json({ error: 'Dependency task not found' }, { status: 404 });
      }

      targetTitle = dependencyTask.title;
      targetStatus = dependencyTask.status as TaskStatus;
    }

    if (type === 'commitment' && dependsOnCommitmentId) {
      const { data: dependencyCommitment, error: dependencyCommitmentError } = await supabase
        .from('commitments')
        .select('id, title, status')
        .eq('id', dependsOnCommitmentId)
        .eq('user_id', userId)
        .single();

      if (dependencyCommitmentError && !isPostgrestNotFound(dependencyCommitmentError)) {
        throw dependencyCommitmentError;
      }

      if (dependencyCommitmentError || !dependencyCommitment) {
        return NextResponse.json({ error: 'Dependency commitment not found' }, { status: 404 });
      }

      targetTitle = dependencyCommitment.title;
      targetStatus = dependencyCommitment.status as CommitmentStatus;
    }

    let existingQuery = supabase
      .from('task_dependencies')
      .select('id')
      .eq('task_id', id)
      .eq('user_id', userId)
      .eq('is_resolved', false);

    if (type === 'task') {
      existingQuery = existingQuery.eq('depends_on_task_id', dependsOnTaskId).is('depends_on_commitment_id', null);
    } else {
      existingQuery = existingQuery.eq('depends_on_commitment_id', dependsOnCommitmentId).is('depends_on_task_id', null);
    }

    const { data: existing, error: existingError } = await existingQuery.maybeSingle();
    if (existingError) {
      throw existingError;
    }

    if (existing) {
      return NextResponse.json({ error: 'Dependency already exists' }, { status: 409 });
    }

    // Refuse a loop: "this task waits on X" is a loop when X already waits on
    // this task, directly or through other tasks.
    if (type === 'task' && dependsOnTaskId) {
      let cyclePath: string[] | null;
      try {
        cyclePath = await findDependencyPath(dependsOnTaskId, id, makeWaitsOnLoader(supabase, userId));
      } catch (cycleError) {
        if (cycleError instanceof DependencyGraphTooLargeError) {
          return NextResponse.json({ error: cycleError.message }, { status: 409 });
        }
        if (cycleError instanceof DependencyReadIncompleteError) {
          // Never treat a partial read as "no loop": refuse, nothing is added.
          return NextResponse.json(
            { error: "Couldn't read all the links to check for a loop, so nothing was added. Try again." },
            { status: 503 }
          );
        }
        throw cycleError;
      }

      if (cyclePath) {
        return NextResponse.json(
          {
            error: describeDependencyCycle({
              taskTitle: String((task as { title?: unknown }).title ?? 'this task'),
              dependsOnTitle: targetTitle,
              path: cyclePath,
            }),
            cycle_task_ids: cyclePath,
          },
          { status: 400 }
        );
      }
    }

    const { data, error } = await supabase
      .from('task_dependencies')
      .insert({
        user_id: userId,
        task_id: id,
        depends_on_task_id: type === 'task' ? dependsOnTaskId : null,
        depends_on_commitment_id: type === 'commitment' ? dependsOnCommitmentId : null,
      })
      .select('id, task_id, depends_on_task_id, depends_on_commitment_id, created_at')
      .single();

    if (error) {
      // Two identical adds at once: the partial unique index (038) lets one through.
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Dependency already exists' }, { status: 409 });
      }
      // The database loop guard (061): an opposite link committed after the check
      // above (two adds at once, or one behind the paging cursor). Nothing saved.
      if (error.code === TASK_DEPENDENCY_LOOP_SQLSTATE) {
        return NextResponse.json(
          {
            error: `That would make a loop: "${targetTitle}" already waits on "${String((task as { title?: unknown }).title ?? 'this task')}", directly or through other tasks. Remove one of those links first.`,
          },
          { status: 400 }
        );
      }
      if (error.code === '55P03') {
        return NextResponse.json({ error: 'Links are being changed right now; try again.' }, { status: 503 });
      }
      throw error;
    }

    // 079 may have moved this task to Waiting and filled its note: read those
    // fields back (one row; a failed read leaves task_state out, the link stands).
    const taskState = await readTaskWaitState(supabase, userId, id);

    // Reply from the inserted row and the target read above. Re-reading all of
    // this task's links here could fail on a task with very many links (an
    // over-long id list) and turn a saved link into a 500.
    return NextResponse.json(
      {
        id: data.id,
        task_id: id,
        depends_on_task_id: type === 'task' ? dependsOnTaskId : null,
        depends_on_commitment_id: type === 'commitment' ? dependsOnCommitmentId : null,
        type,
        title: targetTitle,
        status: targetStatus,
        unresolved: targetStatus !== 'Done',
        resolved_at: null,
        created_at: data.created_at,
        ...(taskState ? { task_state: taskState } : {}),
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('Error creating dependency:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// DELETE /api/tasks/[id]/dependencies?dependencyId=... - Legacy fallback route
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
    const { searchParams } = new URL(request.url);
    const dependencyId = searchParams.get('dependencyId');

    if (!dependencyId) {
      return NextResponse.json({ error: 'dependencyId query param required' }, { status: 400 });
    }

    const { data, error } = await supabase
      .from('task_dependencies')
      .update({
        is_resolved: true,
        resolved_at: new Date().toISOString(),
      })
      .eq('id', dependencyId)
      .eq('task_id', id)
      .eq('user_id', userId)
      .eq('is_resolved', false)
      .select('id');

    if (error) {
      throw error;
    }

    if (!data || data.length === 0) {
      return NextResponse.json({ error: 'Dependency not found' }, { status: 404 });
    }

    // Same reply as DELETE /dependencies/[dep_id]: the task as 079 left it.
    const taskState = await readTaskWaitState(supabase, userId, id);
    return NextResponse.json({ success: true, ...(taskState ? { task_state: taskState } : {}) });
  } catch (error) {
    console.error('Error deleting dependency:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
