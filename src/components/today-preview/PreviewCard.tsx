"use client";

import type { DragEvent, MouseEvent, ReactNode } from "react";
import type { DeadlineLabel } from "@/lib/today/today-preview";

/** What a card, row or lane bar on the preview shows (built from a real task or a sample one). */
export interface PreviewItem {
  id: string;
  title: string;
  /** Project (or application) name and its colour as CSS (`light-dark(…)`); null for a standalone to-do. */
  project: { name: string; swatch: string } | null;
  label: DeadlineLabel | null;
  ticks: { ticks: boolean[]; text: string; label: string } | null;
  done: boolean;
  /** The circle is a button (complete; in the sample also reopen). A real done task's circle is a mark: reopening lives in the editor. */
  canComplete: boolean;
  /** Shown in the task editor right now. */
  open: boolean;
  /** Extra words for a row (a lane bar's "through Thu", a waiting line). */
  note?: string | null;
}

export interface PlanDrag {
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  dragging?: boolean;
}

const CHECK = (
  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 10l4 4 8-9" />
  </svg>
);

/** The completion circle: a button when it can complete (or, in the sample, reopen); a plain mark otherwise. */
export function CompletionCircle({ item, onToggleDone }: { item: PreviewItem; onToggleDone?: (id: string) => void }) {
  if (onToggleDone && item.canComplete) {
    return (
      <button
        type="button"
        className="btp-check"
        data-done={item.done ? "" : undefined}
        aria-label={`${item.done ? "Reopen" : "Complete"} ${item.title}`}
        onClick={(event: MouseEvent) => {
          event.stopPropagation();
          onToggleDone(item.id);
        }}
      >
        {CHECK}
      </button>
    );
  }
  return (
    <span className="btp-check" data-done={item.done ? "" : undefined} role="img" aria-label={item.done ? "Done" : "Open"}>
      {CHECK}
    </span>
  );
}

export function ProjectName({ project }: { project: PreviewItem["project"] }) {
  if (!project) return null;
  return (
    <span className="btp-project" style={{ ["--btp-swatch" as string]: project.swatch }}>
      {project.name}
    </span>
  );
}

export function Ticks({ ticks, inRow = false }: { ticks: PreviewItem["ticks"]; inRow?: boolean }) {
  if (!ticks) return null;
  return (
    <div className="btp-ticks" data-in-row={inRow ? "" : undefined} role="img" aria-label={ticks.label}>
      <span aria-hidden="true">
        {ticks.ticks.map((on, index) => (
          <i key={index} data-on={on ? "" : undefined} />
        ))}
      </span>
      <span aria-hidden="true">{ticks.text}</span>
    </div>
  );
}

/**
 * A task card on the week (reference `.ticket`): completion circle, title,
 * project square and name, the deadline label only when it adds something,
 * checklist ticks only when a checklist exists. Clicking the card or its
 * title opens the task. It is draggable only when `plan` is given (the
 * sample week, and since step 3 the real preview: a drop changes only the
 * plan). `menu` is its "Plan for…" button (step 3), at the top right.
 */
export function PreviewCard({
  item,
  onOpen,
  onToggleDone,
  plan,
  menu,
}: {
  item: PreviewItem;
  onOpen: (id: string) => void;
  onToggleDone?: (id: string) => void;
  plan?: PlanDrag;
  menu?: ReactNode;
}) {
  return (
    <article
      className="btp-ticket"
      data-task-open={item.id}
      data-open={item.open ? "" : undefined}
      data-done={item.done ? "" : undefined}
      data-dragging={plan?.dragging ? "" : undefined}
      draggable={plan && !item.done ? true : undefined}
      onDragStart={
        plan && !item.done
          ? (event: DragEvent) => {
              event.dataTransfer.setData("text/plain", item.id);
              event.dataTransfer.effectAllowed = "move";
              plan.onDragStart(item.id);
            }
          : undefined
      }
      onDragEnd={plan ? () => plan.onDragEnd() : undefined}
      onClick={() => onOpen(item.id)}
    >
      <div className="btp-cardtop">
        <CompletionCircle item={item} onToggleDone={onToggleDone} />
        <button
          type="button"
          className="btp-title"
          aria-current={item.open ? "true" : undefined}
          onClick={(event) => {
            event.stopPropagation();
            onOpen(item.id);
          }}
        >
          {item.title}
          {item.open ? <span className="btp-sr"> (open in the panel)</span> : null}
        </button>
        {menu}
      </div>
      {item.project || item.label || item.note ? (
        <div className="btp-below">
          <ProjectName project={item.project} />
          {item.note ? <span className="btp-label">{item.note}</span> : null}
          {item.label ? (
            <span className="btp-label" data-tone={item.label.tone}>
              {item.label.text}
            </span>
          ) : null}
        </div>
      ) : null}
      <Ticks ticks={item.ticks} />
    </article>
  );
}

/**
 * A row in a list (Overdue, Waiting, grouped rows, the Day view; reference `.row`). Like a card it shows the
 * checklist's ticks and "3/5" only when a checklist really exists (Slice C; phone rows too), at the row's end.
 */
export function PreviewRow({
  item,
  onOpen,
  onToggleDone,
  showCircle = true,
  plan,
  menu,
}: {
  item: PreviewItem;
  onOpen: (id: string) => void;
  onToggleDone?: (id: string) => void;
  showCircle?: boolean;
  /** Drag (step 3): an Overdue row dropped on a day asks for a new due date. */
  plan?: PlanDrag;
  /** "Plan for…" (step 3), at the row's end. */
  menu?: ReactNode;
}) {
  return (
    <div
      className="btp-row"
      data-task-open={item.id}
      data-open={item.open ? "" : undefined}
      data-done={item.done ? "" : undefined}
      data-dragging={plan?.dragging ? "" : undefined}
      draggable={plan && !item.done ? true : undefined}
      onDragStart={
        plan && !item.done
          ? (event: DragEvent) => {
              event.dataTransfer.setData("text/plain", item.id);
              event.dataTransfer.effectAllowed = "move";
              plan.onDragStart(item.id);
            }
          : undefined
      }
      onDragEnd={plan ? () => plan.onDragEnd() : undefined}
    >
      {showCircle ? <CompletionCircle item={item} onToggleDone={onToggleDone} /> : null}
      <button type="button" className="btp-title" aria-current={item.open ? "true" : undefined} onClick={() => onOpen(item.id)}>
        {item.title}
        {item.open ? <span className="btp-sr"> (open in the panel)</span> : null}
      </button>
      <ProjectName project={item.project} />
      {item.note ? <span className="btp-note-text">{item.note}</span> : null}
      {item.label ? (
        <span className="btp-label" data-tone={item.label.tone}>
          {item.label.text}
        </span>
      ) : null}
      <Ticks ticks={item.ticks} inRow />
      {menu}
    </div>
  );
}
