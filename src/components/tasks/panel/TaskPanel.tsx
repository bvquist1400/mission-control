"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTaskPanel } from "@/components/tasks/panel/TaskPanelProvider";
import { TaskPanelBody } from "@/components/tasks/panel/TaskPanelBody";
import { panelDeadlineMode } from "@/lib/explicit-due";
import {
  PANEL_DEFAULT_WIDTH,
  PANEL_DOCK_MIN_WINDOW,
  PANEL_MIN_WIDTH,
  clampInlinePanelWidth,
  clampPanelWidth,
  fullPageFromFor,
  fullPageHref,
  inlinePanelCssWidth,
  INLINE_PANEL_MIN_WIDTH,
  inlinePanelHeight,
  inlinePanelMaxWidth,
  inlinePanelOrder,
  inlineReturnTarget,
  type PanelQueue,
  listOrder,
  neighbourTaskId,
  nudgePanelWidth,
  panelCookie,
  panelCssWidth,
  panelKeyAction,
  panelMaxWidth,
  widthFromPointer,
  type PanelScreen,
} from "@/lib/task-panel";
import "@/components/tasks/panel/task-panel.css";

/** The open task's cards and rows, in the order the page shows them, from the list it was opened in. */
function taskOrder(taskId: string, listRoot: Element | null, inline = false): string[] {
  const scope = document.querySelector(".tp-reflow") ?? document.body;
  if (inline) {
    // Beside the preview's week the board is in the page twice (the week and its grouped rows), one shown:
    // walk the shown copy of the list it was opened in (inlinePanelOrder). The page is never display:none here.
    const lists = Array.from(scope.querySelectorAll("[data-task-list]"));
    const snapshots = lists.map((list) => ({
      name: list.getAttribute("data-task-list"),
      items: Array.from(list.querySelectorAll("[data-task-open]")).map((el) => ({ id: el.getAttribute("data-task-open") ?? "", shown: el.getClientRects().length > 0 })),
    }));
    const opening = listRoot ? lists.indexOf(listRoot) : -1;
    const order = inlinePanelOrder(snapshots, opening >= 0 ? opening : null, taskId);
    if (order) return order;
  }
  let root: Element | null = listRoot && document.contains(listRoot) ? listRoot : null;
  if (root && !root.querySelector(`[data-task-open="${taskId}"]`)) root = null;
  if (!root) {
    const card = scope.querySelector(`[data-task-open="${taskId}"]`);
    root = card?.closest("[data-task-list]") ?? scope;
  }
  // Hidden copies (the board's phone layout on a desktop, and the reverse) don't count. Under
  // the phone sheet the whole page is hidden, so it's shown for this one synchronous read (no paint).
  const page = document.querySelector<HTMLElement>(".tp-reflow");
  const pageHidden = page ? getComputedStyle(page).display === "none" : false;
  if (page && pageHidden) page.style.display = "block";
  const items = Array.from(root.querySelectorAll("[data-task-open]")).map((el) => ({
    id: el.getAttribute("data-task-open") ?? "",
    shown: el.getClientRects().length > 0,
  }));
  if (page && pageHidden) page.style.display = "";
  return listOrder(items, taskId);
}

/**
 * A modal (search, a confirm box, Break into tasks), the non-modal colour editor (aria-modal="false")
 * or a top-bar menu is open: its own Esc wins, so Esc closes only the top layer.
 */
function anyDialogOpen(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"][aria-modal="true"], [role="dialog"][aria-modal="false"], header [aria-expanded="true"]',
    ),
  );
}

/**
 * A panel a page runs itself (baseline-redesign-v2 Slice B: the Today preview's
 * sample week). The same frame (grip, width, ↑ ↓, Esc, focus in and out) with
 * the page's own body, opening, closing and moving through the page's own
 * state: no `?task`, no record read, no save. The real editor body is never
 * mounted for it.
 */
export interface LocalPanel {
  onOpen: (id: string) => void;
  onClose: () => void;
  /** Opened by a click here: slide in and take focus. */
  openedHere: boolean;
  /** The page's scroll when the page opened this panel (closing puts the page back there). */
  scrollY?: number;
  /** The panel's spoken name. */
  label: string;
  body: (headingRef: RefObject<HTMLHeadingElement | null>, close: () => void) => ReactNode;
}

/** The control to give focus back to when a panel beside the list closes and its opener is gone (the list re-laid out). */
function cardControl(taskId: string): HTMLElement | null {
  const scope = document.querySelector(".tp-reflow") ?? document.body;
  for (const card of Array.from(scope.querySelectorAll<HTMLElement>(`[data-task-open="${CSS.escape(taskId)}"]`))) {
    if (card.getClientRects().length === 0) continue;
    const control = card.querySelector<HTMLElement>(".btp-title") ?? card.querySelector<HTMLElement>("button, a, [tabindex]");
    return control ?? card;
  }
  return null;
}

/** The first shown element for a selector beside the preview's week (the board is in the page twice, one copy shown). */
function shownElement(selector: string): HTMLElement | null {
  const scope = document.querySelector(".tp-reflow") ?? document.body;
  for (const element of Array.from(scope.querySelectorAll<HTMLElement>(selector))) if (element.getClientRects().length > 0) return element;
  return null;
}

/** The day (YYYY-MM-DD) the task's shown card sits on beside the preview's week (its column, grouped rows or day list). */
function cardDay(taskId: string): string | null {
  const control = cardControl(taskId);
  return control?.closest("[data-day]")?.getAttribute("data-day") ?? null;
}

/**
 * The preview queue (Overdue, Waiting) the task lives in, if any: its shown row is in that queue's open list, or
 * (an overdue task) the week holds its faded copy on the day it was due. The copy counts even while hidden (beside
 * the panel the week turns into grouped rows, which have no faded copies). Kept from when the task showed, so a
 * deleted overdue task still knows where it lived (fix round C1).
 */
function cardQueue(taskId: string): PanelQueue | null {
  const list = cardControl(taskId)?.closest("[data-task-list]")?.getAttribute("data-task-list");
  if (list === "overdue" || list === "waiting") return list;
  return document.querySelector(`[data-overdue-copy="${CSS.escape(taskId)}"]`) ? "overdue" : null;
}

/** Where focus lands in a queue: the first row of its open list, else its button in the toolbar. */
function queueElement(queue: PanelQueue): HTMLElement | null {
  return shownElement(`[data-task-list="${queue}"] [data-task-open] .btp-title`) ?? shownElement(`[data-queue="${queue}"]`);
}

/**
 * Slice C, return to place: the element to focus when the panel beside the preview's week closes
 * (`inlineReturnTarget` has the rule: the last task's card, else its day's quick add or heading, else the opener,
 * else the queue it lived in).
 */
function inlineReturnElement(taskId: string, day: string | null, opener: HTMLElement | null, queue: PanelQueue | null = null): HTMLElement | null {
  const card = cardControl(taskId);
  const add = day ? shownElement(`[data-add-day="${CSS.escape(day)}"]`) : null;
  const head = day ? shownElement(`[data-day-head="${CSS.escape(day)}"]`) : null;
  const openerShown = Boolean(opener && document.contains(opener) && opener.getClientRects().length > 0);
  const inQueue = queue ? queueElement(queue) : null;
  const target = inlineReturnTarget({ taskId, cardShown: Boolean(card), day, addShown: Boolean(add), dayShown: Boolean(head), openerShown, queue, queueShown: Boolean(inQueue) });
  if (target.kind === "card") return card;
  if (target.kind === "add") return add;
  if (target.kind === "day") return head;
  if (target.kind === "opener") return opener;
  if (target.kind === "queue") return inQueue;
  return null;
}

/** Wholly inside the window (so focusing it needs no scroll). */
function inView(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  return rect.top >= 0 && rect.bottom <= window.innerHeight;
}

export function TaskPanel({
  taskId,
  screen,
  initialWidth,
  onWidthSaved,
  layout = "fixed",
  local,
  initialAuto = false,
}: {
  taskId: string;
  screen: PanelScreen;
  initialWidth: number;
  /** `auto`: the panel beside the preview's week is back on its automatic width (double-click). */
  onWidthSaved: (width: number, auto?: boolean) => void;
  /**
   * "fixed" (every page): docked to the window's right edge, the page narrows beside it.
   * "inline" (the Today preview, Slice B): drawn in the page beside the week; nothing else reflows.
   */
  layout?: "fixed" | "inline";
  /** The sample week's panel: its own state and body (see LocalPanel). */
  local?: LocalPanel;
  /** Inline: start on the automatic width (37% of the row) rather than `initialWidth`. */
  initialAuto?: boolean;
}) {
  const shared = useTaskPanel();
  const { getOpenContext } = shared;
  const openTask = local ? local.onOpen : shared.openTask;
  const closeTask = local ? local.onClose : shared.closeTask;
  const openedHere = local ? () => local.openedHere : shared.openedHere;
  const inline = layout === "inline";
  const pathname = usePathname() ?? "/";
  const searchParams = useSearchParams();
  const [width, setWidth] = useState(initialWidth);
  // Beside the preview's week: on the automatic width (37% of the row) until a width is picked. Kept apart from
  // the number, so a picked width equal to the default (500) is still a picked width.
  const [autoWidth, setAutoWidth] = useState(inline && initialAuto);
  const [dragging, setDragging] = useState(false);
  // Opened by a click here: slide in and take focus. In the first HTML (a link, a reload): neither.
  const [animate] = useState(openedHere);
  // The task shown now (focus goes back to its card when a panel beside the list closes).
  const taskIdRef = useRef(taskId);
  useEffect(() => {
    taskIdRef.current = taskId;
  }, [taskId]);
  // Beside the preview's week: the day the shown task's card was last seen on (focus goes to that day if the card is gone on close).
  const dayRef = useRef<string | null>(null);
  // And the queue (Overdue, Waiting) it lived in, for an overdue task deleted from its list or faded copy.
  const queueRef = useRef<PanelQueue | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  const panelRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRootRef = useRef<Element | null>(null);
  /** The click that set listRootRef (the provider records a new one for each card clicked). */
  const openContextRef = useRef<object | null>(null);
  const widthRef = useRef(width);
  const [maxWidth, setMaxWidth] = useState<number | undefined>(undefined);

  useEffect(() => {
    widthRef.current = width;
  }, [width]);

  // Beside the preview's week the panel scrolls with the page until it sticks under the top bar. Its height
  // (inlinePanelHeight) keeps Mark done (pinned to its bottom) in view, never makes the row taller than the board,
  // and keeps the title, ↑ ↓ and × under the top bar even at the very end of the page.
  useEffect(() => {
    if (!inline) return;
    let frame = 0;
    let remeasure = true;
    // The row's own height without the panel, and the page below it: scrolling changes neither, so they are
    // read only after a resize (the panel is collapsed for that one synchronous read; nothing is painted).
    let room = Number.POSITIVE_INFINITY;
    let below = 0;
    const measure = (panel: HTMLElement) => {
      const row = panel.parentElement;
      if (!row) return;
      const { maxHeight, overflow } = panel.style;
      panel.style.maxHeight = "0px";
      panel.style.overflow = "hidden";
      const rect = row.getBoundingClientRect();
      room = rect.height;
      below = document.documentElement.scrollHeight - (rect.bottom + window.scrollY);
      panel.style.maxHeight = maxHeight;
      panel.style.overflow = overflow;
    };
    const fit = () => {
      frame = 0;
      const panel = panelRef.current;
      if (!panel) return;
      if (window.innerWidth < PANEL_DOCK_MIN_WINDOW) {
        panel.style.removeProperty("max-height");
        remeasure = true;
        return;
      }
      if (remeasure) measure(panel);
      remeasure = false;
      const stickyTop = Number.parseFloat(getComputedStyle(panel).top) || 0;
      const height = inlinePanelHeight({ viewport: window.innerHeight, top: panel.getBoundingClientRect().top, stickyTop, room, below });
      panel.style.maxHeight = `${height}px`;
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(fit);
    };
    const resized = () => {
      remeasure = true;
      schedule();
    };
    fit();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", resized);
    // The board changes height (a week loads, Done unfolds, the panel's width re-wraps the rows).
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized);
    const panel = panelRef.current;
    for (const sibling of Array.from(panel?.parentElement?.children ?? [])) if (sibling !== panel) observer?.observe(sibling);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", resized);
    };
  }, [inline]);

  /** The row the panel shares with the list (inline only). */
  const rowWidth = useCallback(() => panelRef.current?.parentElement?.getBoundingClientRect().width ?? window.innerWidth, []);
  /** The width shown now: inline, the share CSS gave it until a width is picked. */
  const shownWidth = useCallback(() => (inline && panelRef.current ? Math.round(panelRef.current.getBoundingClientRect().width) : widthRef.current), [inline]);

  useEffect(() => {
    const read = () => setMaxWidth(inline ? inlinePanelMaxWidth(rowWidth()) : panelMaxWidth(window.innerWidth));
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, [inline, rowWidth]);

  const saveWidth = useCallback(
    (next: number, auto = false) => {
      // The sample week saves nothing, its panel width included.
      if (!local) document.cookie = panelCookie(screen, next);
      setAutoWidth(auto);
      onWidthSaved(next, auto);
    },
    [screen, onWidthSaved, local]
  );

  // Which list the card was clicked in (↑ / ↓ stay in it) and what to give focus back to on close.
  // A panel opened by a link has neither: ↑ / ↓ use the first list showing the task.
  useEffect(() => {
    const context = getOpenContext();
    // Beside the preview's week, a card click counts only for the task it opened: a panel opened another way
    // (search, a link, Back / Forward) must not take an older click's list or opener (Slice C).
    const fresh = !inline || !context.cardId || context.cardId === taskId;
    openContextRef.current = context;
    listRootRef.current = fresh ? context.list : null;
    const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const opener = fresh ? context.opener ?? active : active;
    if (animate) headingRef.current?.focus({ preventScroll: true });
    // The page's place when the panel opened: the shared opener records it for real tasks; a page that opens its
    // own panel (the sample week) records it itself (fix round C1).
    const scrollY = local ? local.scrollY ?? window.scrollY : context.scrollY;
    if (inline) {
      dayRef.current = cardDay(taskId);
      queueRef.current = cardQueue(taskId);
    }
    return () => {
      if (inline) {
        // Slice C, return to place. Beside the preview's week the list re-lays out when the panel closes (grouped
        // rows back to the week; below 1024 px the sheet gives the page back): on the next frame, put the page
        // back where it was when the panel opened here, then focus the card of the task shown last (after ↑ ↓,
        // the last one), or its day if the card is gone, or the opener (inlineReturnTarget).
        window.requestAnimationFrame(() => {
          // Opened again meanwhile (another card, or React's dev double mount): the panel keeps focus.
          if (document.querySelector(".tp-panel")) return;
          if (animate) window.scrollTo(0, scrollY);
          const target = inlineReturnElement(taskIdRef.current, dayRef.current, opener, queueRef.current);
          target?.focus({ preventScroll: true });
          if (target && !inView(target)) target.scrollIntoView({ block: "nearest" });
        });
        return;
      }
      // Phone: the page was hidden under the sheet, so it lost its place; put it back first.
      if (window.matchMedia(`(max-width: ${PANEL_DOCK_MIN_WINDOW - 1}px)`).matches && scrollY > 0) {
        window.requestAnimationFrame(() => window.scrollTo(0, scrollY));
      }
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
    // Only when the panel opens and closes, not on each task.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The order for ↑ / ↓ (and the header arrows), re-read for each task.
  useEffect(() => {
    if (inline) {
      // Beside the preview's week the panel stays open while another card is clicked (in the grouped rows, a
      // queue): ↑ / ↓ then walk that card's list. ↑ / ↓ themselves click nothing, so they keep the list.
      const context = getOpenContext();
      if (context !== openContextRef.current) {
        openContextRef.current = context;
        listRootRef.current = context.list;
      }
    }
    if (inline) {
      dayRef.current = cardDay(taskId);
      queueRef.current = cardQueue(taskId);
    }
    const read = () => {
      setOrder(taskOrder(taskId, listRootRef.current, inline));
      // The day its card sits on, and its queue (kept from the last time it was seen, so a deleted card still has them).
      if (inline) {
        dayRef.current = cardDay(taskId) ?? dayRef.current;
        queueRef.current = cardQueue(taskId) ?? queueRef.current;
      }
    };
    read();
    const timer = window.setTimeout(read, 400);
    return () => window.clearTimeout(timer);
    // getOpenContext is stable; inline never changes for a mounted panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  /** Re-reads the header arrows' order on the next frame (inline; set by the effect below). */
  const refreshOrderRef = useRef<() => void>(() => {});
  // Beside the preview's week the list on screen changes while the same task stays open: a window resize, the
  // panel's width ([ ], the grip) or the board's own size flips the week and its grouped rows. The header ↑ ↓
  // then follow the list shown, as the arrow keys do (move reads the order live).
  useEffect(() => {
    if (!inline) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const next = taskOrder(taskIdRef.current, listRootRef.current, true);
      dayRef.current = cardDay(taskIdRef.current) ?? dayRef.current;
      queueRef.current = cardQueue(taskIdRef.current) ?? queueRef.current;
      setOrder((current) => (current.length === next.length && current.every((id, i) => id === next[i]) ? current : next));
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(read);
    };
    refreshOrderRef.current = schedule;
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const panel = panelRef.current;
    for (const sibling of Array.from(panel?.parentElement?.children ?? [])) if (sibling !== panel) observer?.observe(sibling);
    return () => {
      refreshOrderRef.current = () => {};
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [inline]);
  useEffect(() => {
    if (inline) refreshOrderRef.current();
  }, [inline, width, autoWidth]);

  const move = useCallback(
    (direction: "up" | "down") => {
      const current = taskOrder(taskId, listRootRef.current, inline);
      const next = neighbourTaskId(current, taskId, direction);
      if (!next) return;
      openTask(next);
      // Beside the preview's week the board has a hidden copy (week / grouped rows): scroll the one shown.
      const card = inline ? cardControl(next) : document.querySelector(`.tp-reflow [data-task-open="${next}"]`);
      card?.scrollIntoView({ block: "nearest" });
    },
    [taskId, openTask, inline]
  );

  // Esc closes; ↑ ↓ move; [ ] nudge the width. Never while a field has focus or a dialog is up.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const action = panelKeyAction(event, { dialogOpen: anyDialogOpen() });
      if (!action) {
        // Esc in one of the panel's own fields leaves the field first (a second Esc closes).
        if (event.key === "Escape" && !anyDialogOpen() && panelRef.current?.contains(document.activeElement)) {
          (document.activeElement as HTMLElement | null)?.blur();
          headingRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (action === "close") {
        event.preventDefault();
        closeTask();
      } else if (action === "up" || action === "down") {
        event.preventDefault();
        move(action);
      } else {
        if (window.innerWidth < PANEL_DOCK_MIN_WINDOW) return;
        event.preventDefault();
        const next = inline
          ? clampInlinePanelWidth(nudgePanelWidth(shownWidth(), action === "wider" ? "]" : "[", Number.POSITIVE_INFINITY), rowWidth())
          : nudgePanelWidth(widthRef.current, action === "wider" ? "]" : "[", window.innerWidth);
        setWidth(next);
        saveWidth(next);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [closeTask, move, saveWidth, inline, shownWidth, rowWidth]);

  // The grip: drag to resize (live reflow), double-click resets, arrow keys when it has focus.
  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const grip = event.currentTarget;
      grip.setPointerCapture(event.pointerId);
      setDragging(true);
      document.documentElement.classList.add("tp-resizing");
      let frame = 0;
      let latest = shownWidth();
      // From the automatic width: the drag starts at the width shown, no jump.
      if (inline) {
        setWidth(latest);
        setAutoWidth(false);
      }
      // Beside the preview's week the panel's right edge is the row's, not the window's.
      const rightEdge = inline ? panelRef.current?.getBoundingClientRect().right ?? window.innerWidth : window.innerWidth;
      const row = inline ? rowWidth() : 0;
      const onMove = (moveEvent: PointerEvent) => {
        latest = inline ? clampInlinePanelWidth(rightEdge - moveEvent.clientX, row) : widthFromPointer(moveEvent.clientX, window.innerWidth);
        if (!frame) {
          frame = window.requestAnimationFrame(() => {
            frame = 0;
            setWidth(latest);
          });
        }
      };
      const onUp = () => {
        grip.removeEventListener("pointermove", onMove);
        grip.removeEventListener("pointerup", onUp);
        grip.removeEventListener("pointercancel", onUp);
        if (frame) window.cancelAnimationFrame(frame);
        document.documentElement.classList.remove("tp-resizing");
        setDragging(false);
        setWidth(latest);
        saveWidth(latest);
      };
      grip.addEventListener("pointermove", onMove);
      grip.addEventListener("pointerup", onUp);
      grip.addEventListener("pointercancel", onUp);
    },
    [saveWidth, inline, shownWidth, rowWidth]
  );

  const resetWidth = useCallback(() => {
    // Inline, back to the automatic width: the reference's share of the row (inlinePanelCssWidth).
    const next = inline ? PANEL_DEFAULT_WIDTH[screen] : clampPanelWidth(PANEL_DEFAULT_WIDTH[screen], window.innerWidth);
    setWidth(next);
    saveWidth(next, inline);
  }, [screen, saveWidth, inline]);

  const onGripKey = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const next = inline
        ? clampInlinePanelWidth(nudgePanelWidth(shownWidth(), event.key === "ArrowLeft" ? "]" : "[", Number.POSITIVE_INFINITY), rowWidth())
        : nudgePanelWidth(widthRef.current, event.key === "ArrowLeft" ? "]" : "[", window.innerWidth);
      setWidth(next);
      saveWidth(next);
    },
    [saveWidth, inline, shownWidth, rowWidth]
  );

  const index = order.indexOf(taskId);
  const prevId = index > 0 ? order[index - 1] : null;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : null;
  const onFullPage = pathname === `/r/task/${taskId}`;
  // The full page's back link returns here (Today, Tasks, Portfolio, a project…; allow-list in task-panel.ts).
  const fullHref = fullPageHref(taskId, fullPageFromFor(pathname, searchParams?.toString() ?? ""));
  const css = panelCssWidth(width);

  return (
    <>
      {/* Server-rendered with the panel, so the page is already narrowed on the first paint (no jump). */}
      {inline ? (
        // Beside the preview's week: the page lays the panel out itself (nothing to pad). Its width is a share
        // of the row (37% until a width is picked, at most 55%), also from the first paint. Numbers only.
        <style dangerouslySetInnerHTML={{ __html: `@media (min-width:${PANEL_DOCK_MIN_WINDOW}px){.tp-panel[data-layout="inline"]{width:${inlinePanelCssWidth(autoWidth ? null : width)} !important}}` }} />
      ) : (
        <style
          // The id is a validated uuid; the width a clamped number.
          dangerouslySetInnerHTML={{
            __html: `@media (min-width:${PANEL_DOCK_MIN_WINDOW}px){.tp-reflow{padding-right:${css}}}.tp-reflow [data-task-open="${taskId}"]{outline:2px solid var(--ink);outline-offset:1px}`,
          }}
        />
      )}
      <aside
        ref={panelRef}
        className="tp-panel"
        aria-label={local ? local.label : "Task"}
        data-task-panel={local ? undefined : taskId}
        data-screen={screen}
        data-layout={inline ? "inline" : undefined}
        data-dragging={dragging ? "" : undefined}
        data-enter={animate ? "" : undefined}
        style={{ width: css }}
      >
        <div
          className="tp-grip"
          role="separator"
          aria-orientation="vertical"
          aria-label="Panel width. Drag, or use the arrow keys; double-click resets."
          aria-valuemin={inline ? INLINE_PANEL_MIN_WIDTH : PANEL_MIN_WIDTH}
          aria-valuemax={maxWidth}
          aria-valuenow={width}
          tabIndex={0}
          title="Drag to resize · double-click to reset"
          onPointerDown={onPointerDown}
          onDoubleClick={resetWidth}
          onKeyDown={onGripKey}
        >
          <i aria-hidden="true">
            <b />
            <b />
            <b />
            <b />
            <b />
            <b />
          </i>
          {dragging ? <span className="tp-wtip mono">{width} px</span> : null}
        </div>

        <div className="tp-top">
          <div className="tp-nav">
            <button type="button" className="tp-icon" onClick={() => move("up")} disabled={!prevId} aria-label="Previous task" title="Previous task (↑)">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4" /></svg>
            </button>
            <button type="button" className="tp-icon" onClick={() => move("down")} disabled={!nextId} aria-label="Next task" title="Next task (↓)">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
            </button>
          </div>
          {onFullPage || local ? null : (
            <Link href={fullHref} className="tp-full">
              Open full page
            </Link>
          )}
          <button type="button" className="tp-icon tp-close" onClick={closeTask} aria-label="Close the task (Esc)" title="Close (Esc)">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>

        {local ? (
          local.body(headingRef, closeTask)
        ) : (
          <TaskPanelBody key={taskId} taskId={taskId} headingRef={headingRef} onClose={closeTask} deadlineMode={panelDeadlineMode(pathname)} />
        )}

        <div className="tp-keys mono" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> next task</span>
          <span><kbd>Esc</kbd> close</span>
          <span><kbd>[</kbd><kbd>]</kbd> panel width</span>
        </div>
      </aside>
    </>
  );
}
