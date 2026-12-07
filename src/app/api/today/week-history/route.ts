import { NextRequest, NextResponse } from 'next/server';
import { requireAuthenticatedRoute } from '@/lib/supabase/route-auth';
import { normalizeTaskScope } from '@/lib/personal-exclusion';
import { parseWeekStartParam } from '@/lib/today/week-history';
import { queryWeekHistory } from '@/lib/today/week-history-queries';

/**
 * GET /api/today/week-history?week_start=YYYY-MM-DD&scope=work|personal|all
 *
 * Today's board for a week other than the current one (Brent 12/7): that
 * week's Done tasks (by the ET day finished, else the due day), Missed tasks
 * (by ET due day) and the tasks moved off its days (from the 080 move log and
 * the older date-change records). The board's open tasks for the week
 * still come from `/api/tasks?view=weekly_board`. `week_start` may be any day
 * of the week (taken to its Monday); scope defaults to all, like `/api/tasks`.
 * Read-only; not on the actions or FamCal key allowlists.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) {
      return auth.response as NextResponse;
    }
    const { supabase, userId } = auth.context;
    const params = request.nextUrl.searchParams;
    const weekStart = params.getAll('week_start').length === 1 ? parseWeekStartParam(params.get('week_start')) : null;
    if (!weekStart) {
      return NextResponse.json({ error: 'week_start must be one date, YYYY-MM-DD' }, { status: 400 });
    }
    const scope = normalizeTaskScope(params.get('scope'), 'all');
    const history = await queryWeekHistory(supabase, userId, weekStart, scope);
    return NextResponse.json(history);
  } catch (error) {
    console.error('Error serving week history:', error);
    return NextResponse.json({ error: 'Failed to load the week' }, { status: 500 });
  }
}
