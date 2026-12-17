/**
 * The task panel (redesign S3): one task view everywhere, sliding in from the
 * right. Pure rules only, so they're tested without a browser:
 *   - its width per screen, remembered in a cookie the server reads (no jump);
 *   - the `?task=<id>` URL that opens it, so a link or a reload opens the task;
 *   - which task ↑ / ↓ move to, and when the keyboard shortcuts apply.
 * Spec: grocery-design-mockups/baseline-redesign/NOTES.md D2 "Resizable task panel".
 */

/** Screens with their own remembered width. "other" covers Portfolio, projects, apps and record pages. */
export type PanelScreen = "today" | "tasks" | "other";

export const PANEL_SCREENS: readonly PanelScreen[] = ["today", "tasks", "other"];

export const PANEL_COOKIES: Record<PanelScreen, string> = {
  today: "baseline_panel_today",
  tasks: "baseline_panel_tasks",
  other: "baseline_panel_other",
};

/** Default widths: Today 500 px and Tasks 660 px, as in d2-schemes.html. */
export const PANEL_DEFAULT_WIDTH: Record<PanelScreen, number> = {
  today: 500,
  tasks: 660,
  other: 560,
};

export const PANEL_MIN_WIDTH = 360;
/** The panel never takes more than 70% of the window. */
export const PANEL_MAX_FRACTION = 0.7;
/** A sanity cap for a stored width (the server can't see the window; CSS caps it at 70vw). */
export const PANEL_ABSOLUTE_MAX_WIDTH = 2400;
/** `[` and `]` change the width by this much. */
export const PANEL_NUDGE_STEP = 40;
/** Below this window width the panel is a full-screen sheet and the page doesn't reflow. */
export const PANEL_DOCK_MIN_WINDOW = 1024;
/** A year: the width is a device preference, like the theme. */
export const PANEL_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export type PanelWidths = Record<PanelScreen, number>;

/** Which remembered width a page uses. */
export function panelScreenForPath(pathname: string | null | undefined): PanelScreen {
  const path = (pathname ?? "").split(/[?#]/)[0] || "/";
  if (path === "/" || path === "") return "today";
  // The Today preview (baseline-redesign-v2 Slice B) is still Today: one remembered width for both.
  if (path.replace(/\/+$/, "") === SAMPLE_WEEK_PATH) return "today";
  if (path === "/backlog" || path.startsWith("/backlog/")) return "tasks";
  return "other";
}

/**
 * A stored width as the server reads it: whole pixels between the minimum and
 * a sanity cap. Anything else (missing, junk, negative, "500px", NaN) is the
 * screen's default, so a bad cookie can never hide or swallow the panel.
 */
export function parsePanelWidth(raw: string | null | undefined, screen: PanelScreen): number {
  const fallback = PANEL_DEFAULT_WIDTH[screen];
  if (typeof raw !== "string") return fallback;
  const text = raw.trim();
  if (!/^\d{1,5}$/.test(text)) return fallback;
  const value = Number(text);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(PANEL_ABSOLUTE_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, value));
}

/** All three widths from a cookie reader (the root layout passes `cookies().get`). */
export function readPanelWidths(get: (name: string) => string | undefined): PanelWidths {
  return {
    today: parsePanelWidth(get(PANEL_COOKIES.today), "today"),
    tasks: parsePanelWidth(get(PANEL_COOKIES.tasks), "tasks"),
    other: parsePanelWidth(get(PANEL_COOKIES.other), "other"),
  };
}

/** The widest the panel may be in this window (never under the minimum). */
export function panelMaxWidth(windowWidth: number): number {
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return PANEL_ABSOLUTE_MAX_WIDTH;
  // Rounded first: 1440 × 0.7 is 1007.9999… in floating point.
  return Math.max(PANEL_MIN_WIDTH, Math.floor(Math.round(windowWidth * PANEL_MAX_FRACTION * 1000) / 1000));
}

/** A width kept between 360 px and 70% of the window, in whole pixels. */
export function clampPanelWidth(width: number, windowWidth: number): number {
  const value = Number.isFinite(width) ? Math.round(width) : PANEL_MIN_WIDTH;
  return Math.min(panelMaxWidth(windowWidth), Math.max(PANEL_MIN_WIDTH, value));
}

/** `[` makes the panel narrower, `]` wider (like a brush size). */
export function nudgePanelWidth(width: number, key: "[" | "]", windowWidth: number): number {
  return clampPanelWidth(width + (key === "]" ? PANEL_NUDGE_STEP : -PANEL_NUDGE_STEP), windowWidth);
}

/** Width from a drag: the panel's left edge follows the pointer. */
export function widthFromPointer(pointerX: number, windowWidth: number): number {
  return clampPanelWidth(windowWidth - pointerX, windowWidth);
}

/** The Set-Cookie text the browser writes after a resize. */
export function panelCookie(screen: PanelScreen, width: number): string {
  const value = Math.round(Math.min(PANEL_ABSOLUTE_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, width)));
  return `${PANEL_COOKIES[screen]}=${value}; Path=/; Max-Age=${PANEL_COOKIE_MAX_AGE}; SameSite=Lax`;
}

/** CSS width of the panel: the stored width, never more than 70% of the window. */
export function panelCssWidth(width: number): string {
  return `min(${Math.round(width)}px, ${PANEL_MAX_FRACTION * 100}vw)`;
}

// ── The panel beside the Today preview's week (baseline-redesign-v2 Slice B) ──
//
// On `/preview/today` the same panel (frame, body, keys, width) sits IN the
// page beside the week, as in the design's today-panel.png, instead of fixed
// to the window's right edge: the date strip stays full width and the panel
// starts beside the board. It never takes more than 55% of the row, so the
// board keeps room; until a width is picked it takes the reference's 37%.

/** The most of the board's row the panel beside the preview's week may take. */
export const INLINE_PANEL_MAX_SHARE = 0.55;
/** The reference's share (today-panel.png: 37% of the row). */
export const INLINE_PANEL_DEFAULT_SHARE = 0.37;
/**
 * The narrowest the panel beside the week gets: the panel's own minimum (360 px) for every way of sizing it
 * (drag, [ ], the grip's arrow keys) and for the automatic share. Slice C (Slice B follow-up): the drag stopped
 * at 340 while the keys stopped at 360, and the remembered width (a cookie shared with Today's board, never
 * under 360) brought a 340 back as 360 after a reload; one minimum now.
 */
export const INLINE_PANEL_MIN_WIDTH = PANEL_MIN_WIDTH;

/**
 * CSS width of the panel beside the preview's week. `null` is its automatic
 * width: the reference's 37% of the row (at least 360 px), until a width is
 * picked. A picked width is used as is (Today's default 500 px included;
 * Slice B fix round 1), never more than 55% of the row.
 */
export function inlinePanelCssWidth(width: number | null): string {
  if (width === null || !Number.isFinite(width)) {
    return `max(${INLINE_PANEL_MIN_WIDTH}px, ${Math.round(INLINE_PANEL_DEFAULT_SHARE * 100)}%)`;
  }
  return `min(${Math.round(Math.max(INLINE_PANEL_MIN_WIDTH, width))}px, ${Math.round(INLINE_PANEL_MAX_SHARE * 100)}%)`;
}

/**
 * Whether a remembered width starts the panel beside the week on its
 * automatic width. Only a fresh page asks: the cookie is shared with Today's
 * board, where 500 px is the default, so a stored 500 can't tell "never
 * picked" from a picked 500. Within the page the choice is kept apart from
 * any number (TaskPanelProvider's `inlineAuto`).
 */
export function inlineWidthStartsAuto(width: number, screen: PanelScreen): boolean {
  return !Number.isFinite(width) || Math.round(width) === PANEL_DEFAULT_WIDTH[screen];
}

/** The least height the panel beside the week keeps (its header and a few lines, even in a very short window). */
export const INLINE_PANEL_MIN_HEIGHT = 240;
/** Room kept under the panel beside the week, so Mark done never touches the window's bottom edge. */
export const INLINE_PANEL_BOTTOM_GAP = 12;

/**
 * Height of the panel beside the preview's week (Slice B fix round 1). It
 * scrolls with the page, then sticks under the top bar (`stickyTop`), so its
 * title, ↑ ↓ and × must never slide under that bar, and Mark done (pinned to
 * its bottom) must stay in view. All in CSS px:
 *   - `viewport`: the window's height; `top`: the panel's top edge now;
 *   - `room`: the height of the row it shares with the board, without the
 *     panel. The panel is never taller, so it never makes the row (or the
 *     page) longer and always has the whole row to stick in;
 *   - `below`: how much page follows that row. At the very end of the page
 *     the row's bottom is that far above the window's bottom and pushes the
 *     panel up with it; the panel still starts under the top bar there.
 */
export function inlinePanelHeight(input: { viewport: number; top: number; stickyTop: number; room: number; below: number }): number {
  const fromHere = input.viewport - Math.max(input.top, input.stickyTop) - INLINE_PANEL_BOTTOM_GAP;
  const atTheEnd = input.viewport - Math.max(0, input.below) - input.stickyTop;
  const height = Math.min(fromHere, Number.isFinite(input.room) ? input.room : fromHere, atTheEnd);
  return Math.max(INLINE_PANEL_MIN_HEIGHT, Math.floor(Number.isFinite(height) ? height : INLINE_PANEL_MIN_HEIGHT));
}

/** The widest the panel beside the week may be, for a row this wide (never under the minimum). */
export function inlinePanelMaxWidth(rowWidth: number): number {
  if (!Number.isFinite(rowWidth) || rowWidth <= 0) return PANEL_ABSOLUTE_MAX_WIDTH;
  return Math.max(INLINE_PANEL_MIN_WIDTH, Math.floor(rowWidth * INLINE_PANEL_MAX_SHARE));
}

/** A width for the panel beside the week, from a drag or a nudge: between 360 px and 55% of the row. */
export function clampInlinePanelWidth(width: number, rowWidth: number): number {
  const value = Number.isFinite(width) ? Math.round(width) : INLINE_PANEL_MIN_WIDTH;
  return Math.min(inlinePanelMaxWidth(rowWidth), Math.max(INLINE_PANEL_MIN_WIDTH, value));
}

/**
 * Pages that draw the panel themselves, beside their own list, instead of the
 * shell's host: the real Today preview. (Its sample week opens no real task at
 * all; it uses the same frame with its own made-up body.)
 */
export function panelDocksInPage(pathname: string | null | undefined): boolean {
  const path = (pathname ?? "").split(/[?#]/)[0].replace(/\/+$/, "");
  return path === SAMPLE_WEEK_PATH;
}

// ── The URL ───────────────────────────────────────────────────────────────

export const TASK_PARAM = "task";
/** The Tasks page's old "expand this row" link (search, the intelligence inbox); it now opens the panel. */
export const LEGACY_EXPAND_PARAM = "expand";

/** Task ids are UUIDs; anything else in the URL is ignored rather than fetched. */
const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTaskId(value: unknown): value is string {
  return typeof value === "string" && TASK_ID_PATTERN.test(value);
}

interface ParamReader {
  get(name: string): string | null;
  getAll?(name: string): string[];
}

/**
 * The Today preview's sample week (`/preview/today?sample=1`, baseline-redesign-v2
 * Slice A) is a local fixture: nothing on it may load or save a real task. These
 * match TODAY_PREVIEW_PATH / SAMPLE_PARAM in src/lib/today/today-preview.ts
 * (`npm run test:today-preview` checks); they are repeated here so this file
 * keeps no imports.
 */
export const SAMPLE_WEEK_PATH = "/preview/today";
export const SAMPLE_WEEK_PARAM = "sample";

/**
 * True on the sample week, whatever else the URL holds. It errs toward the
 * sample: any `sample=1` on the preview counts, so the real panel never opens
 * beside the "nothing is saved" label.
 */
export function isSampleWeekPage(pathname: string | null | undefined, params: ParamReader | null | undefined): boolean {
  const path = (pathname ?? "").split(/[?#]/)[0].replace(/\/+$/, "");
  if (path !== SAMPLE_WEEK_PATH || !params) return false;
  const values = params.getAll ? params.getAll(SAMPLE_WEEK_PARAM) : [params.get(SAMPLE_WEEK_PARAM)];
  return values.includes("1");
}

/**
 * Opening a task from the sample week (search, a shortcut) leaves the sample
 * for the real preview with that task open, so the real editor never shows
 * beside the sample. Null on every other page (open it in place as usual).
 */
export function sampleWeekExitHref(pathname: string, search: string, taskId: string, hash = ""): string | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (!isSampleWeekPage(pathname, params)) return null;
  params.delete(SAMPLE_WEEK_PARAM);
  return hrefWithTask(SAMPLE_WEEK_PATH, params.toString(), taskId, hash);
}

/**
 * The task the URL opens: `?task=<id>`, or on the Tasks page the old `?expand=<id>`.
 * None on the sample week (see isSampleWeekPage).
 */
export function taskIdFromParams(params: ParamReader | null | undefined, pathname?: string | null): string | null {
  if (!params) return null;
  if (isSampleWeekPage(pathname, params)) return null;
  const direct = params.get(TASK_PARAM);
  if (isTaskId(direct)) return direct;
  if (panelScreenForPath(pathname) === "tasks") {
    const legacy = params.get(LEGACY_EXPAND_PARAM);
    if (isTaskId(legacy)) return legacy;
  }
  return null;
}

/**
 * The same page with the panel showing `taskId` (or closed for null). Other
 * query params and the hash stay; `expand` goes, so it can't reopen a closed panel.
 */
export function hrefWithTask(pathname: string, search: string, taskId: string | null, hash = ""): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete(LEGACY_EXPAND_PARAM);
  if (taskId) params.set(TASK_PARAM, taskId);
  else params.delete(TASK_PARAM);
  const query = params.toString();
  return `${pathname || "/"}${query ? `?${query}` : ""}${hash}`;
}

/**
 * The page's own query (everything but the panel's `task` / `expand`), with the
 * params sorted, so two URLs that show the same page compare equal.
 */
export function pageQueryKey(search: string): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete(TASK_PARAM);
  params.delete(LEGACY_EXPAND_PARAM);
  return [...params.entries()]
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

/**
 * How closing the panel leaves the URL (S5 fix round 1). A panel this page
 * pushed steps "back" (Back closed it before, and still does) ONLY while the
 * page's own query is what it was when the panel opened. If the page changed
 * it meanwhile (Tasks filters, search or scope picked with the panel open,
 * written with replaceState onto the panel's entry), stepping back would land
 * on the entry before and throw those choices away: "replace" drops only
 * `task` from the current URL instead. A panel that came from a link (not
 * pushed here) always replaces.
 */
export function panelCloseMode(openSearch: string | null, currentSearch: string, pushed: boolean): "back" | "replace" {
  if (!pushed || openSearch === null) return "replace";
  return pageQueryKey(openSearch) === pageQueryKey(currentSearch) ? "back" : "replace";
}

// ── ↑ / ↓ and the keyboard ────────────────────────────────────────────────

/** Ids in the order shown, each once (a task can show twice, e.g. on Now and on the board). */
export function uniqueIds(ids: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * The order ↑ / ↓ walk: the cards of the list that are shown, in page order.
 * When the open task has no shown copy in its list (Today's Overdue / Waiting
 * rail folded into side tabs while the panel is docked; S4 review F2), the
 * whole list counts, hidden or not, so ↑ / ↓ still walk the queue it came from.
 */
export function listOrder(items: ReadonlyArray<{ id: string; shown: boolean }>, taskId: string): string[] {
  const shown = uniqueIds(items.filter((item) => item.shown).map((item) => item.id));
  if (shown.includes(taskId)) return shown;
  const all = uniqueIds(items.map((item) => item.id));
  return all.includes(taskId) ? all : shown;
}

/** One task list on the page (an element carrying data-task-list), its cards in page order. */
export interface TaskListSnapshot {
  /** Its data-task-list name ("board", "overdue", "waiting", …). */
  name: string | null;
  items: ReadonlyArray<{ id: string; shown: boolean }>;
}

/**
 * The order ↑ / ↓ walk for the panel beside the Today preview's week (Slice B
 * fix round 1, Codex P2). That page keeps two copies of its board in the page
 * under one list name, the week's columns and the grouped rows by day, and its
 * CSS shows one of them, picked by the board's width. The list the card was
 * opened in (`opening`) may be the copy now hidden; its shown counterpart (the
 * same name) is walked instead, so ↑ / ↓ follow what is on screen: Friday to
 * Saturday and earlier Done rows in the grouped rows, the week's own order when
 * the columns come back. A queue (Overdue, Waiting) has no counterpart, so it
 * keeps its boundary, and a list with no shown copy at all falls back to the
 * whole list as before (listOrder). Opened by a link (`opening` null): the
 * first list that shows the task. Null when no list holds it (the caller
 * walks the page instead, as before).
 */
export function inlinePanelOrder(lists: ReadonlyArray<TaskListSnapshot>, opening: number | null, taskId: string): string[] | null {
  const holds = (list: TaskListSnapshot) => list.items.some((item) => item.id === taskId);
  const shows = (list: TaskListSnapshot) => list.items.some((item) => item.id === taskId && item.shown);
  let root = opening !== null && lists[opening] && holds(lists[opening]) ? lists[opening] : null;
  if (root && !shows(root)) {
    const name = root.name;
    root = lists.find((list) => list !== root && list.name === name && shows(list)) ?? root;
  }
  if (!root) root = lists.find(shows) ?? lists.find(holds) ?? null;
  return root ? listOrder(root.items, taskId) : null;
}

// ── Return to place (baseline-redesign-v2 Slice C) ────────────────────────

/** The Today preview's two queues (the Overdue and Waiting buttons and their lists). */
export type PanelQueue = "overdue" | "waiting";

/** Where focus goes when the panel beside the Today preview's week closes. */
export type InlineReturnTarget =
  | { kind: "card"; taskId: string }
  | { kind: "add"; date: string }
  | { kind: "day"; date: string }
  | { kind: "opener" }
  | { kind: "queue"; queue: PanelQueue }
  | { kind: "none" };

/**
 * Closing the panel beside the Today preview's week (×, Esc, Back, or a
 * `?task=` link closed) puts focus back where you were: on the card of the
 * task the panel showed last (after ↑ ↓ or Next, the last one shown, not the
 * one first clicked), wherever it now sits. If that card is gone (deleted,
 * done and folded away, moved off the week) focus goes to the day it was on:
 * that day's quick add, else the day's own heading (a past day has no add).
 * With neither (it was never on the week: a search result, a link to another
 * week), back to the control it was opened from when that is still shown (the
 * search button, a queue). A task that lived in a queue and is gone (an
 * overdue task deleted from the Overdue list or from its faded copy on a past
 * day) goes back to that queue: its open list, else its button (fix round C1).
 * Else nowhere in particular.
 */
export function inlineReturnTarget(input: {
  taskId: string | null;
  cardShown: boolean;
  day: string | null;
  addShown: boolean;
  dayShown: boolean;
  openerShown: boolean;
  queue?: PanelQueue | null;
  queueShown?: boolean;
}): InlineReturnTarget {
  if (input.taskId && input.cardShown) return { kind: "card", taskId: input.taskId };
  if (input.day && input.addShown) return { kind: "add", date: input.day };
  if (input.day && input.dayShown) return { kind: "day", date: input.day };
  if (input.openerShown) return { kind: "opener" };
  if (input.queue && input.queueShown) return { kind: "queue", queue: input.queue };
  return { kind: "none" };
}

/**
 * The open task's own new due date among the dates a save, a "How far"
 * switch or a cascade Undo changed (the last one listed wins), or null when
 * it isn't among them. Slice C follow-up (a): after a cascade Undo the panel
 * kept showing the moved date until it was opened again.
 */
export function ownDateChange(changes: ReadonlyArray<{ task_id: string; due_at: string | null }>, taskId: string): { due_at: string | null } | null {
  let found: { due_at: string | null } | null = null;
  for (const change of changes) if (change.task_id === taskId) found = { due_at: change.due_at };
  return found;
}

/** The previous / next task in the list, or null at either end (no wrap) or when it isn't in the list. */
export function neighbourTaskId(order: readonly string[], currentId: string | null, direction: "up" | "down"): string | null {
  if (!currentId) return null;
  const index = order.indexOf(currentId);
  if (index < 0) return null;
  const next = direction === "down" ? index + 1 : index - 1;
  return next >= 0 && next < order.length ? order[next] : null;
}

interface TargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

/** A field has focus: the panel's shortcuts (↑ ↓ [ ]) do nothing then. */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as TargetLike;
  if (element.isContentEditable) return true;
  const tag = (element.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (element.getAttribute?.("type") ?? "text").toLowerCase();
    // Ticks and buttons aren't fields you type in.
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(type);
  }
  return element.getAttribute?.("role") === "textbox";
}

export type PanelKeyAction = "close" | "up" | "down" | "narrower" | "wider" | null;

/** What a key press does while the panel is open (null: leave it to the page). */
export function panelKeyAction(
  event: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; target?: unknown },
  options: { dialogOpen?: boolean } = {}
): PanelKeyAction {
  if (options.dialogOpen) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  if (isTypingTarget(event.target)) return null;
  switch (event.key) {
    case "Escape":
      return "close";
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "[":
      return "narrower";
    case "]":
      return "wider";
    default:
      return null;
  }
}

// ── "Open full page" and the full page's way back ─────────────────────────
//
// Brent 11/6 (Baseline 2da37187): the full task page's top-left button said
// "← Portfolio" whatever page he came from. "Open full page" now tells the
// page where it was opened (`?from=`), and the page turns that into its back
// link. Only these places, spelled exactly, are understood; the href is built
// here from the value, never taken from the URL, so `from` can't send anyone
// off the site (no open redirect). Anything else goes back to Today.

/** The full page's query parameter naming where it was opened. */
export const FULL_PAGE_FROM_PARAM = "from";

export interface FullPageBackLink {
  label: string;
  href: string;
}

/** Where the full page goes back to when `from` is missing or not understood. */
export const DEFAULT_BACK_LINK: FullPageBackLink = { label: "Today", href: "/" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY_PATTERN = /^(20\d\d)-(\d\d)-(\d\d)$/;

/** A real calendar day, years 2000–2099 (Today's `?day=` rule). */
function isRealDay(value: string): boolean {
  const match = DAY_PATTERN.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The `from` value for a panel open on this page, or null for a page the full
 * page has no way back to (it then goes back to Today). Today keeps a day list
 * (`?day=`); a project or application page keeps its id. On a record page the
 * page's own valid `from` is passed on, so a step opened there still goes back
 * to where Brent started.
 */
export function fullPageFromFor(pathname: string | null | undefined, search: string | null | undefined): string | null {
  const path = ((pathname ?? "").split(/[?#]/)[0] || "/").replace(/\/+$/, "") || "/";
  const params = new URLSearchParams((search ?? "").startsWith("?") ? (search ?? "").slice(1) : search ?? "");
  if (path === "/") {
    const day = params.getAll("day");
    return day.length === 1 && isRealDay(day[0]) ? `today:${day[0]}` : "today";
  }
  if (path === "/backlog") return "tasks";
  if (path === "/portfolio") return "portfolio";
  const record = /^\/(projects|applications)\/([^/]+)$/.exec(path);
  if (record) {
    const id = record[2].toLowerCase();
    if (!UUID_PATTERN.test(id)) return null;
    return `${record[1] === "projects" ? "project" : "application"}:${id}`;
  }
  if (path.startsWith("/r/")) {
    const from = params.getAll(FULL_PAGE_FROM_PARAM);
    return from.length === 1 && backLinkForFrom(from[0]) !== null ? from[0] : null;
  }
  return null;
}

/** The "Open full page" link: `/r/task/<id>`, plus `?from=` when the page is one it can go back to. */
export function fullPageHref(taskId: string, from: string | null): string {
  const base = `/r/task/${encodeURIComponent(taskId)}`;
  return from ? `${base}?${FULL_PAGE_FROM_PARAM}=${encodeURIComponent(from)}` : base;
}

/** The back link one `from` value means, or null when it isn't one of the allowed places. */
function backLinkForFrom(from: string): FullPageBackLink | null {
  if (from === "today") return { label: "Today", href: "/" };
  if (from === "tasks") return { label: "Tasks", href: "/backlog" };
  if (from === "portfolio") return { label: "Portfolio", href: "/portfolio" };
  const [kind, value, ...rest] = from.split(":");
  if (rest.length > 0 || value === undefined) return null;
  if (kind === "today" && isRealDay(value)) return { label: "Today", href: `/?day=${value}` };
  if (kind === "project" && UUID_PATTERN.test(value)) return { label: "Project", href: `/projects/${value}` };
  if (kind === "application" && UUID_PATTERN.test(value)) return { label: "Application", href: `/applications/${value}` };
  return null;
}

/**
 * The full page's top-left link from its `from` search param (as Next hands it
 * over: a string, several, or none). One allowed value gives its place; none,
 * several or anything else gives "← Today".
 */
export function fullPageBackLink(from: string | string[] | null | undefined): FullPageBackLink {
  if (typeof from !== "string") return DEFAULT_BACK_LINK;
  return backLinkForFrom(from) ?? DEFAULT_BACK_LINK;
}

// ── The "Waiting on" section ──────────────────────────────────────────────
//
// Brent 11/6 (Baseline 2da37187): he typed a "waiting on" note and the panel
// showed "Dependencies (0)" and "Blocks (0)". The section is now "Waiting on":
// the task's own note (the All fields "Waiting On" text) and the tasks or
// commitments it is linked to wait on, together. The tasks that wait on this
// one are "Tasks waiting on this", shown only when there are some (or when
// they couldn't be read, so a failed read never looks like "none").

export interface WaitingOnView {
  /** The task's free-text waiting-on note, trimmed; null when there is none. */
  note: string | null;
  /** How many tasks / commitments it is linked to wait on. */
  linkCount: number;
  /** Neither a note nor a link: the section says so in one line. */
  empty: boolean;
  /** "Tasks waiting on this": hidden (none, or not asked for), unreadable, or a list. */
  waitingOnThis: "hidden" | "unreadable" | "list";
}

export function waitingOnView(input: {
  waitingOn: string | null | undefined;
  linkCount: number;
  /** undefined = not shown here; null = couldn't be read; [] = nothing waits on it. */
  blocks: readonly unknown[] | null | undefined;
}): WaitingOnView {
  const note = typeof input.waitingOn === "string" && input.waitingOn.trim() ? input.waitingOn.trim() : null;
  const linkCount = Math.max(0, input.linkCount | 0);
  const waitingOnThis = input.blocks === undefined ? "hidden" : input.blocks === null ? "unreadable" : input.blocks.length > 0 ? "list" : "hidden";
  return { note, linkCount, empty: note === null && linkCount === 0, waitingOnThis };
}
