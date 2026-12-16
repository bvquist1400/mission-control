"use client";

import { useId, type ReactNode } from "react";
import { timestampToLocalDateInputValue } from "@/components/utils/dates";

const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Thu 17" for a deadline, or null without one. */
export function planDayLabel(dueAt: string | null | undefined): string | null {
  const day = timestampToLocalDateInputValue(dueAt ?? null);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [year, month, date] = day.split("-").map(Number);
  return `${SHORT[new Date(Date.UTC(year, month - 1, date)).getUTCDay()]} ${date}`;
}

/**
 * "Plan for" and "Due" as two separate fields, as in the design's
 * today-panel.png (baseline-redesign-v2 Slice B), in the editor opened from
 * the Today preview. On real tasks "Plan for" is OFF: plans can't be saved
 * yet, so it shows the day the task sits on (its due day), disabled, with no
 * handler at all: it can never write anything, least of all a deadline. The
 * deadline is the `due` control the editor hands in (read-only until the
 * labelled "Move due date"; see ExplicitDueFact).
 */
export function PreviewPlanDue({ dueAt, due }: { dueAt: string | null; due: ReactNode }) {
  const planId = useId();
  const whyId = useId();
  const sits = planDayLabel(dueAt);
  return (
    <div className="tp-plan" role="group" aria-label="Plan and deadline">
      <div className="tp-slot">
        <label htmlFor={planId}>Plan for</label>
        <select id={planId} className="tp-plan-select" disabled defaultValue="" aria-describedby={whyId}>
          <option value="">{sits ? `${sits} (due day)` : "Not planned"}</option>
        </select>
      </div>
      <div className="tp-slot">
        <span>Due</span>
        {due}
      </div>
      <p id={whyId} className="tp-plan-why">
        Real tasks sit on their due day for now. Planning another day comes once plans can be saved, and it will never move the deadline.
      </p>
    </div>
  );
}
