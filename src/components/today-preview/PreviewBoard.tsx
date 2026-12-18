"use client";

import { useEffect, useId, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { doneFold, previewDayLabel, previewLongDayLabel, type PreviewColumnHead } from "@/lib/today/today-preview";
import { dayKeyAction } from "@/lib/today/today-day";
import { cardKeyTarget, previewBoardLayout } from "@/lib/today/today-preview-nav";
import { PreviewCard, PreviewRow, type PlanDrag, type PreviewItem } from "@/components/today-preview/PreviewCard";
import { QuickAddRow } from "@/components/today-preview/PreviewQuickAdd";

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
  /** The day the card belongs to (`laneReturnDay`): where focus goes when the panel closes and the card is gone. */
  day: string;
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

/** Drag to plan: the sample week's (page memory) and, since step 3, the real preview's (a plan PATCH with Undo). */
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

/**
 * Quick add on a day (Slice C): which day's line is open, and the page's handlers. The real preview saves
 * through the New Task form's own request; the sample week into its page memory (`sample`).
 */
export interface BoardQuickAdd {
  /** The day whose quick add line is open, or null. */
  date: string | null;
  sample?: boolean;
  busy?: boolean;
  error?: string | null;
  onOpen: (date: string) => void;
  /** Resolves true when the task was added (the page closes the line and puts focus back on the add control). */
  onSubmit: (date: string, title: string) => Promise<boolean> | boolean;
  onCancel: (date: string, reason: "escape" | "blur") => void;
}

/**
 * Puts focus on a day's add control after its quick add line closes (a save, Esc): at once if the line is
 * already gone, else on the first frame React has taken the line away and put the control back (an update made
 * after an awaited save can render after the next frame on a production build). It gives up after about half a
 * second, and never takes focus from something the person has moved to meanwhile: a pending try goes ahead only
 * while focus is on the page itself or still in this day's own closing line, and is dropped for good once focus
 * is anywhere else (another day's line included) or another day's line has opened.
 */
export function focusAddControl(date: string, frames = 30): void {
  const day = CSS.escape(date);
  const attempt = (left: number) => {
    const active = document.activeElement;
    const free = !active || active === document.body || Boolean(active.closest(`[data-add-form="${day}"]`));
    if (!free) return;
    // Another day's quick add line is open: that interaction owns focus, even before its name box has taken it.
    const otherLine = Array.from(document.querySelectorAll("[data-add-form]")).some((form) => form.getAttribute("data-add-form") !== date);
    if (otherLine) return;
    const lineOpen = Boolean(document.querySelector(`[data-add-form="${day}"]`));
    const control = lineOpen ? undefined : Array.from(document.querySelectorAll<HTMLElement>(`[data-add-day="${day}"]`)).find((element) => element.getClientRects().length > 0);
    if (control) control.focus();
    else if (left > 0) window.requestAnimationFrame(() => attempt(left - 1));
  };
  attempt(frames);
}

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

/** The control a card or row takes focus on (its title). */
function cardControl(card: Element | null | undefined): HTMLElement | null {
  return card?.querySelector<HTMLElement>(".btp-title") ?? null;
}

/**
 * ↑ / ↓ between the cards of the list that has focus (the week, the grouped
 * rows, a day, Overdue, Waiting), in the order they are shown; only shown
 * copies count (the week and its grouped rows are both in the page, one hidden).
 */
function moveCardFocus(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  // With the task panel open, ↑ / ↓ are the panel's (they open the previous / next task).
  if (document.querySelector(".tp-panel")) return;
  const target = event.target as HTMLElement;
  if (!target.classList.contains("btp-title")) return;
  const card = target.closest("[data-task-open]");
  const list = target.closest("[data-task-list]");
  if (!card || !list) return;
  const shown = Array.from(list.querySelectorAll("[data-task-open]")).filter((el) => el.getClientRects().length > 0);
  const order = shown.map((el) => el.getAttribute("data-task-open") ?? "");
  const next = cardKeyTarget(order, card.getAttribute("data-task-open"), event.key);
  event.preventDefault();
  if (!next) return;
  const nextCard = shown[order.indexOf(next)];
  const control = cardControl(nextCard);
  control?.focus();
  control?.scrollIntoView({ block: "nearest" });
}

/**
 * The preview's board (reference mock/today.html): the toolbar (week picker,
 * Overdue and Waiting counts, Week / Day), the Overdue / Waiting lists, and
 * either the week (Mon–Fri side by side, today wider and tinted, the
 * multi-day lane, the weekend row) or one day as a list. Presentational:
 * the real preview and the sample week hand it the same view model and
 * their own handlers. Both hand it `plan` (drag to plan): the sample into page
 * memory, the real preview as a plan-only save (step 3), with `cardMenu`
 * ("Plan for…") and `dragOverdue` (an Overdue row dropped on a day asks for a
 * new due date).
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
  dayNav,
  sampleTag,
  notice,
  waitingExtra,
  loading,
  plan,
  panel,
  quickAdd,
  cardMenu,
  dragOverdue = false,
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
  /** The Day view's ‹ day › (today-phone.png); a missing side is the end of what can be shown. */
  dayNav?: { onPrev?: () => void; onNext?: () => void };
  sampleTag?: ReactNode;
  notice?: ReactNode;
  waitingExtra?: ReactNode;
  loading?: boolean;
  plan?: BoardPlan;
  /** The task panel, drawn beside the board (today-panel.png). */
  panel?: ReactNode;
  /** Quick add on a day (Slice C); without it "Add task" calls `onAdd`. */
  quickAdd?: BoardQuickAdd;
  /** "Plan for…" on a card or row (step 3, real tasks only): null for none (done, multi-day, waiting). */
  cardMenu?: (item: PreviewItem) => ReactNode;
  /** Overdue rows can be dragged onto a day (step 3: the drop asks for a new due date). */
  dragOverdue?: boolean;
}) {
  const drawerId = useId();
  const dayIndex = Math.max(0, view.days.findIndex((item) => item.date === day));
  const layout = previewBoardLayout({ mode, panelOpen });

  // ← / → step through the days in the Day view (as on the current board's day list); never from a field,
  // a dialog or the task panel (its grip takes ← / →).
  useEffect(() => {
    if (mode !== "day" || !dayNav) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest(".tp-panel, .btp-sheet, [role='dialog']")) return;
      const action = dayKeyAction(event, { typing: isTyping(event.target), dialogOpen: anyLayerOpen(), panelOpen });
      const go = action === "prev" ? dayNav?.onPrev : action === "next" ? dayNav?.onNext : undefined;
      if (!go) return;
      event.preventDefault();
      go();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, dayNav, panelOpen]);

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
    <button
      key={`${item.kind}-${item.id}`}
      type="button"
      className="btp-faded"
      data-kind={item.kind}
      data-overdue-copy={item.kind === "late" ? item.id : undefined}
      aria-label={item.label}
      onClick={() => onOpen(item.id)}
    >
      {item.title}
      <span aria-hidden="true">{item.tag}</span>
    </button>
  );

  const quickRow = (date: string) =>
    quickAdd && quickAdd.date === date ? (
      <QuickAddRow
        key={`qadd-${date}`}
        date={date}
        sample={quickAdd.sample}
        busy={quickAdd.busy}
        error={quickAdd.error}
        onSubmit={(title) => quickAdd.onSubmit(date, title)}
        onCancel={(reason) => quickAdd.onCancel(date, reason)}
      />
    ) : null;

  const openAdd = quickAdd ? quickAdd.onOpen : onAdd;
  const addButton = (date: string) =>
    quickAdd && quickAdd.date === date
      ? quickRow(date)
      : openAdd ? (
          <button type="button" className="btp-add" data-add-day={date} onClick={() => openAdd(date)} aria-label={`Add task for ${previewLongDayLabel(date)}`}>
            {ICON.plus}
            Add task
          </button>
        ) : null;

  const shownDay = view.days[dayIndex];
  const toolbar = (
    <div className="btp-tbar" data-mode={mode}>
      {mode === "day" && dayNav ? (
        <div className="btp-fl btp-weekpicker btp-daypicker" role="group" aria-label="Day">
          <button type="button" onClick={dayNav.onPrev} disabled={!dayNav.onPrev} aria-label="Previous day">
            {ICON.prev}
          </button>
          <span className="btp-range btp-fl" aria-live="polite">
            <span className="btp-sr">Showing </span>
            {previewDayLabel(shownDay.date)}
          </span>
          <button type="button" onClick={dayNav.onNext} disabled={!dayNav.onNext} aria-label="Next day">
            {ICON.next}
          </button>
        </div>
      ) : pager.onPrev || pager.onNext ? (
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
        <ul className="btp-list" onKeyDown={moveCardFocus}>
          {(drawer === "overdue" ? view.overdue : view.waiting).map((item) => (
            <li key={item.id}>
              <PreviewRow
                item={item}
                onOpen={onOpen}
                onToggleDone={onToggleDone}
                showCircle={drawer === "overdue"}
                plan={drawer === "overdue" && dragOverdue ? planFor(item) : undefined}
                menu={drawer === "overdue" ? cardMenu?.(item) : undefined}
              />
            </li>
          ))}
        </ul>
      )}
      {drawer === "waiting" ? waitingExtra : null}
    </section>
  ) : null;

  const week = (
    <div className="btp-weekview" data-task-list="board" onKeyDown={moveCardFocus}>
      {view.lane.length > 0 ? (
        <section className="btp-lane" aria-label="Runs several days">
          <h2 className="btp-lane-h">Runs several days</h2>
          {view.lane.map(({ item, startCol, endCol, day }) => (
            <div key={item.id} className="btp-span" data-day={day} style={{ ["--btp-span" as string]: `${startCol + 1} / ${endCol + 2}` }}>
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
            <section key={column.date} className="btp-col" data-day={column.date} data-tense={column.head.tense} aria-label={previewLongDayLabel(column.date)} {...dropProps(column.date, canDrop)}>
              <button
                type="button"
                className="btp-dh"
                data-day-head={column.date}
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
                <PreviewCard key={item.id} item={item} onOpen={onOpen} onToggleDone={onToggleDone} plan={planFor(item)} menu={cardMenu?.(item)} />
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
            <span key={weekendDay.date} className="btp-wkday" data-day={weekendDay.date}>
              <button type="button" data-day-head={weekendDay.date} onClick={() => onDay(weekendDay.date)} aria-label={`Open ${previewLongDayLabel(weekendDay.date)}, ${count} ${count === 1 ? "task" : "tasks"}`} {...dropProps(weekendDay.date, weekendDay.head.tense !== "past")}>
                <b>{previewDayLabel(weekendDay.date)}</b> {count} {count === 1 ? "task" : "tasks"} {ICON.next}
              </button>
              {weekendDay.canAdd && openAdd ? (
                <button
                  type="button"
                  className="btp-wkadd"
                  data-add-day={weekendDay.date}
                  aria-expanded={quickAdd ? quickAdd.date === weekendDay.date : undefined}
                  onClick={() => openAdd(weekendDay.date)}
                  aria-label={`Add task for ${previewLongDayLabel(weekendDay.date)}`}
                  title={`Add task for ${previewLongDayLabel(weekendDay.date)}`}
                >
                  {ICON.plus}
                </button>
              ) : null}
            </span>
          );
        })}
      </div>
      {view.days.slice(5).map((weekendDay) => quickRow(weekendDay.date))}
    </div>
  );

  // With the panel open the week becomes grouped rows by day (today-panel.png). Both are in the page;
  // the CSS shows the columns again when the board's own width has room for them.
  const groupedRows = (
    <div className="btp-mini" data-task-list="board" onKeyDown={moveCardFocus}>
      {view.lane.length > 0 ? (
        <section aria-labelledby={`${drawerId}-lane`}>
          <h2 id={`${drawerId}-lane`} className="btp-mini-h">
            Runs several days
          </h2>
          <ul className="btp-white btp-list">
            {view.lane.map(({ item, day }) => (
              <li key={item.id} data-day={day}>
                <PreviewRow item={item} onOpen={onOpen} onToggleDone={onToggleDone} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {view.days.map((column) => {
        const items = [...column.cards, ...column.done];
        const openIds = new Set(column.cards.map((item) => item.id));
        if (items.length === 0) return null;
        return (
          <section key={column.date} data-day={column.date} aria-labelledby={`${drawerId}-${column.date}`}>
            <h2 id={`${drawerId}-${column.date}`} className="btp-mini-h">
              {previewLongDayLabel(column.date)}
              {column.head.tense === "today" ? <span className="btp-mini-today"> · Today</span> : null}
            </h2>
            <ul className="btp-white btp-list">
              {items.map((item) => (
                <li key={item.id}>
                  <PreviewRow item={item} onOpen={onOpen} onToggleDone={onToggleDone} menu={openIds.has(item.id) ? cardMenu?.(item) : undefined} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );

  const shown = shownDay;
  const dayRows = [...shown.running, ...shown.cards];
  const dayView = (
    <div data-day={shown.date}>
      <div className="btp-days" role="group" aria-label="Days">
        {view.days.map((item) => (
          <button
            key={item.date}
            type="button"
            data-day-head={item.date}
            aria-pressed={item.date === shown.date}
            data-today={item.head.tense === "today" ? "" : undefined}
            onClick={() => onDay(item.date)}
            aria-label={`${previewLongDayLabel(item.date)}${item.head.tense === "today" ? ", today" : ""}`}
          >
            {previewDayLabel(item.date).split(" ")[0]}
            <b>{item.head.day}</b>
          </button>
        ))}
      </div>
      <div className="btp-section">
        <h2>{shown.head.tense === "today" ? `Today · ${previewLongDayLabel(shown.date)}` : previewLongDayLabel(shown.date)}</h2>
        <span className="btp-label">{dayRows.length} open</span>
      </div>
      <div className="btp-white" data-task-list="board" onKeyDown={moveCardFocus} {...dropProps(shown.date, shown.head.tense !== "past")}>
        {dayRows.length + shown.done.length === 0 ? <p className="btp-dim">Nothing planned</p> : null}
        <ul className="btp-list">
          {[...dayRows, ...shown.done].map((item) => (
            <li key={item.id}>
              <PreviewRow item={item} onOpen={onOpen} onToggleDone={onToggleDone} menu={shown.cards.includes(item) ? cardMenu?.(item) : undefined} />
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
      <div className="btp-layout" data-layout={layout} data-panel={panel ? "" : undefined} style={{ ["--btp-days" as string]: view.tracks }}>
        <div className="btp-workarea">
          {queue}
          {loading ? (
            <p className="btp-note" role="status">
              Loading {view.weekLabel}…
            </p>
          ) : null}
          {layout === "day" ? dayView : null}
          {layout === "grouped" ? groupedRows : null}
          {layout !== "day" ? week : null}
        </div>
        {panel}
      </div>
    </>
  );
}
