"use client";

import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { TaskPanel, type LocalPanel } from "@/components/tasks/panel/TaskPanel";
import {
  LEGACY_EXPAND_PARAM,
  TASK_PARAM,
  hrefWithTask,
  inlineWidthStartsAuto,
  panelCloseMode,
  panelDocksInPage,
  panelScreenForPath,
  sampleWeekExitHref,
  taskIdFromParams,
  type PanelWidths,
} from "@/lib/task-panel";
import type { CommitmentSummary, TaskUpdatePayload, TaskWithImplementation } from "@/types/database";

/** What a page hears about saves made in the panel (lists that keep their own rows follow along). */
export interface TaskPanelEvents {
  onTaskUpdated?: (taskId: string, updates: TaskUpdatePayload) => void;
  onTaskDeleted?: (taskId: string) => void;
  onDatesChanged?: (changes: Array<{ task_id: string; due_at: string | null }>) => void;
  /** The panel changed a task's checklist (tick, add, edit, delete): its rows now (a card's ticks follow at once). */
  onChecklistChanged?: (taskId: string, rows: Array<{ is_done: boolean; unit_count?: number | null }>) => void;
}

/** What the last task card click recorded (see TaskPanelProvider). */
export interface TaskOpenContext {
  list: Element | null;
  opener: HTMLElement | null;
  scrollY: number;
  /** The task of the card that was clicked (Slice C: a panel opened another way, e.g. from search, doesn't take this click's place). */
  cardId?: string | null;
}

interface TaskPanelContextValue {
  /** Opens a task in the panel (a row the page already has shows at once, then refreshes). */
  openTask: (task: string | TaskWithImplementation) => void;
  closeTask: () => void;
  /** Rows the page shows: the panel starts from them instead of a blank frame. */
  seedTasks: (tasks: TaskWithImplementation[]) => void;
  subscribe: (events: TaskPanelEvents) => () => void;
  /** Internal (the panel itself). */
  getSeed: (taskId: string) => TaskWithImplementation | null;
  getSeedList: () => TaskWithImplementation[];
  loadCommitments: () => Promise<CommitmentSummary[]>;
  emitUpdated: (taskId: string, updates: TaskUpdatePayload) => void;
  emitDeleted: (taskId: string) => void;
  emitDatesChanged: (changes: Array<{ task_id: string; due_at: string | null }>) => void;
  /** The checklist's rows after a change in the panel (pages that draw progress follow; the save is the panel's own). */
  emitChecklistChanged: (taskId: string, rows: Array<{ is_done: boolean; unit_count?: number | null }>) => void;
  /** Checklist ticks, comments, links: no row change for the page, but it re-reads on close. */
  markChanged: () => void;
  /** The list the last task card was clicked in (↑ / ↓ stay in it) and the control clicked (focus returns there). */
  getOpenContext: () => TaskOpenContext;
  /** True right after openTask ran in this browser: that panel slides in and takes focus; one from the first HTML doesn't. */
  openedHere: () => boolean;
}

const TaskPanelContext = createContext<TaskPanelContextValue | null>(null);

/** The remembered widths (from the cookies the server read; a resize updates them), shared by the host and a panel a page draws itself. */
const PanelWidthsContext = createContext<{
  known: PanelWidths;
  save: (screen: keyof PanelWidths, width: number, auto?: boolean) => void;
  /** The panel beside the Today preview's week is on its automatic width (37% of the row), not a picked one. */
  inlineAuto: boolean;
  /** The sample week's own width, once one is picked there (page memory only, never a cookie). */
  sample: { width: number; auto: boolean } | null;
  saveSample: (sample: { width: number; auto: boolean }) => void;
} | null>(null);

export function useTaskPanel(): TaskPanelContextValue {
  const ctx = useContext(TaskPanelContext);
  if (!ctx) throw new Error("useTaskPanel must be used inside TaskPanelProvider");
  return ctx;
}

/** Keeps a page's own rows in step with saves made in the panel. */
export function useTaskPanelEvents(events: TaskPanelEvents) {
  const { subscribe } = useTaskPanel();
  const latest = useRef(events);
  useEffect(() => {
    latest.current = events;
  });
  useEffect(
    () =>
      subscribe({
        onTaskUpdated: (taskId, updates) => latest.current.onTaskUpdated?.(taskId, updates),
        onTaskDeleted: (taskId) => latest.current.onTaskDeleted?.(taskId),
        onDatesChanged: (changes) => latest.current.onDatesChanged?.(changes),
        onChecklistChanged: (taskId, rows) => latest.current.onChecklistChanged?.(taskId, rows),
      }),
    [subscribe]
  );
}

/** Seeds the panel with the rows a section shows (Today's islands call this on render). */
export function useSeedTaskPanel(tasks: TaskWithImplementation[]) {
  const { seedTasks } = useTaskPanel();
  useEffect(() => {
    seedTasks(tasks);
  }, [tasks, seedTasks]);
}

function currentLocation() {
  return { pathname: window.location.pathname, search: window.location.search, hash: window.location.hash };
}

/**
 * The one task panel for every page (redesign S3). The URL is the state:
 * `?task=<id>` opens it (a link, a reload, Back all work), and this provider
 * only writes the URL. Opening from a closed panel adds a history entry so
 * Back closes it; ↑ / ↓ and a second open replace it. Saves refresh the page
 * (server-rendered sections re-read) and tell subscribed lists.
 */
export function TaskPanelProvider({ widths, children }: { widths: PanelWidths; children: ReactNode }) {
  const router = useRouter();
  const seeds = useRef(new Map<string, TaskWithImplementation>());
  const listeners = useRef(new Set<TaskPanelEvents>());
  /** The open panel's history entry is ours (pushed when it opened), so closing can step back. */
  const pushedRef = useRef(false);
  /** The page's query when this panel's history entry was pushed (to tell whether the page changed it since). */
  const openSearchRef = useRef<string | null>(null);
  const changedRef = useRef(false);
  const refreshTimer = useRef<number | null>(null);
  const commitmentsRef = useRef<Promise<CommitmentSummary[]> | null>(null);

  const openContext = useRef<TaskOpenContext>({ list: null, opener: null, scrollY: 0, cardId: null });

  // A click on a task card (anything carrying data-task-open, outside the panel) records its list
  // and the control clicked, before the panel exists.
  useEffect(() => {
    function onClick(event: MouseEvent) {
      const target = event.target instanceof Element ? event.target : null;
      const card = target?.closest("[data-task-open]");
      if (!card || card.closest(".tp-panel")) return;
      const control = target?.closest("button, a");
      openContext.current = {
        list: card.closest("[data-task-list]"),
        opener: control instanceof HTMLElement ? control : null,
        scrollY: openContext.current.scrollY,
        cardId: card.getAttribute("data-task-open"),
      };
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  const scheduleRefresh = useCallback(() => {
    changedRef.current = true;
    if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      router.refresh();
    }, 600);
  }, [router]);

  const openedAt = useRef(0);

  const openTask = useCallback((task: string | TaskWithImplementation) => {
    openedAt.current = Date.now();
    const id = typeof task === "string" ? task : task.id;
    if (typeof task !== "string") seeds.current.set(task.id, task);
    const here = currentLocation();
    // The Today preview's sample week never shows a real task: leave it for the real preview.
    const exit = sampleWeekExitHref(here.pathname, here.search, id, here.hash);
    if (exit) {
      router.push(exit);
      return;
    }
    const alreadyOpen = new URLSearchParams(here.search).has(TASK_PARAM);
    // The phone sheet hides the page under it; this is where to put the page back on close.
    if (!alreadyOpen) openContext.current.scrollY = window.scrollY;
    const href = hrefWithTask(here.pathname, here.search, id, here.hash);
    if (alreadyOpen) {
      window.history.replaceState(null, "", href);
    } else {
      window.history.pushState(null, "", href);
      pushedRef.current = true;
      openSearchRef.current = here.search;
    }
  }, [router]);

  const closeTask = useCallback(() => {
    const here = currentLocation();
    const params = new URLSearchParams(here.search);
    if (!params.has(TASK_PARAM) && !params.has(LEGACY_EXPAND_PARAM)) return;
    // Back only when the page's own query is unchanged since the push; filters picked while the
    // panel was open (Tasks writes them onto the panel's entry) would otherwise be lost.
    const mode = panelCloseMode(openSearchRef.current, here.search, pushedRef.current);
    pushedRef.current = false;
    openSearchRef.current = null;
    if (mode === "back") {
      window.history.back();
    } else {
      window.history.replaceState(null, "", hrefWithTask(here.pathname, here.search, null, here.hash));
    }
    if (changedRef.current) {
      changedRef.current = false;
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
      router.refresh();
    }
  }, [router]);

  const seedTasks = useCallback((tasks: TaskWithImplementation[]) => {
    for (const task of tasks) seeds.current.set(task.id, task);
  }, []);

  const subscribe = useCallback((events: TaskPanelEvents) => {
    listeners.current.add(events);
    return () => {
      listeners.current.delete(events);
    };
  }, []);

  const value = useMemo<TaskPanelContextValue>(
    () => ({
      openTask,
      closeTask,
      seedTasks,
      subscribe,
      getSeed: (taskId) => seeds.current.get(taskId) ?? null,
      getSeedList: () => Array.from(seeds.current.values()),
      loadCommitments: () => {
        if (!commitmentsRef.current) {
          commitmentsRef.current = fetch("/api/commitments?include_done=true", { cache: "no-store" })
            .then((response) => (response.ok ? response.json() : []))
            .then((rows: unknown) => (Array.isArray(rows) ? (rows as CommitmentSummary[]) : []))
            .catch(() => {
              commitmentsRef.current = null;
              return [];
            });
        }
        return commitmentsRef.current;
      },
      emitUpdated: (taskId, updates) => {
        const seed = seeds.current.get(taskId);
        if (seed) seeds.current.set(taskId, { ...seed, ...updates } as TaskWithImplementation);
        listeners.current.forEach((listener) => listener.onTaskUpdated?.(taskId, updates));
        scheduleRefresh();
      },
      emitDeleted: (taskId) => {
        seeds.current.delete(taskId);
        listeners.current.forEach((listener) => listener.onTaskDeleted?.(taskId));
        scheduleRefresh();
      },
      emitDatesChanged: (changes) => {
        listeners.current.forEach((listener) => listener.onDatesChanged?.(changes));
        scheduleRefresh();
      },
      // The checklist's own save already scheduled the refresh (markChanged); this only tells the page.
      emitChecklistChanged: (taskId, rows) => {
        listeners.current.forEach((listener) => listener.onChecklistChanged?.(taskId, rows));
      },
      markChanged: () => scheduleRefresh(),
      getOpenContext: () => openContext.current,
      openedHere: () => Date.now() - openedAt.current < 1500,
    }),
    [openTask, closeTask, seedTasks, subscribe, scheduleRefresh]
  );

  // Widths start from the cookies the server read; a resize updates them here too,
  // because the layout's props don't re-render on client navigation.
  const [knownWidths, setKnownWidths] = useState<PanelWidths>(widths);
  // The preview's panel beside the week says itself whether it went back to its automatic width; a save from
  // Today's own panel (the same remembered width) is read as on a fresh page.
  const [inlineAuto, setInlineAuto] = useState(() => inlineWidthStartsAuto(widths.today, "today"));
  const saveKnownWidth = useCallback((screen: keyof PanelWidths, width: number, auto?: boolean) => {
    setKnownWidths((current) => ({ ...current, [screen]: width }));
    if (screen === "today") setInlineAuto(auto ?? inlineWidthStartsAuto(width, "today"));
  }, []);
  // The sample week's panel saves nothing, but a width picked there lasts while the app stays loaded (closed and
  // opened again, another scope), as the real panel's does. Kept apart from the real widths.
  const [sampleWidth, setSampleWidth] = useState<{ width: number; auto: boolean } | null>(null);
  const widthsValue = useMemo(
    () => ({ known: knownWidths, save: saveKnownWidth, inlineAuto, sample: sampleWidth, saveSample: setSampleWidth }),
    [knownWidths, saveKnownWidth, inlineAuto, sampleWidth]
  );

  return (
    <TaskPanelContext.Provider value={value}>
      <PanelWidthsContext.Provider value={widthsValue}>
        {children}
        {/* useSearchParams needs a Suspense boundary on static pages; dynamic pages render it on the server. */}
        <Suspense fallback={null}>
          <TaskPanelHost />
        </Suspense>
      </PanelWidthsContext.Provider>
    </TaskPanelContext.Provider>
  );
}

function usePanelWidths() {
  const ctx = useContext(PanelWidthsContext);
  if (!ctx) throw new Error("usePanelWidths must be used inside TaskPanelProvider");
  return ctx;
}

function TaskPanelHost() {
  const params = useSearchParams();
  const pathname = usePathname() ?? "/";
  const taskId = taskIdFromParams(params, pathname);
  const screen = panelScreenForPath(pathname);
  const { known, save } = usePanelWidths();
  const saveWidth = useCallback((width: number) => save(screen, width), [save, screen]);

  // The old Tasks link (?expand=<id>) becomes ?task=<id>, so closing the panel can't reopen it.
  const legacy = params?.get(LEGACY_EXPAND_PARAM) ?? null;
  const direct = params?.get(TASK_PARAM) ?? null;
  useEffect(() => {
    if (taskId && legacy && !direct) {
      const here = currentLocation();
      window.history.replaceState(null, "", hrefWithTask(here.pathname, here.search, taskId, here.hash));
    }
  }, [taskId, legacy, direct]);

  // The Today preview draws the panel itself, beside its week (InlineTaskPanel).
  if (panelDocksInPage(pathname)) return null;
  if (!taskId) return null;
  return <TaskPanel key={screen} taskId={taskId} screen={screen} initialWidth={known[screen]} onWidthSaved={saveWidth} />;
}

/**
 * The same panel, drawn by the page beside its own list (baseline-redesign-v2
 * Slice B: the Today preview, as in the design's today-panel.png). The URL is
 * still the state (`?task=`, Back, links); the task it shows is resolved here
 * exactly as the host resolves it, so the sample week (`?sample=1`) never
 * mounts a real task.
 */
export function InlineTaskPanel() {
  const params = useSearchParams();
  const pathname = usePathname() ?? "/";
  const taskId = taskIdFromParams(params, pathname);
  const screen = panelScreenForPath(pathname);
  const { known, save, inlineAuto } = usePanelWidths();
  const saveWidth = useCallback((width: number, auto?: boolean) => save(screen, width, Boolean(auto)), [save, screen]);
  if (!panelDocksInPage(pathname)) return null;
  if (!taskId) return null;
  return <TaskPanel key={screen} taskId={taskId} screen={screen} initialWidth={known[screen]} initialAuto={inlineAuto} onWidthSaved={saveWidth} layout="inline" />;
}

/**
 * The same panel frame for a page that runs its own made-up tasks (the Today
 * preview's sample week): its own state and body, no `?task`, no record read
 * and no save (the real editor body is never mounted; see LocalPanel).
 */
export function LocalTaskPanel({ itemId, local }: { itemId: string; local: LocalPanel }) {
  const { known, inlineAuto, sample, saveSample } = usePanelWidths();
  // The sample saves nothing, its width included: a width picked here is held by the provider (page memory), so it
  // survives the panel closing and opening again, until the app is reloaded.
  const width = sample ? sample.width : known.today;
  const auto = sample ? sample.auto : inlineAuto;
  const saveWidth = useCallback((next: number, nextAuto?: boolean) => saveSample({ width: next, auto: Boolean(nextAuto) }), [saveSample]);
  return <TaskPanel key="local" taskId={itemId} screen="today" initialWidth={width} initialAuto={auto} onWidthSaved={saveWidth} layout="inline" local={local} />;
}
