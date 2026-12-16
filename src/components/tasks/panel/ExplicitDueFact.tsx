"use client";

import { useState } from "react";
import { timestampToLocalDateInputValue } from "@/components/utils/dates";
import { EXPLICIT_DUE_CLOSED, explicitDueStep, type ExplicitDueEvent, type ExplicitDueState } from "@/lib/explicit-due";

function dueWords(dateOnly: string): string {
  if (!dateOnly) return "No due date";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${dateOnly}T12:00:00Z`));
}

/**
 * The Due fact when the editor is opened from the Today preview
 * (`/preview/today`; baseline-redesign-v2 Slice A): the deadline is read-only
 * until "Move due date" is picked, and only that form's own "Move due date"
 * button saves. Blur and Enter never do (`explicitDueStep`). The save goes
 * through the panel's usual `save` (the date cascade: dependency review,
 * the >25 confirm, the toast with Undo), exactly like the inline box.
 */
export function ExplicitDueFact({
  task,
  disabled,
  onSave,
}: {
  task: { id: string; due_at: string | null };
  disabled: boolean;
  onSave: (value: string) => void;
}) {
  const saved = timestampToLocalDateInputValue(task.due_at);
  const [state, setState] = useState<ExplicitDueState>(EXPLICIT_DUE_CLOSED);
  const send = (event: ExplicitDueEvent) => {
    const step = explicitDueStep(state, event);
    setState(step.state);
    return step.save;
  };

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

  return (
    <div className="tp-due-explicit" role="group" aria-label="Move due date">
      <input
        type="date"
        className="tp-date"
        aria-label="New due date"
        value={state.draft}
        disabled={disabled}
        autoFocus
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
        disabled={disabled}
        onClick={() => {
          const value = send({ type: "confirm", saved });
          if (value !== null) onSave(value);
        }}
      >
        Move due date
      </button>
      <button type="button" className="tp-due-cancel" disabled={disabled} onClick={() => send({ type: "cancel" })}>
        Cancel
      </button>
    </div>
  );
}
