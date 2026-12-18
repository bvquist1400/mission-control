import { NextRequest, NextResponse } from 'next/server';
import { requireAuthenticatedRoute } from '@/lib/supabase/route-auth';
import type { PlanMove } from '@/lib/task-plan-day';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLAN_MOVES_LIMIT = 50;

/**
 * GET /api/tasks/[id]/plan-moves — the task's plan history (migration 081's
 * append-only task_plan_moves), oldest first, at most the last 50: the day
 * before and after, when, who (user / agent / database) and why (a plan move,
 * the due date pulling it earlier, a multi-day start, Park, Backlog). The task
 * panel shows them as quiet lines (Q11). Owner only: the user's session reads
 * through RLS; the machine keys are scoped to the API user here. The FamCal key
 * can't reach this route (its route allowlist).
 */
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
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }
    const { data: task, error: taskError } = await supabase
      .from('tasks')
      .select('id')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();
    if (taskError) throw taskError;
    if (!task) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }
    const { data, error } = await supabase
      .from('task_plan_moves')
      .select('old_plan_day, new_plan_day, moved_at, source, reason')
      .eq('task_id', id)
      .eq('user_id', userId)
      .order('moved_at', { ascending: false })
      .limit(PLAN_MOVES_LIMIT);
    if (error) throw error;
    const moves = ((data ?? []) as PlanMove[]).reverse();
    return NextResponse.json({ moves });
  } catch (error) {
    console.error('Error loading plan moves:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
