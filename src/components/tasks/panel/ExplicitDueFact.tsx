"use client";

import { useEffect, useId, useState } from "react";
import { timestampToLocalDateInputValue } from "@/components/utils/dates";
import { EXPLICIT_DUE_CLOSED, explicitDueStep, isMovableDueDraft, type ExplicitDueEvent, type ExplicitDueState } from "@/lib/explicit-due";
import { MOVE_DUE_REQUEST_EVENT, takeMoveDueRequest } from "@/components/tasks/panel/moveDueRequest";

function dueWords(dateOnly: string): string {
  if (!dateOnly) return "No due date";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${dateOnly}T12:00:00Z`));
}

/**
 * The Due fact when the editor is opened from the Today preview
 * (`/preview/today`; baseline-redesign-v2 Slice A): the deadline is read-only
 * until "Move due date" is picked, and only that form's own "Move due date"
 * button saves. Blur and Enter never do (`explicitDueStep`), and the button
 * stays off until the box holds a whole date, so an empty or half-typed date
 * can never clear the deadline. The save goes through the panel's usual
 * `save` (the date cascade: dependency review, the >25 confirm, the toast
 * with Undo), exactly like the inline box. Removing the deadline is its own
 * "Clear due date" button (when `onClear` is given), and the caller offers Undo.
 *
 * Plan days (step 3): a card's "Move due date…" (or an Overdue card dropped on
 * a day) opens this form for its task (`requestMoveDue`), on the dropped day
 * when there is one; it still saves only from the button.
 */
export function ExplicitDueFact({
  task,
  disabled,
  onSave,
  onClear,
}: {
  task: { id: string; due_at: string | null };
  disabled: boolean;
  onSave: (value: string) => void;
  onClear?: () => void;
}) {
  const saved = timestampToLocalDateInputValue(task.due_at);
  const [state, setState] = useState<ExplicitDueState>(EXPLICIT_DUE_CLOSED);
  const whyId = useId();
  const send = (event: ExplicitDueEvent) => {
    const step = explicitDueStep(state, event);
    setState(step.state);
    return step;
  };

  // A card asked to move this task's due date: open the form (on the asked-for day).
  useEffect(() => {
    const open = () => {
      const request = takeMoveDueRequest(task.id);
      if (!request) return;
      const opened = explicitDueStep(EXPLICIT_DUE_CLOSED, { type: "open", saved }).state;
      setState(request.day ? explicitDueStep(opened, { type: "change", value: request.day }).state : opened);
    };
    open();
    window.addEventListener(MOVE_DUE_REQUEST_EVENT, open);
    return () => window.removeEventListener(MOVE_DUE_REQUEST_EVENT, open);
  }, [task.id, saved]);

  if (!state.editing) {
    return (
      <div className="tp-due-explicit">
        <b>{dueWords(saved)}</b>
        <button type="button" className="tp-due-move" disabled={disabled} onClick={() => send({ type: "open", saved })}>
          Move due date
        </button>
      </div>
    );
  }

  const whole = isMovableDueDraft(state.draft);

  return (
    <div className="tp-due-explicit" role="group" aria-label="Move due date">
      <input
        type="date"
        className="tp-date"
        aria-label="New due date"
        value={state.draft}
        disabled={disabled}
        autoFocus
        aria-describedby={whole ? undefined : whyId}
        onChange={(event) => send({ type: "change", value: event.target.value })}
        onBlur={() => send({ type: "blur" })}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // Enter never saves here: the deadline moves only from the button.
            event.preventDefault();
            send({ type: "enter" });
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            send({ type: "escape" });
          }
        }}
      />
      <button
        type="button"
        className="tp-due-move"
        disabled={disabled || !whole}
        aria-describedby={whole ? undefined : whyId}
        onClick={() => {
          const step = send({ type: "confirm", saved });
          if (step.save) onSave(step.save);
        }}
      >
        Move due date
      </button>
      <button type="button" className="tp-due-cancel" disabled={disabled} onClick={() => send({ type: "cancel" })}>
        Cancel
      </button>
      {onClear && saved ? (
        <button
          type="button"
          className="tp-due-cancel tp-due-clear"
          disabled={disabled}
          onClick={() => {
            if (send({ type: "clear", saved }).clear) onClear();
          }}
        >
          Clear due date
        </button>
      ) : null}
      {whole ? null : (
        <span id={whyId} className="tp-due-why" role="status">
          Pick a whole date to move it.
        </span>
      )}
    </div>
  );
}
