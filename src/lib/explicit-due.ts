/**
 * The task editor's deadline on the Today preview (baseline-redesign-v2 Slice
 * A; design owner's MUST, 12/15): the editor's Due box saves on blur or Enter
 * everywhere else, which is fine on the current board but makes a deadline
 * change too easy to set off by accident beside a board that is about
 * planning. Opened from `/preview/today`, the editor shows the deadline
 * read-only until "Move due date" is picked; only that button's confirm
 * saves, through the same path as before (the date cascade: dependency
 * review, the >25 confirm, the toast with Undo). Every other page keeps the
 * inline box exactly as it was.
 *
 * Pure, so `npm run test:today-preview` pins it without a browser.
 */
import { isTodayPreviewPath } from './today/today-preview';

export type DeadlineMode = 'inline' | 'explicit';

/** Which Due control the task editor shows on this page: the preview's explicit one, else the usual inline box. */
export function panelDeadlineMode(pathname: string | null | undefined): DeadlineMode {
  return isTodayPreviewPath(pathname) ? 'explicit' : 'inline';
}

export interface ExplicitDueState {
  /** The date picker is showing (after "Move due date"). */
  editing: boolean;
  /** The picked date, YYYY-MM-DD or "" (no date). */
  draft: string;
}

export type ExplicitDueEvent =
  | { type: 'open'; saved: string }
  | { type: 'change'; value: string }
  | { type: 'blur' }
  | { type: 'enter' }
  | { type: 'escape' }
  | { type: 'cancel' }
  | { type: 'confirm'; saved: string }
  | { type: 'clear'; saved: string };

export interface ExplicitDueStep {
  state: ExplicitDueState;
  /** Set only by an explicit confirm of a different, whole date: the value to save. Never "". */
  save: string | null;
  /** Set only by the explicit "Clear due date" while a deadline is set: remove it (the caller offers Undo). */
  clear?: true;
}

/**
 * A draft "Move due date" may save: a whole, real YYYY-MM-DD date. A
 * half-typed date box reads "" (Chrome) and an empty one is "" too; neither
 * may move, and above all neither may clear the deadline.
 */
export function isMovableDueDraft(draft: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(draft);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1000 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export const EXPLICIT_DUE_CLOSED: ExplicitDueState = { editing: false, draft: '' };

/**
 * What each event does. Blur and Enter never save (they keep the draft
 * open); Esc and Cancel drop it; only Confirm of a whole date that differs
 * from the saved one asks for a save (an empty or half-typed date keeps the
 * draft open and saves nothing). Removing the deadline is its own event,
 * Clear, and only while one is set.
 */
export function explicitDueStep(state: ExplicitDueState, event: ExplicitDueEvent): ExplicitDueStep {
  switch (event.type) {
    case 'open':
      return { state: { editing: true, draft: event.saved }, save: null };
    case 'change':
      return state.editing ? { state: { ...state, draft: event.value }, save: null } : { state, save: null };
    case 'blur':
    case 'enter':
      return { state, save: null };
    case 'escape':
    case 'cancel':
      return { state: EXPLICIT_DUE_CLOSED, save: null };
    case 'confirm':
      if (!state.editing || !isMovableDueDraft(state.draft)) return { state, save: null };
      return { state: EXPLICIT_DUE_CLOSED, save: state.draft !== event.saved ? state.draft : null };
    case 'clear':
      if (!state.editing || !event.saved) return { state, save: null };
      return { state: EXPLICIT_DUE_CLOSED, save: null, clear: true };
  }
}
