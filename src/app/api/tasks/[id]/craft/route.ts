import { NextRequest, NextResponse } from 'next/server';
import { requireAuthenticatedRoute } from '@/lib/supabase/route-auth';
import { loadTaskCraft } from '@/lib/craft/loader';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/tasks/[id]/craft — craft slice 2: what the task panel shows for a task that holds a craft section or rows:
 * the project's current place with its link ("Resume knitting"), and the open measured sections' measuring steps, which are
 * marked reached on the counter. Any other task: `{ resume: null, measure_step_ids: [] }`. Reads only.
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
    return NextResponse.json(await loadTaskCraft(supabase, userId, id.toLowerCase()), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error loading the task\'s craft place:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
