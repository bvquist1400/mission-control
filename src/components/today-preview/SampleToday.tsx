"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import Link from "next/link";
import { colorPairCss } from "@/lib/project-colors";
import type { TaskScope } from "@/lib/personal-exclusion";
import { addDateOnlyDays } from "@/lib/today/week-board";
import { lateCopyLabel } from "@/lib/today/today-board";
import {
  currentBoardHref,
  deadlineLabel,
  previewColumnHead,
  previewGridTracks,
  previewHref,
  progressTicks,
  weekPickerLabel,
} from "@/lib/today/today-preview";
import {
  SAMPLE_MEETINGS,
  SAMPLE_NOW_ISO,
  SAMPLE_PROJECTS,
  SAMPLE_TODAY,
  SAMPLE_WEEK_START,
  initialSampleState,
  isLate,
  sampleDayOf,
  sampleDueAt,
  sampleInScope,
  sampleReducer,
  shortDay,
  type SampleTask,
} from "@/lib/today/today-preview-sample";
import { PreviewBoard, PREVIEW_ICONS, focusAddControl, type BoardQuickAdd, type Drawer, type PreviewBoardView } from "@/components/today-preview/PreviewBoard";
import type { PreviewItem } from "@/components/today-preview/PreviewCard";
import { PreviewHero } from "@/components/today-preview/PreviewHero";
import { SampleTaskSheet } from "@/components/today-preview/SampleTaskSheet";
import { PREVIEW_ADD_TASK_EVENT } from "@/components/today-preview/PreviewHead";
import { LocalTaskPanel } from "@/components/tasks/panel/TaskPanelProvider";
import { SAMPLE_PANEL_CLOSED, canQuickAdd, dayToOpen, previewStepDay, samplePanelReducer, type DayBounds } from "@/lib/today/today-preview-nav";
import { usePreviewDay } from "@/components/today-preview/usePreviewDay";
import "@/components/today-preview/today-preview.css";

const NOW = new Date(SAMPLE_NOW_ISO);
/** The sample is one fixed week: day links and ‹ › stay inside it. */
const SAMPLE_BOUNDS: DayBounds = { start: SAMPLE_WEEK_START, end: addDateOnlyDays(SAMPLE_WEEK_START, 6) };

/**
 * The labelled sample week (`/preview/today?sample=1`): the planning idea on
 * made-up tasks. Drag Tuesday's export check to Wednesday, or pick "Plan for"
 * in its sheet: it still says "Due Thu", nothing after it moves, and Undo
 * puts it back. Everything lives in this page's memory (the reducer in
 * `today-preview-sample.ts`): no network, no storage, no real task.
 */
export function SampleToday({ mode, phoneHint = false }: { mode: TaskScope; phoneHint?: boolean }) {
  const [state, dispatch] = useReducer(sampleReducer, undefined, initialSampleState);
  const { view: shownView, goToDay, backToWeek } = usePreviewDay({ phoneHint, todayDate: SAMPLE_TODAY, bounds: SAMPLE_BOUNDS });
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [expandedDone, setExpandedDone] = useState<Set<string>>(() => new Set());
  // The panel's task: page memory only (never `?task`, so no real task is ever mounted for it).
  const [panel, panelDispatch] = useReducer(samplePanelReducer, SAMPLE_PANEL_CLOSED);
  const selected = panel.open;
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropDate, setDropDate] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  // Quick add (Slice C): the open day's line. A sample add goes into this page's memory only (the reducer).
  const [quickDate, setQuickDate] = useState<string | null>(null);
  const addCount = useRef(0);

  // "Add task" in the top bar: today's quick add (the sample saves nothing; the line says so).
  const [topAdd, setTopAdd] = useState(0);
  useEffect(() => {
    const onAdd = () => {
      setInfo(null);
      setQuickDate(SAMPLE_TODAY);
      setTopAdd((count) => count + 1);
    };
    window.addEventListener(PREVIEW_ADD_TASK_EVENT, onAdd);
    return () => window.removeEventListener(PREVIEW_ADD_TASK_EVENT, onAdd);
  }, []);

  const tasks = state.tasks.filter((task) => sampleInScope(task, mode));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const shownIds = useMemo(() => state.tasks.filter((task) => sampleInScope(task, mode)).map((task) => task.id), [state.tasks, mode]);
  useEffect(() => {
    panelDispatch({ type: "visible", ids: shownIds });
  }, [shownIds]);
  const viewDay = shownView.day ?? dayToOpen(SAMPLE_WEEK_START, SAMPLE_TODAY);
  // The top bar's add on a phone's Day view of another day: show today, where its line opens.
  const awayFromToday = shownView.mode === "day" && viewDay !== SAMPLE_TODAY;
  useEffect(() => {
    if (topAdd > 0 && awayFromToday) goToDay(SAMPLE_TODAY);
    // Only for a new top bar add, not every day change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topAdd]);

  const quickAdd: BoardQuickAdd = {
    date: quickDate,
    sample: true,
    onOpen: (date) => {
      setInfo(null);
      setQuickDate(date);
    },
    onSubmit: (date, title) => {
      addCount.current += 1;
      dispatch({ type: "add", title, date, scope: mode, id: `s-new-${addCount.current}` });
      setQuickDate(null);
      focusAddControl(date);
      return true;
    },
    onCancel: (date, reason) => {
      setQuickDate((current) => (current === date ? null : current));
      if (reason === "escape") focusAddControl(date);
    },
  };

  const itemOf = (task: SampleTask, columnDate: string): PreviewItem => ({
    id: task.id,
    title: task.title,
    project: { name: SAMPLE_PROJECTS[task.project].name, swatch: colorPairCss(SAMPLE_PROJECTS[task.project]) },
    label: task.waiting ? null : deadlineLabel({ columnDate, dueAt: sampleDueAt(task), todayDate: SAMPLE_TODAY, now: NOW, done: Boolean(task.done) }),
    ticks: progressTicks(task.steps.map((step) => ({ is_done: step.done }))),
    done: Boolean(task.done),
    canComplete: !task.waiting,
    open: selected === task.id,
    note: task.waiting ? `Waiting · due ${shortDay(task.due)}` : null,
  });

  const late = tasks.filter((task) => isLate(task));
  const onBoard = tasks.filter((task) => !task.waiting && !isLate(task));
  const days = Array.from({ length: 7 }, (_, index) => addDateOnlyDays(SAMPLE_WEEK_START, index));
  const view: PreviewBoardView = {
    weekStart: SAMPLE_WEEK_START,
    todayDate: SAMPLE_TODAY,
    tracks: previewGridTracks(SAMPLE_WEEK_START, SAMPLE_TODAY),
    weekLabel: weekPickerLabel(SAMPLE_WEEK_START),
    isCurrentWeek: true,
    lane: [],
    overdue: late.map((task) => itemOf(task, SAMPLE_TODAY)),
    waiting: tasks.filter((task) => task.waiting).map((task) => itemOf(task, SAMPLE_TODAY)),
    days: days.map((date) => {
      const here = onBoard.filter((task) => sampleDayOf(task) === date);
      const open = here.filter((task) => !task.done);
      return {
        date,
        head: previewColumnHead(date, SAMPLE_TODAY, open.length),
        cards: open.map((task) => itemOf(task, date)),
        done: here.filter((task) => task.done).map((task) => itemOf(task, date)),
        late: late
          .filter((task) => task.due === date)
          .map((task) => ({ id: task.id, title: task.title, tag: "Overdue ↗", label: lateCopyLabel(task.title, sampleDueAt(task), SAMPLE_TODAY), kind: "late" as const })),
        history: [],
        running: [],
        canAdd: canQuickAdd(date, SAMPLE_TODAY),
      };
    }),
  };

  const selectedTask = selected ? byId.get(selected) ?? null : null;

  // The toolbar's note (the last change and its Undo); the panel repeats it, so it stays in reach under the sheet.
  const noticeNode = (where: "page" | "panel") =>
    state.message || info ? (
      <div className="btp-note" role={where === "page" ? "status" : undefined} data-where={where}>
        <span>{state.message ?? info}</span>
        {state.message && state.undo ? (
          <button type="button" onClick={() => dispatch({ type: "undo" })}>
            Undo
          </button>
        ) : (
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => {
              dispatch({ type: "dismiss" });
              setInfo(null);
            }}
          >
            {PREVIEW_ICONS.close}
          </button>
        )}
      </div>
    ) : null;

  return (
    <div className="btp" data-preview="sample">
      <PreviewHero todayDate={SAMPLE_TODAY} meetings={SAMPLE_MEETINGS} fixedNowMs={NOW.getTime()} />
      <PreviewBoard
        view={view}
        mode={shownView.mode}
        day={viewDay}
        drawer={drawer}
        expandedDone={expandedDone}
        panelOpen={Boolean(selectedTask)}
        onDrawer={setDrawer}
        onMode={(next) => {
          if (next === shownView.mode) return;
          if (next === "day") goToDay(viewDay);
          else backToWeek();
        }}
        onDay={goToDay}
        dayNav={{
          onPrev: previewStepDay(viewDay, "prev", SAMPLE_BOUNDS) ? () => goToDay(previewStepDay(viewDay, "prev", SAMPLE_BOUNDS) as string) : undefined,
          onNext: previewStepDay(viewDay, "next", SAMPLE_BOUNDS) ? () => goToDay(previewStepDay(viewDay, "next", SAMPLE_BOUNDS) as string) : undefined,
        }}
        onOpen={(id) => {
          panelDispatch({ type: "open", id, at: Date.now(), scrollY: window.scrollY });
        }}
        onToggleDone={(id) => {
          dispatch({ type: "toggleDone", id });
          setInfo(null);
        }}
        quickAdd={quickAdd}
        onToggleFold={(date) =>
          setExpandedDone((current) => {
            const next = new Set(current);
            if (next.has(date)) next.delete(date);
            else next.add(date);
            return next;
          })
        }
        pager={{}}
        sampleTag={<span className="btp-sampletag">Sample week · nothing is saved</span>}
        plan={{
          dragId,
          dropDate,
          onDragStart: (id) => setDragId(id),
          onDragEnd: () => {
            setDragId(null);
            setDropDate(null);
          },
          onDragOver: (date) => setDropDate(date),
          onDrop: (id, date) => {
            dispatch({ type: "plan", id, date });
            setInfo(null);
            setDragId(null);
            setDropDate(null);
          },
        }}
        notice={noticeNode("page")}
        panel={
          selectedTask ? (
            <LocalTaskPanel
              itemId={selectedTask.id}
              local={{
                onOpen: (id) => panelDispatch({ type: "open", id, at: Date.now(), scrollY: window.scrollY }),
                onClose: () => panelDispatch({ type: "close" }),
                openedHere: true,
                scrollY: panel.scrollY,
                label: "Sample task",
                body: (headingRef) => <SampleTaskSheet task={selectedTask} dispatch={dispatch} headingRef={headingRef} notice={noticeNode("panel")} />,
              }}
            />
          ) : null
        }
      />
      <footer className="btp-bottom">
        <span>Sample week · {weekPickerLabel(SAMPLE_WEEK_START)}, 2026 · made-up tasks, nothing is saved</span>
        <div className="btp-fl">
          <span className="btp-widehint">Drag to plan · Esc to close</span>
          <button
            type="button"
            onClick={() => {
              dispatch({ type: "reset" });
              panelDispatch({ type: "close" });
              setQuickDate(null);
              setInfo(null);
            }}
          >
            Reset sample
          </button>
          <Link href={previewHref(mode)}>Use my tasks</Link>
          <Link href={currentBoardHref(mode)}>Back to the current board</Link>
        </div>
      </footer>
    </div>
  );
}
