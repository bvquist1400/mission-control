/**
 * "Move due date…" from a Today preview card (step 3): the card's menu, or an
 * Overdue card dropped on a day (Q10), opens the task panel with its "Move due
 * date" form already open (on the dropped day when there is one). Nothing is
 * saved here: the form's own "Move due date" button saves through the panel's
 * usual due-date path (the later-tasks review, the >25 confirm, Undo).
 *
 * The panel may not be mounted yet when the card asks (opening it changes the
 * address first), so the request waits here until ExplicitDueFact for that task
 * takes it, on mount or on the event when it is already showing.
 */
export const MOVE_DUE_REQUEST_EVENT = "btp:move-due-request";

export interface MoveDueRequest {
  taskId: string;
  /** The day to start the form on (YYYY-MM-DD), or null for the current due day. */
  day: string | null;
}

let pending: MoveDueRequest | null = null;

export function requestMoveDue(taskId: string, day: string | null = null): void {
  pending = { taskId, day };
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(MOVE_DUE_REQUEST_EVENT, { detail: pending }));
}

/** The waiting request for this task, taken (so it opens the form once). */
export function takeMoveDueRequest(taskId: string): MoveDueRequest | null {
  if (!pending || pending.taskId !== taskId) return null;
  const request = pending;
  pending = null;
  return request;
}
