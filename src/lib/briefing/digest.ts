import type { SupabaseClient } from "@supabase/supabase-js";
import {
  normalizeCommitmentRows,
  type IntelligenceCommitment,
} from "@/lib/briefing/intelligence";
import { readBriefingOpenReviewItems } from "@/lib/briefing/open-review-items";
import { isPastDue } from "@/lib/task-range";
import type {
  BriefingOpenReviewItem,
  DailyBriefStatusUpdateRecommendation,
} from "@/lib/briefing/contracts";
import {
  buildDayWindows,
  decorateCalendarEvent,
  normalizeRequestedRange,
  parseEventPeople,
  type ApiCalendarEvent,
  type CalendarTemporalStatus,
} from "@/lib/calendar";
import { buildCalendarEntityId } from "@/lib/calendar-event-identity";
import { detectBriefingMode, formatETTime, getTodayET, getTomorrowET, type BriefingMode } from "@/lib/briefing";
import { identifyPrepTasks, type TaskInput } from "@/lib/briefing/prep-tasks";
import {
  briefEditionForDigestMode,
  buildNewCommentsSection,
  pickPreviousBrief,
  resolveCommentWindow,
  type NewCommentsSection,
  type PreviousBriefRef,
} from "@/lib/briefing/comment-window";
import { listRecentBriefSaves } from "@/lib/briefs/service";
import { isSystemComment } from "@/lib/task-page";
import { fetchWorkDigestSection, type WorkDigestSection } from "@/lib/briefing/work-digest";
import {
  buildListTotals,
  describeDuplicates,
  groupByIdenticalTitle,
  isoRange,
  type ListTotals,
} from "@/lib/briefing/collapse";
import { addDateOnlyDays, normalizeDateOnly } from "@/lib/date-only";
import { planDayLabel } from "@/lib/task-plan-day";
import { readIntelligenceTaskContexts } from "@/lib/intelligence-layer";
import { hydrateNotes } from "@/lib/notes-relations";
import { normalizeNoteRow } from "@/lib/notes-shared";
import {
  groupTasksByProjectSections,
  listOwnedProjectSections,
} from "@/lib/project-sections";
import {
  normalizeTaskWithRelationsList,
  TASK_WITH_RELATIONS_SELECT,
} from "@/lib/task-relations";
import {
  buildWorkEodReview,
  type PersistedEodReviewPayload,
  type WorkEodReviewRead,
  type WorkEodReviewTaskItem,
} from "@/lib/work-intelligence/eod-review";
import {
  buildReviewSnapshotSummary,
  buildReviewSnapshotTitle,
  upsertReviewSnapshot,
} from "@/lib/briefing/review-snapshots";
import { workExecutionStateRead } from "@/lib/work-intelligence/execution-state";
import { workPriorityStackRead, type WorkPriorityStackItem } from "@/lib/work-intelligence/priority-stack";
import { readStatusUpdateRecommendations, type WorkStatusUpdateRecommendation } from "@/lib/work-intelligence/status-update-recommendations";
import {
  buildTaskContextLabel,
  buildWorkIntelligenceSnapshot,
  compareByPriorityThenUpdate,
  getLatestTimestamp,
} from "@/lib/work-intelligence/snapshot";
import type {
  WorkIntelligenceCommentRow,
  WorkIntelligenceSprintRecord,
  WorkIntelligenceTask,
  WorkSprintSummary,
} from "@/lib/work-intelligence/types";
import { DEFAULT_WORKDAY_CONFIG } from "@/lib/workday";
import { excludePersonalCommitments, excludePersonalTasks } from "@/lib/personal-exclusion";
import type { CommitmentDirection, NoteWithDetails, TaskStatus } from "@/types/database";

const ET_TIMEZONE = DEFAULT_WORKDAY_CONFIG.timezone;
const RECENTLY_UNBLOCKED_FAMILY = "recently_unblocked";

export type DailyBriefMode = BriefingMode | "auto";

interface CalendarEventRow {
  source: CalendarEventSource;
  external_event_id: string;
  start_at: string;
  end_at: string;
  title: string;
  with_display: string[] | null;
  body_scrubbed_preview: string | null;
  is_all_day: boolean;
}

type CalendarEventSource = "local" | "ical" | "graph";

interface CalendarEventContextRow {
  source: CalendarEventSource;
  external_event_id: string;
  meeting_context: string | null;
}

interface NoteLinkCountRow {
  entity_id: string;
  note_id: string;
}

type TaskWithRelations = WorkIntelligenceTask;

interface OpenCommitmentRow {
  id: string;
  title: string;
  direction: CommitmentDirection;
  status: "Open";
  due_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  stakeholder: { id: string; name: string } | null;
  task: { id: string; title: string; status: TaskStatus } | null;
}

interface StakeholderNameRow {
  id: string;
  name: string;
}

type TaskCommentRow = WorkIntelligenceCommentRow;

export interface DailyBriefDigestTaskItem {
  id: string;
  title: string;
  status: TaskStatus;
  project_id: string | null;
  project_name: string | null;
  project_has_sections?: boolean;
  section_id: string | null;
  section_name: string | null;
  due_at: string | null;
  due_label: string | null;
  context: string | null;
  reason: string;
  recent_update: string | null;
  /**
   * When this task row was created. Compare it with the previous brief before
   * saying a task or list is new, duplicated or growing: a count that changes
   * between briefs does not by itself mean new rows.
   */
  created_at: string | null;
  /** The recurring template this row came from; null for one-off tasks and for copies whose template was deleted. */
  recurring_template_id: string | null;
  /** plan_day_today only: the plan day (081); a day before today means it rolled forward (never late). */
  plan_day?: string | null;
  /** Prep lists only: how many open tasks share this exact title (1 = unique). */
  duplicate_count?: number;
  /** Prep lists only: the other tasks collapsed into this entry (the entry's own id is `id`). */
  duplicate_task_ids?: string[];
  /** Prep lists only, when duplicate_count > 1: oldest and newest created_at among the copies. */
  duplicates_created_from?: string | null;
  duplicates_created_to?: string | null;
  supporting_notes: Array<{
    id: string;
    title: string;
    excerpt: string | null;
    relation_reasons: string[];
    updated_at: string;
  }>;
  active_decisions: Array<{
    id: string;
    title: string;
    summary: string;
    updated_at: string;
  }>;
}

export interface DailyBriefDigestMeetingItem {
  title: string;
  time_range_et: string;
  temporal_status: CalendarTemporalStatus;
  with_display: string[];
  notes: string | null;
  stakeholder_names: string[];
  open_commitments: Array<{
    id: string;
    title: string;
    direction: CommitmentDirection;
    stakeholder_name: string;
    due_at: string | null;
  }>;
  related_tasks: Array<{
    id: string;
    title: string;
    status: TaskStatus;
  }>;
  linked_notes: Array<{
    id: string;
    title: string;
    excerpt: string | null;
    updated_at: string;
  }>;
  linked_decisions: Array<{
    id: string;
    title: string;
    summary: string;
    updated_at: string;
  }>;
}

export interface DailyBriefDigestCommitmentGroup {
  stakeholder_id: string;
  stakeholder_name: string;
  commitments: Array<{
    id: string;
    title: string;
    direction: CommitmentDirection;
    due_at: string | null;
    task_title: string | null;
  }>;
}

export interface DailyBriefSyncRecommendation {
  action: "add" | "keep" | "drop";
  task_id: string;
  title: string;
  reason: string;
}

export type DailyBriefOpenReviewItem = BriefingOpenReviewItem;

export type DailyBriefSprintSummary = WorkSprintSummary;

export interface DailyBriefDigestCounts {
  /** By the due date only; plans never change it. */
  overdue: number;
  due_soon: number;
  blocked: number;
  in_progress: number;
  done_today: number;
  missed_yesterday: number;
  remaining_meetings: number;
  stale_followups: number;
  open_commitments_theirs: number;
  open_commitments_ours: number;
  /** Open tasks planned for today (plan today, or a passed plan rolled forward; overdue ones left out). Separate from due_soon / overdue (D4). */
  plan_day_today: number;
  /** Of those, the ones not due today (the mock's "planned ahead"). */
  planned_ahead: number;
}

export interface DailyBriefComputedSignals {
  is_day_overloaded: boolean;
  top_risk: string | null;
  waiting_on_others_count: number;
  momentum_score: number;
  meeting_heavy_afternoon: boolean;
  capacity_rag: "Green" | "Yellow" | "Red";
  available_minutes: number;
  required_minutes: number;
}

export interface DailyBriefDigestResponse {
  requestedDate: string;
  mode: BriefingMode;
  currentTimeET: string;
  generatedAt: string;
  /** Start of the activity window: the previous brief's save (see `new_comments.source`), capped, else the day start. */
  since: string | null;
  subject: string;
  markdown: string;
  narrative: string;
  sprint: DailyBriefSprintSummary | null;
  tasks: {
    due_soon: DailyBriefDigestTaskItem[];
    blocked: DailyBriefDigestTaskItem[];
    in_progress: DailyBriefDigestTaskItem[];
    completed_today: DailyBriefDigestTaskItem[];
    missed_yesterday: DailyBriefDigestTaskItem[];
    stale_followups: DailyBriefDigestTaskItem[];
    rolled_to_tomorrow: DailyBriefDigestTaskItem[];
    tomorrow_prep: DailyBriefDigestTaskItem[];
    /** Morning only: tasks that prepare for today's meetings still ahead (identifyPrepTasks on today's events). */
    today_prep: DailyBriefDigestTaskItem[];
    /**
     * Planned for today (081 plan days, D4): open tasks whose plan day is today or has passed (a passed
     * plan rolls forward to today and is never late or missed), undated ones included. Overdue tasks are
     * left out (their due date wins). Never changes due_soon or the overdue count.
     */
    plan_day_today: DailyBriefDigestTaskItem[];
  };
  /**
   * "1 due today · 2 planned ahead · 1 overdue" (the mock's line; due today / overdue by the due date only).
   * Its overdue number is counts.overdue's rule (the due time has passed), so the two always agree.
   */
  plan_day_line: string;
  counts: DailyBriefDigestCounts;
  /**
   * Real sizes of the prep lists: `tasks` before collapsing identical titles,
   * `entries` after, `shown` as returned. Use these, not the array length,
   * when saying how many tasks there are.
   */
  list_totals: {
    today_prep: ListTotals;
    tomorrow_prep: ListTotals;
  };
  signals: DailyBriefComputedSignals;
  meetings: DailyBriefDigestMeetingItem[];
  commitments: {
    theirs: DailyBriefDigestCommitmentGroup[];
    ours: DailyBriefDigestCommitmentGroup[];
  };
  open_review_items: DailyBriefOpenReviewItem[];
  /**
   * Every work task with a comment written since the window start (hand-backs,
   * REVIEW and HANDOFF first), with the window it used. Read the full thread
   * with list_task_comments before saying what a comment means.
   */
  new_comments: NewCommentsSection;
  /**
   * Today's (ET) work digest notes ("Work digest YYYY-MM-DD AM" / "PM", filed
   * from Brent's Copilot digest), re-validated on read: `am` for the morning
   * and midday, `am` + `pm` for the EOD. Each is `ok` (parsed items and still
   * waiting list), `missing` or `unreadable` with a reason; never throws.
   */
  work_digest: WorkDigestSection;
  status_update_recommendations: DailyBriefStatusUpdateRecommendation[];
  guidance_title: "Where to Start" | "Afternoon Focus" | "Tomorrow Prep";
  guidance: string[];
  suggested_sync_today: DailyBriefSyncRecommendation[];
}

interface BuildDigestOptions {
  supabase: SupabaseClient;
  userId: string;
  mode?: DailyBriefMode;
  date?: string | null;
  since?: string | null;
}

interface CommentActivity {
  count: number;
  latestAt: string;
  latestSnippet: string | null;
}

function buildContextKey(source: CalendarEventSource, externalEventId: string): string {
  return `${source}::${externalEventId}`;
}

function truncate(value: string, max = 140): string {
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (trimmed.length <= max) {
    return trimmed;
  }

  return `${trimmed.slice(0, Math.max(0, max - 1)).trimEnd()}...`;
}

function safeIso(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}

function formatDateOnlyLabel(dateOnly: string): string {
  return new Date(`${dateOnly}T12:00:00.000Z`).toLocaleDateString("en-US", {
    timeZone: ET_TIMEZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function formatEtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone: ET_TIMEZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function formatEtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: ET_TIMEZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }) + " ET";
}

function formatEtDueLabel(dueAt: string | null, now: Date, requestedDate: string): string | null {
  if (!dueAt) {
    return null;
  }

  const dueMs = new Date(dueAt).getTime();
  if (Number.isNaN(dueMs)) {
    return null;
  }

  const dateEt = new Date(dueAt).toLocaleDateString("en-CA", { timeZone: ET_TIMEZONE });
  const timeEt = new Date(dueAt).toLocaleTimeString("en-US", {
    timeZone: ET_TIMEZONE,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  // Late only after the due date (task-range.ts), never because of a start date.
  if (isPastDue(dueAt, now)) {
    if (dateEt === requestedDate) {
      return `Overdue since ${timeEt} ET`;
    }
    return `Overdue since ${formatEtDateTime(dueAt)}`;
  }

  if (dateEt === requestedDate) {
    return `Due today at ${timeEt} ET`;
  }

  return `Due ${formatEtDateTime(dueAt)}`;
}

function buildStaleFollowupReason(task: TaskWithRelations): string {
  if (task.follow_up_at) {
    return `Follow-up date passed at ${formatEtDateTime(task.follow_up_at)}`;
  }

  return `No follow-up set and it has been idle since ${formatEtDateTime(task.updated_at)}`;
}

function buildRecentUpdate(task: TaskWithRelations, commentActivity: Map<string, CommentActivity>, sinceIso: string | null): string | null {
  const taskUpdatedAt = safeIso(task.updated_at);
  const comment = commentActivity.get(task.id);

  const taskWasUpdatedSinceWindow = Boolean(taskUpdatedAt && (!sinceIso || taskUpdatedAt >= sinceIso));
  if (task.status === "Done" && taskWasUpdatedSinceWindow) {
    return `Marked done at ${formatEtDateTime(task.updated_at)}`;
  }

  if (comment) {
    if (comment.count === 1 && comment.latestSnippet) {
      return `New comment: "${comment.latestSnippet}"`;
    }

    if (comment.latestSnippet) {
      return `${comment.count} new comments, latest: "${comment.latestSnippet}"`;
    }

    return `${comment.count} new comments`;
  }

  if (taskWasUpdatedSinceWindow) {
    return `Updated at ${formatEtDateTime(task.updated_at)}`;
  }

  return null;
}

function buildTaskReason(task: TaskWithRelations, now: Date, requestedDate: string): string {
  if (task.status === "Blocked/Waiting") {
    return task.waiting_on ? `Waiting on ${task.waiting_on}` : "Blocked and needs a clear next move";
  }

  if (task.due_at) {
    const dueMs = new Date(task.due_at).getTime();
    if (Number.isFinite(dueMs) && dueMs < now.getTime()) {
      return "Already past due";
    }

    const dueDateEt = new Date(task.due_at).toLocaleDateString("en-CA", { timeZone: ET_TIMEZONE });
    if (dueDateEt === requestedDate) {
      return "Needs attention today";
    }
  }

  if (task.status === "In Progress") {
    return "Active work already in motion";
  }

  if (task.blocker) {
    return "This is marked as a blocker";
  }

  return "High-leverage work to keep moving";
}

function formatNoteHeadline(title: string, excerpt: string | null): string {
  return excerpt ? `${title}: ${excerpt}` : title;
}

function formatDecisionHeadline(title: string, summary: string): string {
  return summary ? `${title}: ${truncate(summary, 140)}` : title;
}

export function toTaskDigestItem(
  task: TaskWithRelations,
  now: Date,
  requestedDate: string,
  commentActivity: Map<string, CommentActivity>,
  sinceIso: string | null
): DailyBriefDigestTaskItem {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    project_id: task.project_id,
    project_name: task.project?.name ?? null,
    section_id: task.section_id,
    section_name: task.section_name ?? null,
    due_at: task.due_at,
    due_label: formatEtDueLabel(task.due_at, now, requestedDate),
    context: buildTaskContextLabel(task),
    reason: buildTaskReason(task, now, requestedDate),
    recent_update: buildRecentUpdate(task, commentActivity, sinceIso),
    created_at: task.created_at ?? null,
    recurring_template_id: task.recurring_template_id ?? null,
    supporting_notes: [],
    active_decisions: [],
  };
}

/** Append the "N identical open tasks, listed once" note to a reason; a reason that already ends in a period keeps just one. */
export function withDuplicateNote(reason: string, duplicates: string): string {
  return duplicates ? `${reason.replace(/[.\s]+$/, "")}. ${duplicates}, listed once` : reason;
}

/**
 * Collapse tasks with identical titles into one entry (the first one, in the
 * list's existing order) that reports how many copies there are, which ones,
 * and when the oldest and newest were created.
 */
export function collapseDigestTaskItems(items: DailyBriefDigestTaskItem[]): DailyBriefDigestTaskItem[] {
  return groupByIdenticalTitle(items, (item) => item.title).map((group) => {
    const copies = group.members;
    const range = copies.length > 1 ? isoRange(copies.map((copy) => copy.created_at)) : null;
    const duplicates = describeDuplicates(copies.length);

    return {
      ...group.first,
      reason: withDuplicateNote(group.first.reason, duplicates),
      duplicate_count: copies.length,
      duplicate_task_ids: copies.slice(1).map((copy) => copy.id),
      duplicates_created_from: range?.from ?? null,
      duplicates_created_to: range?.to ?? null,
    };
  });
}

function matchesStakeholderName(text: string, stakeholderName: string): boolean {
  return text.toLowerCase().includes(stakeholderName.trim().toLowerCase());
}

function findStakeholdersForEvent(event: ApiCalendarEvent, stakeholders: StakeholderNameRow[]): StakeholderNameRow[] {
  const searchable = [event.title, ...event.with_display].join(" | ");
  return stakeholders.filter((stakeholder) => matchesStakeholderName(searchable, stakeholder.name));
}

function findRelatedTasksForStakeholders(
  matchedStakeholders: StakeholderNameRow[],
  tasks: TaskWithRelations[]
): Array<{ id: string; title: string; status: TaskStatus }> {
  if (matchedStakeholders.length === 0) {
    return [];
  }

  const results = tasks.filter((task) => {
    const mentions = task.stakeholder_mentions.map((value) => value.toLowerCase());
    const waitingOn = task.waiting_on?.toLowerCase() ?? "";
    const title = task.title.toLowerCase();
    return matchedStakeholders.some((stakeholder) => {
      const name = stakeholder.name.toLowerCase();
      return mentions.some((mention) => name.includes(mention) || mention.includes(name)) ||
        waitingOn.includes(name) ||
        title.includes(name);
    });
  });

  return results
    .sort(compareByPriorityThenUpdate)
    .slice(0, 3)
    .map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
    }));
}

function buildCommitmentGroups(
  commitments: OpenCommitmentRow[],
  direction: CommitmentDirection
): DailyBriefDigestCommitmentGroup[] {
  const grouped = new Map<string, DailyBriefDigestCommitmentGroup>();

  for (const commitment of commitments) {
    if (commitment.direction !== direction || !commitment.stakeholder) {
      continue;
    }

    const existing = grouped.get(commitment.stakeholder.id);
    const item = {
      id: commitment.id,
      title: commitment.title,
      direction: commitment.direction,
      due_at: commitment.due_at,
      task_title: commitment.task?.title ?? null,
    };

    if (!existing) {
      grouped.set(commitment.stakeholder.id, {
        stakeholder_id: commitment.stakeholder.id,
        stakeholder_name: commitment.stakeholder.name,
        commitments: [item],
      });
      continue;
    }

    existing.commitments.push(item);
  }

  return [...grouped.values()]
    .map((group) => ({
      ...group,
      commitments: group.commitments.sort((left, right) => {
        const leftDue = left.due_at ? new Date(left.due_at).getTime() : Number.POSITIVE_INFINITY;
        const rightDue = right.due_at ? new Date(right.due_at).getTime() : Number.POSITIVE_INFINITY;
        return leftDue - rightDue;
      }),
    }))
    .sort((left, right) => left.stakeholder_name.localeCompare(right.stakeholder_name));
}

function buildMeetingDigestItems(
  meetings: ApiCalendarEvent[],
  stakeholders: StakeholderNameRow[],
  openCommitments: OpenCommitmentRow[],
  tasks: TaskWithRelations[],
  meetingNotesByEntity: Map<string, NoteWithDetails[]>
): DailyBriefDigestMeetingItem[] {
  return meetings.map((event) => {
    const matchedStakeholders = findStakeholdersForEvent(event, stakeholders);
    const stakeholderIds = new Set(matchedStakeholders.map((stakeholder) => stakeholder.id));
    const meetingEntityId = event.source
      ? buildCalendarEntityId({
          source: event.source,
          externalEventId: event.external_event_id,
          startAt: event.start_at,
        })
      : null;
    const meetingNotes = meetingEntityId ? meetingNotesByEntity.get(meetingEntityId) ?? [] : [];
    const relatedCommitments = openCommitments
      .filter((commitment) => commitment.stakeholder && stakeholderIds.has(commitment.stakeholder.id))
      .sort((left, right) => {
        const leftDue = left.due_at ? new Date(left.due_at).getTime() : Number.POSITIVE_INFINITY;
        const rightDue = right.due_at ? new Date(right.due_at).getTime() : Number.POSITIVE_INFINITY;
        return leftDue - rightDue;
      })
      .slice(0, 4)
      .map((commitment) => ({
        id: commitment.id,
        title: commitment.title,
        direction: commitment.direction,
        stakeholder_name: commitment.stakeholder?.name ?? "Unknown",
        due_at: commitment.due_at,
      }));

    const notes = [event.meeting_context, event.body_scrubbed_preview]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .map((value) => truncate(value, 180))[0] ?? null;

    const linkedNotes = meetingNotes
      .map((note) => ({
        id: note.id,
        title: note.title,
        excerpt: truncate(note.body_markdown, 180),
        updated_at: note.updated_at,
      }))
      .slice(0, 2);
    const linkedDecisions = meetingNotes
      .flatMap((note) => note.decisions)
      .filter((decision) => decision.decision_status === "active")
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
      .map((decision) => ({
        id: decision.id,
        title: decision.title,
        summary: truncate(decision.summary, 160) ?? decision.summary,
        updated_at: decision.updated_at,
      }))
      .slice(0, 3);
    const taskByRelatedId = new Map(
      findRelatedTasksForStakeholders(matchedStakeholders, tasks).map((task) => [task.id, task])
    );

    for (const note of meetingNotes) {
      for (const taskLink of note.task_links) {
        if (!taskLink.task) {
          continue;
        }
        taskByRelatedId.set(taskLink.task.id, {
          id: taskLink.task.id,
          title: taskLink.task.title,
          status: taskLink.task.status,
        });
      }
    }

    return {
      title: event.title,
      time_range_et: event.time_range_et ?? "All day",
      temporal_status: event.temporal_status ?? "upcoming",
      with_display: event.with_display,
      notes,
      stakeholder_names: matchedStakeholders.map((stakeholder) => stakeholder.name),
      open_commitments: relatedCommitments,
      related_tasks: [...taskByRelatedId.values()].slice(0, 4),
      linked_notes: linkedNotes,
      linked_decisions: linkedDecisions,
    };
  });
}

function buildTaskNoteContextMap(
  contexts: Awaited<ReturnType<typeof readIntelligenceTaskContexts>>
): Map<string, Pick<DailyBriefDigestTaskItem, "supporting_notes" | "active_decisions">> {
  return new Map(
    contexts.map((context) => {
      const activeDecisions = context.notes
        .flatMap((note) => note.decisions)
        .filter((decision) => decision.decisionStatus === "active")
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
      const dedupedDecisions = [...new Map(activeDecisions.map((decision) => [decision.id, decision])).values()]
        .slice(0, 2)
        .map((decision) => ({
          id: decision.id,
          title: decision.title,
          summary: truncate(decision.summary, 160) ?? decision.summary,
          updated_at: decision.updatedAt,
        }));

      return [
        context.task.id,
        {
          supporting_notes: context.notes.slice(0, 2).map((note) => ({
            id: note.id,
            title: note.title,
            excerpt: note.excerpt ? truncate(note.excerpt, 180) : null,
            relation_reasons: note.relationReasons,
            updated_at: note.updatedAt,
          })),
          active_decisions: dedupedDecisions,
        },
      ];
    })
  );
}

function applyTaskNoteContext(
  items: DailyBriefDigestTaskItem[],
  noteContextByTaskId: Map<string, Pick<DailyBriefDigestTaskItem, "supporting_notes" | "active_decisions">>
): DailyBriefDigestTaskItem[] {
  return items.map((item) => ({
    ...item,
    supporting_notes: noteContextByTaskId.get(item.id)?.supporting_notes ?? [],
    active_decisions: noteContextByTaskId.get(item.id)?.active_decisions ?? [],
  }));
}

function buildGuidanceLine(task: DailyBriefDigestTaskItem, prefix: string): string {
  const parts = [
    `${prefix} ${task.title}`,
    task.reason,
    task.due_label,
    task.context ? `Context: ${task.context}` : null,
  ].filter((value): value is string => Boolean(value));

  return `${parts.join(". ")}. [${task.id}]`;
}

function buildPriorityGuidanceLine(item: WorkPriorityStackItem, prefix: string): string {
  const parts = [
    `${prefix} ${item.title}`,
    item.whyNow[0] ?? "Highest-ranked current priority",
    item.context ? `Context: ${item.context}` : null,
  ].filter((value): value is string => Boolean(value));

  return `${parts.join(". ")}. [${item.taskId}]`;
}

function buildMorningGuidance(
  dueSoon: DailyBriefDigestTaskItem[],
  blocked: DailyBriefDigestTaskItem[],
  inProgress: DailyBriefDigestTaskItem[],
  topPriority: WorkPriorityStackItem | null
): string[] {
  const guidance: string[] = [];

  if (dueSoon[0]) {
    guidance.push(buildGuidanceLine(dueSoon[0], "Do this first:"));
  } else if (topPriority) {
    guidance.push(buildPriorityGuidanceLine(topPriority, "Do this first:"));
  }

  if (blocked[0]) {
    const waitingText = blocked[0].reason.startsWith("Waiting on") ? blocked[0].reason : `Unblock it: ${blocked[0].reason}`;
    guidance.push(`Send the follow-up on ${blocked[0].title}. ${waitingText}. [${blocked[0].id}]`);
  }

  if (inProgress[0]) {
    guidance.push(buildGuidanceLine(inProgress[0], "Protect time for:"));
  }

  return guidance.slice(0, 3);
}

function buildMiddayGuidance(
  dueSoon: DailyBriefDigestTaskItem[],
  blocked: DailyBriefDigestTaskItem[],
  inProgress: DailyBriefDigestTaskItem[],
  topPriority: WorkPriorityStackItem | null
): string[] {
  const guidance: string[] = [];

  if (inProgress[0]) {
    guidance.push(buildGuidanceLine(inProgress[0], "Finish the next meaningful chunk on:"));
  } else if (topPriority) {
    guidance.push(buildPriorityGuidanceLine(topPriority, "Protect focus on:"));
  }

  if (dueSoon[0]) {
    guidance.push(buildGuidanceLine(dueSoon[0], "Make room for:"));
  }

  if (blocked[0]) {
    guidance.push(`Clear the wait state on ${blocked[0].title}. ${blocked[0].reason}. [${blocked[0].id}]`);
  }

  return guidance.slice(0, 3);
}

function buildEodGuidance(
  tomorrowPrep: DailyBriefDigestTaskItem[],
  rolledOver: DailyBriefDigestTaskItem[]
): string[] {
  const guidance: string[] = [];

  if (tomorrowPrep[0]) {
    guidance.push(buildGuidanceLine(tomorrowPrep[0], "Prep tonight or first thing tomorrow for:"));
  }

  if (rolledOver[0]) {
    guidance.push(buildGuidanceLine(rolledOver[0], "Queue up a clean restart on:"));
  }

  if (tomorrowPrep[1]) {
    guidance.push(buildGuidanceLine(tomorrowPrep[1], "Have this ready too:"));
  }

  return guidance.slice(0, 3);
}

function buildMorningSyncRecommendations(
  dueSoon: DailyBriefDigestTaskItem[],
  blocked: DailyBriefDigestTaskItem[],
  inProgress: DailyBriefDigestTaskItem[]
): DailyBriefSyncRecommendation[] {
  const recommendations = [...dueSoon.slice(0, 2), ...blocked.slice(0, 1), ...inProgress.slice(0, 2)];
  const seen = new Set<string>();

  return recommendations
    .filter((task) => {
      if (seen.has(task.id)) {
        return false;
      }
      seen.add(task.id);
      return true;
    })
    .slice(0, 5)
    .map((task) => ({
      action: "add",
      task_id: task.id,
      title: task.title,
      reason: task.due_label ?? task.reason,
    }));
}

function buildMiddaySyncRecommendations(
  plannedTasks: TaskWithRelations[],
  dueSoon: DailyBriefDigestTaskItem[],
  inProgress: DailyBriefDigestTaskItem[]
): DailyBriefSyncRecommendation[] {
  const recommendations: DailyBriefSyncRecommendation[] = [];
  const seen = new Set<string>();

  for (const task of inProgress.slice(0, 2)) {
    seen.add(task.id);
    recommendations.push({
      action: "keep",
      task_id: task.id,
      title: task.title,
      reason: task.reason,
    });
  }

  for (const task of dueSoon.slice(0, 2)) {
    if (seen.has(task.id)) {
      continue;
    }
    seen.add(task.id);
    recommendations.push({
      action: "add",
      task_id: task.id,
      title: task.title,
      reason: task.due_label ?? task.reason,
    });
  }

  const droppable = plannedTasks
    .filter((task) => !seen.has(task.id) && task.priority_score < 70 && task.status === "Planned")
    .sort(compareByPriorityThenUpdate)
    .reverse()
    .slice(0, 1);

  for (const task of droppable) {
    recommendations.push({
      action: "drop",
      task_id: task.id,
      title: task.title,
      reason: "Lower urgency than the current afternoon work",
    });
  }

  return recommendations.slice(0, 5);
}

function buildSubject(
  mode: BriefingMode,
  requestedDate: string,
  dueSoonCount: number,
  completedTodayCount: number,
  meetingsCount: number,
  rolledOverCount: number
): string {
  const dateLabel = formatDateOnlyLabel(requestedDate);
  if (mode === "morning") {
    return `Morning Brief | ${dateLabel} | ${dueSoonCount} urgent task${dueSoonCount === 1 ? "" : "s"}, ${meetingsCount} meeting${meetingsCount === 1 ? "" : "s"} left`;
  }

  if (mode === "midday") {
    return `Midday Brief | ${dateLabel} | ${completedTodayCount} done, ${dueSoonCount} still urgent`;
  }

  return `EOD Brief | ${dateLabel} | ${completedTodayCount} done, ${rolledOverCount} rolling`;
}

function buildMorningNarrative(
  sprint: DailyBriefSprintSummary | null,
  dueSoon: DailyBriefDigestTaskItem[],
  blocked: DailyBriefDigestTaskItem[],
  inProgress: DailyBriefDigestTaskItem[],
  meetings: DailyBriefDigestMeetingItem[],
  missedYesterday: DailyBriefDigestTaskItem[]
): string {
  const sentences: string[] = [];
  sentences.push(
    dueSoon.length > 0
      ? `You are starting the day with ${dueSoon.length} overdue or due-soon task${dueSoon.length === 1 ? "" : "s"} and ${inProgress.length} item${inProgress.length === 1 ? "" : "s"} already in motion.`
      : `The task load is manageable this morning, with ${inProgress.length} item${inProgress.length === 1 ? "" : "s"} already active and no immediate due-date fires.`
  );

  if (sprint) {
    sentences.push(`Sprint check: ${sprint.health_assessment}`);
  }

  if (missedYesterday.length > 0) {
    const titles = [...new Set(missedYesterday.map((task) => task.title))];
    sentences.push(
      titles.length === 1
        ? `${titles[0]} was not completed yesterday and is recorded as Missed; today's occurrence is a separate task.`
        : `${missedYesterday.length} recurring occurrence${missedYesterday.length === 1 ? " was" : "s were"} not completed yesterday and are recorded as Missed rather than carried into today's backlog.`
    );
  }

  if (blocked.length > 0) {
    sentences.push(`There are ${blocked.length} blocked or waiting item${blocked.length === 1 ? "" : "s"}, so you need at least one follow-up move early instead of letting them sit.`);
  } else {
    sentences.push("Nothing is formally blocked right now, which means you can concentrate on execution instead of cleanup.");
  }

  if (meetings.length > 0) {
    sentences.push(`You still have ${meetings.length} meeting${meetings.length === 1 ? "" : "s"} ahead today, so protect the first open block for the most urgent task before the calendar starts dictating the day.`);
  } else {
    sentences.push("The calendar is clear for the rest of the day, so the main risk is drift rather than interruption.");
  }

  return sentences.slice(0, 4).join(" ");
}

function buildMiddayNarrative(
  completedToday: DailyBriefDigestTaskItem[],
  dueSoon: DailyBriefDigestTaskItem[],
  blocked: DailyBriefDigestTaskItem[],
  inProgress: DailyBriefDigestTaskItem[],
  meetings: DailyBriefDigestMeetingItem[]
): string {
  const sentences: string[] = [];
  if (completedToday.length > 0) {
    sentences.push(`You have ${completedToday.length} task${completedToday.length === 1 ? "" : "s"} marked done so far, which means the day has real forward motion.`);
  } else {
    sentences.push("Nothing is marked done yet, so either the work is still in flight or statuses need cleanup before the afternoon gets away from you.");
  }

  sentences.push(`There are ${inProgress.length} item${inProgress.length === 1 ? "" : "s"} still active and ${blocked.length} blocker${blocked.length === 1 ? "" : "s"} still unresolved.`);

  if (dueSoon.length > 0) {
    sentences.push(`The remaining risk is mostly in the ${dueSoon.length} overdue or due-soon task${dueSoon.length === 1 ? "" : "s"}, so the afternoon needs a tighter priority cut than the morning.`);
  } else {
    sentences.push("There are no immediate due-date fires left, so the afternoon can focus on finishing the strongest active thread.");
  }

  if (meetings.length > 0) {
    sentences.push(`You still have ${meetings.length} meeting${meetings.length === 1 ? "" : "s"} left, so plan around the next one instead of pretending the rest of the day is wide open.`);
  } else {
    sentences.push("No meetings remain today, so you have a clean runway to close something meaningful.");
  }

  return sentences.slice(0, 4).join(" ");
}

function buildEodNarrative(
  completedToday: DailyBriefDigestTaskItem[],
  rolledOver: DailyBriefDigestTaskItem[],
  blocked: DailyBriefDigestTaskItem[],
  tomorrowPrepCount: number,
  statusUpdateRecommendationCount: number
): string {
  const sentences: string[] = [];
  if (completedToday.length > 0) {
    sentences.push(`You closed ${completedToday.length} task${completedToday.length === 1 ? "" : "s"} today, so the day produced visible output.`);
  } else {
    sentences.push("Nothing is marked done today, which usually means either the work fragmented or statuses are lagging reality.");
  }

  if (rolledOver.length > 0) {
    sentences.push(`${rolledOver.length} item${rolledOver.length === 1 ? "" : "s"} are rolling into tomorrow, so tomorrow needs a sharper opening move instead of a cold start.`);
  } else {
    sentences.push("There is very little obvious rollover pressure, which gives tomorrow some room if you preserve it.");
  }

  if (blocked.length > 0) {
    sentences.push(`The main drag is still ${blocked.length} blocked or waiting item${blocked.length === 1 ? "" : "s"}, so tomorrow should start with one follow-up that removes friction.`);
  }

  if (tomorrowPrepCount > 0) {
    sentences.push(`There are ${tomorrowPrepCount} obvious prep item${tomorrowPrepCount === 1 ? "" : "s"} for tomorrow, so doing a small amount of setup now will buy back time in the morning.`);
  }

  if (statusUpdateRecommendationCount > 0) {
    sentences.push(`There ${statusUpdateRecommendationCount === 1 ? "is" : "are"} ${statusUpdateRecommendationCount} thread${statusUpdateRecommendationCount === 1 ? "" : "s"} where the recorded project or implementation status now probably lags the work, so close that loop while the movement is still fresh.`);
  }

  return sentences.slice(0, 4).join(" ");
}

function formatTaskLine(item: DailyBriefDigestTaskItem): string {
  const pieces = [
    `${item.title} [${item.id}]`,
    item.due_label,
    item.reason,
    item.context ? `Context: ${item.context}` : null,
    item.recent_update,
    item.supporting_notes[0]
      ? `Notes: ${formatNoteHeadline(item.supporting_notes[0].title, item.supporting_notes[0].excerpt)}`
      : null,
    item.active_decisions[0]
      ? `Decision: ${formatDecisionHeadline(item.active_decisions[0].title, item.active_decisions[0].summary)}`
      : null,
  ].filter((value): value is string => Boolean(value));

  return `- ${pieces.join(". ")}`;
}

function renderTaskLinesByProjectSection(
  items: DailyBriefDigestTaskItem[],
  emptyMessage: string,
  projectSections: Array<{
    id: string;
    user_id: string;
    project_id: string;
    name: string;
    sort_order: number;
    created_at: string;
    updated_at: string;
  }>
): string[] {
  if (items.length === 0) {
    return [emptyMessage];
  }

  const grouped = groupTasksByProjectSections(
    items.map((item) => ({
      ...item,
      project_id: item.project_id,
      project_name: item.project_name,
      section_id: item.section_id,
      section_name: item.section_name,
    })),
    projectSections
  );

  if (grouped.grouped_projects.length === 0) {
    return items.map(formatTaskLine);
  }

  const lines: string[] = [];

  for (const project of grouped.grouped_projects) {
    lines.push(`### ${project.project_name}`);

    if (!project.has_sections) {
      lines.push(...project.groups[0].tasks.map(formatTaskLine));
      continue;
    }

    for (const group of project.groups) {
      if (group.section_name) {
        lines.push(`#### ${group.section_name}`);
      } else {
        lines.push("#### Unsectioned");
      }

      lines.push(...group.tasks.map(formatTaskLine));
    }
  }

  if (grouped.unassigned_tasks.length > 0) {
    lines.push("### Unassigned");
    lines.push(...grouped.unassigned_tasks.map(formatTaskLine));
  }

  return lines;
}

function annotateProjectSectionState(
  items: DailyBriefDigestTaskItem[],
  projectIdsWithSections: Set<string>
): DailyBriefDigestTaskItem[] {
  return items.map((item) => ({
    ...item,
    project_has_sections: item.project_id ? projectIdsWithSections.has(item.project_id) : false,
  }));
}

function formatMeetingLine(item: DailyBriefDigestMeetingItem): string {
  const pieces = [
    `${item.time_range_et} - ${item.title}`,
    item.with_display.length > 0 ? `With ${item.with_display.join(", ")}` : null,
    item.notes ? `Notes: ${item.notes}` : null,
    item.linked_notes.length > 0
      ? `Linked notes: ${item.linked_notes.map((note) => formatNoteHeadline(note.title, note.excerpt)).join("; ")}`
      : null,
    item.linked_decisions.length > 0
      ? `Decisions: ${item.linked_decisions.map((decision) => formatDecisionHeadline(decision.title, decision.summary)).join("; ")}`
      : null,
    item.open_commitments.length > 0
      ? `Open commitments: ${item.open_commitments
          .map((commitment) => `${commitment.stakeholder_name} (${commitment.direction}): ${commitment.title}`)
          .join("; ")}`
      : null,
    item.related_tasks.length > 0
      ? `Related tasks: ${item.related_tasks.map((task) => `${task.title} [${task.id}]`).join("; ")}`
      : null,
  ].filter((value): value is string => Boolean(value));

  return `- ${pieces.join(". ")}`;
}

function formatCommitmentGroupLine(group: DailyBriefDigestCommitmentGroup): string {
  const items = group.commitments.map((commitment) => {
    const due = commitment.due_at ? `due ${formatEtDate(commitment.due_at)}` : "no due date";
    const task = commitment.task_title ? `linked task: ${commitment.task_title}` : null;
    return [commitment.title, due, task].filter((value): value is string => Boolean(value)).join(" | ");
  });

  return `- ${group.stakeholder_name}: ${items.join("; ")}`;
}

function formatGuidanceLine(line: string): string {
  return `- ${line}`;
}

function formatSyncLine(item: DailyBriefSyncRecommendation): string {
  return `- ${item.action.toUpperCase()} ${item.title} [${item.task_id}] - ${item.reason}`;
}

function formatStatusUpdateRecommendationLine(item: DailyBriefStatusUpdateRecommendation): string {
  const taskText =
    item.related_tasks.length > 0
      ? `Related threads: ${item.related_tasks.map((task) => `${task.title} [${task.id}]`).join("; ")}`
      : null;
  const staleText = item.last_status_artifact_at ? `Last status artifact: ${formatEtDateTime(item.last_status_artifact_at)}` : "No current status artifact";
  const pieces = [
    `${item.entity_type === "project" ? "Project" : "Implementation"}: ${item.entity_name}`,
    item.reason,
    staleText,
    taskText,
  ].filter((value): value is string => Boolean(value));

  return `- ${pieces.join(". ")}`;
}

const OPEN_REVIEW_RENDER_LIMIT = 10;

function renderOpenReviewSection(items: DailyBriefOpenReviewItem[]): string {
  const shown = items.slice(0, OPEN_REVIEW_RENDER_LIMIT);
  const remaining = items.length - shown.length;
  const lines = ["## ⚠️ Open Review Items", ...shown.map(formatOpenReviewItemLine)];
  if (remaining > 0) {
    lines.push(`- …and ${remaining} more — review the full list in the artifact inbox.`);
  }
  return lines.join("\n");
}

function formatOpenReviewItemLine(item: DailyBriefOpenReviewItem): string {
  return `- ${item.artifact_type} — ${item.task_title} [${item.task_id}] — ${item.suggested_action}`;
}

function partitionOpenReviewItems(items: DailyBriefOpenReviewItem[]): {
  generic: DailyBriefOpenReviewItem[];
  recentlyUnblocked: DailyBriefOpenReviewItem[];
} {
  return {
    generic: items.filter((item) => item.family !== RECENTLY_UNBLOCKED_FAMILY),
    recentlyUnblocked: items.filter((item) => item.family === RECENTLY_UNBLOCKED_FAMILY),
  };
}

function formatRelativeUnblockedAge(unblockedAt: string | null, referenceIso: string): string {
  if (!unblockedAt) {
    return "recently";
  }

  const unblockedMs = Date.parse(unblockedAt);
  const referenceMs = Date.parse(referenceIso);
  if (!Number.isFinite(unblockedMs) || !Number.isFinite(referenceMs) || referenceMs < unblockedMs) {
    return "recently";
  }

  const hoursAgo = Math.max(0, Math.floor((referenceMs - unblockedMs) / (60 * 60 * 1000)));
  if (hoursAgo <= 0) {
    return "less than 1 hour ago";
  }

  return `${hoursAgo} hour${hoursAgo === 1 ? "" : "s"} ago`;
}

function formatRecentlyUnblockedItemLine(item: DailyBriefOpenReviewItem, referenceIso: string): string {
  const pieces = [
    `${item.task_title} [${item.task_id}]`,
    `unblocked ${formatRelativeUnblockedAge(item.unblocked_at, referenceIso)}`,
    item.current_status ? `now ${item.current_status}` : null,
    item.recommended_action_window ? `restart ${item.recommended_action_window}` : null,
  ].filter((value): value is string => Boolean(value));

  return `- ${pieces.join(" — ")}`;
}

/** "## Planned for Today": the mock's line, then the planned tasks (D4). */
function renderPlanDaySection(
  items: DailyBriefDigestTaskItem[],
  line: string,
  projectSections: Parameters<typeof renderTaskLinesByProjectSection>[2]
): string {
  return ["## Planned for Today", `_${line}_`, ...renderTaskLinesByProjectSection(items, "", projectSections)].join("\n");
}

function renderMarkdown(payload: {
  requestedDate: string;
  currentTimeET: string;
  generatedAt: string;
  mode: BriefingMode;
  narrative: string;
  sprint: DailyBriefSprintSummary | null;
  dueSoon: DailyBriefDigestTaskItem[];
  blocked: DailyBriefDigestTaskItem[];
  inProgress: DailyBriefDigestTaskItem[];
  completedToday: DailyBriefDigestTaskItem[];
  missedYesterday: DailyBriefDigestTaskItem[];
  staleFollowups: DailyBriefDigestTaskItem[];
  rolledOver: DailyBriefDigestTaskItem[];
  tomorrowPrep: DailyBriefDigestTaskItem[];
  planDayToday: DailyBriefDigestTaskItem[];
  planDayLine: string;
  meetings: DailyBriefDigestMeetingItem[];
  commitmentsTheirs: DailyBriefDigestCommitmentGroup[];
  openReviewItems: DailyBriefOpenReviewItem[];
  statusUpdateRecommendations: DailyBriefStatusUpdateRecommendation[];
  guidanceTitle: "Where to Start" | "Afternoon Focus" | "Tomorrow Prep";
  guidance: string[];
  syncRecommendations: DailyBriefSyncRecommendation[];
  projectSections: Array<{
    id: string;
    user_id: string;
    project_id: string;
    name: string;
    sort_order: number;
    created_at: string;
    updated_at: string;
  }>;
}): string {
  const modeLabel = payload.mode === "eod" ? "EOD" : `${payload.mode[0].toUpperCase()}${payload.mode.slice(1)}`;
  const { generic: genericOpenReviewItems, recentlyUnblocked } = partitionOpenReviewItems(payload.openReviewItems);
  const sections: string[] = [
    `# ${modeLabel} Brief`,
    `_For ${formatDateOnlyLabel(payload.requestedDate)} · Generated ${payload.currentTimeET}_`,
    payload.narrative,
  ];

  if (payload.sprint) {
    sections.push(
      [
        "## This Week's Sprint",
        `- ${payload.sprint.name}`,
        `- Theme: ${payload.sprint.theme && payload.sprint.theme.trim().length > 0 ? payload.sprint.theme : "Not set"}`,
        `- Progress: ${payload.sprint.completed_tasks}/${payload.sprint.total_tasks} tasks complete (${payload.sprint.completion_pct}%)`,
        `- ${payload.sprint.health_assessment}`,
      ].join("\n")
    );
  }

  if (payload.mode === "morning") {
    sections.push(
      [
        "## Tasks",
        ...renderTaskLinesByProjectSection(payload.dueSoon, "- No overdue or due-soon tasks.", payload.projectSections),
        ...(payload.blocked.length > 0 ? renderTaskLinesByProjectSection(payload.blocked, "- No blocked work.", payload.projectSections) : []),
        ...(payload.inProgress.length > 0 ? renderTaskLinesByProjectSection(payload.inProgress, "- Nothing is marked In Progress.", payload.projectSections) : []),
      ].join("\n")
    );

    if (payload.planDayToday.length > 0) {
      sections.push(renderPlanDaySection(payload.planDayToday, payload.planDayLine, payload.projectSections));
    }

    if (payload.missedYesterday.length > 0) {
      sections.push(
        [
          "## Missed Yesterday",
          ...renderTaskLinesByProjectSection(payload.missedYesterday, "", payload.projectSections),
        ].join("\n")
      );
    }

    if (genericOpenReviewItems.length > 0) {
      sections.push(renderOpenReviewSection(genericOpenReviewItems));
    }

    if (recentlyUnblocked.length > 0) {
      sections.push(
        [
          "## 🔓 Recently Unblocked",
          ...recentlyUnblocked.map((item) => formatRecentlyUnblockedItemLine(item, payload.generatedAt)),
        ].join("\n")
      );
    }
  }

  if (payload.mode === "midday") {
    sections.push(
      [
        "## Completed Today",
        ...renderTaskLinesByProjectSection(
          payload.completedToday,
          "- Nothing is marked done today. Statuses may need updating.",
          payload.projectSections
        ),
      ].join("\n")
    );
    if (payload.planDayToday.length > 0) {
      sections.push(renderPlanDaySection(payload.planDayToday, payload.planDayLine, payload.projectSections));
    }
    sections.push(
      [
        "## Still In Progress",
        ...renderTaskLinesByProjectSection(
          payload.inProgress,
          "- No tasks are marked In Progress.",
          payload.projectSections
        ),
      ].join("\n")
    );
    sections.push(
      [
        "## Still Blocked",
        ...renderTaskLinesByProjectSection(
          payload.blocked,
          "- No tasks are currently blocked.",
          payload.projectSections
        ),
      ].join("\n")
    );

    if (recentlyUnblocked.length > 0) {
      sections.push(
        [
          "## 🔓 Recently Unblocked",
          ...recentlyUnblocked.map((item) => formatRecentlyUnblockedItemLine(item, payload.generatedAt)),
        ].join("\n")
      );
    }
  }

  if (payload.mode === "eod") {
    sections.push(
      [
        "## Done Today",
        ...renderTaskLinesByProjectSection(
          payload.completedToday,
          "- Nothing is marked done today. Statuses may need updating.",
          payload.projectSections
        ),
      ].join("\n")
    );
    sections.push(
      [
        "## Rolls to Tomorrow",
        ...renderTaskLinesByProjectSection(
          payload.rolledOver,
          "- No obvious rollover items.",
          payload.projectSections
        ),
      ].join("\n")
    );
    sections.push(
      [
        "## Tomorrow Prep",
        ...renderTaskLinesByProjectSection(
          payload.tomorrowPrep,
          "- No special tomorrow-prep items surfaced.",
          payload.projectSections
        ),
      ].join("\n")
    );
    if (genericOpenReviewItems.length > 0) {
      sections.push(renderOpenReviewSection(genericOpenReviewItems));
    }
    if (payload.statusUpdateRecommendations.length > 0) {
      sections.push(
        [
          "## Status Update Reminders",
          ...payload.statusUpdateRecommendations.map(formatStatusUpdateRecommendationLine),
        ].join("\n")
      );
    }
  }

  sections.push(
    [
      payload.mode === "midday" || payload.mode === "eod" ? "## Remaining Meetings" : "## Meetings",
      ...(payload.meetings.length > 0 ? payload.meetings.map(formatMeetingLine) : ["- No remaining meetings today."]),
    ].join("\n")
  );

  if (payload.mode === "morning") {
    sections.push(
      [
        "## Open Commitments (Theirs)",
        ...(payload.commitmentsTheirs.length > 0
          ? payload.commitmentsTheirs.map(formatCommitmentGroupLine)
          : ["- No open commitments owed to you right now."]),
      ].join("\n")
    );
  }

  if (payload.staleFollowups.length > 0) {
    sections.push(
      [
        "## Stale Follow-ups",
        ...payload.staleFollowups.map(formatTaskLine),
      ].join("\n")
    );
  }

  sections.push(
    [
      `## ${payload.guidanceTitle}`,
      ...(payload.guidance.length > 0 ? payload.guidance.map(formatGuidanceLine) : ["- No special focus adjustments needed."]),
    ].join("\n")
  );

  if (payload.syncRecommendations.length > 0) {
    sections.push(
      [
        "## Suggested sync_today",
        ...payload.syncRecommendations.map(formatSyncLine),
        "- Recommendation only. Do not apply automatically without explicit approval.",
      ].join("\n")
    );
  }

  return sections.join("\n\n").trim();
}

async function fetchCalendarEvents(
  supabase: SupabaseClient,
  userId: string,
  dateEt: string
): Promise<ApiCalendarEvent[]> {
  const range = normalizeRequestedRange(dateEt, dateEt);
  const windows = buildDayWindows(range, DEFAULT_WORKDAY_CONFIG);

  const { data: rows, error } = await supabase
    .from("calendar_events")
    .select("source, external_event_id, start_at, end_at, title, with_display, body_scrubbed_preview, is_all_day")
    .eq("user_id", userId)
    .gte("end_at", windows.utcRangeStart)
    .lt("start_at", windows.utcRangeEndExclusive)
    .order("start_at", { ascending: true });

  if (error) {
    throw error;
  }

  const calendarRows = (rows || []) as CalendarEventRow[];
  const eventIds = [...new Set(calendarRows.map((row) => row.external_event_id).filter(Boolean))];
  const contextByEvent = new Map<string, string>();

  if (eventIds.length > 0) {
    const { data: contextRows, error: contextError } = await supabase
      .from("calendar_event_context")
      .select("source, external_event_id, meeting_context")
      .eq("user_id", userId)
      .in("external_event_id", eventIds);

    if (contextError) {
      throw contextError;
    }

    for (const row of (contextRows || []) as CalendarEventContextRow[]) {
      const meetingContext = row.meeting_context?.trim();
      if (!meetingContext) {
        continue;
      }

      contextByEvent.set(buildContextKey(row.source, row.external_event_id), meetingContext);
    }
  }

  return calendarRows.map((row) => decorateCalendarEvent({
    source: row.source,
    start_at: row.start_at,
    end_at: row.end_at,
    title: row.title,
    with_display: parseEventPeople(row.with_display),
    body_scrubbed_preview: row.body_scrubbed_preview,
    is_all_day: row.is_all_day,
    external_event_id: row.external_event_id,
    meeting_context: contextByEvent.get(buildContextKey(row.source, row.external_event_id)) ?? null,
  }));
}

async function fetchTasks(supabase: SupabaseClient, userId: string): Promise<TaskWithRelations[]> {
  const { data, error } = await supabase
    .from("tasks")
    .select(TASK_WITH_RELATIONS_SELECT)
    .eq("user_id", userId)
    .order("priority_score", { ascending: false })
    .order("updated_at", { ascending: false });

  if (error) {
    throw error;
  }

  return excludePersonalTasks(
    normalizeTaskWithRelationsList((data || []) as Array<Record<string, unknown>>) as TaskWithRelations[]
  );
}

async function fetchMeetingNotesByEntity(
  supabase: SupabaseClient,
  userId: string,
  meetings: ApiCalendarEvent[]
): Promise<Map<string, NoteWithDetails[]>> {
  const entityIds = meetings
    .filter(
      (
        meeting
      ): meeting is ApiCalendarEvent & { source: CalendarEventSource; external_event_id: string; start_at: string } =>
        Boolean(meeting.source && meeting.external_event_id && meeting.start_at)
    )
    .map((meeting) =>
      buildCalendarEntityId({
        source: meeting.source,
        externalEventId: meeting.external_event_id,
        startAt: meeting.start_at,
      })
    );

  if (entityIds.length === 0) {
    return new Map();
  }

  const { data: noteLinkRows, error: noteLinkError } = await supabase
    .from("note_links")
    .select("entity_id, note_id")
    .eq("user_id", userId)
    .eq("entity_type", "calendar_event")
    .in("entity_id", [...new Set(entityIds)]);

  if (noteLinkError) {
    throw noteLinkError;
  }

  const noteIds = [...new Set(((noteLinkRows || []) as NoteLinkCountRow[]).map((row) => row.note_id).filter(Boolean))];
  if (noteIds.length === 0) {
    return new Map();
  }

  const { data: noteRows, error: noteRowsError } = await supabase
    .from("notes")
    .select("*")
    .eq("user_id", userId)
    .eq("status", "active")
    .in("id", noteIds)
    .order("pinned", { ascending: false })
    .order("updated_at", { ascending: false });

  if (noteRowsError) {
    throw noteRowsError;
  }

  const hydratedNotes = await hydrateNotes(
    supabase,
    userId,
    ((noteRows || []) as Array<Record<string, unknown>>).map((row) => normalizeNoteRow(row))
  );
  const noteById = new Map(hydratedNotes.map((note) => [note.id, note]));

  const notesByEntityId = new Map<string, NoteWithDetails[]>();
  for (const row of (noteLinkRows || []) as NoteLinkCountRow[]) {
    const note = noteById.get(row.note_id);
    if (!note) {
      continue;
    }

    const existing = notesByEntityId.get(row.entity_id) ?? [];
    if (!existing.some((item) => item.id === note.id)) {
      existing.push(note);
      notesByEntityId.set(row.entity_id, existing);
    }
  }

  for (const [entityId, notes] of notesByEntityId.entries()) {
    notesByEntityId.set(
      entityId,
      [...notes].sort((left, right) => {
        if (left.pinned !== right.pinned) {
          return Number(right.pinned) - Number(left.pinned);
        }

        return right.updated_at.localeCompare(left.updated_at);
      })
    );
  }

  return notesByEntityId;
}

async function fetchOpenCommitments(supabase: SupabaseClient, userId: string): Promise<OpenCommitmentRow[]> {
  const { data, error } = await supabase
    .from("commitments")
    .select("id, title, direction, status, due_at, notes, created_at, updated_at, stakeholder:stakeholders(id, name), task:tasks(id, title, status, tags, project:projects(tags))")
    .eq("user_id", userId)
    .eq("status", "Open")
    .order("due_at", { ascending: true, nullsFirst: false });

  if (error) {
    throw error;
  }

  return excludePersonalCommitments((data || []) as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id),
    title: String(row.title),
    direction: row.direction as CommitmentDirection,
    status: "Open" as const,
    due_at: typeof row.due_at === "string" ? row.due_at : null,
    notes: typeof row.notes === "string" ? row.notes : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    stakeholder: Array.isArray(row.stakeholder)
      ? ((row.stakeholder[0] as { id?: string; name?: string } | undefined) ?? null)
      : ((row.stakeholder as { id?: string; name?: string } | null) ?? null),
    task: Array.isArray(row.task)
      ? ((row.task[0] as { id?: string; title?: string; status?: TaskStatus } | undefined) ?? null)
      : ((row.task as { id?: string; title?: string; status?: TaskStatus } | null) ?? null),
  })).map((row) => ({
    ...row,
    status: "Open" as const,
    stakeholder: row.stakeholder?.id && row.stakeholder?.name
      ? { id: row.stakeholder.id, name: row.stakeholder.name }
      : null,
    task: row.task?.id && row.task?.title && row.task?.status
      ? { id: row.task.id, title: row.task.title, status: row.task.status }
      : null,
  }));
}

async function fetchStakeholders(supabase: SupabaseClient, userId: string): Promise<StakeholderNameRow[]> {
  const { data, error } = await supabase
    .from("stakeholders")
    .select("id, name")
    .eq("user_id", userId)
    .order("name", { ascending: true });

  if (error) {
    throw error;
  }

  return (data || []) as StakeholderNameRow[];
}

async function fetchTaskCommentsInWindow(
  supabase: SupabaseClient,
  userId: string,
  sinceIso: string,
  untilExclusiveIso: string
): Promise<TaskCommentRow[]> {
  const { data, error } = await supabase
    .from("task_comments")
    .select("id, task_id, content, created_at, updated_at, source")
    .eq("user_id", userId)
    .gte("created_at", sinceIso)
    .lt("created_at", untilExclusiveIso)
    .order("created_at", { ascending: false });

  if (error) {
    throw error;
  }

  return (data || []) as TaskCommentRow[];
}

/**
 * The brief saved last before this digest's moment (now, or the requested
 * day's end for a past date), skipping the brief this digest is for. A read
 * failure falls back to the day start rather than failing the digest.
 */
async function fetchPreviousBrief(
  supabase: SupabaseClient,
  userId: string,
  mode: BriefingMode,
  requestedDate: string,
  before: Date
): Promise<PreviousBriefRef | null> {
  try {
    const recent = await listRecentBriefSaves(supabase, userId, { before });
    return pickPreviousBrief(recent, { edition: briefEditionForDigestMode(mode), brief_date: requestedDate });
  } catch (err) {
    console.error("[digest] previous brief lookup failed; comment window falls back to the day start:", err);
    return null;
  }
}

async function fetchCurrentSprint(
  supabase: SupabaseClient,
  userId: string,
  requestedDate: string
): Promise<WorkIntelligenceSprintRecord | null> {
  const { data, error } = await supabase
    .from("sprints")
    .select("id, name, theme, start_date, end_date")
    .eq("user_id", userId)
    .lte("start_date", requestedDate)
    .gte("end_date", requestedDate)
    .order("start_date", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data ?? null;
}

function toTaskInputs(tasks: TaskWithRelations[]): TaskInput[] {
  return tasks.map((task) => ({
    ...task,
    implementation: task.implementation
      ? {
          name: task.implementation.name,
          phase: task.implementation.phase ?? null,
          rag: task.implementation.rag ?? null,
        }
      : null,
  }));
}

function buildEodPrepCandidates(
  tomorrowPrep: ReturnType<typeof identifyPrepTasks>,
  allTasks: TaskWithRelations[],
  commentActivity: Map<string, CommentActivity>
): Array<{
  taskId: string;
  title: string;
  context: string | null;
  reason: string;
  updatedAt: string;
  dueAt: string | null;
  createdAt: string | null;
  recurringTemplateId: string | null;
}> {
  const byId = new Map(allTasks.map((task) => [task.id, task]));

  return tomorrowPrep
    .map((prep) => {
      const task = byId.get(prep.task.id);
      if (!task) {
        return null;
      }

      return {
        taskId: task.id,
        title: task.title,
        context: buildTaskContextLabel(task),
        reason: prep.reason,
        updatedAt: getLatestTimestamp([task.updated_at, commentActivity.get(task.id)?.latestAt ?? null]) ?? task.updated_at,
        dueAt: task.due_at,
        createdAt: task.created_at ?? null,
        recurringTemplateId: task.recurring_template_id ?? null,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

export function toDigestTaskItemFromReview(
  item: WorkEodReviewTaskItem,
  taskById: Map<string, TaskWithRelations>,
  now: Date,
  requestedDate: string,
  commentActivity: Map<string, CommentActivity>,
  sinceIso: string | null
): DailyBriefDigestTaskItem {
  const task = taskById.get(item.taskId);

  return {
    id: item.taskId,
    title: item.title,
    status: task?.status ?? "Planned",
    project_id: task?.project_id ?? null,
    project_name: task?.project?.name ?? null,
    section_id: task?.section_id ?? null,
    section_name: task?.section_name ?? null,
    due_at: item.dueAt,
    due_label: formatEtDueLabel(item.dueAt, now, requestedDate),
    context: item.context ?? (task ? buildTaskContextLabel(task) : null),
    reason: withDuplicateNote(item.reason, describeDuplicates(item.duplicateCount)),
    recent_update: task
      ? buildRecentUpdate(task, commentActivity, sinceIso)
      : item.updatedAt
        ? `Updated at ${formatEtDateTime(item.updatedAt)}`
        : null,
    created_at: item.createdAt ?? task?.created_at ?? null,
    recurring_template_id: item.recurringTemplateId ?? task?.recurring_template_id ?? null,
    ...(item.duplicateCount !== undefined
      ? {
          duplicate_count: item.duplicateCount,
          duplicate_task_ids: item.duplicateTaskIds ?? [],
          duplicates_created_from: item.duplicatesCreatedFrom ?? null,
          duplicates_created_to: item.duplicatesCreatedTo ?? null,
        }
      : {}),
    supporting_notes: [],
    active_decisions: [],
  };
}

function toDigestStatusUpdateRecommendation(
  recommendation: WorkStatusUpdateRecommendation
): DailyBriefStatusUpdateRecommendation {
  return {
    entity_type: recommendation.entityType,
    entity_id: recommendation.entityId,
    entity_name: recommendation.entityName,
    summary: recommendation.summary,
    reason: recommendation.reason,
    latest_movement_at: recommendation.latestMovementAt,
    last_status_artifact_at: recommendation.lastStatusArtifactAt,
    related_tasks: recommendation.relatedTaskIds.map((taskId, index) => ({
      id: taskId,
      title: recommendation.relatedTaskTitles[index] ?? taskId,
    })),
  };
}

export async function buildDailyBriefDigest({
  supabase,
  userId,
  mode = "auto",
  date = null,
  since = null,
}: BuildDigestOptions): Promise<DailyBriefDigestResponse> {
  const now = new Date();
  const requestedDate = normalizeDateOnly(date ?? getTodayET(now)) ?? getTodayET(now);
  const resolvedMode = mode === "auto" ? detectBriefingMode(now) : mode;
  const tomorrowDate = getTomorrowET(now);
  const currentTimeET = formatETTime(now);

  const dayRange = normalizeRequestedRange(requestedDate, requestedDate);
  const dayWindows = buildDayWindows(dayRange, DEFAULT_WORKDAY_CONFIG);
  const sinceIso = safeIso(since);
  // Activity (comments, task updates) is read since the previous brief, not
  // since midnight: evening and weekend comments otherwise reach no brief.
  const dayEndMs = new Date(dayWindows.utcRangeEndExclusive).getTime();
  const previousBrief = sinceIso
    ? null
    : await fetchPreviousBrief(supabase, userId, resolvedMode, requestedDate, new Date(Math.min(now.getTime(), dayEndMs)));
  const activityWindow = resolveCommentWindow({
    explicitSince: sinceIso,
    previousBrief,
    dayStartIso: dayWindows.utcRangeStart,
  });
  const effectiveSince = activityWindow.since;

  const [todayEvents, tomorrowEvents, allTasks, openCommitments, stakeholders, windowComments, currentSprint, openReviewItems, workDigest] = await Promise.all([
    fetchCalendarEvents(supabase, userId, requestedDate),
    resolvedMode === "eod" ? fetchCalendarEvents(supabase, userId, tomorrowDate) : Promise.resolve([]),
    fetchTasks(supabase, userId),
    fetchOpenCommitments(supabase, userId),
    fetchStakeholders(supabase, userId),
    fetchTaskCommentsInWindow(supabase, userId, effectiveSince, dayWindows.utcRangeEndExclusive),
    fetchCurrentSprint(supabase, userId, requestedDate),
    resolvedMode === "morning" || resolvedMode === "eod"
      ? readBriefingOpenReviewItems(supabase, userId)
      : resolvedMode === "midday"
        ? readBriefingOpenReviewItems(supabase, userId, { families: [RECENTLY_UNBLOCKED_FAMILY] })
        : Promise.resolve([]),
    fetchWorkDigestSection(supabase, userId, requestedDate, resolvedMode),
  ]);

  const snapshot = buildWorkIntelligenceSnapshot({
    now,
    window: {
      requestedDate,
      since: effectiveSince,
      dayStartIso: dayWindows.utcRangeStart,
      dayEndExclusiveIso: dayWindows.utcRangeEndExclusive,
      timezone: ET_TIMEZONE,
    },
    tasks: allTasks,
    events: todayEvents,
    // System notes (a cascade's "Due date moved…") aren't comments: a moved task's
    // recent_update says "Updated at …", never "New comment: "Due date moved…"".
    taskComments: windowComments.filter((row) => !isSystemComment(row)),
    currentSprint,
  });
  const priorityStack = workPriorityStackRead(snapshot, { limit: 3 });
  const executionState = workExecutionStateRead(snapshot);
  const commentActivity = snapshot.commentActivity;
  const taskById = new Map(allTasks.map((task) => [task.id, task]));
  const normalizedOpenCommitments = normalizeCommitmentRows(openCommitments as unknown[]) as IntelligenceCommitment[];
  const openTasks = snapshot.openTasks;
  const plannedTasks = snapshot.plannedTasks;
  const remainingEvents = snapshot.remainingEvents as ApiCalendarEvent[];
  const dueSoonTasks = snapshot.dueSoonTasks;
  const inProgressTasks = snapshot.inProgressTasks;
  const followUpRiskTasks = snapshot.followUpRiskTasks;
  const sprint = snapshot.sprintSummary;
  const meetingNotesByEntity = await fetchMeetingNotesByEntity(supabase, userId, remainingEvents);
  const commitmentsTheirs = buildCommitmentGroups(openCommitments, "theirs");
  const commitmentsOurs = buildCommitmentGroups(openCommitments, "ours");
  const projectSections = await listOwnedProjectSections(
    supabase,
    userId,
    allTasks
      .map((task) => task.project_id)
      .filter((projectId): projectId is string => typeof projectId === "string" && projectId.length > 0)
  );
  const projectIdsWithSections = new Set(projectSections.map((section) => section.project_id));
  const rawTomorrowPrep = resolvedMode === "eod" ? identifyPrepTasks(toTaskInputs(allTasks), tomorrowEvents, tomorrowDate) : [];
  // The morning's counterpart: prep for today's meetings that haven't started yet.
  const rawTodayPrep =
    resolvedMode === "morning"
      ? identifyPrepTasks(toTaskInputs(allTasks), remainingEvents, requestedDate, { day: "today" })
      : [];
  const statusUpdateRecommendationResult =
    resolvedMode === "eod"
      ? await readStatusUpdateRecommendations({
          supabase,
          userId,
          requestedDate,
          snapshot,
        })
      : { recommendations: [], latestStatusArtifactAt: null };
  const eodReview: WorkEodReviewRead | null =
    resolvedMode === "eod"
      ? buildWorkEodReview({
          requestedDate,
          timezone: ET_TIMEZONE,
          snapshot,
          openCommitments: normalizedOpenCommitments,
          openCommitmentRows: openCommitments,
          tomorrowEventLatestAt: getLatestTimestamp(tomorrowEvents.map((event) => event.end_at)),
          prepCandidates: buildEodPrepCandidates(rawTomorrowPrep, allTasks, commentActivity),
          statusUpdateRecommendations: statusUpdateRecommendationResult.recommendations,
          statusArtifactsLatestAt: statusUpdateRecommendationResult.latestStatusArtifactAt,
          includeNarrativeHints: true,
        })
      : null;

  if (eodReview) {
    const eodPayload: PersistedEodReviewPayload = { review: eodReview };
    upsertReviewSnapshot(supabase, {
      userId,
      reviewType: "eod",
      anchorDate: requestedDate,
      periodStart: requestedDate,
      periodEnd: requestedDate,
      title: buildReviewSnapshotTitle("eod", requestedDate, requestedDate),
      summary: buildReviewSnapshotSummary("eod", eodPayload as unknown as Record<string, unknown>),
      source: "system",
      payload: eodPayload as unknown as Record<string, unknown>,
    }).catch((err: unknown) => {
      console.error("[digest] EOD snapshot persistence failed:", err);
    });
  }

  const baseDueSoonDigest = annotateProjectSectionState(
    dueSoonTasks.map((task) => toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince)),
    projectIdsWithSections
  );
  const baseBlockedDigest =
    annotateProjectSectionState(
      resolvedMode === "eod" && eodReview
      ? eodReview.openBlockers.map((item) =>
          toDigestTaskItemFromReview(item, taskById, now, requestedDate, commentActivity, effectiveSince)
        )
      : snapshot.blockedTasks.map((task) => toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince)),
      projectIdsWithSections
    );
  const baseInProgressDigest = annotateProjectSectionState(
    inProgressTasks.map((task) => toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince)),
    projectIdsWithSections
  );
  const baseCompletedTodayDigest =
    annotateProjectSectionState(
      resolvedMode === "eod" && eodReview
      ? eodReview.completedToday.map((item) =>
          toDigestTaskItemFromReview(item, taskById, now, requestedDate, commentActivity, effectiveSince)
        )
      : snapshot.completedTodayTasks.map((task) => toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince)),
      projectIdsWithSections
    );
  const previousDate = addDateOnlyDays(requestedDate, -1);
  const baseMissedYesterdayDigest = annotateProjectSectionState(
    allTasks
      .filter((task) => {
        if (task.status !== "Missed" || !task.due_at || !previousDate) {
          return false;
        }
        return new Date(task.due_at).toLocaleDateString("en-CA", { timeZone: ET_TIMEZONE }) === previousDate;
      })
      .map((task) => ({
        ...toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince),
        due_label: `Missed ${formatDateOnlyLabel(previousDate ?? requestedDate)}`,
        reason: "The recurring occurrence expired unfinished",
      })),
    projectIdsWithSections
  );
  const baseRolledOverDigest =
    annotateProjectSectionState(
      resolvedMode === "eod" && eodReview
      ? eodReview.rolledForward.map((item) =>
          toDigestTaskItemFromReview(item, taskById, now, requestedDate, commentActivity, effectiveSince)
        )
      : snapshot.rolledOverTasks.map((task) => toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince)),
      projectIdsWithSections
    );
  const baseStaleFollowupDigest = annotateProjectSectionState(
    followUpRiskTasks.map((task) => ({
      ...toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince),
      reason: buildStaleFollowupReason(task),
    })),
    projectIdsWithSections
  );
  const baseTomorrowPrepDigest =
    annotateProjectSectionState(
      resolvedMode === "eod" && eodReview
      ? eodReview.tomorrowFirstThings.map((item) =>
          toDigestTaskItemFromReview(item, taskById, now, requestedDate, commentActivity, effectiveSince)
        )
      : [],
      projectIdsWithSections
    );
  // Planned for today (D4): its own list; the due-date lists above are unchanged.
  const basePlanDayTodayDigest = annotateProjectSectionState(
    snapshot.planDayTodayTasks.map((task) => ({
      ...toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince),
      plan_day: task.plan_day,
      reason: task.rolled_from
        ? `Planned for ${planDayLabel(task.rolled_from)}; still open, so it moves to today (not late)`
        : "Planned for today",
    })),
    projectIdsWithSections
  );
  const todayPrepItems = rawTodayPrep
    .map((prep) => {
      const task = taskById.get(prep.task.id);
      return task
        ? { ...toTaskDigestItem(task, now, requestedDate, commentActivity, effectiveSince), reason: prep.reason }
        : null;
    })
    .filter((item): item is DailyBriefDigestTaskItem => item !== null);
  const collapsedTodayPrepItems = collapseDigestTaskItems(todayPrepItems);
  const baseTodayPrepDigest = annotateProjectSectionState(collapsedTodayPrepItems, projectIdsWithSections);
  const noteContextTaskIds = [
    ...baseTodayPrepDigest,
    ...baseDueSoonDigest,
    ...baseBlockedDigest,
    ...baseInProgressDigest,
    ...baseCompletedTodayDigest,
    ...baseMissedYesterdayDigest,
    ...baseRolledOverDigest,
    ...baseStaleFollowupDigest,
    ...baseTomorrowPrepDigest,
  ].map((item) => item.id);
  const uniqueNoteContextTaskIds = [...new Set(noteContextTaskIds)];
  const noteContextByTaskId = uniqueNoteContextTaskIds.length > 0
    ? buildTaskNoteContextMap(
        await readIntelligenceTaskContexts(supabase, userId, {
          now,
          taskIds: uniqueNoteContextTaskIds,
        })
      )
    : new Map<string, Pick<DailyBriefDigestTaskItem, "supporting_notes" | "active_decisions">>();
  const dueSoonDigest = applyTaskNoteContext(baseDueSoonDigest, noteContextByTaskId);
  const blockedDigest = applyTaskNoteContext(baseBlockedDigest, noteContextByTaskId);
  const inProgressDigest = applyTaskNoteContext(baseInProgressDigest, noteContextByTaskId);
  const completedTodayDigest = applyTaskNoteContext(baseCompletedTodayDigest, noteContextByTaskId);
  const missedYesterdayDigest = applyTaskNoteContext(baseMissedYesterdayDigest, noteContextByTaskId);
  const rolledOverDigest = applyTaskNoteContext(baseRolledOverDigest, noteContextByTaskId);
  const staleFollowupDigest = applyTaskNoteContext(baseStaleFollowupDigest, noteContextByTaskId);
  const tomorrowPrepDigest = applyTaskNoteContext(baseTomorrowPrepDigest, noteContextByTaskId);
  const todayPrepDigest = applyTaskNoteContext(baseTodayPrepDigest, noteContextByTaskId);
  const meetings = buildMeetingDigestItems(
    remainingEvents,
    stakeholders,
    openCommitments,
    openTasks,
    meetingNotesByEntity
  );
  const statusUpdateRecommendations =
    resolvedMode === "eod" && eodReview
      ? eodReview.statusUpdateRecommendations.map(toDigestStatusUpdateRecommendation)
      : [];
  const counts: DailyBriefDigestCounts = {
    overdue: snapshot.coreCounts.overdue,
    due_soon: snapshot.coreCounts.dueSoon,
    blocked: snapshot.coreCounts.blocked,
    in_progress: snapshot.coreCounts.inProgress,
    done_today: snapshot.coreCounts.doneToday,
    missed_yesterday: missedYesterdayDigest.length,
    remaining_meetings: meetings.length,
    stale_followups: snapshot.coreCounts.followUpRisks,
    open_commitments_theirs: openCommitments.filter((item) => item.direction === "theirs").length,
    open_commitments_ours: openCommitments.filter((item) => item.direction === "ours").length,
    plan_day_today: snapshot.planDayTodayTasks.length,
    planned_ahead: snapshot.planDayPlannedAhead,
  };
  const signals: DailyBriefComputedSignals = {
    is_day_overloaded: executionState.loadAssessment.isOverloaded,
    top_risk: executionState.topRisk?.summary ?? null,
    waiting_on_others_count: snapshot.coreCounts.waitingOnOthers,
    momentum_score: executionState.momentum.score,
    meeting_heavy_afternoon: snapshot.meetingHeavyAfternoon,
    capacity_rag: snapshot.capacity.rag,
    available_minutes: snapshot.capacity.available_minutes,
    required_minutes: snapshot.capacity.required_minutes,
  };

  const narrative =
    resolvedMode === "morning"
      ? buildMorningNarrative(sprint, dueSoonDigest, blockedDigest, inProgressDigest, meetings, missedYesterdayDigest)
      : resolvedMode === "midday"
        ? buildMiddayNarrative(completedTodayDigest, dueSoonDigest, blockedDigest, inProgressDigest, meetings)
        : buildEodNarrative(
            completedTodayDigest,
            rolledOverDigest,
            blockedDigest,
            tomorrowPrepDigest.length,
            statusUpdateRecommendations.length
          );

  const guidanceTitle: DailyBriefDigestResponse["guidance_title"] =
    resolvedMode === "morning"
      ? "Where to Start"
      : resolvedMode === "midday"
        ? "Afternoon Focus"
        : "Tomorrow Prep";
  const guidance =
    resolvedMode === "morning"
      ? buildMorningGuidance(dueSoonDigest, blockedDigest, inProgressDigest, priorityStack.topItems[0] ?? null)
      : resolvedMode === "midday"
        ? buildMiddayGuidance(dueSoonDigest, blockedDigest, inProgressDigest, priorityStack.topItems[0] ?? null)
        : buildEodGuidance(tomorrowPrepDigest, rolledOverDigest);
  const suggestedSyncToday =
    resolvedMode === "morning"
      ? buildMorningSyncRecommendations(dueSoonDigest, blockedDigest, inProgressDigest)
      : resolvedMode === "midday"
        ? buildMiddaySyncRecommendations(plannedTasks, dueSoonDigest, inProgressDigest)
        : [];

  const subject = buildSubject(
    resolvedMode,
    requestedDate,
    dueSoonDigest.length,
    completedTodayDigest.length,
    meetings.length,
    rolledOverDigest.length
  );

  const markdown = renderMarkdown({
    requestedDate,
    currentTimeET,
    mode: resolvedMode,
    narrative,
    sprint,
    dueSoon: dueSoonDigest,
    blocked: blockedDigest,
    inProgress: inProgressDigest,
    completedToday: completedTodayDigest,
    missedYesterday: missedYesterdayDigest,
    staleFollowups: staleFollowupDigest,
    rolledOver: resolvedMode === "eod" ? rolledOverDigest : [],
    tomorrowPrep: resolvedMode === "eod" ? tomorrowPrepDigest : [],
    planDayToday: basePlanDayTodayDigest,
    planDayLine: snapshot.planDayLine,
    meetings,
    commitmentsTheirs,
    openReviewItems,
    statusUpdateRecommendations,
    guidanceTitle,
    guidance,
    syncRecommendations: suggestedSyncToday,
    projectSections,
    generatedAt: now.toISOString(),
  });

  return {
    requestedDate,
    mode: resolvedMode,
    currentTimeET,
    generatedAt: now.toISOString(),
    since: effectiveSince,
    subject,
    markdown,
    narrative,
    sprint,
    list_totals: {
      today_prep: buildListTotals(todayPrepItems.length, collapsedTodayPrepItems.length, todayPrepDigest.length),
      // EOD only: the review reports its own pre-cap total.
      tomorrow_prep:
        resolvedMode === "eod" && eodReview?.tomorrowFirstThingsTotals
          ? eodReview.tomorrowFirstThingsTotals
          : buildListTotals(0, 0, 0),
    },
    tasks: {
      due_soon: dueSoonDigest,
      blocked: blockedDigest,
      in_progress: inProgressDigest,
      completed_today: completedTodayDigest,
      missed_yesterday: missedYesterdayDigest,
      stale_followups: staleFollowupDigest,
      rolled_to_tomorrow: resolvedMode === "eod" ? rolledOverDigest : [],
      tomorrow_prep: resolvedMode === "eod" ? tomorrowPrepDigest : [],
      today_prep: todayPrepDigest,
      plan_day_today: basePlanDayTodayDigest,
    },
    plan_day_line: snapshot.planDayLine,
    counts,
    signals,
    meetings,
    commitments: {
      theirs: commitmentsTheirs,
      ours: commitmentsOurs,
    },
    open_review_items: openReviewItems,
    new_comments: buildNewCommentsSection({
      window: activityWindow,
      comments: windowComments,
      tasks: allTasks,
      untilIso: dayWindows.utcRangeEndExclusive,
    }),
    work_digest: workDigest,
    status_update_recommendations: statusUpdateRecommendations,
    guidance_title: guidanceTitle,
    guidance,
    suggested_sync_today: suggestedSyncToday,
  };
}
