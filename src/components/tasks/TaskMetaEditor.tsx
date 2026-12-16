"use client";

import { useEffect, useRef, useState } from "react";
import { TaskTagChips } from "@/components/tasks/TaskTagChips";
import {
  dateOnlyToInputValue,
  formatDateOnly,
  localDateString,
  timestampToLocalDateInputValue,
} from "@/components/utils/dates";
import { landsOnLabel, resolveTaskDateDrafts } from "@/components/utils/date-field";
import { useSprints } from "@/hooks/useSprints";
import { RECURRENCE_FREQUENCIES } from "@/lib/recurrence";
import { mergeTaskTags } from "@/lib/task-tags";
import { hasPersonalTag, setPersonalTag } from "@/lib/personal-exclusion";
import { followHint } from "@/lib/date-cascade-view";
import { estimateText, fieldDraftsOf, fieldUpdates, priorityHint, type FieldDrafts } from "@/lib/task-fields";
import type { TaskBlocksLink } from "@/lib/task-detail";
import type {
  TaskRecurrenceFrequency,
  TaskType,
  TaskUpdatePayload,
  TaskWithImplementation,
  ImplementationSummary,
  ProjectSection,
} from "@/types/database";
import { Button } from "@/components/ui/Button";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { DateField } from "@/components/ui/DateField";

interface ProjectOption {
  id: string;
  name: string;
  tags: string[];
}

export const TASK_TYPE_OPTIONS: Array<{ value: TaskType; label: string }> = [
  { value: "Task", label: "Task" },
  { value: "Admin", label: "Admin" },
  { value: "Ticket", label: "Ticket" },
  { value: "MeetingPrep", label: "Meeting Prep" },
  { value: "FollowUp", label: "Follow Up" },
  { value: "Build", label: "Build" },
];

const RECURRENCE_LABELS: Record<TaskRecurrenceFrequency, string> = {
  daily: "Daily",
  weekday: "Weekdays (Mon-Fri)",
  weekly: "Weekly",
  biweekly: "Every 2 Weeks",
  monthly: "Monthly",
};

const WEEKDAY_OPTIONS = [
  { value: "0", label: "Sunday" },
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
] as const;

interface TaskMetaEditorProps {
  task: TaskWithImplementation;
  isSaving: boolean;
  /** Resolves "cancelled" when the "more than 25" box was cancelled (nothing saved): the due draft goes back. */
  onUpdate: (taskId: string, updates: TaskUpdatePayload) => Promise<unknown>;
  onReplaceTask: (task: TaskWithImplementation) => void;
  /** Tasks that wait on this one, for the "N tasks will follow" line under Due Date (cascade S2). */
  blocks?: TaskBlocksLink[] | null;
  /**
   * The Today preview (baseline-redesign-v2 Slice A): Due is read-only here, with no date chips and no
   * Clear; the deadline moves (or is cleared) only through "Move due date" at the top of the panel.
   * Off everywhere else.
   */
  lockDue?: boolean;
}

function isGeneratedRecurringInstance(task: TaskWithImplementation): boolean {
  if (task.recurring_template_id && task.recurring_template_id !== task.id) {
    return true;
  }

  const recurrence = task.recurrence;
  return recurrence !== null
    && !recurrence.enabled
    && recurrence.template_task_id !== null
    && recurrence.template_task_id !== task.id;
}

function getDefaultRecurrenceNextDue(task: TaskWithImplementation): string {
  if (task.recurrence?.next_due) {
    return dateOnlyToInputValue(task.recurrence.next_due);
  }

  const dueDate = timestampToLocalDateInputValue(task.due_at);
  return dueDate || localDateString();
}

function getDayOfWeekFromDate(value: string): number {
  const normalized = dateOnlyToInputValue(value);
  if (!normalized) {
    return new Date().getDay();
  }

  return new Date(`${normalized}T12:00:00`).getDay();
}

function getDayOfMonthFromDate(value: string): number {
  const normalized = dateOnlyToInputValue(value);
  if (!normalized) {
    return new Date().getDate();
  }

  return Number.parseInt(normalized.slice(-2), 10);
}

export function TaskMetaEditor({ task, isSaving, onUpdate, onReplaceTask, blocks = null, lockDue = false }: TaskMetaEditorProps) {
  const { sprints, loading: sprintsLoading } = useSprints();
  const currentTags = task.tags ?? [];
  const generatedInstance = isGeneratedRecurringInstance(task);
  const editableRecurrence = generatedInstance ? null : task.recurrence;
  const defaultRecurrenceNextDue = getDefaultRecurrenceNextDue(task);
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [descriptionDraft, setDescriptionDraft] = useState(task.description ?? "");
  const [taskTypeDraft, setTaskTypeDraft] = useState<TaskType>(task.task_type);
  // Estimate, Priority (the base; boosts are added on top) and Blocker (S5 fix round 1: the old Tasks table had them).
  const [fieldDrafts, setFieldDrafts] = useState<FieldDrafts>(() => fieldDraftsOf(task));
  const [waitingOnDraft, setWaitingOnDraft] = useState(task.waiting_on ?? "");
  const [implementationIdDraft, setImplementationIdDraft] = useState(task.implementation_id ?? "");
  const [projectIdDraft, setProjectIdDraft] = useState(task.project_id ?? "");
  const [sectionIdDraft, setSectionIdDraft] = useState(task.section_id ?? "");
  const [sprintIdDraft, setSprintIdDraft] = useState(task.sprint_id ?? "");
  const [startDateDraft, setStartDateDraft] = useState(timestampToLocalDateInputValue(task.start_at));
  // Escape blurs the field, and the blur handler would normalize the stale draft
  // back in (it runs before the reset applies): skip that one normalization.
  const skipStartNormalizeRef = useRef(false);
  const [dueDateDraft, setDueDateDraft] = useState(timestampToLocalDateInputValue(task.due_at));
  const [tagsDraft, setTagsDraft] = useState(currentTags);
  const [tagInput, setTagInput] = useState("");
  const [recurrenceEnabledDraft, setRecurrenceEnabledDraft] = useState(Boolean(editableRecurrence));
  const [recurrenceFrequencyDraft, setRecurrenceFrequencyDraft] = useState<TaskRecurrenceFrequency>(
    editableRecurrence?.frequency ?? "weekly"
  );
  const [recurrenceAutoMarkMissedDraft, setRecurrenceAutoMarkMissedDraft] = useState(
    editableRecurrence?.auto_mark_missed ?? false
  );
  const [recurrenceNextDueDraft, setRecurrenceNextDueDraft] = useState(defaultRecurrenceNextDue);
  const [recurrenceDayOfWeekDraft, setRecurrenceDayOfWeekDraft] = useState(
    String(editableRecurrence?.day_of_week ?? getDayOfWeekFromDate(defaultRecurrenceNextDue))
  );
  const [recurrenceDayOfMonthDraft, setRecurrenceDayOfMonthDraft] = useState(
    String(editableRecurrence?.day_of_month ?? getDayOfMonthFromDate(defaultRecurrenceNextDue))
  );
  const [recurrenceError, setRecurrenceError] = useState<string | null>(null);
  const [isUpdatingRecurrence, setIsUpdatingRecurrence] = useState(false);
  const [implementations, setImplementations] = useState<ImplementationSummary[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectSections, setProjectSections] = useState<ProjectSection[]>([]);
  /** The project whose sections are in projectSections (set only after a successful load). */
  const [sectionsProjectId, setSectionsProjectId] = useState<string | null>(null);
  const [loadingAssignments, setLoadingAssignments] = useState(true);
  const [loadingProjectSections, setLoadingProjectSections] = useState(false);
  const selectedProject = projects.find((project) => project.id === projectIdDraft)
    ?? (projectIdDraft === task.project_id ? task.project : null);
  const inheritsPersonalFromProject = hasPersonalTag(selectedProject);

  useEffect(() => {
    const nextDueDateDraft = timestampToLocalDateInputValue(task.due_at);
    const nextRecurrence = isGeneratedRecurringInstance(task) ? null : task.recurrence;
    const nextDefaultRecurrenceDate = getDefaultRecurrenceNextDue(task);

    setTitleDraft(task.title);
    setDescriptionDraft(task.description ?? "");
    setTaskTypeDraft(task.task_type);
    setFieldDrafts(fieldDraftsOf(task));
    setWaitingOnDraft(task.waiting_on ?? "");
    setImplementationIdDraft(task.implementation_id ?? "");
    setProjectIdDraft(task.project_id ?? "");
    setSectionIdDraft(task.section_id ?? "");
    setSprintIdDraft(task.sprint_id ?? "");
    setStartDateDraft(timestampToLocalDateInputValue(task.start_at));
    setDueDateDraft(nextDueDateDraft);
    setTagsDraft(task.tags ?? []);
    setTagInput("");
    setRecurrenceEnabledDraft(Boolean(nextRecurrence));
    setRecurrenceFrequencyDraft(nextRecurrence?.frequency ?? "weekly");
    setRecurrenceAutoMarkMissedDraft(nextRecurrence?.auto_mark_missed ?? false);
    setRecurrenceNextDueDraft(nextDefaultRecurrenceDate);
    setRecurrenceDayOfWeekDraft(String(nextRecurrence?.day_of_week ?? getDayOfWeekFromDate(nextDefaultRecurrenceDate)));
    setRecurrenceDayOfMonthDraft(String(nextRecurrence?.day_of_month ?? getDayOfMonthFromDate(nextDefaultRecurrenceDate)));
    setRecurrenceError(null);
    // The persisted version is the intentional reset boundary for this draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, task.updated_at]);

  useEffect(() => {
    let isMounted = true;

    async function loadAssignmentOptions() {
      setLoadingAssignments(true);

      try {
        const [implementationsResponse, projectsResponse] = await Promise.all([
          fetch("/api/applications", { cache: "no-store" }),
          fetch("/api/projects", { cache: "no-store" }),
        ]);

        if (!isMounted) {
          return;
        }

        if (!implementationsResponse.ok || !projectsResponse.ok) {
          return;
        }

        const [implementationsPayload, projectsPayload] = await Promise.all([
          implementationsResponse.json() as Promise<ImplementationSummary[]>,
          projectsResponse.json() as Promise<ProjectOption[]>,
        ]);

        if (!isMounted) {
          return;
        }

        setImplementations(implementationsPayload);
        setProjects(projectsPayload);
      } finally {
        if (isMounted) {
          setLoadingAssignments(false);
        }
      }
    }

    void loadAssignmentOptions();

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    let isMounted = true;

    async function loadProjectSections() {
      if (!projectIdDraft) {
        setProjectSections([]);
        setLoadingProjectSections(false);
        return;
      }

      setLoadingProjectSections(true);

      try {
        const response = await fetch(`/api/projects/${projectIdDraft}/sections`, { cache: "no-store" });

        if (!isMounted) {
          return;
        }

        if (!response.ok) {
          setProjectSections([]);
          return;
        }

        const payload = await response.json() as ProjectSection[];
        if (!isMounted) {
          return;
        }

        setProjectSections(payload);
        setSectionsProjectId(projectIdDraft);
      } finally {
        if (isMounted) {
          setLoadingProjectSections(false);
        }
      }
    }

    void loadProjectSections();

    return () => {
      isMounted = false;
    };
  }, [projectIdDraft]);

  useEffect(() => {
    // Only drop the section once this project's sections have actually loaded:
    // before that the list is empty (or another project's), and clearing it here
    // would enable "Save edits" and silently remove the task's section.
    if (!projectIdDraft || !sectionIdDraft || loadingProjectSections || sectionsProjectId !== projectIdDraft) {
      return;
    }

    if (!projectSections.some((section) => section.id === sectionIdDraft)) {
      setSectionIdDraft("");
    }
  }, [loadingProjectSections, projectIdDraft, projectSections, sectionIdDraft, sectionsProjectId]);

  const normalizedTitle = titleDraft.trim();
  const normalizedDescription = descriptionDraft.trim();
  const normalizedWaitingOn = waitingOnDraft.trim();
  const nextWaitingOn = normalizedWaitingOn.length > 0 ? normalizedWaitingOn : null;
  const nextDescription = normalizedDescription.length > 0 ? normalizedDescription : null;
  const nextImplementationId = implementationIdDraft || null;
  const nextProjectId = projectIdDraft || null;
  const nextSectionId = sectionIdDraft || null;
  const nextSprintId = sprintIdDraft || null;
  // Start and Due (typed, picked on the calendar or set by a chip) resolve through
  // one pure rule set (src/components/utils/date-field.ts), tested on its own.
  const {
    start: startDateResolution,
    due: dueDateResolution,
    currentStartDate,
    currentDueDate,
    hasStartDateChange,
    hasDueDateChange,
    rangeError,
    savedRangeHint,
  } = resolveTaskDateDrafts({
    startDraft: startDateDraft,
    dueDraft: dueDateDraft,
    savedStartAt: task.start_at,
    savedDueAt: task.due_at,
  });
  // Before saving (Brent 10/20): say how many waiting tasks a later date moves.
  const followLine = hasDueDateChange
    ? followHint({ currentDueAt: task.due_at, nextDateOnly: dueDateResolution.dateOnly, blocks })
    : null;
  const startLandsOn = landsOnLabel(startDateResolution.dateOnly);
  const dueLandsOn = landsOnLabel(dueDateResolution.dateOnly);
  const nextTags = mergeTaskTags(tagsDraft, tagInput);
  const hasTagChanges = nextTags.length !== currentTags.length || nextTags.some((tag, index) => tag !== currentTags[index]);
  const isMutating = isSaving || isUpdatingRecurrence;

  const normalizedRecurrenceNextDue = recurrenceNextDueDraft.trim();
  const recurrenceNextDueDate = dateOnlyToInputValue(normalizedRecurrenceNextDue);
  const recurrenceNextDueValid = normalizedRecurrenceNextDue.length === 0 || recurrenceNextDueDate === normalizedRecurrenceNextDue;
  const recurrenceDayOfWeek = Number.parseInt(recurrenceDayOfWeekDraft, 10);
  const recurrenceDayOfMonth = Number.parseInt(recurrenceDayOfMonthDraft, 10);
  const recurrenceNeedsDayOfWeek = recurrenceFrequencyDraft === "weekly" || recurrenceFrequencyDraft === "biweekly";
  const recurrenceNeedsDayOfMonth = recurrenceFrequencyDraft === "monthly";
  const recurrenceDayOfWeekValid = !recurrenceNeedsDayOfWeek
    || (Number.isInteger(recurrenceDayOfWeek) && recurrenceDayOfWeek >= 0 && recurrenceDayOfWeek <= 6);
  const recurrenceDayOfMonthValid = !recurrenceNeedsDayOfMonth
    || (Number.isInteger(recurrenceDayOfMonth) && recurrenceDayOfMonth >= 1 && recurrenceDayOfMonth <= 31);

  const fieldPlan = fieldUpdates(task, fieldDrafts);
  const hasChanges =
    fieldPlan.changed
    || normalizedTitle !== task.title
    || taskTypeDraft !== task.task_type
    || nextWaitingOn !== task.waiting_on
    || nextDescription !== task.description
    || nextImplementationId !== task.implementation_id
    || nextProjectId !== task.project_id
    || nextSectionId !== task.section_id
    || nextSprintId !== task.sprint_id
    || hasTagChanges
    || hasStartDateChange
    || hasDueDateChange;
  const canSave = normalizedTitle.length > 0
    && hasChanges
    && !isMutating
    && dueDateResolution.error === null
    && startDateResolution.error === null
    && rangeError === null
    && !fieldPlan.errors.estimate
    && !fieldPlan.errors.priority;

  const recurrenceHasChanges = recurrenceEnabledDraft !== Boolean(editableRecurrence)
    || (recurrenceEnabledDraft && (
      editableRecurrence === null
      || recurrenceFrequencyDraft !== editableRecurrence.frequency
      || recurrenceAutoMarkMissedDraft !== editableRecurrence.auto_mark_missed
      || normalizedRecurrenceNextDue !== editableRecurrence.next_due
      || (recurrenceNeedsDayOfWeek && recurrenceDayOfWeek !== editableRecurrence.day_of_week)
      || (recurrenceNeedsDayOfMonth && recurrenceDayOfMonth !== editableRecurrence.day_of_month)
    ));
  const canSaveRecurrence = !generatedInstance
    && !isMutating
    && recurrenceHasChanges
    && recurrenceNextDueValid
    && recurrenceDayOfWeekValid
    && recurrenceDayOfMonthValid;

  function normalizeDueDateDraft() {
    if (dueDateResolution.error) {
      return;
    }

    const normalizedValue = dueDateResolution.dateOnly ?? "";
    if (normalizedValue !== dueDateDraft) {
      setDueDateDraft(normalizedValue);
    }
  }

  function normalizeStartDateDraft() {
    if (skipStartNormalizeRef.current) {
      skipStartNormalizeRef.current = false;
      return;
    }
    if (startDateResolution.error) {
      return;
    }

    const normalizedValue = startDateResolution.dateOnly ?? "";
    if (normalizedValue !== startDateDraft) {
      setStartDateDraft(normalizedValue);
    }
  }

  function saveEdits() {
    if (!canSave) {
      return;
    }

    const updates: TaskUpdatePayload = { ...fieldPlan.updates };
    const normalizedTags = nextTags;
    if (normalizedTitle !== task.title) {
      updates.title = normalizedTitle;
    }
    if (taskTypeDraft !== task.task_type) {
      updates.task_type = taskTypeDraft;
    }
    if (nextWaitingOn !== task.waiting_on) {
      updates.waiting_on = nextWaitingOn;
    }
    if (nextDescription !== task.description) {
      updates.description = nextDescription;
    }
    if (nextImplementationId !== task.implementation_id) {
      updates.implementation_id = nextImplementationId;
    }
    if (nextProjectId !== task.project_id) {
      updates.project_id = nextProjectId;
    }
    if (nextSectionId !== task.section_id) {
      updates.section_id = nextSectionId;
    }
    if (nextSprintId !== task.sprint_id) {
      updates.sprint_id = nextSprintId;
    }
    if (hasStartDateChange) {
      updates.start_at = startDateResolution.iso;
    }
    if (hasDueDateChange) {
      updates.due_at = dueDateResolution.iso;
    }
    if (hasTagChanges) {
      updates.tags = normalizedTags;
      setTagsDraft(normalizedTags);
      setTagInput("");
    }

    if (Object.keys(updates).length > 0) {
      void onUpdate(task.id, updates).then((outcome) => {
        // Cancelled in the "more than 25" box: nothing was saved; show the saved date again.
        if (outcome === "cancelled") {
          setStartDateDraft(currentStartDate);
          setDueDateDraft(currentDueDate);
        }
      });
    }
  }

  function commitTagInput() {
    if (!tagInput.trim()) {
      return;
    }

    setTagsDraft(nextTags);
    setTagInput("");
  }

  function removeTag(tag: string) {
    setTagsDraft((current) => current.filter((currentTag) => currentTag !== tag));
  }

  async function saveRecurrence() {
    if (!canSaveRecurrence) {
      return;
    }

    setRecurrenceError(null);
    setIsUpdatingRecurrence(true);

    try {
      let response: Response;

      if (!recurrenceEnabledDraft) {
        response = await fetch(`/api/tasks/${task.id}/recur`, { method: "DELETE" });
      } else {
        const payload: Record<string, unknown> = {
          frequency: recurrenceFrequencyDraft,
          auto_mark_missed: recurrenceAutoMarkMissedDraft,
        };

        if (normalizedRecurrenceNextDue) {
          payload.next_due = normalizedRecurrenceNextDue;
        }

        if (recurrenceNeedsDayOfWeek) {
          payload.day_of_week = recurrenceDayOfWeek;
        }

        if (recurrenceNeedsDayOfMonth) {
          payload.day_of_month = recurrenceDayOfMonth;
        }

        response = await fetch(`/api/tasks/${task.id}/recur`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      }

      if (!response.ok) {
        const payload = await response.json().catch(() => ({ error: "Failed to update recurrence" }));
        throw new Error(typeof payload.error === "string" ? payload.error : "Failed to update recurrence");
      }

      const updatedTask = await response.json() as TaskWithImplementation;
      onReplaceTask(updatedTask);
    } catch (error) {
      setRecurrenceError(error instanceof Error ? error.message : "Failed to update recurrence");
    } finally {
      setIsUpdatingRecurrence(false);
    }
  }

  return (
    <section className="rounded-lg border border-stroke bg-panel p-3">
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Task Details</h4>
        <Button variant="secondary" size="sm" onClick={saveEdits} disabled={!canSave}>
          {isSaving ? "Saving..." : "Save edits"}
        </Button>
      </div>

      <div className="mt-3 grid gap-3 @min-[440px]:grid-cols-2 @min-[1000px]:grid-cols-4">
        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Title</span>
          <Input
            size="sm"
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveEdits(); } }}
            disabled={isMutating}
          />
        </label>

        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Task Type</span>
          <Select
            size="sm"
            value={taskTypeDraft}
            onChange={(event) => setTaskTypeDraft(event.target.value as TaskType)}
            disabled={isMutating}
          >
            {TASK_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </label>

        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Estimate</span>
          <Input
            size="sm"
            inputMode="numeric"
            aria-describedby={`task-estimate-hint-${task.id}`}
            aria-invalid={fieldPlan.errors.estimate ? true : undefined}
            value={fieldDrafts.estimate}
            onChange={(event) => setFieldDrafts((current) => ({ ...current, estimate: event.target.value }))}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveEdits(); } }}
            disabled={isMutating}
            placeholder="Minutes, e.g. 45 or 1h 30m"
          />
          <span id={`task-estimate-hint-${task.id}`} className={`block text-xs ${fieldPlan.errors.estimate ? "text-danger" : "text-muted-foreground"}`}>
            {fieldPlan.errors.estimate ?? `Now ${estimateText(task.estimated_minutes)}${task.estimate_source && task.estimate_source !== "manual" ? ` (${task.estimate_source === "llm" ? "suggested" : "default"})` : ""}.`}
          </span>
        </label>

        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Priority</span>
          <Input
            size="sm"
            inputMode="numeric"
            aria-describedby={`task-priority-hint-${task.id}`}
            aria-invalid={fieldPlan.errors.priority ? true : undefined}
            value={fieldDrafts.priority}
            onChange={(event) => setFieldDrafts((current) => ({ ...current, priority: event.target.value }))}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveEdits(); } }}
            disabled={isMutating}
            placeholder="0 to 100"
          />
          <span id={`task-priority-hint-${task.id}`} className={`block text-xs ${fieldPlan.errors.priority ? "text-danger" : "text-muted-foreground"}`}>
            {fieldPlan.errors.priority ?? priorityHint(task)}
          </span>
        </label>

        <div className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" aria-hidden="true">Start</span>
          <DateField
            label="Start"
            allowTyping
            readBack={false}
            // On the Today preview the deadline has no Clear here, so Start's says whose it is (Slice B).
            clearText={lockDue ? "Clear start date" : undefined}
            value={startDateDraft}
            onChange={setStartDateDraft}
            onBlur={normalizeStartDateDraft}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                normalizeStartDateDraft();
                saveEdits();
              }

              if (event.key === "Escape") {
                setStartDateDraft(currentStartDate);
                skipStartNormalizeRef.current = true;
                event.currentTarget.blur();
                skipStartNormalizeRef.current = false;
              }
            }}
            disabled={isMutating}
            placeholder="Optional, e.g. t or 10/26"
            invalid={Boolean(startDateResolution.error || rangeError)}
            hintTone={startDateResolution.error || rangeError ? "danger" : savedRangeHint ? "warning" : "muted"}
            hint={startDateResolution.error
              ?? rangeError
              ?? savedRangeHint
              ?? (startLandsOn
                ? <>Starts <b className="font-semibold text-foreground">{startLandsOn}</b>. Not late until after the due date.</>
                : "For a task that takes more than a day. Leave blank for none.")}
          />
        </div>

        <div className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" aria-hidden="true">Due</span>
          <DateField
            label="Due"
            allowTyping
            readBack={false}
            value={dueDateDraft}
            onChange={setDueDateDraft}
            onBlur={normalizeDueDateDraft}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                normalizeDueDateDraft();
                saveEdits();
              }

              if (event.key === "Escape") {
                setDueDateDraft(currentDueDate);
                event.currentTarget.blur();
              }
            }}
            disabled={isMutating || lockDue}
            // Locked (the preview): no date chips and no Clear here; clearing lives inside Move due date.
            chips={!lockDue}
            clearable={!lockDue}
            placeholder="YYYY-MM-DD or t+7"
            invalid={Boolean(dueDateResolution.error)}
            hintTone={dueDateResolution.error ? "danger" : "muted"}
            hint={lockDue ? "Use Move due date at the top to change the deadline." : <>
              {dueDateResolution.error
                ?? (dueLandsOn
                  ? <>Lands on <b className="font-semibold text-foreground">{dueLandsOn}</b>.</>
                  : "Leave blank to clear. Shortcuts: t+30, w+1, m+1, y+1.")}
              {followLine ? <> <b className="font-semibold text-foreground">{followLine}</b>; you can change that after.</> : null}
            </>}
          />
        </div>

        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Waiting On</span>
          <Input
            size="sm"
            data-field="waiting_on"
            value={waitingOnDraft}
            onChange={(event) => setWaitingOnDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveEdits(); } }}
            disabled={isMutating}
            placeholder={task.status === "Blocked/Waiting" ? "Who or what is this waiting on?" : "Optional context"}
          />
        </label>

        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Application</span>
          <Select
            size="sm"
            value={implementationIdDraft}
            onChange={(event) => setImplementationIdDraft(event.target.value)}
            disabled={isMutating || loadingAssignments}
          >
            <option value="">{loadingAssignments ? "Loading..." : "Unassigned"}</option>
            {implementations.map((implementation) => (
              <option key={implementation.id} value={implementation.id}>
                {implementation.name}
              </option>
            ))}
          </Select>
        </label>

        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Project</span>
          <Select
            size="sm"
            value={projectIdDraft}
            onChange={(event) => {
              const nextProjectIdValue = event.target.value;
              if (nextProjectIdValue !== projectIdDraft) { setSectionIdDraft(""); } setProjectIdDraft(nextProjectIdValue);
            }}
            disabled={isMutating || loadingAssignments}
          >
            <option value="">{loadingAssignments ? "Loading..." : "Unassigned"}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
        </label>

        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Section</span>
          <Select
            size="sm"
            value={sectionIdDraft}
            onChange={(event) => setSectionIdDraft(event.target.value)}
            disabled={isMutating || !projectIdDraft || loadingProjectSections}
          >
            <option value="">
              {!projectIdDraft
                ? "Select a project first"
                : loadingProjectSections
                  ? "Loading..."
                  : projectSections.length === 0
                    ? "No sections"
                    : "No section"}
            </option>
            {projectSections.map((section) => (
              <option key={section.id} value={section.id}>
                {section.name}
              </option>
            ))}
          </Select>
        </label>

        <label className="space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sprint</span>
          <Select
            size="sm"
            value={sprintIdDraft}
            onChange={(event) => setSprintIdDraft(event.target.value)}
            disabled={isMutating}
          >
            <option value="">{sprintsLoading ? "Loading..." : "Unassigned"}</option>
            {sprints.map((sprint) => (
              <option key={sprint.id} value={sprint.id}>
                {sprint.name}
              </option>
            ))}
          </Select>
        </label>

        <label className="flex items-start gap-2 self-end pb-2 text-sm text-foreground pointer-coarse:min-h-11">
          <input
            type="checkbox"
            checked={fieldDrafts.blocker}
            onChange={(event) => setFieldDrafts((current) => ({ ...current, blocker: event.target.checked }))}
            disabled={isMutating}
            className="mt-0.5 h-4 w-4 accent-accent"
          />
          <span>
            <span className="font-medium">Blocker</span>
            <span className="block text-xs text-muted-foreground">Holds up other work (shows a Blocker flag).</span>
          </span>
        </label>
      </div>

      <div className="mt-3 block space-y-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tags</span>
        <div className="rounded border border-stroke bg-panel p-2">
          <div className="mb-2 rounded-md border border-violet-500/20 bg-violet-500/5 px-2.5 py-2 text-sm text-foreground">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={inheritsPersonalFromProject || hasPersonalTag({ tags: tagsDraft })}
                onChange={(event) => setTagsDraft((current) => setPersonalTag(current, event.target.checked))}
                disabled={isMutating || inheritsPersonalFromProject}
                className="h-4 w-4 accent-violet-500"
              />
              <span className="font-medium">Personal task</span>
            </label>
            {inheritsPersonalFromProject ? (
              <p className="ml-6 mt-0.5 text-xs text-muted-foreground">
                Inherited from {selectedProject?.name}. Change the project to make this a work task.
              </p>
            ) : null}
          </div>
          {tagsDraft.length > 0 ? (
            <TaskTagChips tags={tagsDraft} onRemove={removeTag} className="mb-2" />
          ) : null}
          <input
            value={tagInput}
            onChange={(event) => setTagInput(event.target.value)}
            onBlur={commitTagInput}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                commitTagInput();
              }
            }}
            disabled={isMutating}
            placeholder="Add a tag and press Enter or comma"
            className="w-full border-0 bg-transparent px-0 py-0 text-sm text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>
        <p className="text-xs text-muted-foreground">Tags are stored in lowercase. Click Save edits to persist tag changes.</p>
      </div>

      <label className="mt-3 block space-y-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Description</span>
        <Textarea
          size="sm"
          className="resize-y"
          value={descriptionDraft}
          onChange={(event) => setDescriptionDraft(event.target.value)}
          disabled={isMutating}
          rows={4}
          placeholder="Add context, links, and detailed notes for this task..."
        />
      </label>

      <div className="mt-3 rounded-lg border border-stroke bg-panel-muted p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recurrence</h5>
            <p className="mt-1 text-xs text-muted-foreground">
              Configure repeating tasks here. Templates are flagged separately from the parking lot and removed from sprint assignment.
            </p>
          </div>
          {!generatedInstance ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void saveRecurrence()}
              disabled={!canSaveRecurrence}
            >
              {isUpdatingRecurrence ? "Saving..." : "Save recurrence"}
            </Button>
          ) : null}
        </div>

        {generatedInstance ? (
          <p className="mt-3 rounded border border-warning-border bg-warning-soft px-3 py-2 text-xs text-warning">
            This task was generated from a recurring template. Open the template task to change its recurrence pattern.
          </p>
        ) : (
          <>
            <label className="mt-3 flex items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                checked={recurrenceEnabledDraft}
                onChange={(event) => {
                  const nextChecked = event.target.checked;
                  setRecurrenceEnabledDraft(nextChecked);
                  setRecurrenceError(null);
                  if (nextChecked && recurrenceNextDueDraft.trim().length === 0) {
                    const nextDate = defaultRecurrenceNextDue || localDateString();
                    setRecurrenceNextDueDraft(nextDate);
                    setRecurrenceDayOfWeekDraft(String(getDayOfWeekFromDate(nextDate)));
                    setRecurrenceDayOfMonthDraft(String(getDayOfMonthFromDate(nextDate)));
                  }
                }}
                disabled={isMutating}
                className="h-4 w-4 rounded border-stroke accent-accent"
              />
              This task repeats
            </label>

            {recurrenceEnabledDraft ? (
              <div className="mt-3 space-y-3">
                <div className="grid gap-3 @min-[440px]:grid-cols-2 @min-[1000px]:grid-cols-4">
                <label className="space-y-1">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Frequency</span>
                  <Select
                    size="sm"
                    value={recurrenceFrequencyDraft}
                    onChange={(event) => setRecurrenceFrequencyDraft(event.target.value as TaskRecurrenceFrequency)}
                    disabled={isMutating}
                  >
                    {RECURRENCE_FREQUENCIES.map((frequency) => (
                      <option key={frequency} value={frequency}>
                        {RECURRENCE_LABELS[frequency]}
                      </option>
                    ))}
                  </Select>
                </label>

                <div className="space-y-1">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" aria-hidden="true">Next Due</span>
                  <DateField
                    label="Next due"
                    readBack={false}
                    clearText={lockDue ? "Clear next due date" : undefined}
                    value={recurrenceNextDueDraft}
                    onChange={setRecurrenceNextDueDraft}
                    disabled={isMutating}
                    invalid={!recurrenceNextDueValid}
                    hintTone={recurrenceNextDueValid ? "muted" : "danger"}
                    hint={normalizedRecurrenceNextDue.length > 0 && recurrenceNextDueValid
                      ? `Template schedules from ${formatDateOnly(normalizedRecurrenceNextDue)}.`
                      : "Leave blank to infer from the task due date or today."}
                  />
                </div>

                {recurrenceNeedsDayOfWeek ? (
                  <label className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Weekday</span>
                    <Select
                      size="sm"
                      value={recurrenceDayOfWeekDraft}
                      onChange={(event) => setRecurrenceDayOfWeekDraft(event.target.value)}
                      disabled={isMutating}
                    >
                      {WEEKDAY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </Select>
                  </label>
                ) : null}

                {recurrenceNeedsDayOfMonth ? (
                  <label className="space-y-1">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Day of Month</span>
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={recurrenceDayOfMonthDraft}
                      onChange={(event) => setRecurrenceDayOfMonthDraft(event.target.value)}
                      disabled={isMutating}
                      aria-invalid={!recurrenceDayOfMonthValid ? "true" : "false"}
                      className={`w-full rounded border bg-panel px-2.5 py-1.5 text-sm text-foreground outline-none transition disabled:cursor-not-allowed disabled:opacity-60 ${
                        recurrenceDayOfMonthValid ? "border-stroke focus:border-accent" : "border-danger-border focus:border-red-400"
                      }`}
                    />
                  </label>
                ) : null}
                </div>

                <label className="flex items-start gap-2 rounded border border-stroke bg-panel px-3 py-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={recurrenceAutoMarkMissedDraft}
                    onChange={(event) => setRecurrenceAutoMarkMissedDraft(event.target.checked)}
                    disabled={isMutating}
                    className="mt-0.5 h-4 w-4 rounded border-stroke accent-accent"
                  />
                  <span>
                    <span className="block font-medium">Auto-mark prior occurrence missed</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      When the series advances, older unfinished occurrences become Missed instead of accumulating in the active backlog.
                    </span>
                  </span>
                </label>
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">
                {editableRecurrence
                  ? "Turn recurrence off and save to stop generating future tasks."
                  : "Turn this on to make the task repeat on a schedule."}
              </p>
            )}
          </>
        )}

        {recurrenceError ? (
          <p className="mt-3 rounded border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
            {recurrenceError}
          </p>
        ) : null}
      </div>
    </section>
  );
}
