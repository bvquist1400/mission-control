"use client";

import { useId, type Dispatch, type ReactNode, type RefObject } from "react";
import { addDateOnlyDays } from "@/lib/today/week-board";
import { colorPairCss } from "@/lib/project-colors";
import {
  SAMPLE_PROJECTS,
  SAMPLE_TODAY,
  SAMPLE_WEEK_START,
  isLate,
  leadText,
  planRefusal,
  sampleDayOf,
  shortDay,
  type SampleAction,
  type SampleTask,
} from "@/lib/today/today-preview-sample";
import { PREVIEW_ICONS } from "@/components/today-preview/PreviewBoard";

const BOX = (
  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
    <path d="M3 3h14v14H3z" />
  </svg>
);

/**
 * The sample week's task, in the same task panel as real tasks (Slice B: the
 * shared frame from `TaskPanel` beside the week, its grip, ↑ ↓, Esc and focus;
 * real tasks get the app's own editor body there, the sample gets this one).
 * "Plan for" picks a day from today through the deadline and only ever
 * dispatches `plan` to the local reducer: the deadline is shown, not edited,
 * and nothing leaves the page. The page's Undo note is repeated at the top,
 * so it stays in reach when the panel covers the page (phone and tablet sheet).
 */
export function SampleTaskSheet({
  task,
  dispatch,
  headingRef,
  notice,
}: {
  task: SampleTask;
  dispatch: Dispatch<SampleAction>;
  /** Closing is the panel frame's (× and Esc); kept for callers that render the body alone. */
  onClose?: () => void;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  /** The page's last change and its Undo (from the toolbar note). */
  notice?: ReactNode;
}) {
  const planId = useId();
  const project = SAMPLE_PROJECTS[task.project];
  const days = Array.from({ length: 7 }, (_, index) => addDateOnlyDays(SAMPLE_WEEK_START, index));
  const planned = sampleDayOf(task);
  const lead = leadText(task);

  return (
    <div className="tp-body btp-panelbody" data-sample-task={task.id}>
      <div className="tp-crumb">
        <span className="btp-project" style={{ ["--btp-swatch" as string]: colorPairCss(project) }}>
          {project.name}
        </span>
      </div>
      {notice}
      <h2 ref={headingRef} tabIndex={-1} className="tp-title">
        {task.title}
      </h2>
      {task.done ? (
        <p className="btp-soft">Completed {shortDay(task.done)}</p>
      ) : task.waiting ? (
        <p className="btp-soft">Waiting · Due {shortDay(task.due)}</p>
      ) : isLate(task) ? (
        <>
          <p className="btp-soft" style={{ color: "var(--btp-rust)" }}>
            Overdue since {shortDay(task.due)}
          </p>
          <p className="btp-soft">In the real editor a deadline moves only with Move due date (with its dependency check and Undo). The sample leaves deadlines alone.</p>
        </>
      ) : (
        <div className="tp-plan">
          <div className="tp-slot">
            <label htmlFor={planId}>Plan for</label>
            <select id={planId} className="tp-plan-select" value={planned} onChange={(event) => dispatch({ type: "plan", id: task.id, date: event.target.value })}>
              {days.map((date) => (
                <option key={date} value={date} disabled={planRefusal(task, date) !== null}>
                  {shortDay(date)}
                </option>
              ))}
            </select>
          </div>
          <div className="tp-slot">
            <span>Due</span>
            <b>{shortDay(task.due)}</b>
          </div>
          <p className="tp-plan-why">
            {lead ? `${lead}. ` : ""}Planning moves the day you work on it, never the deadline.
          </p>
        </div>
      )}
      <p className="btp-soft btp-desc">{task.note}</p>
      {task.steps.length > 0 ? (
        <section aria-label="Checklist">
          <div className="btp-section">
            <h3 style={{ margin: 0, font: "inherit" }}>Checklist</h3>
            <span className="btp-label">
              {task.steps.filter((step) => step.done).length} of {task.steps.length}
            </span>
          </div>
          {task.steps.map((step, index) => (
            <button key={step.label} type="button" className="btp-step" aria-pressed={step.done} onClick={() => dispatch({ type: "toggleStep", id: task.id, index })}>
              {step.done ? PREVIEW_ICONS.check : BOX}
              {step.label}
            </button>
          ))}
        </section>
      ) : null}
      {task.waiting ? null : (
        <button type="button" className="btp-primary" onClick={() => dispatch({ type: "toggleDone", id: task.id })}>
          {task.done ? "Reopen task" : "Mark complete"}
        </button>
      )}
      <p className="btp-soft" style={{ margin: "0 0 16px", fontSize: 12 }}>
        Sample week · today is {shortDay(SAMPLE_TODAY)} · nothing is saved
      </p>
    </div>
  );
}
