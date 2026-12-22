"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Markdown } from "@/components/markdown/Markdown";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { StatusSelector } from "@/components/ui/StatusSelector";
import { TaskMetaEditor } from "@/components/tasks/TaskMetaEditor";
import { ExplicitDueFact } from "@/components/tasks/panel/ExplicitDueFact";
import { PreviewPlanDue } from "@/components/tasks/panel/PreviewPlanDue";
import { TaskOwnerSection } from "@/components/tasks/TaskOwnerSection";
import { TaskNotesPanel } from "@/components/tasks/TaskNotesPanel";
import { ChecklistSection } from "@/components/tasks/ChecklistSection";
import { TaskComments } from "@/components/tasks/TaskComments";
import { TaskDependencies } from "@/components/tasks/TaskDependencies";
import { BreakIntoTasksDialog, TaskStepsPanel, useBreakIntoTasks, useTaskSteps } from "@/components/tasks/BreakIntoTasks";
import { TaskCraftLine, craftStepState, useTaskCraft } from "@/components/tasks/panel/TaskCraft";
import { NowUnblockedPill } from "@/components/tasks/task-state";
import { ProjectSquare } from "@/components/project-colors/ProjectSquare";
import { useTaskPanel, useTaskPanelEvents } from "@/components/tasks/panel/TaskPanelProvider";
import { useTaskDetail } from "@/hooks/useTaskDetail";
import { useTaskMutation } from "@/hooks/useTaskMutation";
import { canBreakIntoTasks } from "@/lib/break-into-tasks";
import { handBackTask } from "@/lib/task-handoff";
import { buildTaskPageView } from "@/lib/task-page";
import { formatShortDate } from "@/lib/portfolio";
import { ownDateChange } from "@/lib/task-panel";
import { etToday } from "@/lib/task-range";
import { savePlanWithUndo } from "@/lib/today/today-preview";
import { localDateInputToEndOfDayIso, timestampToLocalDateInputValue } from "@/components/utils/dates";
import type { CommitmentSummary, TaskComment, TaskUpdatePayload, TaskWithImplementation } from "@/types/database";
import type { DeadlineMode } from "@/lib/explicit-due";

function Section({ title, aside, children, id }: { title: string; aside?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="tp-sec" aria-label={title} id={id}>
      <h3>
        <span>{title}</span>
        {aside ? <span className="tp-sec-aside">{aside}</span> : null}
      </h3>
      {children}
    </section>
  );
}

/** The Due fact: a date box that saves on blur or Enter (Escape drops it), through the cascade like every date change. */
function DueFact({ task, disabled, onSave }: { task: TaskWithImplementation; disabled: boolean; onSave: (value: string) => void }) {
  const saved = timestampToLocalDateInputValue(task.due_at);
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved;
  function commit() {
    if (draft === null) return;
    const next = draft;
    setDraft(null);
    if (next !== saved) onSave(next);
  }
  return (
    <input
      type="date"
      className="tp-date"
      aria-label="Due date"
      value={value}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          setDraft(null);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/**
 * What the task panel shows: the task record page's content (where it stands,
 * owner, checklist with progress, comment gists, links), built from the same
 * model (`buildTaskPageView`), with everything the old pop-up editor could
 * change: status, due, owner and hand-back, checklist, steps and Break into
 * tasks, comments, what it waits on, notes, every field, park, done and
 * delete.
 *
 * Order (Brent 11/6, Baseline 2da37187): header, then "All fields" OPEN at the
 * top, where this stands, steps, checklist, description, activity, "Waiting
 * on", Notes, and "Who has it" last (above the sticky Mark done / Park). When
 * the task is Brent's, a "Waiting on you" link under the header jumps to his
 * answer box at the bottom.
 */
export const TaskPanelBody = memo(function TaskPanelBody({
  taskId,
  headingRef,
  onClose,
  deadlineMode = "inline",
}: {
  taskId: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  /**
   * "explicit" on the Today preview (baseline-redesign-v2 Slice A): the deadline is read-only
   * until "Move due date"; everywhere else the usual inline box ("inline").
   */
  deadlineMode?: DeadlineMode;
}) {
  const panel = useTaskPanel();
  const { toast } = useToast();
  const { getSeed, getSeedList, loadCommitments, emitUpdated, emitDeleted, emitDatesChanged, emitChecklistChanged, markChanged, openTask } = panel;
  const [task, setTask] = useState<TaskWithImplementation | null>(() => getSeed(taskId));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [commitments, setCommitments] = useState<CommitmentSummary[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  // Craft S4 (A): a delete refused for ticked craft rows or sittings can be sent again with force, from here only.
  const [forceDelete, setForceDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  // "All fields" starts open (the body is keyed by task, so every task opens with it open).
  const [fieldsOpen, setFieldsOpen] = useState(true);
  // Beside the Today preview's week it starts folded instead, so the panel reads like the design's
  // today-panel.png (Slice B); one click opens it. Set during the first render (before anything is
  // drawn, server included), so it never flashes open. Every other page is as before.
  const [fieldsStart, setFieldsStart] = useState<"unset" | "set">("unset");
  if (fieldsStart === "unset") {
    setFieldsStart("set");
    if (deadlineMode === "explicit") setFieldsOpen(false);
  }
  const fieldsRef = useRef<HTMLDetailsElement>(null);
  const ownerRef = useRef<HTMLDivElement>(null);
  // A re-read of the task (bumped when another save changed its dates: a cascade Undo or a "How far" switch).
  const [reloadKey, setReloadKey] = useState(0);

  // Always read the task fresh: a seed from the page may be a lighter row.
  useEffect(() => {
    let live = true;
    setLoadError(null);
    fetch(`/api/tasks/${encodeURIComponent(taskId)}`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok || !body || typeof body.id !== "string") {
          throw new Error(response.status === 404 ? "This task wasn't found. It may have been deleted." : "Couldn't load the task.");
        }
        if (live) setTask(body as TaskWithImplementation);
      })
      .catch((error: unknown) => {
        // A re-read that fails keeps the task as shown (only the first read shows the error).
        if (live && reloadKey === 0) setLoadError(error instanceof Error ? error.message : "Couldn't load the task.");
      });
    void loadCommitments().then((rows) => {
      if (live) setCommitments(rows);
    });
    return () => {
      live = false;
    };
  }, [taskId, loadCommitments, reloadKey]);

  // Slice C follow-up (a): a cascade's Undo (or a "How far" switch) in the toast puts this task's own date back
  // through the provider's date changes, not through this body's save. Show that date at once, then read the
  // task again, so every field (the Due box, Move due date, All fields) follows without reopening the panel.
  useTaskPanelEvents({
    onDatesChanged: (changes) => {
      const own = ownDateChange(changes, taskId);
      if (!own) return;
      setTask((current) => (current && current.id === taskId ? { ...current, due_at: own.due_at } : current));
      setReloadKey((key) => key + 1);
    },
  });

  const onTaskUpdated = useCallback(
    (id: string, updates: TaskUpdatePayload) => {
      setTask((current) => (current && current.id === id ? ({ ...current, ...updates } as TaskWithImplementation) : current));
      emitUpdated(id, updates);
    },
    [emitUpdated]
  );

  const detail = useTaskDetail({ taskId, onTaskUpdated, onDatesChanged: emitDatesChanged });
  // Slice C: a checklist change made here (tick, add, edit, delete) tells the page its rows as they now stand
  // (the optimistic tick, then a revert if the save failed), so a card's ticks and count follow at once.
  const checklistTouched = useRef(false);
  const touchChecklist = useCallback(() => {
    checklistTouched.current = true;
  }, []);
  useEffect(() => {
    if (!checklistTouched.current) return;
    emitChecklistChanged(
      taskId,
      detail.checklist.map((item) => ({ is_done: Boolean(item.is_done), unit_count: item.unit_count ?? null }))
    );
  }, [detail.checklist, taskId, emitChecklistChanged]);
  const { steps, reload: reloadSteps } = useTaskSteps(taskId);
  // Craft slice 2: the project's place on the counter, read again after a checklist change here (a craft row's tick moves it).
  const { state: craft, reload: reloadCraft } = useTaskCraft(taskId);
  const checklistSaved = () => {
    markChanged();
    reloadCraft();
  };
  const breakInto = useBreakIntoTasks({
    task,
    onChanged: () => {
      reloadSteps();
      markChanged();
    },
  });

  const view = useMemo(() => {
    if (!task) return null;
    return buildTaskPageView({
      task: {
        id: task.id,
        title: task.title,
        status: task.status,
        owner: task.owner,
        owner_label: task.owner_label,
        status_line: task.status_line,
        due_at: task.due_at,
        waiting_on: task.waiting_on,
        follow_up_at: task.follow_up_at,
        description: task.description,
        tags: task.tags,
        app: task.implementation?.name ?? null,
        project: task.project?.name ?? null,
        section: task.section_name ?? null,
        unblocked_at: task.unblocked_at ?? null,
      },
      checklist: detail.checklist,
      comments: detail.comments.map((comment) => ({ id: comment.id, content: comment.content, created_at: comment.created_at, source: comment.source })),
      blockers: detail.dependencies.filter((dependency) => dependency.unresolved).map((dependency) => dependency.title),
    });
  }, [task, detail.checklist, detail.comments, detail.dependencies]);

  const busy = detail.isSaving || isDeleting;

  const save = useCallback(
    (updates: TaskUpdatePayload) => detail.updateTask(updates, { title: task?.title, previousDueAt: task?.due_at ?? null }),
    [detail, task?.title, task?.due_at]
  );

  // Plan for (step 3; fix round 1, Brent Q11): the same plan save as the card and its menu, so the panel says
  // "Planned for … · Due …" with Undo too. Each step (the new plan, a failed save, Undo, a failed Undo) goes
  // through onTaskUpdated, which shows it here and on the board at once.
  const { updateTaskWithUndo } = useTaskMutation();
  function planTask(planDay: string | null) {
    if (!task) return;
    void savePlanWithUndo({
      taskId: task.id,
      before: task.plan_day ?? null,
      planDay,
      dueAt: task.due_at,
      todayDate: etToday(new Date()),
      apply: (value) => onTaskUpdated(task.id, { plan_day: value }),
      mutate: updateTaskWithUndo,
    });
  }

  async function handleMetaUpdate(_id: string, updates: TaskUpdatePayload): Promise<boolean | "cancelled"> {
    let cancelled = false;
    const saved = await detail.updateTask(updates, {
      title: task?.title,
      previousDueAt: task?.due_at ?? null,
      onCancelled: () => {
        cancelled = true;
      },
    });
    return cancelled ? "cancelled" : saved;
  }

  async function handleHandBack(note: string): Promise<boolean> {
    if (!task) return false;
    setActionError(null);
    const result = await handBackTask<TaskWithImplementation, TaskComment>(task.id, note);
    if (!result.ok) {
      setActionError(result.error);
      return false;
    }
    if (result.comment) detail.addComment(result.comment);
    onTaskUpdated(task.id, result.task as unknown as TaskUpdatePayload);
    if (result.commentError) setActionError(result.commentError);
    else onClose();
    return true;
  }

  /** "Edit" on the Waiting on note: open All fields and put the cursor in its Waiting On box. */
  function editWaitingOn() {
    setFieldsOpen(true);
    const details = fieldsRef.current;
    if (details) details.open = true;
    window.requestAnimationFrame(() => {
      const input = fieldsRef.current?.querySelector<HTMLInputElement>('[data-field="waiting_on"]');
      input?.scrollIntoView({ block: "center" });
      input?.focus();
    });
  }

  /** "Waiting on you": scroll to Who has it at the bottom and into the answer box when it's open. */
  function jumpToAnswer() {
    const section = ownerRef.current;
    if (!section) return;
    section.scrollIntoView({ block: "center" });
    const box = section.querySelector<HTMLTextAreaElement>("[data-hand-back-note]");
    if (box) box.focus({ preventScroll: true });
  }

  async function handleDone() {
    const saved = await save({ status: "Done" });
    if (saved) onClose();
  }

  /**
   * The Today preview's explicit "Clear due date" (baseline-redesign-v2 Slice A, fix round 1): the
   * deadline goes through the usual save, then a toast offers Undo, which puts the same date back.
   */
  async function clearDueWithUndo() {
    if (!task?.due_at) return;
    const previousDueAt = task.due_at;
    const title = task.title;
    const cleared = await save({ due_at: null });
    if (!cleared) return;
    toast({
      tone: "success",
      message: `Removed the due date from “${title.length > 48 ? `${title.slice(0, 47)}…` : title}”`,
      action: {
        label: "Undo",
        onClick: async () => {
          const restored = await detail.updateTask({ due_at: previousDueAt }, { title, previousDueAt: null });
          if (!restored) toast({ tone: "danger", message: "Couldn't undo: the task still has no due date." });
        },
      },
    });
  }

  async function handleDelete(force = false) {
    if (!task || isDeleting) return;
    if (!force && !window.confirm(`Delete task "${task.title}"? This cannot be undone.`)) return;
    setActionError(null);
    setForceDelete(false);
    setIsDeleting(true);
    try {
      const response = await fetch(`/api/tasks/${task.id}${force ? "?force=true" : ""}`, { method: "DELETE" });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({ error: "Failed to delete task" }));
        if (response.status === 409 && payload.reason === "craft_history") setForceDelete(true);
        throw new Error(typeof payload.error === "string" ? payload.error : "Failed to delete task");
      }
      emitDeleted(task.id);
      onClose();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Failed to delete task");
      setIsDeleting(false);
    }
  }

  if (!task || !view) {
    return (
      <div className="tp-body" aria-busy={!loadError}>
        <h2 ref={headingRef} tabIndex={-1} className="tp-title">
          {loadError ? "Task not available" : "Opening the task…"}
        </h2>
        {loadError ? (
          <p className="tp-muted" role="alert">
            {loadError}
          </p>
        ) : (
          <div className="tp-skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        )}
      </div>
    );
  }

  const mine = view.owner === "brent";
  const isUmbrella = steps.step_tasks.length > 0;
  const showBreak = !task.is_recurring_template && canBreakIntoTasks(detail.checklist, steps.step_tasks.length, task.status);
  const checklistPct = view.checklist.length ? Math.round((view.checklistDone / view.checklist.length) * 100) : 0;
  const crumb = [task.implementation?.name ?? task.project?.name ?? null, task.implementation && task.project ? task.project.name : null, task.section_name ?? null].filter(
    (part): part is string => Boolean(part)
  );
  const errorText = detail.error || actionError;
  const dueControl =
    deadlineMode === "explicit" ? (
      <ExplicitDueFact
        task={task}
        disabled={busy}
        onSave={(value) => void save({ due_at: value ? localDateInputToEndOfDayIso(value) : null })}
        onClear={() => void clearDueWithUndo()}
      />
    ) : (
      <DueFact
        task={task}
        disabled={busy}
        onSave={(value) => void save({ due_at: value ? localDateInputToEndOfDayIso(value) : null })}
      />
    );

  return (
    <div className="tp-body @container">
      <div className="tp-crumb mono">
        {/* The project's colour square (S2), left of the breadcrumb; click it to edit colours. */}
        <span className="tp-square-slot" data-project-square-slot="">
          <ProjectSquare
            app={task.implementation ? { id: task.implementation.id, name: task.implementation.name } : null}
            project={task.project ? { id: task.project.id, name: task.project.name, tags: task.project.tags ?? null } : null}
          />
        </span>
        <span>{crumb.length ? crumb.join(" › ") : "No project"}</span>
      </div>
      <h2 ref={headingRef} tabIndex={-1} className="tp-title">
        {view.title}
      </h2>

      {/* On the Today preview "Plan for" and "Due" are two fields under the title (Slice B); Plan for saves plan_day only (step 3). */}
      {deadlineMode === "explicit" ? <PreviewPlanDue task={task} due={dueControl} disabled={busy} onPlan={planTask} /> : null}

      <div className="tp-facts" data-facts={deadlineMode === "explicit" ? "3" : undefined}>
        <div>
          <span>Status</span>
          <StatusSelector value={task.status} onChange={(status) => void save({ status })} />
        </div>
        {deadlineMode === "explicit" ? null : (
          <div>
            <span>Due</span>
            {dueControl}
          </div>
        )}
        <div>
          <span>Owner</span>
          <b>{mine ? "You" : `Agent: ${view.ownerLabel}`}</b>
        </div>
        <div>
          <span>Project</span>
          <b>{task.project?.name ?? task.implementation?.name ?? "None"}</b>
        </div>
      </div>

      <div className="tp-pills">
        {view.blocked && view.status !== "Blocked/Waiting" ? <span className="tp-pill tone-wait">Blocked</span> : null}
        <NowUnblockedPill task={task} />
        {view.due && view.overdue ? <span className="tp-pill tone-late">Was due {formatShortDate(view.due)}</span> : null}
        {task.blocker ? <span className="tp-pill tone-late">Blocker</span> : null}
        {view.decision ? <span className="tp-pill">Decision</span> : null}
      </div>

      {errorText ? (
        <p role="alert" className="tp-alert">
          {errorText}
          {forceDelete && !detail.error ? (
            <> <Button variant="danger" size="xs" onClick={() => void handleDelete(true)} disabled={isDeleting}>Delete anyway</Button></>
          ) : null}
        </p>
      ) : null}

      {mine ? (
        <button type="button" className="tp-you" onClick={jumpToAnswer}>
          Waiting on you · answer below <span aria-hidden="true">↓</span>
        </button>
      ) : null}

      <TaskCraftLine state={craft} />

      {/* All fields at the top, open (Brent 11/6). */}
      <details
        ref={fieldsRef}
        className="tp-details tp-fields"
        open={fieldsOpen}
        onToggle={(event) => setFieldsOpen(event.currentTarget.open)}
      >
        <summary>All fields</summary>
        <TaskMetaEditor
          task={task}
          isSaving={busy}
          onUpdate={handleMetaUpdate}
          onReplaceTask={(updated) => onTaskUpdated(updated.id, updated as unknown as TaskUpdatePayload)}
          blocks={detail.blocks}
          lockDue={deadlineMode === "explicit"}
        />
        <div className="tp-danger">
          <span>Deleting a task can&apos;t be undone.</span>
          <Button variant="danger" size="sm" onClick={() => void handleDelete()} disabled={busy}>
            {isDeleting ? "Deleting..." : "Delete task"}
          </Button>
        </div>
      </details>

      <Section title="Where this stands">
        <p className="tp-stands">
          <span>{view.stand}</span>
        </p>
        {view.blocked && view.waits.length > 0 ? <p className="tp-waits">{view.waits.join(" · ")}</p> : null}
      </Section>

      {steps.part_of || isUmbrella ? (
        <Section title="Steps">
          <TaskStepsPanel steps={steps} onOpenTask={openTask} />
        </Section>
      ) : null}

      {/* The checklist, steps-style progress first (ChecklistSection draws its own heading and Break into tasks). */}
      <div className="tp-sec" aria-label="Checklist" role="group">
        {view.checklist.length ? (
          <div className="tp-prog-row">
            <div className="tp-prog" aria-hidden="true">
              <i style={{ width: `${checklistPct}%` }} />
            </div>
            <span className="mono">
              {view.checklistDone} of {view.checklist.length}
            </span>
          </div>
        ) : null}
        {detail.loading ? (
          <p className="tp-muted">Loading…</p>
        ) : (
          <ChecklistSection
            checklist={detail.checklist}
            onToggle={(item) => {
              touchChecklist();
              void detail.toggleChecklistItem(item).then(checklistSaved);
            }}
            onAdd={(text) => {
              touchChecklist();
              void detail.addChecklistItem(text).then(checklistSaved);
            }}
            onUpdate={(itemId, text) => {
              touchChecklist();
              void detail.updateChecklistItem(itemId, text).then(checklistSaved);
            }}
            onDelete={(itemId) => {
              touchChecklist();
              void detail.deleteChecklistItem(itemId).then(checklistSaved);
            }}
            craftStep={(item) => craftStepState(craft, item)}
            onCraftRetry={reloadCraft}
            note={isUmbrella ? "Kept for the record. This task's progress now counts its steps (above)." : null}
            headingAction={
              showBreak ? (
                <Button variant="secondary" size="xs" onClick={() => breakInto.setOpen(true)} disabled={busy}>
                  Break into tasks
                </Button>
              ) : null
            }
          />
        )}
      </div>

      {view.description ? (
        <details className="tp-desc" open={!view.descriptionFolded}>
          <summary>Description</summary>
          <Markdown source={view.description} />
        </details>
      ) : null}

      <Section title="Activity" aside={detail.comments.length ? <span className="mono">{detail.comments.length}</span> : null}>
        <TaskComments
          taskId={task.id}
          variant="gist"
          comments={detail.comments}
          onCommentAdded={(comment) => {
            detail.addComment(comment);
            markChanged();
          }}
          onCommentUpdated={(comment) => {
            detail.updateComment(comment);
            markChanged();
          }}
          onCommentDeleted={(commentId) => {
            detail.deleteComment(commentId);
            markChanged();
          }}
        />
      </Section>

      {/* "Waiting on": the note and the linked tasks; "Tasks waiting on this" only when some do (TaskDependencies draws its own headings). */}
      <div className="tp-sec">
        <TaskDependencies
          taskId={task.id}
          dependencies={detail.dependencies}
          waitingOn={task.waiting_on}
          onEditWaitingOn={editWaitingOn}
          blocks={detail.blocks}
          availableTasks={getSeedList()}
          availableCommitments={commitments}
          onDependencyAdded={(dependency, taskState) => {
            detail.addDependency(dependency);
            if (taskState) onTaskUpdated(task.id, taskState as TaskUpdatePayload);
            markChanged();
          }}
          onDependencyRemoved={(dependencyId, taskState) => {
            detail.removeDependency(dependencyId);
            if (taskState) onTaskUpdated(task.id, taskState as TaskUpdatePayload);
            markChanged();
          }}
        />
      </div>

      <details className="tp-details">
        <summary>Notes</summary>
        <TaskNotesPanel taskId={task.id} />
      </details>

      {/* "Who has it" last: owner, agent, where it stands, and Brent's answer box (open when it's his). */}
      <div ref={ownerRef} className="tp-owner" data-panel-owner="">
        <TaskOwnerSection key={task.id} task={task} disabled={busy} onSave={save} onHandBack={handleHandBack} />
      </div>

      <div className="tp-acts">
        <Button
          variant={steps.steps_progress?.all_done && task.status !== "Done" ? "ready" : "primary"}
          size="sm"
          onClick={() => void handleDone()}
          disabled={task.status === "Done" || busy}
        >
          {task.status === "Done" ? "Done" : "Mark done"}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => void save({ status: "Parked" })} disabled={task.status === "Parked" || busy}>
          Park
        </Button>
        {task.status === "Done" || task.status === "Parked" ? (
          <Button variant="secondary" size="sm" onClick={() => void save({ status: "Planned" })} disabled={busy}>
            Reopen
          </Button>
        ) : null}
      </div>

      {breakInto.open ? (
        <BreakIntoTasksDialog
          open
          task={task}
          checklist={detail.checklist}
          onClose={() => breakInto.setOpen(false)}
          onCreated={breakInto.handleCreated}
        />
      ) : null}
    </div>
  );
});
