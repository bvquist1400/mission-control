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
  | { type: 'confirm'; saved: string };

export interface ExplicitDueStep {
  state: ExplicitDueState;
  /** Set only by an explicit confirm of a different date: the value to save. */
  save: string | null;
}

export const EXPLICIT_DUE_CLOSED: ExplicitDueState = { editing: false, draft: '' };

/**
 * What each event does. Blur and Enter never save (they keep the draft
 * open); Esc and Cancel drop it; only Confirm of a date that differs from
 * the saved one asks for a save.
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
      if (!state.editing) return { state, save: null };
      return { state: EXPLICIT_DUE_CLOSED, save: state.draft !== event.saved ? state.draft : null };
  }
}
