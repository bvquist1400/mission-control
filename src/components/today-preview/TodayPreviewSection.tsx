import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  mergeBoardAndPlanned,
  queryNeedsReviewCount,
  queryPlannedBoardTasks,
  queryTodayCalendar,
  queryWaitingSummary,
  queryWeekDoneTasks,
  queryWeeklyBoardTasks,
} from "@/lib/today/queries";
import { TodayPreview } from "@/components/today-preview/TodayPreview";
import type { HeroMeeting } from "@/components/today-preview/PreviewHero";
import type { TaskWithImplementation } from "@/types/database";
import { DEFAULT_WORKDAY_CONFIG } from "@/lib/workday";
import { addDateOnlyDays, getDateStartInTimeZone, getDisplayedWeekRange } from "@/lib/today/week-board";
import type { TaskScope } from "@/lib/personal-exclusion";

const TIME_ZONE = DEFAULT_WORKDAY_CONFIG.timezone;

/** Monday 00:00 – Sunday 23:59:59.999 of the current week in New York, as UTC instants (as `/` reads it). */
function currentWeekBounds(now: Date): { start: Date; end: Date } {
  const { start, end } = getDisplayedWeekRange(now, TIME_ZONE);
  return {
    start: getDateStartInTimeZone(start, TIME_ZONE),
    end: new Date(getDateStartInTimeZone(addDateOnlyDays(end, 1), TIME_ZONE).getTime() - 1),
  };
}

/**
 * The preview's reads: the same `queries.ts` functions, arguments and scope as
 * the current board's `WeekBoardSection` (same ET day boundaries, same
 * Work / Personal / All privacy). Read-only; each read fails on its own.
 * Plan days (step 3): it also reads the open tasks planned up to this week's
 * Sunday (`queryPlannedBoardTasks`, the same scope), so a task planned this
 * week but due later, or planned and undated, or whose plan has passed, is on
 * the board; `/` doesn't read them.
 */
export async function TodayPreviewSection({ userId, mode, phoneHint = false }: { userId: string; mode: TaskScope; phoneHint?: boolean }) {
  const supabase = await createSupabaseServerClient();
  const now = new Date();
  const week = currentWeekBounds(now);

  const weekRange = getDisplayedWeekRange(now, TIME_ZONE);
  const [weekBoardRes, waitingRes, needsReviewRes, doneRes, calendarRes, plannedRes] = await Promise.allSettled([
    queryWeeklyBoardTasks(supabase, userId, week.end, 200, undefined, mode),
    // Waiting rows show real checklist progress (fix round C1): the same read as `/`, plus the board's checklist rows.
    queryWaitingSummary(supabase, userId, 100, mode, { progress: true }),
    queryNeedsReviewCount(supabase, userId, mode),
    queryWeekDoneTasks(supabase, userId, week.start, week.end, mode),
    queryTodayCalendar(supabase, userId, TIME_ZONE),
    queryPlannedBoardTasks(supabase, userId, { from: null, to: weekRange.end }, 200, mode),
  ]);

  const hasError = [weekBoardRes, waitingRes, needsReviewRes, doneRes, plannedRes].some((result) => result.status === "rejected");
  for (const [name, result] of [
    ["weekly board", weekBoardRes],
    ["waiting summary", waitingRes],
    ["needs-review count", needsReviewRes],
    ["this week's done tasks", doneRes],
    ["today's meetings", calendarRes],
    ["planned tasks", plannedRes],
  ] as const) {
    if (result.status === "rejected") console.error(`[today preview] Failed to load ${name}:`, result.reason);
  }

  const weekBoardTasks: TaskWithImplementation[] = mergeBoardAndPlanned(
    weekBoardRes.status === "fulfilled" ? weekBoardRes.value : [],
    plannedRes.status === "fulfilled" ? plannedRes.value : []
  );
  const waitingTasks: TaskWithImplementation[] = waitingRes.status === "fulfilled" ? waitingRes.value : [];
  const doneTasks: TaskWithImplementation[] = doneRes.status === "fulfilled" ? doneRes.value : [];
  const meetings: HeroMeeting[] =
    calendarRes.status === "fulfilled"
      ? calendarRes.value.events
          .filter((event) => typeof event.start === "string" && typeof event.end === "string")
          .map((event) => ({ title: event.title, start: event.start as string, end: event.end as string, location: event.location ?? null }))
      : [];

  return (
    <TodayPreview
      weekBoardTasks={weekBoardTasks}
      waitingTasks={waitingTasks}
      doneTasks={doneTasks}
      needsReviewCount={needsReviewRes.status === "fulfilled" ? needsReviewRes.value : 0}
      updatedAt={now.toISOString()}
      hasError={hasError}
      mode={mode}
      meetings={meetings}
      meetingsFailed={calendarRes.status === "rejected"}
      phoneHint={phoneHint}
    />
  );
}
