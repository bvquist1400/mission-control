"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { etDate, etToday } from "@/lib/task-range";
import { isMultiDayTask, planMoveLine, type PlanMove } from "@/lib/task-plan-day";
import { planChoices, previewDayLabel, previewPlacedDay } from "@/lib/today/today-preview";

/** The task fields the Plan for field reads. */
export interface PlanDueTask {
  id: string;
  due_at: string | null;
  start_at?: string | null;
  plan_day?: string | null;
  status: string;
}

/** How many days the field offers: two weeks from today (a later day is the date in the due field). */
const PLAN_FIELD_DAYS = 14;

/**
 * "Plan for" and "Due" as two separate fields, as in the design's
 * today-panel.png, in the editor opened from the Today preview (step 3: Plan
 * for is on for real tasks). Plan for is the day Brent means to work on the
 * task (Q1): picking a day saves `plan_day` alone (`onPlan`), never the due
 * date, never another task (Q9, Q15). Days after the due day are offered but
 * off ("after it's due"; the way there is Move due date, Q2). "Not planned"
 * clears it (the task sits on its due day). A multi-day task has no plan (Q7):
 * the field is left out and only Due shows. The deadline is the `due` control
 * the editor hands in (read-only until the labelled "Move due date"; see
 * ExplicitDueFact). Under them, the plan's history as quiet lines (Q11).
 * A task past its due day can't be planned (every day is after it): the field
 * is off and says to move the due date first.
 */
export function PreviewPlanDue({
  task,
  due,
  onPlan,
  disabled = false,
}: {
  task: PlanDueTask;
  due: ReactNode;
  onPlan: (planDay: string | null) => void;
  disabled?: boolean;
}) {
  const planId = useId();
  const whyId = useId();
  const today = etToday(new Date());
  const dueDay = etDate(task.due_at);
  const multiDay = isMultiDayTask(task);
  const closed = task.status === "Parked" || task.status === "Done" || task.status === "Missed";
  // Past its due day: every day from today is after the deadline, so there is nothing to plan until it gets a new due date (Q10).
  const late = !closed && dueDay !== null && dueDay < today;
  const plan = task.plan_day ?? null;
  const placed = previewPlacedDay({ plan_day: plan, due_at: task.due_at }, today);
  const choices = planChoices({ dueAt: task.due_at, planDay: plan, todayDate: today, days: PLAN_FIELD_DAYS });
  const history = usePlanHistory(task.id, plan);

  const why = multiDay
    ? null
    : closed
      ? "A closed or parked task has no plan."
      : late
        ? "It's past its due date: give it a new due date first (Move due date). A plan is never after the deadline."
        : plan && placed.from
        ? `Planned for ${previewDayLabel(plan)}, which has passed: it shows on today until you plan it again. Planning never moves the deadline.`
        : plan && dueDay && plan < dueDay
          ? `${dayGap(plan, dueDay)} before the deadline. Planning moves the day you work on it, never the deadline.`
          : "Planning moves the day you work on it, never the deadline.";

  return (
    <div className="tp-plan" role="group" aria-label="Plan and deadline">
      {multiDay ? null : (
        <div className="tp-slot">
          <label htmlFor={planId}>Plan for</label>
          <select
            id={planId}
            className="tp-plan-select"
            value={plan ?? ""}
            disabled={disabled || closed || late}
            aria-describedby={why ? whyId : undefined}
            onChange={(event) => {
              const next = event.target.value || null;
              if (next !== plan) onPlan(next);
            }}
          >
            <option value="">{dueDay ? `Not planned · its due day, ${previewDayLabel(dueDay)}` : "Not planned"}</option>
            {plan && !choices.some((choice) => choice.date === plan) ? (
              <option value={plan} disabled>
                {previewDayLabel(plan)}
                {plan < today ? " (passed)" : ""}
              </option>
            ) : null}
            {choices.map((choice) => (
              <option key={choice.date} value={choice.date} disabled={choice.disabled}>
                {choice.label === "Today" || choice.label === "Tomorrow" ? `${choice.label} · ${previewDayLabel(choice.date)}` : choice.label}
                {choice.reason ? ` · ${choice.reason}` : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="tp-slot">
        <span>Due</span>
        {due}
      </div>
      {why ? (
        <p id={whyId} className="tp-plan-why">
          {why}
        </p>
      ) : null}
      {history.length > 0 ? (
        <ul className="tp-plan-history" aria-label="Plan history">
          {history.map((move) => (
            <li key={`${move.moved_at}-${move.new_plan_day ?? "none"}`}>{planMoveLine(move)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** "1 day" / "3 days" between a plan and its due day. */
function dayGap(from: string, to: string): string {
  const days = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
  return days === 1 ? "1 day" : `${days} days`;
}

/** The last few plan moves of a task (081's log; owner only), read again when the plan changes. */
function usePlanHistory(taskId: string, plan: string | null): PlanMove[] {
  const [moves, setMoves] = useState<PlanMove[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/tasks/${encodeURIComponent(taskId)}/plan-moves`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => (response.ok ? ((await response.json()) as { moves?: PlanMove[] }) : { moves: [] }))
      .then((body) => setMoves(Array.isArray(body.moves) ? body.moves.slice(-5) : []))
      .catch(() => {
        // History is a nicety: a failed read shows none.
      });
    return () => controller.abort();
  }, [taskId, plan]);
  return moves;
}
