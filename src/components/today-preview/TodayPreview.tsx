"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { TaskCreateForm } from "@/components/tasks/TaskCreateForm";
import { InlineTaskPanel, useTaskPanel, useTaskPanelEvents } from "@/components/tasks/panel/TaskPanelProvider";
import { useToast } from "@/components/ui/Toast";
import { deleteTaskRequest, postManualTask } from "@/lib/tasks-client";
import { quickAddTaskBody } from "@/lib/task-create";
import { useTaskMutation } from "@/hooks/useTaskMutation";
import { useSprints } from "@/hooks/useSprints";
import { useProjectColors } from "@/components/project-colors/ProjectColorsProvider";
import { resolveSquareFromCatalog, shortProjectName } from "@/components/project-colors/ProjectSquare";
import { colorPairCss, squareInputOf } from "@/lib/project-colors";
import type { ImplementationSummary, TaskWithImplementation } from "@/types/database";
import { DEFAULT_WORKDAY_CONFIG } from "@/lib/workday";
import { PERSONAL_TAG, type TaskScope } from "@/lib/personal-exclusion";
import { addDateOnlyDays, getDisplayedWeekRange, isDueAtInWeekStarting } from "@/lib/today/week-board";
import { etDate } from "@/lib/task-range";
import { restorablePlanDay } from "@/lib/task-plan-day";
import { mergeTasksById, rangeOverlapsWeek } from "@/lib/today/multi-day-board";
import { lateCopyLabel, shortDayLabel } from "@/lib/today/today-board";
import { progressRowsFor } from "@/lib/break-into-tasks";
import { taskIdFromParams } from "@/lib/task-panel";
import { missedCopyLabel, movedCopyLabel, movedToText, weekHistoryDays } from "@/lib/today/week-history";
import type { WeekHistory } from "@/lib/today/week-history-queries";
import { weekOffsetOf } from "@/lib/today/today-day";
import {
  canQuickAdd,
  dayToOpen,
  listsAfterDateChanges,
  listsAfterPanelSave,
  listsWithoutTask,
  previewStepDay,
  quickAddDueText,
  withChecklistRows,
  type PreviewLists,
} from "@/lib/today/today-preview-nav";
import { usePreviewDay } from "@/components/today-preview/usePreviewDay";
import {
  currentBoardHref,
  deadlineLabel,
  laneReturnDay,
  planChoices,
  planDropOutcome,
  planFromText,
  planMessage,
  previewColumnHead,
  previewDayLabel,
  previewGridTracks,
  previewHref,
  previewPlacedDay,
  previewWeekModel,
  progressTicks,
  weekPickerLabel,
} from "@/lib/today/today-preview";
import { PreviewBoard, focusAddControl, type BoardPlan, type BoardQuickAdd, type Drawer, type FadedItem, type PreviewBoardView } from "@/components/today-preview/PreviewBoard";
import { PlanForMenu } from "@/components/today-preview/PlanForMenu";
import { requestMoveDue } from "@/components/tasks/panel/moveDueRequest";
import type { PreviewItem } from "@/components/today-preview/PreviewCard";
import { PreviewHero, type HeroMeeting } from "@/components/today-preview/PreviewHero";
import { PREVIEW_ADD_TASK_EVENT } from "@/components/today-preview/PreviewHead";
import "@/components/today-preview/today-preview.css";

const TIME_ZONE = DEFAULT_WORKDAY_CONFIG.timezone;

const BLOCKED_REASON_WORDS: Record<string, string> = {
  prerequisite: "waits on another task",
  need_info: "needs info",
  decision: "needs a decision",
  approval: "needs approval",
  external: "external",
  other: "waiting",
};

function waitingLine(task: TaskWithImplementation): string {
  const parts: string[] = [];
  // Plan days (Q8): a waiting task keeps its one home here and says when it is planned for.
  const planned = task.plan_day ? `planned ${previewDayLabel(task.plan_day).split(" ")[0]}` : null;
  if (task.waiting_on) parts.push(`on ${task.waiting_on}`);
  else if (task.blocked_reason) parts.push(BLOCKED_REASON_WORDS[task.blocked_reason] ?? "waiting");
  else if (task.dependency_blocked) parts.push("waits on another task");
  else parts.push("waiting");
  const followUp = etDate(task.follow_up_at ?? null);
  if (followUp) parts.push(`nudge ${shortDayLabel(followUp)}`);
  if (planned) parts.push(planned);
  return parts.join(" · ");
}

/** The day a task sits on in the preview (its plan, else its due day; a passed plan rolls to today). */
function placedDay(task: TaskWithImplementation, todayDate: string): string | null {
  return previewPlacedDay(task, todayDate).date;
}

function dateInZone(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function compareDueThenPriority(a: TaskWithImplementation, b: TaskWithImplementation): number {
  const aDue = a.due_at ? Date.parse(a.due_at) : Number.POSITIVE_INFINITY;
  const bDue = b.due_at ? Date.parse(b.due_at) : Number.POSITIVE_INFINITY;
  if (aDue !== bDue) return aDue - bDue;
  if ((a.priority_score ?? 0) !== (b.priority_score ?? 0)) return (b.priority_score ?? 0) - (a.priority_score ?? 0);
  return a.title.localeCompare(b.title);
}

type ListUpdate = TaskWithImplementation[] | ((current: TaskWithImplementation[]) => TaskWithImplementation[]);

/** One of the board's lists replaced or updated (the same lists back when nothing changed). */
function withList(lists: PreviewLists<TaskWithImplementation>, key: keyof PreviewLists<TaskWithImplementation>, update: ListUpdate): PreviewLists<TaskWithImplementation> {
  const next = typeof update === "function" ? update(lists[key]) : update;
  return next === lists[key] ? lists : { ...lists, [key]: next };
}

function formatDateOnlyLabel(dateOnly: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${dateOnly}T12:00:00Z`));
}

export interface TodayPreviewProps {
  weekBoardTasks: TaskWithImplementation[];
  waitingTasks: TaskWithImplementation[];
  doneTasks: TaskWithImplementation[];
  needsReviewCount: number;
  updatedAt: string;
  hasError: boolean;
  mode: TaskScope;
  meetings: HeroMeeting[];
  meetingsFailed: boolean;
  /** The request came from a phone (the server read the user agent): the first HTML is already today's list. */
  phoneHint?: boolean;
}

/**
 * The new Today with real tasks (baseline-redesign-v2 Slice A, an opt-in
 * preview beside the current board). Same reads as `/` (the server section
 * calls the same `queries.ts` functions; other weeks the same GETs), drawn in
 * the new style. What it can change is what the current board already
 * changes, through the same paths: Done (`completeTask`, with Undo) and a new
 * task (the board's create form). Cards open the existing task editor.
 * Plan days (step 3, migration 081): a task sits on its plan day, else its due
 * day. Dragging a card to a day, or "Plan for…" on it, changes only its plan
 * (`plan_day` alone, with Undo; never the due date or another task); "Move
 * due date…" and an Overdue card dropped on a day open the task's Move due
 * date form (the due-date path with its later-tasks review, unchanged).
 */
export function TodayPreview({
  weekBoardTasks,
  waitingTasks,
  doneTasks,
  needsReviewCount,
  updatedAt,
  hasError,
  mode,
  meetings,
  meetingsFailed,
  phoneHint = false,
}: TodayPreviewProps) {
  const router = useRouter();
  const params = useSearchParams();
  const openTaskId = taskIdFromParams(params, "/preview/today");
  const { openTask, closeTask, seedTasks } = useTaskPanel();
  const { toast } = useToast();
  const { completeTask, updateTaskWithUndo } = useTaskMutation();
  const { sprints } = useSprints();
  const colors = useProjectColors();

  // The board's three lists are one state, so a change to several of them in one batch (a panel save, then the
  // cascade it started) applies each change to what the one before it left (fix round C1).
  const [lists, setLists] = useState<PreviewLists<TaskWithImplementation>>(() => ({ tasks: weekBoardTasks, waiting: waitingTasks, done: doneTasks }));
  const { tasks, waiting, done } = lists;
  const setTasks = useCallback((update: ListUpdate) => setLists((current) => withList(current, "tasks", update)), []);
  const setWaiting = useCallback((update: ListUpdate) => setLists((current) => withList(current, "waiting", update)), []);
  const setDone = useCallback((update: ListUpdate) => setLists((current) => withList(current, "done", update)), []);
  const [completingIds, setCompletingIds] = useState<Set<string>>(new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [weekOffset, setWeekOffset] = useState(0);
  const [loadedWeek, setLoadedWeek] = useState<string | null>(null);
  const [weekHistory, setWeekHistory] = useState<Record<string, WeekHistory>>({});
  const [historyVersion, setHistoryVersion] = useState(0);
  const [drawer, setDrawer] = useState<Drawer>(null);
  // Earlier done work starts folded on every visit (never remembered).
  const [expandedDone, setExpandedDone] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [createDueDate, setCreateDueDate] = useState<string | null>(null);
  const [implementations, setImplementations] = useState<ImplementationSummary[]>([]);
  const [implementationsLoading, setImplementationsLoading] = useState(false);
  const [implementationsLoadRequest, setImplementationsLoadRequest] = useState(0);
  const [implementationsError, setImplementationsError] = useState<string | null>(null);
  // Quick add on a day (Slice C): the open line, and whether it is saving or was refused.
  const [quick, setQuick] = useState<{ date: string; busy: boolean; error: string | null } | null>(null);
  // Drag to plan (step 3): the card being dragged and the day under it.
  const [drag, setDrag] = useState<{ id: string | null; over: string | null }>({ id: null, over: null });
  const implementationsRequest = useRef<Promise<ImplementationSummary[]> | null>(null);

  // Fresh server props (a save refreshed the page): this week follows them; tasks loaded for other weeks stay.
  const [seen, setSeen] = useState({ weekBoardTasks, waitingTasks, doneTasks });
  if (seen.weekBoardTasks !== weekBoardTasks || seen.waitingTasks !== waitingTasks || seen.doneTasks !== doneTasks) {
    if (seen.weekBoardTasks !== weekBoardTasks) {
      const currentWeek = getDisplayedWeekRange(new Date(), TIME_ZONE);
      const today = dateInZone(new Date());
      // Tasks loaded for later weeks stay: the ones that sit (plan, else due day) after this week.
      setTasks((current) =>
        mergeTasksById(
          current.filter((task) => {
            const day = placedDay(task, today);
            return Boolean(day && day > currentWeek.end) && !rangeOverlapsWeek(task, currentWeek.start);
          }),
          weekBoardTasks
        )
      );
    }
    if (seen.waitingTasks !== waitingTasks) setWaiting(waitingTasks);
    if (seen.doneTasks !== doneTasks) setDone(doneTasks);
    setSeen({ weekBoardTasks, waitingTasks, doneTasks });
    setHistoryVersion((version) => version + 1);
  }

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    seedTasks([...tasks, ...waiting, ...done]);
  }, [tasks, waiting, done, seedTasks]);

  // Saves made in the task panel show on the board at once (Slice C): a tick moves the card's checklist count,
  // a new due date moves the card (off the week too), a delete or Done takes it away, before the page re-reads.
  // Each event updates the lists as the events before it in the same batch left them (a Move due date save and
  // the dependents its cascade moved are reported one after the other, in one batch).
  const applyLists = (change: (lists: PreviewLists<TaskWithImplementation>) => PreviewLists<TaskWithImplementation>) => setLists((current) => change(current));
  useTaskPanelEvents({
    onTaskUpdated: (taskId, updates) => applyLists((lists) => listsAfterPanelSave(lists, taskId, updates as Partial<TaskWithImplementation>, new Date().toISOString())),
    onTaskDeleted: (taskId) => applyLists((lists) => listsWithoutTask(lists, taskId)),
    onDatesChanged: (changes) => applyLists((lists) => listsAfterDateChanges(lists, changes)),
    onChecklistChanged: (taskId, rows) =>
      applyLists((lists) => ({ tasks: withChecklistRows(lists.tasks, taskId, rows), waiting: withChecklistRows(lists.waiting, taskId, rows), done: withChecklistRows(lists.done, taskId, rows) })),
  });

  const now = new Date(nowMs);
  const todayDate = dateInZone(now);
  const currentWeek = getDisplayedWeekRange(now, TIME_ZONE);
  // Day / Week from the address (`?day=`), and today's list first on a phone (Slice B).
  const { view: shownView, goToDay, backToWeek } = usePreviewDay({ phoneHint, todayDate });
  // A day shown as a list brings its week along (a link to another week's day, ‹ › across a weekend).
  const dayWeekOffset = shownView.day ? weekOffsetOf(shownView.day, currentWeek.start) : null;
  if (dayWeekOffset !== null && dayWeekOffset !== weekOffset) setWeekOffset(dayWeekOffset);
  const weekStart = addDateOnlyDays(currentWeek.start, (dayWeekOffset ?? weekOffset) * 7);
  const weekEnd = addDateOnlyDays(weekStart, 6);
  const isCurrentWeek = (dayWeekOffset ?? weekOffset) === 0;
  const historyKey = `${weekStart}|${mode}`;
  const shownHistory = isCurrentWeek ? null : weekHistory[historyKey] ?? null;
  const weekLoading = !isCurrentWeek && (loadedWeek !== weekStart || !shownHistory);
  const viewDay = shownView.day ?? dayToOpen(weekStart, todayDate);

  // Other weeks load on demand, with the same reads as the current board's pager.
  useEffect(() => {
    if (isCurrentWeek) return;
    const controller = new AbortController();
    // plans=1: also the tasks planned in that week (step 3); the reply is the board's otherwise.
    const query = new URLSearchParams({ view: "weekly_board", week_start_date: weekStart, week_end_date: weekEnd, limit: "300", scope: mode, plans: "1" });
    fetch(`/api/tasks?${query.toString()}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load the selected week");
        return response.json() as Promise<TaskWithImplementation[]>;
      })
      .then((selected) => {
        setLoadedWeek(weekStart);
        const today = dateInZone(new Date());
        setTasks((current) =>
          mergeTasksById(
            current.filter((task) => {
              if (rangeOverlapsWeek(task, weekStart)) return false;
              if (!task.plan_day) return !isDueAtInWeekStarting(task.due_at, weekStart, TIME_ZONE);
              const day = placedDay(task, today);
              return !(day && day >= weekStart && day <= weekEnd);
            }),
            selected
          )
        );
      })
      .catch((loadError: unknown) => {
        if ((loadError as { name?: string }).name === "AbortError") return;
        setLoadedWeek(weekStart);
        setError(loadError instanceof Error ? loadError.message : "Failed to load the selected week");
      });
    return () => controller.abort();
  }, [isCurrentWeek, mode, setTasks, weekEnd, weekStart]);

  useEffect(() => {
    if (isCurrentWeek) return;
    const controller = new AbortController();
    const key = `${weekStart}|${mode}`;
    fetch(`/api/today/week-history?${new URLSearchParams({ week_start: weekStart, scope: mode }).toString()}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load the selected week's done, missed and moved tasks");
        return response.json() as Promise<WeekHistory>;
      })
      .then((history) => {
        setWeekHistory((current) => ({ ...current, [key]: history }));
        if (history.failed.length > 0) setError(`Part of the selected week didn't load (${history.failed.join(", ")} tasks).`);
      })
      .catch((loadError: unknown) => {
        if ((loadError as { name?: string }).name === "AbortError") return;
        setWeekHistory((current) => (current[key] ? current : { ...current, [key]: { week_start: weekStart, week_end: weekEnd, done: [], missed: [], moved: [], failed: ["done", "missed", "moved"] } }));
        setError(loadError instanceof Error ? loadError.message : "Failed to load the selected week");
      });
    return () => controller.abort();
  }, [historyVersion, isCurrentWeek, mode, weekEnd, weekStart]);

  // The create form needs the applications list (as on the current board).
  useEffect(() => {
    if (!createDueDate || implementations.length > 0) return;
    const controller = new AbortController();
    fetch("/api/applications", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Failed to load applications");
        return response.json() as Promise<ImplementationSummary[]>;
      })
      .then((rows) => {
        setImplementationsLoading(false);
        setImplementations(Array.isArray(rows) ? rows : []);
      })
      .catch((loadError: unknown) => {
        if ((loadError as { name?: string }).name === "AbortError") return;
        setImplementationsLoading(false);
        setImplementationsError(loadError instanceof Error ? loadError.message : "Failed to load applications");
      });
    return () => controller.abort();
  }, [createDueDate, implementations.length, implementationsLoadRequest]);

  /** The applications list (the New Task form's "Admin" default outside Personal), read once. */
  const ensureImplementations = useCallback((): Promise<ImplementationSummary[]> => {
    if (implementations.length > 0) return Promise.resolve(implementations);
    if (!implementationsRequest.current) {
      implementationsRequest.current = fetch("/api/applications", { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error("Couldn't load the task options. Try again.");
          const rows = (await response.json()) as ImplementationSummary[];
          const list = Array.isArray(rows) ? rows : [];
          setImplementations(list);
          return list;
        })
        .finally(() => {
          implementationsRequest.current = null;
        });
    }
    return implementationsRequest.current;
  }, [implementations]);

  /** Undo of a quick add: the panel's own Delete (never forced). */
  const undoQuickAdd = useCallback(
    async (task: TaskWithImplementation) => {
      try {
        await deleteTaskRequest(task.id);
        setTasks((current) => current.filter((item) => item.id !== task.id));
        if (taskIdFromParams(new URLSearchParams(window.location.search), "/preview/today") === task.id) closeTask();
        router.refresh();
      } catch (undoError) {
        toast({ tone: "danger", message: `Couldn't undo the add: ${undoError instanceof Error ? undoError.message : "the task is still there"}.` });
      }
    },
    [closeTask, router, setTasks, toast]
  );

  /**
   * Quick add (Slice C): the board's own day add with only a name typed. The request is the New Task form's
   * (quickAddTaskBody: Backlog, Task, 30 min, due that day, the scope's tags, Admin outside Personal), sent
   * through its own create call; nothing else is written. The new card shows at once, focus goes back to the
   * day's add control, and a toast offers Undo (which deletes it).
   */
  const quickAddSubmit = async (date: string, title: string): Promise<boolean> => {
    setQuick((current) => (current && current.date === date ? { ...current, busy: true, error: null } : current));
    try {
      const options = mode === "personal" ? [] : await ensureImplementations();
      const task = await postManualTask(quickAddTaskBody({ title, dueDate: date, scope: mode, implementations: options }));
      // Close the line in the DOM now (this runs after an await, outside React's event batching), so focus can go
      // straight back to the day's Add task; Enter there opens a fresh line.
      flushSync(() => {
        setTasks((current) => [task, ...current.filter((item) => item.id !== task.id)]);
        setError(null);
        setQuick(null);
      });
      focusAddControl(date);
      toast({
        tone: "success",
        message: `Added “${title.length > 48 ? `${title.slice(0, 47)}…` : title}” · ${quickAddDueText(date)}`,
        action: { label: "Undo", onClick: () => undoQuickAdd(task) },
      });
      router.refresh();
      return true;
    } catch (addError) {
      setQuick((current) => (current && current.date === date ? { ...current, busy: false, error: addError instanceof Error ? addError.message : "Couldn't add the task." } : current));
      return false;
    }
  };

  const quickAdd: BoardQuickAdd = {
    date: quick?.date ?? null,
    busy: quick?.busy ?? false,
    error: quick?.error ?? null,
    onOpen: (date) => setQuick({ date, busy: false, error: null }),
    onSubmit: quickAddSubmit,
    onCancel: (date, reason) => {
      setQuick((current) => (current && current.date === date && !current.busy ? null : current));
      if (reason === "escape") focusAddControl(date);
    },
  };

  const openCreate = useCallback(
    (date: string) => {
      setCreateDueDate(date);
      if (implementations.length === 0) {
        setImplementationsLoading(true);
        setImplementationsError(null);
      }
    },
    [implementations.length]
  );

  // "Add task" in the top bar: a task due today.
  useEffect(() => {
    const onAdd = () => openCreate(dateInZone(new Date()));
    window.addEventListener(PREVIEW_ADD_TASK_EVENT, onAdd);
    return () => window.removeEventListener(PREVIEW_ADD_TASK_EVENT, onAdd);
  }, [openCreate]);

  const historyTasks = useMemo(() => (shownHistory ? [...shownHistory.done, ...shownHistory.missed, ...shownHistory.moved.map((item) => item.task)] : []), [shownHistory]);
  useEffect(() => {
    if (historyTasks.length > 0) seedTasks(historyTasks);
  }, [historyTasks, seedTasks]);
  const rawById = new Map([...historyTasks, ...tasks, ...waiting, ...done].map((task) => [task.id, task]));

  const handleOpen = (id: string) => {
    const raw = rawById.get(id);
    openTask(raw ?? id);
  };

  async function handleComplete(taskId: string) {
    if (completingIds.has(taskId)) return;
    const task = tasks.find((item) => item.id === taskId) ?? waiting.find((item) => item.id === taskId);
    if (!task || task.status === "Done") return;
    const wasWaiting = waiting.some((item) => item.id === taskId);
    const restore = () => {
      const insert = (prev: TaskWithImplementation[]) => (prev.some((item) => item.id === taskId) ? prev : [task, ...prev]);
      if (wasWaiting) setWaiting(insert);
      else setTasks(insert);
      setDone((prev) => prev.filter((item) => item.id !== taskId));
    };
    setCompletingIds((prev) => new Set(prev).add(taskId));
    setError(null);
    // The board's own Done path (status Done, toast with Undo); no other write.
    await completeTask(task, {
      onOptimistic: () => {
        setTasks((prev) => prev.filter((item) => item.id !== taskId));
        setWaiting((prev) => prev.filter((item) => item.id !== taskId));
        setDone((prev) => (prev.some((item) => item.id === taskId) ? prev : [...prev, { ...task, status: "Done", finished_at: new Date().toISOString() }]));
      },
      onRollback: restore,
      onUndo: restore,
    });
    setCompletingIds((prev) => {
      const next = new Set(prev);
      next.delete(taskId);
      return next;
    });
  }

  /**
   * Plan a task for a day, or clear its plan (step 3, Q9): the PATCH carries `plan_day` and nothing else, so the
   * due date, the tasks after it, its priority and status never move. The toast says where it is planned and when
   * it is due, with Undo (which puts the plan back; a passed plan comes back as today, see restorablePlanDay).
   */
  async function handlePlan(taskId: string, planDay: string | null) {
    const task = tasks.find((item) => item.id === taskId);
    if (!task) return;
    const before = task.plan_day ?? null;
    if (before === planDay) return;
    const undoPlan = restorablePlanDay(before, task.due_at, todayDate);
    const apply = (value: string | null) => setTasks((prev) => prev.map((item) => (item.id === taskId ? { ...item, plan_day: value } : item)));
    setError(null);
    await updateTaskWithUndo(taskId, { plan_day: planDay }, { plan_day: undoPlan }, {
      message: planMessage(planDay, task.due_at),
      onOptimistic: () => apply(planDay),
      onRollback: () => apply(before),
      onUndo: () => apply(undoPlan),
      failureMessage: "Couldn't change the plan.",
    });
  }

  /** "Move due date…" (and an Overdue drop, Q10): the task's own Move due date form, on that day when given. */
  function openMoveDue(taskId: string, day: string | null = null) {
    requestMoveDue(taskId, day);
    openTask(rawById.get(taskId) ?? taskId);
  }

  function handleDrop(taskId: string, date: string) {
    setDrag({ id: null, over: null });
    const task = tasks.find((item) => item.id === taskId);
    if (!task) return;
    const outcome = planDropOutcome(task, date, todayDate, now);
    if (outcome.kind === "plan") void handlePlan(taskId, outcome.date);
    else if (outcome.kind === "due") openMoveDue(taskId, outcome.date);
    else if (outcome.kind === "refuse") toast({ tone: "danger", message: outcome.message });
  }

  function projectOf(task: TaskWithImplementation): PreviewItem["project"] {
    const input = squareInputOf(task);
    const square = resolveSquareFromCatalog(colors, input.app, input.project);
    if (!square) return null;
    return { name: shortProjectName(square.owner.name), swatch: colorPairCss(square) };
  }

  function itemOf(task: TaskWithImplementation, columnDate: string, extra: Partial<PreviewItem> = {}): PreviewItem {
    const isDone = task.status === "Done";
    return {
      id: task.id,
      title: task.title,
      project: projectOf(task),
      label: deadlineLabel({ columnDate, dueAt: task.due_at, todayDate, now, done: isDone }),
      ticks: progressTicks(progressRowsFor(task).rows),
      done: isDone,
      canComplete: !isDone && !completingIds.has(task.id),
      open: openTaskId === task.id,
      ...extra,
    };
  }

  // The week (Brent's board rules: one home per task, done on the day finished, faded late copies).
  const history = weekHistoryDays({ weekStart, boardDone: done, history: shownHistory, openIds: new Set([...tasks, ...waiting].map((task) => task.id)) });
  const model = previewWeekModel({
    tasks,
    waiting,
    done: history.done,
    weekStart,
    todayDate,
    now,
    isInWeek: (task) => isDueAtInWeekStarting(task.due_at, weekStart, TIME_ZONE),
    compare: compareDueThenPriority,
  });

  const view: PreviewBoardView = {
    weekStart,
    todayDate,
    tracks: previewGridTracks(weekStart, todayDate),
    weekLabel: weekPickerLabel(weekStart),
    isCurrentWeek,
    lane: model.lane.map((placement) => ({
      startCol: placement.startCol,
      endCol: placement.endCol,
      item: itemOf(placement.task, placement.dueDate, { note: `${previewDayLabel(placement.startDate)} → ${previewDayLabel(placement.dueDate)}` }),
      day: laneReturnDay(placement, weekStart),
    })),
    overdue: model.overdue.map((task) => itemOf(task, todayDate)),
    waiting: model.waiting.map((task) => ({ ...itemOf(task, todayDate), label: null, canComplete: false, note: waitingLine(task) })),
    days: model.days.map((modelDay) => {
      const late: FadedItem[] = modelDay.late.map((task) => ({ id: task.id, title: task.title, tag: "Overdue ↗", label: lateCopyLabel(task.title, task.due_at, todayDate), kind: "late" }));
      const missed: FadedItem[] = (history.missedByDate.get(modelDay.date) ?? []).map((task) => ({
        id: task.id,
        title: task.title,
        tag: "Missed",
        label: missedCopyLabel(task.title, etDate(task.due_at)),
        kind: "missed",
      }));
      const moved: FadedItem[] = (history.movedByDate.get(modelDay.date) ?? []).map((item) => ({
        id: item.task_id,
        title: item.task.title,
        tag: `Moved ${movedToText(item.to_date)}`,
        label: movedCopyLabel(item.task.title, item.from_date, item.to_date),
        kind: "moved",
      }));
      return {
        date: modelDay.date,
        head: previewColumnHead(modelDay.date, todayDate, modelDay.open.length),
        cards: modelDay.open.map((task) => {
          // A passed plan rolled forward to today says where it came from, quietly (never late, Q3).
          const from = previewPlacedDay(task, todayDate).from;
          return itemOf(task, modelDay.date, from ? { note: planFromText(from, todayDate) } : {});
        }),
        done: modelDay.done.map((task) => itemOf(task, modelDay.date)),
        running: modelDay.running.map((task) => itemOf(task, etDate(task.due_at) ?? modelDay.date, { note: `through ${previewDayLabel(etDate(task.due_at) ?? modelDay.date)}` })),
        late,
        history: [...missed, ...moved],
        canAdd: canQuickAdd(modelDay.date, todayDate),
      };
    }),
  };

  // Drag to plan (step 3): open one-day cards in the columns and Overdue rows (whose drop asks for a new due date).
  const boardPlan: BoardPlan = {
    dragId: drag.id,
    dropDate: drag.over,
    onDragStart: (id) => setDrag({ id, over: null }),
    onDragEnd: () => setDrag({ id: null, over: null }),
    onDragOver: (date) => setDrag((current) => (current.over === date ? current : { ...current, over: date })),
    onDrop: handleDrop,
  };
  const overdueIds = new Set(model.overdue.map((task) => task.id));
  const cardMenu = (item: PreviewItem) => {
    const task = tasks.find((entry) => entry.id === item.id);
    if (!task || item.done || task.status === "Blocked/Waiting") return null;
    const dueDay = etDate(task.due_at);
    return (
      <PlanForMenu
        menu={{
          title: task.title,
          choices: planChoices({ dueAt: task.due_at, planDay: task.plan_day ?? null, todayDate }),
          canClear: Boolean(task.plan_day),
          dueLabel: dueDay ? previewDayLabel(dueDay) : null,
          overdue: overdueIds.has(task.id),
          onPlan: (date) => void handlePlan(task.id, date),
          onMoveDue: () => openMoveDue(task.id),
        }}
      />
    );
  };

  return (
    <div className="btp" data-preview="real">
      <PreviewHero todayDate={todayDate} meetings={meetings} meetingsFailed={meetingsFailed} workCalendarNote={mode === "personal"} />
      <PreviewBoard
        view={view}
        mode={shownView.mode}
        day={viewDay}
        drawer={drawer}
        expandedDone={expandedDone}
        panelOpen={Boolean(openTaskId)}
        loading={weekLoading}
        onDrawer={setDrawer}
        onMode={(next) => {
          if (next === shownView.mode) return;
          if (next === "day") goToDay(viewDay);
          else backToWeek();
        }}
        onDay={goToDay}
        dayNav={{
          onPrev: () => {
            const prev = previewStepDay(viewDay, "prev");
            if (prev) goToDay(prev);
          },
          onNext: () => {
            const next = previewStepDay(viewDay, "next");
            if (next) goToDay(next);
          },
        }}
        panel={openTaskId ? <InlineTaskPanel /> : null}
        plan={boardPlan}
        dragOverdue
        cardMenu={cardMenu}
        onOpen={handleOpen}
        onToggleDone={(id) => void handleComplete(id)}
        quickAdd={quickAdd}
        onToggleFold={(date) =>
          setExpandedDone((current) => {
            const next = new Set(current);
            if (next.has(date)) next.delete(date);
            else next.add(date);
            return next;
          })
        }
        pager={{
          onPrev: () => {
            setWeekOffset((value) => value - 1);
            setError(null);
          },
          onNext: () => {
            setWeekOffset((value) => value + 1);
            setError(null);
          },
          onThisWeek: isCurrentWeek ? undefined : () => setWeekOffset(0),
        }}
        notice={
          <>
            {error ? (
              <p className="btp-note" data-tone="warn" role="alert">
                {error}
              </p>
            ) : null}
            {hasError ? (
              <p className="btp-note" data-tone="warn">
                Part of the board didn&apos;t refresh (updated {new Date(updatedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TIME_ZONE })}). Showing what loaded.
              </p>
            ) : null}
          </>
        }
        waitingExtra={
          needsReviewCount > 0 ? (
            <p className="btp-dim">
              <Link href="/backlog?review=needs_review">
                {needsReviewCount} {needsReviewCount === 1 ? "task needs" : "tasks need"} review →
              </Link>
            </p>
          ) : null
        }
      />
      <footer className="btp-bottom">
        <span>Preview of the new Today · your tasks, the same as the current board · drag a card or use Plan for… to plan a day; that never moves the due date</span>
        <div className="btp-fl">
          <Link href={previewHref(mode, true)}>Try the sample week</Link>
          <Link href={currentBoardHref(mode)}>Back to the current board</Link>
        </div>
      </footer>
      <Modal open={createDueDate !== null} onClose={() => setCreateDueDate(null)} title={createDueDate ? `New Task · Due ${formatDateOnlyLabel(createDueDate)}` : "New Task"} size="wide">
        {implementationsLoading ? (
          <p className="rounded-md border border-stroke bg-panel-muted px-3 py-4 text-sm text-muted-foreground" role="status">
            Loading task options…
          </p>
        ) : implementationsError ? (
          <div className="rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-3 text-sm text-amber-200">
            <p>{implementationsError}</p>
            <button
              type="button"
              onClick={() => {
                setImplementationsLoading(true);
                setImplementationsError(null);
                setImplementationsLoadRequest((current) => current + 1);
              }}
              className="mt-2 rounded-md border border-amber-400/30 bg-panel px-3 py-1.5 text-xs font-semibold text-foreground transition hover:bg-panel-muted"
            >
              Retry
            </button>
          </div>
        ) : createDueDate ? (
          <TaskCreateForm
            key={createDueDate}
            implementations={implementations}
            sprints={sprints}
            defaultDueDate={createDueDate}
            defaultTags={mode === "personal" ? [PERSONAL_TAG] : []}
            initiallyOpen
            hideLauncher
            onTaskCreated={(task) => {
              setTasks((current) => [task, ...current.filter((item) => item.id !== task.id)]);
              setError(null);
              router.refresh();
            }}
            onRequestClose={() => setCreateDueDate(null)}
          />
        ) : null}
      </Modal>
    </div>
  );
}
