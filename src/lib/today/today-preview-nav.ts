/**
 * Baseline redesign v2, Slice B: how the Today preview moves around (design
 * packet `pm/builds/baseline-redesign-v2`, renders today-panel.png and
 * today-phone.png). Pure rules only, so `npm run test:today-preview` pins them
 * without a browser:
 *
 *   - which view shows: a day as a list (from `?day=`, or today on a phone,
 *     as the current board does) or the week;
 *   - how the board lays out beside the open task panel (grouped rows by day
 *     when the row is tight; the CSS picks between the two at its width);
 *   - the order ↑ / ↓ walk, in the panel and between cards: what is shown,
 *     in the order it is shown;
 *   - the sample week's panel: open, close, move, and close when its task
 *     leaves the shown scope (a local reducer; the sample never mounts a
 *     real task and never touches the URL's `?task`).
 *
 * The current board's own day rules (`today-day.ts`) are reused, never re-derived.
 */
import { neighbourTaskId, uniqueIds } from '../task-panel';
import { addDateOnlyDays } from './week-board';
import { stepDay, viewedDay } from './today-day';

/** Phones get the day list first (the current board's breakpoint). */
export const PREVIEW_PHONE_QUERY = '(max-width: 767px)';

export interface DayBounds {
  /** First and last day the view can show (the sample week); none for real tasks. */
  start: string;
  end: string;
}

export interface PreviewView {
  mode: 'week' | 'day';
  /** The day shown as a list (Day view), else null. */
  day: string | null;
}

const within = (day: string, bounds?: DayBounds) => !bounds || (day >= bounds.start && day <= bounds.end);

/**
 * Which view the preview shows. A `?day=` link opens that day (inside the
 * bounds, for the sample week); with none, a phone lands on today's list
 * (today-phone.png) until "Week" is picked; anything else is the week.
 */
export function previewView(input: { dayParam: string | null; phone: boolean; phoneWeek: boolean; todayDate: string; bounds?: DayBounds }): PreviewView {
  const dayParam = input.dayParam && within(input.dayParam, input.bounds) ? input.dayParam : null;
  const day = viewedDay({ dayParam, phone: input.phone, phoneWeek: input.phoneWeek, todayDate: input.todayDate });
  return day && within(day, input.bounds) ? { mode: 'day', day } : { mode: 'week', day: null };
}

/** The day "Day" opens from the week: today when the shown week holds it, else that week's Monday. */
export function dayToOpen(weekStart: string, todayDate: string): string {
  return todayDate >= weekStart && todayDate <= addDateOnlyDays(weekStart, 6) ? todayDate : weekStart;
}

/** The day ‹ / › goes to from the Day view, or null at the bounds (the sample week's ends). */
export function previewStepDay(day: string, direction: 'prev' | 'next', bounds?: DayBounds): string | null {
  const next = stepDay(day, direction);
  return within(next, bounds) ? next : null;
}

export type BoardLayout = 'week' | 'grouped' | 'day';

/**
 * The board's layout. With a task open beside the week, the week compacts to
 * grouped rows by day (today-panel.png); the page renders the week as well and
 * its CSS keeps the columns when the row is wide enough for them.
 */
export function previewBoardLayout(input: { mode: 'week' | 'day'; panelOpen: boolean }): BoardLayout {
  if (input.mode === 'day') return 'day';
  return input.panelOpen ? 'grouped' : 'week';
}

interface OrderItem {
  id: string;
}
export interface OrderDay {
  date: string;
  cards: OrderItem[];
  done: OrderItem[];
  running: OrderItem[];
}
export interface OrderView {
  lane: Array<{ item: OrderItem }>;
  days: OrderDay[];
}

/**
 * Task ids in the order the board shows them (↑ / ↓ walk this, in the panel
 * and between cards). Week: the multi-day lane, then Mon–Fri top to bottom
 * (an earlier day's done work only while it's unfolded). Grouped rows: the
 * lane, then every day Mon–Sun, done rows included. Day: what runs through
 * the day, its open tasks, then its done ones.
 */
export function previewTaskOrder(view: OrderView, layout: BoardLayout, options: { day?: string | null; doneShown?: (date: string) => boolean } = {}): string[] {
  const ids = (items: OrderItem[]) => items.map((item) => item.id);
  if (layout === 'day') {
    const shown = view.days.find((item) => item.date === options.day) ?? view.days[0];
    return shown ? uniqueIds([...ids(shown.running), ...ids(shown.cards), ...ids(shown.done)]) : [];
  }
  const lane = view.lane.map((entry) => entry.item.id);
  if (layout === 'grouped') {
    return uniqueIds([...lane, ...view.days.flatMap((day) => [...ids(day.cards), ...ids(day.done)])]);
  }
  const doneShown = options.doneShown ?? (() => true);
  return uniqueIds([...lane, ...view.days.slice(0, 5).flatMap((day) => [...ids(day.cards), ...(doneShown(day.date) ? ids(day.done) : [])])]);
}

/** The card ↑ / ↓ moves focus to on the board (no wrap), or null at an end. */
export function cardKeyTarget(order: readonly string[], currentId: string | null, key: string): string | null {
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null;
  return neighbourTaskId(order, currentId, key === 'ArrowDown' ? 'down' : 'up');
}

// ── The sample week's panel ───────────────────────────────────────────────

export interface SamplePanelState {
  /** The sample task shown in the panel, or null (closed). */
  open: string | null;
  /** When it was opened by a click (the panel slides in and takes focus only then). */
  openedAt: number;
}

export type SamplePanelAction =
  | { type: 'open'; id: string; at: number }
  | { type: 'close' }
  | { type: 'visible'; ids: readonly string[] };

export const SAMPLE_PANEL_CLOSED: SamplePanelState = { open: null, openedAt: 0 };

/**
 * The sample week's panel selection. Opening another task while one is open
 * keeps the panel (and its slide-in moment; the panel's ↑ / ↓ open the next
 * shown task the same way); a task no longer shown (another scope) closes it.
 */
export function samplePanelReducer(state: SamplePanelState, action: SamplePanelAction): SamplePanelState {
  switch (action.type) {
    case 'open':
      if (state.open === action.id) return state;
      return { open: action.id, openedAt: state.open ? state.openedAt : action.at };
    case 'close':
      return state.open === null ? state : SAMPLE_PANEL_CLOSED;
    case 'visible':
      return state.open !== null && !action.ids.includes(state.open) ? SAMPLE_PANEL_CLOSED : state;
  }
}
