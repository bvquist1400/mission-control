import { NextRequest, NextResponse } from 'next/server';
import { requireAuthenticatedRoute } from '@/lib/supabase/route-auth';
import { readTaskWaitState } from '@/lib/task-auto-block';

// DELETE /api/tasks/[id]/dependencies/[dep_id] - Remove a dependency
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; dep_id: string }> }
) {
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) {
      return auth.response as NextResponse;
    }

    const { supabase, userId } = auth.context;
    const { id, dep_id: dependencyId } = await params;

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

    // 079 puts the task back when this was its last open link: read it back.
    const taskState = await readTaskWaitState(supabase, userId, id);
    return NextResponse.json({ success: true, ...(taskState ? { task_state: taskState } : {}) });
  } catch (error) {
    console.error('Error deleting dependency:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
