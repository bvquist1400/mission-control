"use client";

import { useEffect, useId, useRef, type Dispatch } from "react";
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
 * The sample week's task sheet (sample only; real tasks open the app's own
 * editor). "Plan for" picks a day from today through the deadline and only
 * ever dispatches `plan` to the local reducer: the deadline is shown, not
 * edited, and nothing leaves the page.
 */
export function SampleTaskSheet({ task, dispatch, onClose }: { task: SampleTask; dispatch: Dispatch<SampleAction>; onClose: () => void }) {
  const titleId = useId();
  const planId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const project = SAMPLE_PROJECTS[task.project];
  const days = Array.from({ length: 7 }, (_, index) => addDateOnlyDays(SAMPLE_WEEK_START, index));
  const planned = sampleDayOf(task);
  const lead = leadText(task);

  useEffect(() => {
    closeRef.current?.focus();
  }, [task.id]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) {
        target.blur();
        return;
      }
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside className="btp-sheet" role="dialog" aria-modal="false" aria-labelledby={titleId}>
      <div className="btp-sheetbar">
        <span className="btp-project" style={{ ["--btp-swatch" as string]: colorPairCss(project) }}>
          {project.name}
        </span>
        <button ref={closeRef} type="button" className="btp-little" onClick={onClose} aria-label="Close the sample task (Esc)">
          {PREVIEW_ICONS.close}
        </button>
      </div>
      <h2 id={titleId}>{task.title}</h2>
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
        <>
          <div className="btp-slot">
            <label htmlFor={planId}>Plan for</label>
            <select id={planId} value={planned} onChange={(event) => dispatch({ type: "plan", id: task.id, date: event.target.value })}>
              {days.map((date) => (
                <option key={date} value={date} disabled={planRefusal(task, date) !== null}>
                  {shortDay(date)}
                </option>
              ))}
            </select>
          </div>
          <div className="btp-slot">
            <span>Due</span>
            <b>{shortDay(task.due)}</b>
          </div>
          <p className="btp-soft" style={{ marginTop: 10 }}>
            {lead ? `${lead}. ` : ""}Planning moves the day you work on it, never the deadline.
          </p>
        </>
      )}
      <p className="btp-soft btp-desc">{task.note}</p>
      {task.steps.length > 0 ? (
        <>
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
        </>
      ) : null}
      {task.waiting ? null : (
        <button type="button" className="btp-primary" onClick={() => dispatch({ type: "toggleDone", id: task.id })}>
          {task.done ? "Reopen task" : "Mark complete"}
        </button>
      )}
      <p className="btp-soft" style={{ marginTop: 14, fontSize: 12 }}>
        Sample week · today is {shortDay(SAMPLE_TODAY)} · nothing is saved
      </p>
    </aside>
  );
}
