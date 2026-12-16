"use client";

import { useEffect, useId, type DragEvent, type ReactNode } from "react";
import { doneFold, previewDayLabel, previewLongDayLabel, type PreviewColumnHead } from "@/lib/today/today-preview";
import { PreviewCard, PreviewRow, type PlanDrag, type PreviewItem } from "@/components/today-preview/PreviewCard";

/** A faded copy: an overdue task on its original day, or (past weeks) a missed or moved one. It only opens the task. */
export interface FadedItem {
  id: string;
  title: string;
  /** "Overdue ↗", "Missed", "Moved to Wed 16". */
  tag: string;
  /** The accessible name ("Send the export: late, was due Mon. The task is in Overdue."). */
  label: string;
  kind: "late" | "missed" | "moved";
}

export interface PreviewDayView {
  date: string;
  head: PreviewColumnHead;
  cards: PreviewItem[];
  done: PreviewItem[];
  late: FadedItem[];
  history: FadedItem[];
  /** Multi-day tasks running through the day (the lane shows them on the week). */
  running: PreviewItem[];
  canAdd: boolean;
}

export interface PreviewLaneView {
  item: PreviewItem;
  startCol: number;
  endCol: number;
}

export interface PreviewBoardView {
  weekStart: string;
  todayDate: string;
  /** CSS grid tracks for Mon–Fri (widths from the date). */
  tracks: string;
  /** Mon … Sun. */
  days: PreviewDayView[];
  lane: PreviewLaneView[];
  overdue: PreviewItem[];
  waiting: PreviewItem[];
  weekLabel: string;
  isCurrentWeek: boolean;
}

/** The sample week's drag-to-plan (the real preview never passes it). */
export interface BoardPlan {
  dragId: string | null;
  dropDate: string | null;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onDragOver: (date: string) => void;
  onDrop: (id: string, date: string) => void;
}

export type BoardMode = "week" | "day";
export type Drawer = "overdue" | "waiting" | null;

const svg = (d: string, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const ICON = {
  check: svg("M4 10l4 4 8-9", 14),
  plus: svg("M10 4v12M4 10h12", 15),
  next: svg("M8 5l5 5-5 5"),
  prev: svg("M12 5l-5 5 5 5"),
  close: svg("M5 5l10 10M15 5L5 15"),
  calendar: svg("M3 5h14v12H3zM6 3v4m8-4v4M3 9h14", 15),
  down: svg("M5 8l5 5 5-5", 14),
};
export { ICON as PREVIEW_ICONS };

function anyLayerOpen(): boolean {
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"], [role="dialog"][aria-modal="false"], header [aria-expanded="true"]'));
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/**
 * The preview's board (reference mock/today.html): the toolbar (week picker,
 * Overdue and Waiting counts, Week / Day), the Overdue / Waiting lists, and
 * either the week (Mon–Fri side by side, today wider and tinted, the
 * multi-day lane, the weekend row) or one day as a list. Presentational:
 * the real preview and the sample week hand it the same view model and
 * their own handlers. Only the sample hands it `plan` (drag to plan).
 */
export function PreviewBoard({
  view,
  mode,
  day,
  drawer,
  expandedDone,
  panelOpen,
  onDrawer,
  onMode,
  onDay,
  onOpen,
  onToggleDone,
  onAdd,
  onToggleFold,
  pager,
  sampleTag,
  notice,
  waitingExtra,
  loading,
  plan,
}: {
  view: PreviewBoardView;
  mode: BoardMode;
  /** The Day view's day. */
  day: string;
  drawer: Drawer;
  expandedDone: ReadonlySet<string>;
  /** The task editor is open (it owns Esc then). */
  panelOpen: boolean;
  onDrawer: (drawer: Drawer) => void;
  onMode: (mode: BoardMode) => void;
  onDay: (date: string) => void;
  onOpen: (id: string) => void;
  onToggleDone?: (id: string) => void;
  onAdd?: (date: string) => void;
  onToggleFold: (date: string) => void;
  pager: { onPrev?: () => void; onNext?: () => void; onThisWeek?: () => void };
  sampleTag?: ReactNode;
  notice?: ReactNode;
  waitingExtra?: ReactNode;
  loading?: boolean;
  plan?: BoardPlan;
}) {
  const drawerId = useId();
  const dayIndex = Math.max(0, view.days.findIndex((item) => item.date === day));

  // Esc: the Overdue / Waiting list first, then the Day view back to the week (never while a field, a dialog or the editor has it).
  useEffect(() => {
    if (!drawer && mode === "week") return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || isTyping(event.target) || anyLayerOpen() || panelOpen) return;
      if (drawer) {
        event.preventDefault();
        onDrawer(null);
        document.querySelector<HTMLElement>(`[data-queue="${drawer}"]`)?.focus();
      } else if (mode === "day") {
        event.preventDefault();
        onMode("week");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer, mode, panelOpen, onDrawer, onMode]);

  const planFor = (item: PreviewItem): PlanDrag | undefined =>
    plan ? { onDragStart: plan.onDragStart, onDragEnd: plan.onDragEnd, dragging: plan.dragId === item.id } : undefined;

  const dropProps = (date: string, enabled: boolean) =>
    plan && enabled
      ? {
          "data-drop": plan.dropDate === date && plan.dragId ? "" : undefined,
          onDragOver: (event: DragEvent) => {
            if (!plan.dragId) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            plan.onDragOver(date);
          },
          onDrop: (event: DragEvent) => {
            event.preventDefault();
            const id = event.dataTransfer.getData("text/plain") || plan.dragId;
            if (id) plan.onDrop(id, date);
          },
        }
      : {};

  const faded = (item: FadedItem) => (
    <button key={`${item.kind}-${item.id}`} type="button" className="btp-faded" data-kind={item.kind} aria-label={item.label} onClick={() => onOpen(item.id)}>
      {item.title}
      <span aria-hidden="true">{item.tag}</span>
    </button>
  );

  const addButton = (date: string) =>
    onAdd ? (
      <button type="button" className="btp-add" onClick={() => onAdd(date)} aria-label={`Add task for ${previewLongDayLabel(date)}`}>
        {ICON.plus}
        Add task
      </button>
    ) : null;

  const toolbar = (
    <div className="btp-tbar">
      {pager.onPrev || pager.onNext ? (
        <div className="btp-fl btp-weekpicker" role="group" aria-label="Week">
          <button type="button" onClick={pager.onPrev} disabled={!pager.onPrev} aria-label="Previous week">
            {ICON.prev}
          </button>
          {pager.onThisWeek ? (
            <button type="button" className="btp-range" onClick={pager.onThisWeek} aria-label={`${view.weekLabel}: back to this week`}>
              {ICON.calendar}
              {view.weekLabel}
            </button>
          ) : (
            <span className="btp-range btp-fl" style={{ gap: 6 }} aria-current="date">
              {ICON.calendar}
              {view.weekLabel}
            </span>
          )}
          <button type="button" onClick={pager.onNext} disabled={!pager.onNext} aria-label="Next week">
            {ICON.next}
          </button>
        </div>
      ) : (
        // The sample week is one fixed week: its range is a label, not a pager.
        <div className="btp-fl btp-weekpicker">
          <span className="btp-range btp-fl" style={{ gap: 6 }}>
            {ICON.calendar}
            {view.weekLabel}
          </span>
        </div>
      )}
      {!view.isCurrentWeek && pager.onThisWeek ? (
        <button type="button" className="btp-back" onClick={pager.onThisWeek}>
          Back to this week
        </button>
      ) : null}
      {sampleTag}
      <div className="btp-stretch" />
      <div className="btp-fl btp-queues">
        {(["overdue", "waiting"] as const).map((key) => {
          const count = key === "overdue" ? view.overdue.length : view.waiting.length;
          return (
            <button
              key={key}
              type="button"
              className="btp-queue"
              data-queue={key}
              data-late={key === "overdue" && count > 0 ? "" : undefined}
              aria-expanded={drawer === key}
              aria-controls={drawer === key ? drawerId : undefined}
              onClick={() => onDrawer(drawer === key ? null : key)}
            >
              {key === "overdue" ? "Overdue" : "Waiting"} <span className="btp-pillnum">{count}</span>
            </button>
          );
        })}
      </div>
      <div className="btp-seg" role="group" aria-label="View">
        {(["week", "day"] as const).map((key) => (
          <button key={key} type="button" aria-pressed={mode === key} onClick={() => onMode(key)}>
            {key === "week" ? "Week" : "Day"}
          </button>
        ))}
      </div>
    </div>
  );

  const queue = drawer ? (
    <section id={drawerId} className="btp-drawer" aria-labelledby={`${drawerId}-h`} data-task-list={drawer}>
      <div className="btp-section">
        <h2 id={`${drawerId}-h`}>{drawer === "overdue" ? "Overdue · oldest first" : "Waiting · on someone or something else"}</h2>
        <button type="button" className="btp-little" onClick={() => onDrawer(null)} aria-label={`Close ${drawer === "overdue" ? "Overdue" : "Waiting"}`}>
          {ICON.close}
        </button>
      </div>
      {(drawer === "overdue" ? view.overdue : view.waiting).length === 0 ? (
        <p className="btp-dim">{drawer === "overdue" ? "Nothing overdue." : "Nothing waiting."}</p>
      ) : (
        <ul className="btp-list">
          {(drawer === "overdue" ? view.overdue : view.waiting).map((item) => (
            <li key={item.id}>
              <PreviewRow item={item} onOpen={onOpen} onToggleDone={onToggleDone} showCircle={drawer === "overdue"} />
            </li>
          ))}
        </ul>
      )}
      {drawer === "waiting" ? waitingExtra : null}
    </section>
  ) : null;

  const week = (
    <div data-task-list="board">
      {view.lane.length > 0 ? (
        <section className="btp-lane" aria-label="Runs several days">
          <h2 className="btp-lane-h">Runs several days</h2>
          {view.lane.map(({ item, startCol, endCol }) => (
            <div key={item.id} className="btp-span" style={{ ["--btp-span" as string]: `${startCol + 1} / ${endCol + 2}` }}>
              <PreviewCard item={item} onOpen={onOpen} onToggleDone={onToggleDone} />
            </div>
          ))}
        </section>
      ) : null}
      <div className="btp-week">
        {view.days.slice(0, 5).map((column) => {
          const fold = doneFold(column.head.tense, column.done.length, expandedDone.has(column.date));
          const canDrop = column.head.tense !== "past";
          return (
            <section key={column.date} className="btp-col" data-tense={column.head.tense} aria-label={previewLongDayLabel(column.date)} {...dropProps(column.date, canDrop)}>
              <button
                type="button"
                className="btp-dh"
                onClick={() => onDay(column.date)}
                aria-label={`Open ${previewLongDayLabel(column.date)}${column.head.openText ? `, ${column.head.openText}` : ""}`}
              >
                <strong>
                  {column.head.heading} <b>{column.head.day}</b>
                </strong>
                <span>{column.head.openText ?? ""}</span>
              </button>
              {fold.kind === "folded" ? (
                <button type="button" className="btp-summary" aria-expanded={false} onClick={() => onToggleFold(column.date)}>
                  {ICON.check}
                  {fold.text}
                  {ICON.down}
                </button>
              ) : null}
              {column.late.map(faded)}
              {column.cards.map((item) => (
                <PreviewCard key={item.id} item={item} onOpen={onOpen} onToggleDone={onToggleDone} plan={planFor(item)} />
              ))}
              {fold.kind === "shown"
                ? column.done.map((item) => <PreviewCard key={item.id} item={item} onOpen={onOpen} onToggleDone={onToggleDone} />)
                : null}
              {column.history.map(faded)}
              {fold.kind === "shown" && fold.canFold ? (
                <button type="button" className="btp-summary" aria-expanded={true} onClick={() => onToggleFold(column.date)}>
                  Hide done
                </button>
              ) : null}
              {column.canAdd ? addButton(column.date) : null}
            </section>
          );
        })}
      </div>
      <div className="btp-weekend" role="group" aria-label="Weekend">
        {view.days.slice(5).map((weekendDay) => {
          const count = weekendDay.cards.length + weekendDay.running.length + weekendDay.done.length;
          return (
            <button key={weekendDay.date} type="button" onClick={() => onDay(weekendDay.date)} aria-label={`Open ${previewLongDayLabel(weekendDay.date)}, ${count} ${count === 1 ? "task" : "tasks"}`} {...dropProps(weekendDay.date, weekendDay.head.tense !== "past")}>
              <b>{previewDayLabel(weekendDay.date)}</b> {count} {count === 1 ? "task" : "tasks"} {ICON.next}
            </button>
          );
        })}
      </div>
    </div>
  );

  const shown = view.days[dayIndex];
  const dayRows = [...shown.running, ...shown.cards];
  const dayView = (
    <div>
      <div className="btp-days" role="group" aria-label="Days">
        {view.days.map((item) => (
          <button key={item.date} type="button" aria-pressed={item.date === shown.date} data-today={item.head.tense === "today" ? "" : undefined} onClick={() => onDay(item.date)} aria-label={previewLongDayLabel(item.date)}>
            {previewDayLabel(item.date).split(" ")[0]}
            <b>{item.head.day}</b>
          </button>
        ))}
      </div>
      <div className="btp-section">
        <h2>{shown.head.tense === "today" ? `Today · ${previewLongDayLabel(shown.date)}` : previewLongDayLabel(shown.date)}</h2>
        <span className="btp-label">{dayRows.length} open</span>
      </div>
      <div className="btp-white" data-task-list="board" {...dropProps(shown.date, shown.head.tense !== "past")}>
        {dayRows.length + shown.done.length === 0 ? <p className="btp-dim">Nothing planned</p> : null}
        <ul className="btp-list">
          {[...dayRows, ...shown.done].map((item) => (
            <li key={item.id}>
              <PreviewRow item={item} onOpen={onOpen} onToggleDone={onToggleDone} />
            </li>
          ))}
        </ul>
      </div>
      {shown.late.length + shown.history.length > 0 ? <div style={{ marginTop: 10 }}>{[...shown.late, ...shown.history].map(faded)}</div> : null}
      {shown.canAdd ? addButton(shown.date) : null}
    </div>
  );

  return (
    <>
      {toolbar}
      {notice}
      <div className="btp-layout" style={{ ["--btp-days" as string]: view.tracks }}>
        {queue}
        {loading ? (
          <p className="btp-note" role="status">
            Loading {view.weekLabel}…
          </p>
        ) : null}
        {mode === "week" ? week : dayView}
      </div>
    </>
  );
}
