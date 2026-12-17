"use client";

import { useId, useRef, useState } from "react";
import { previewLongDayLabel } from "@/lib/today/today-preview";
import { quickAddDueText } from "@/lib/today/today-preview-nav";

/**
 * Quick add on a day (baseline-redesign-v2 Slice C; reference mock/today.html's
 * per-day "Add task"). One line: type a name, Enter adds, Esc cancels. The
 * line says plainly what the new task gets: a due date on that day ("Due
 * Wed 16"), never a plan, because the app's create path can only set a due
 * date. The page does the saving (the real preview through the New Task
 * form's own request; the sample week in its page memory).
 */
export function QuickAddRow({
  date,
  sample = false,
  busy = false,
  error = null,
  onSubmit,
  onCancel,
}: {
  date: string;
  /** The sample week: the line says nothing is saved. */
  sample?: boolean;
  busy?: boolean;
  error?: string | null;
  /** Resolves true when the task was added (the line closes); false keeps the text for another try. */
  onSubmit: (title: string) => Promise<boolean> | boolean;
  onCancel: (reason: "escape" | "blur") => void;
}) {
  const id = useId();
  const [title, setTitle] = useState("");
  const submitting = useRef(false);
  const due = quickAddDueText(date);

  async function submit() {
    const name = title.trim();
    if (!name || busy || submitting.current) return;
    submitting.current = true;
    try {
      await onSubmit(name);
    } finally {
      submitting.current = false;
    }
  }

  return (
    <form
      className="btp-qadd"
      data-add-form={date}
      data-sample={sample ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="btp-sr" htmlFor={`${id}-name`}>
        New task, due {previewLongDayLabel(date)}
      </label>
      <input
        id={`${id}-name`}
        className="btp-qadd-input"
        type="text"
        autoComplete="off"
        autoFocus
        maxLength={500}
        placeholder="Task name"
        value={title}
        aria-describedby={`${id}-hint`}
        aria-invalid={error ? true : undefined}
        aria-busy={busy || undefined}
        readOnly={busy}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel("escape");
          }
        }}
        onBlur={(event) => {
          // Clicking away from an empty line closes it; typed text stays until Enter or Esc.
          const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
          if (!title.trim() && !busy && !(next && event.currentTarget.form?.contains(next))) onCancel("blur");
        }}
      />
      <p id={`${id}-hint`} className="btp-qadd-hint">
        <span className="btp-qadd-due">{due}</span>
        {sample ? <span> · sample, nothing is saved</span> : null}
        <span className="btp-qadd-keys"> · Enter adds · Esc cancels</span>
      </p>
      {error ? (
        <p className="btp-qadd-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
