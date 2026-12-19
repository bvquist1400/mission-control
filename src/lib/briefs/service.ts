import type { SupabaseClient } from "@supabase/supabase-js";
import {
  calculateFinalPriorityScore,
  calculatePriorityBoosts,
  getHighPriorityStakeholderNames,
  recalculateTaskPriority,
} from "@/lib/priority";
import { queueTaskStatusTransition } from "@/lib/task-status-transitions";
import {
  BRIEF_TIME_ZONE,
  buildBriefCode,
  computeBriefItemKey,
  normalizeBriefCode,
  resolveTomorrowDate,
  resolveTomorrowDueAt,
  todayInBriefTimeZone,
} from "@/lib/briefs/keys";
import {
  DEFAULT_ACCEPT_DUE,
  etDateOfDueAt,
  isAcceptDuePreset,
  pickedDateProblem,
  resolveAcceptDueAt,
  resolvePickedDueAt,
} from "@/lib/briefs/due";
import type { TodayBriefStatus } from "@/lib/briefs/button";
import {
  CARRY_REFUSED_MESSAGE,
  carryExpectation,
  carryMoveKind,
  deferralSummary,
  entryMoveKind,
  hasPlanKeys,
  priorDueMovedTo,
  type CarryMoveKind,
} from "@/lib/briefs/carry-plan";
import { withPlanSource } from "@/lib/task-plan-day";
import { buildBriefNotice, telegramNotifierFromEnv, type BriefNotifier } from "@/lib/briefs/notify";
import { normalizeBriefContent, normalizeStoredWorkDigestRef, screenDigestProposal } from "@/lib/briefs/validate";
import type { SaveWarning } from "@/lib/briefs/text-cut";
import {
  checkWorkDigestBody,
  parseWorkDigestTitle,
  readWorkDigestNote,
  workDigestEditionsForMode,
  workDigestTitle,
  type WorkDigestNoteRow,
} from "@/lib/briefing/work-digest";
import { buildBriefStatus, type BriefStatus, type BriefStatusNoteRow } from "@/lib/briefs/refresh-status";
import { briefLastBuiltAt, noteRefiledSince, versionToRecord, type NoteVersions } from "@/lib/briefs/note-version";
import { countBriefItems } from "@/lib/briefs/counts";
import {
  isUnblockedRow,
  KEEP_CHOICE,
  squareItemsWithPills,
  unblockedItem,
  type UnblockPill,
} from "@/lib/briefs/unblocked";
import { countStuckUnblockRetries, readOpenUnblockPills } from "@/lib/briefs/unblocked-queries";
import {
  type BriefAction,
  type BriefActionInput,
  type BriefAgendaLine,
  type BriefContent,
  type BriefCounts,
  type BriefDeferral,
  type BriefEdition,
  type BriefItemKind,
  type BriefItemRow,
  type BriefItemState,
  type BriefMeeting,
  type BriefPriorDue,
  type BriefRow,
  type BriefTaskSummary,
  type BriefView,
  type BriefWorkDigestRef,
  type SaveBriefInput,
} from "@/lib/briefs/types";
import type { Task, TaskStatus } from "@/types/database";

// Supabase clients arrive both typed (<Database>) and untyped depending on the
// auth path, so the service accepts either.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabase = SupabaseClient<any, any, any>;

export class BriefServiceError extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = "BriefServiceError";
    this.status = status;
    this.details = details;
  }
}

const BRIEF_SELECT =
  "id, user_id, edition, brief_date, code, content, covered_meeting_ids, notified_at, notify_sent_at, notify_error, created_at, updated_at";
const ITEM_SELECT =
  "id, user_id, brief_id, n, item_key, kind, payload, task_ids, source, state, dismissed_reason, dismissed_note, choice, created_task_id, prior_due, acted_at, created_at, updated_at";
const TASK_ACTION_SELECT =
  "id, user_id, title, status, due_at, start_at, plan_day, is_recurring_template, base_priority, priority_score, stakeholder_mentions";

/**
 * The most values one `.in()` carries: they travel in the URL, and a long list is
 * refused ("URI too long"). Server rows have no 60-item limit, so a brief can reach it.
 */
const IN_LIST_CHUNK = 100;

function inChunks<T>(values: T[]): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += IN_LIST_CHUNK) out.push(values.slice(index, index + IN_LIST_CHUNK));
  return out;
}

/** Kinds whose items come from meetings (the "decide" list); the rest need a call. */
export const MEETING_ITEM_KINDS: ReadonlySet<BriefItemKind> = new Set(["proposed_task"]);

/** Which actions each kind accepts, and from which states. Same-state repeats are idempotent. */
const ACTION_RULES: Record<BriefItemKind, Partial<Record<BriefAction, { from: BriefItemState[]; to: BriefItemState | "open" }>>> = {
  proposed_task: {
    accept: { from: ["open", "dismissed"], to: "accepted" },
    dismiss: { from: ["open", "dismissed"], to: "dismissed" },
    undo: { from: ["dismissed"], to: "open" },
  },
  // Undo only exists for a deferral (Tomorrow or a picked date): it puts each task's due date and plan
  // back from the snapshot the transition saved (064, plan keys since 082). Parked and Done stay as they were.
  carry_over: {
    done: { from: ["open"], to: "done" },
    tomorrow: { from: ["open"], to: "deferred" },
    move: { from: ["open"], to: "deferred" },
    // Recently unblocked rows only: the task stays as it is and the pill clears.
    keep: { from: ["open"], to: "decided" },
    park: { from: ["open"], to: "parked" },
    undo: { from: ["deferred", "decided"], to: "open" },
  },
  carry_group: {
    tomorrow: { from: ["open"], to: "deferred" },
    move: { from: ["open"], to: "deferred" },
    park: { from: ["open"], to: "parked" },
    undo: { from: ["deferred"], to: "open" },
  },
  choice: {
    pick: { from: ["open", "decided"], to: "decided" },
    undo: { from: ["decided"], to: "open" },
  },
};

export function allowedActionsForKind(kind: BriefItemKind): BriefAction[] {
  return Object.keys(ACTION_RULES[kind]) as BriefAction[];
}

/** Repeating accept/done/tomorrow/park on an item already in that state is a no-op success. */
const IDEMPOTENT_ACTIONS: ReadonlySet<BriefAction> = new Set(["accept", "done", "tomorrow", "keep", "park"]);

/**
 * The ET day the saved snapshot says a deferred item's tasks were moved to: the
 * plan day a plan move set (082), else the due date's day; null when moved before 064.
 */
function deferredToDate(item: BriefItemRow): string | null {
  return priorDueMovedTo(item.prior_due);
}

/**
 * A repeat is a no-op success only when it would leave the same date: Move for
 * the day it already moved to, Tomorrow for the day Tomorrow means (or when the
 * move predates the saved snapshot, so nothing says where it went). A different
 * day is refused (Undo first), never silently ignored: it answers "already"
 * while the task sits somewhere else. Re-deferring in place was not chosen: the
 * state machine has one way out of "deferred" (Undo), which restores the
 * pre-brief date from the snapshot; a second deferral on top would have to carry
 * that snapshot forward through the database function.
 */
function isRepeat(item: BriefItemRow, input: BriefActionInput, brief: Pick<BriefRow, "brief_date">, now: Date): boolean {
  const rule = ACTION_RULES[item.kind][input.action];
  if (!rule || item.state !== rule.to) return false;
  if (input.action === "move") {
    const movedTo = deferredToDate(item);
    return movedTo !== null && movedTo === input.date;
  }
  if (input.action === "tomorrow") {
    const movedTo = deferredToDate(item);
    return movedTo === null || movedTo === resolveTomorrowDate(brief.brief_date, now);
  }
  return IDEMPOTENT_ACTIONS.has(input.action);
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function asBriefRow(row: Record<string, unknown>): BriefRow {
  return { ...(row as unknown as BriefRow), content: normalizeBriefContent(row.content) };
}

function asItemRow(row: Record<string, unknown>): BriefItemRow {
  const item = row as unknown as BriefItemRow;
  const stored = (item.source && Array.isArray(item.source.meetings) ? item.source : { meetings: [] }) as BriefItemRow["source"];
  const workDigest = normalizeStoredWorkDigestRef(stored.work_digest);
  const { work_digest: _dropped, ...rest } = stored;
  void _dropped;
  const source = (workDigest ? { ...rest, work_digest: workDigest } : rest) as BriefItemRow["source"];
  const priorDue = Array.isArray(item.prior_due) ? (item.prior_due as BriefPriorDue[]) : null;
  const normalized: BriefItemRow = { ...item, source, payload: item.payload ?? { title: "" }, task_ids: item.task_ids ?? [], prior_due: priorDue };
  // A suggestion from mail keeps only the allow-listed fields on every read too, so
  // a stored row's detail or meeting link never reaches the page, the API or Accept.
  return screenDigestProposal(normalized, "").item;
}

/**
 * What the page and the API show of an item: the saved snapshot stays on the
 * server; callers only learn whether Undo is possible (a deferral with a saved
 * snapshot, or a kept Recently unblocked row).
 */
function toViewItem(item: BriefItemRow): BriefItemRow {
  const { prior_due: priorDue, ...rest } = item;
  const deferred = item.state === "deferred" && Array.isArray(priorDue) && priorDue.length > 0;
  return {
    ...rest,
    can_undo: deferred || (item.state === "decided" && isUnblockedRow(item)),
    ...(deferred ? { deferral: deferralSummary(priorDue, item.task_ids) } : {}),
  };
}

/** Throws 400 listing every id that isn't one of the user's tasks. */
async function assertTasksOwned(supabase: AnySupabase, userId: string, taskIds: string[]): Promise<Map<string, Task>> {
  const unique = [...new Set(taskIds)];
  const found = new Map<string, Task>();
  if (unique.length === 0) return found;

  const { data, error } = await supabase.from("tasks").select(TASK_ACTION_SELECT).eq("user_id", userId).in("id", unique);
  if (error) throw error;
  for (const row of data ?? []) found.set((row as Task).id, row as Task);

  const missing = unique.filter((id) => !found.has(id));
  if (missing.length) {
    throw new BriefServiceError(400, `Unknown task id(s): ${missing.join(", ")}`, { unknown_task_ids: missing });
  }
  return found;
}

function countItems(items: Pick<BriefItemRow, "kind" | "state" | "source">[]): BriefCounts {
  return countBriefItems(items, (kind) => MEETING_ITEM_KINDS.has(kind));
}

export function briefUrl(appUrl: string, code: string): string {
  return `${appUrl.replace(/\/+$/, "")}/briefs/${encodeURIComponent(code)}`;
}

function meetingKey(meeting: BriefMeeting): string {
  return meeting.id ?? `${meeting.title}|${meeting.start}`;
}

function mergeMeetings(existing: BriefMeeting[] = [], incoming: BriefMeeting[] = []): BriefMeeting[] {
  const merged = new Map<string, BriefMeeting>();
  for (const meeting of existing) merged.set(meetingKey(meeting), meeting);
  for (const meeting of incoming) if (!merged.has(meetingKey(meeting))) merged.set(meetingKey(meeting), meeting);
  return [...merged.values()].sort((a, b) => a.start.localeCompare(b.start));
}

/** Swap each agenda line's request-position choice_item for the saved item's n. */
function resolveAgendaChoices(agenda: BriefAgendaLine[], nByIndex: Map<number, number>): BriefAgendaLine[] {
  return agenda.map(({ choice_item, ...line }) => {
    const n = choice_item === undefined ? undefined : nByIndex.get(choice_item);
    return n ? { ...line, choice_n: n } : line;
  });
}

// ---------------------------------------------------------------------------
// Save (routine / chat). First save creates the brief; a same-day rerun only
// appends items from meetings the brief hasn't covered. Existing items, their
// n and their state are never touched.
// ---------------------------------------------------------------------------

export interface SaveBriefSkip {
  index: number;
  reason:
    | "meeting_already_covered"
    | "work_digest_already_covered"
    | "rerun_only_appends_meeting_items"
    | "duplicate_in_request"
    | "already_in_a_brief"
    | "kept_on_refresh";
  item_key: string;
  /** kept_on_refresh only: the existing item's number (it stays exactly as it is). */
  n?: number;
}

export interface SaveBriefResult {
  code: string;
  url: string;
  brief_id: string;
  brief_date: string;
  created: boolean;
  appended: Array<{ n: number; kind: BriefItemKind; item_key: string; title: string }>;
  skipped: SaveBriefSkip[];
  counts: BriefCounts;
  /**
   * The "Recently unblocked" rows Baseline added itself, and how many retries are
   * stuck. `read_failed` means the section couldn't be read this time: the brief
   * still saved, and the next save picks those rows up.
   */
  unblocked: { added: number; stuck: number | null; read_failed: boolean };
  /**
   * The ready-notice (Telegram). Only the first save of a brief tries to send;
   * later saves report "already_claimed" (another save owns the single attempt;
   * sent_at says whether it has been delivered yet). A failure never fails the save.
   */
  notify: {
    /** skipped_refresh: a mode "refresh" save of an existing brief never notifies (notified_at is left as it is). */
    status: "sent" | "failed" | "already_claimed" | "skipped_refresh";
    error: string | null;
    /** When the single attempt was claimed. */
    notified_at: string | null;
    /** When Telegram accepted the message; null until (unless) it did. Never set before delivery. */
    sent_at: string | null;
  };
  /** "refresh" when this save rewrote an existing brief's content; "append" otherwise (a refresh before the brief existed is a first save). */
  mode: "append" | "refresh";
  /** true when the save was a forced rebuild (`force: true`); absent otherwise. */
  forced?: true;
  /**
   * The note versions this save recorded (content.work_digest_note_versions):
   * as_read = the version the caller sent (what it read); false = the note's
   * updated_at at save time (the caller sent none, or one later than the note's).
   */
  work_digest_versions: Array<{ note_id: string; version: string; as_read: boolean }>;
  /** mode "refresh": the brief_revisions row holding the content this save replaced. */
  revision_id: string | null;
  /** Text cut to fit its cap at a sentence or word boundary (field and original length). Empty when nothing was cut. */
  warnings: SaveWarning[];
}

async function loadBriefByDate(supabase: AnySupabase, userId: string, edition: string, briefDate: string) {
  const { data, error } = await supabase
    .from("briefs")
    .select(BRIEF_SELECT)
    .eq("user_id", userId)
    .eq("edition", edition)
    .eq("brief_date", briefDate)
    .maybeSingle();
  if (error) throw error;
  return data ? asBriefRow(data as Record<string, unknown>) : null;
}

async function createBrief(supabase: AnySupabase, userId: string, input: SaveBriefInput): Promise<BriefRow | null> {
  let code = buildBriefCode(input.edition, input.brief_date);
  const { data: clash, error: clashError } = await supabase
    .from("briefs")
    .select("id")
    .eq("user_id", userId)
    .eq("code", code)
    .maybeSingle();
  if (clashError) throw clashError;
  if (clash) code = buildBriefCode(input.edition, input.brief_date, true);

  const { data, error } = await supabase
    .from("briefs")
    .insert({
      user_id: userId,
      edition: input.edition,
      brief_date: input.brief_date,
      code,
      content: input.content,
      covered_meeting_ids: input.covered_meeting_ids,
    })
    .select(BRIEF_SELECT)
    .single();

  if (error) {
    // A concurrent save for the same day won the insert; fall through to the rerun path.
    if (String(error.code) === "23505") return null;
    throw error;
  }
  return asBriefRow(data as Record<string, unknown>);
}

/**
 * Claim-then-send, so a brief notifies at most once however many saves race:
 * only the save whose UPDATE flips notified_at from NULL sends. notified_at is
 * the claim; notify_sent_at is written only after Telegram accepted the
 * message, and notify_error records why it didn't. A save that lost the claim
 * reports "already_claimed" with whatever is durable, never "sent". Never throws.
 */
async function notifyOnce(
  supabase: AnySupabase,
  userId: string,
  brief: BriefRow,
  text: string,
  notifier: BriefNotifier = telegramNotifierFromEnv()
): Promise<SaveBriefResult["notify"]> {
  const attemptedAt = new Date().toISOString();
  const { data: claimed, error: claimError } = await supabase
    .from("briefs")
    .update({ notified_at: attemptedAt })
    .eq("id", brief.id)
    .eq("user_id", userId)
    .is("notified_at", null)
    .select("id");
  if (claimError) {
    console.error("[briefs] notify claim failed:", claimError);
    return { status: "failed", error: "Couldn't record the notification claim", notified_at: brief.notified_at, sent_at: brief.notify_sent_at };
  }
  if (!claimed?.length) {
    // Re-read: the claim may have been made (and sent, or failed) after this save loaded the brief.
    const { data: current } = await supabase
      .from("briefs")
      .select("notified_at, notify_sent_at, notify_error")
      .eq("id", brief.id)
      .eq("user_id", userId)
      .maybeSingle();
    const row = (current ?? brief) as Pick<BriefRow, "notified_at" | "notify_sent_at" | "notify_error">;
    return { status: "already_claimed", error: row.notify_error, notified_at: row.notified_at, sent_at: row.notify_sent_at };
  }

  try {
    await notifier.send(text);
  } catch (caught) {
    const message = (caught instanceof Error ? caught.message : String(caught)).slice(0, 1000);
    const { error: recordError } = await supabase
      .from("briefs")
      .update({ notify_error: message })
      .eq("id", brief.id)
      .eq("user_id", userId);
    if (recordError) console.error("[briefs] couldn't record notify_error:", recordError);
    return { status: "failed", error: message, notified_at: attemptedAt, sent_at: null };
  }

  // Delivered. Only now is sent_at written, so nothing reports a send that didn't happen.
  const sentAt = new Date().toISOString();
  const { error: sentError } = await supabase
    .from("briefs")
    .update({ notify_sent_at: sentAt })
    .eq("id", brief.id)
    .eq("user_id", userId);
  if (sentError) console.error("[briefs] couldn't record notify_sent_at:", sentError);
  return { status: "sent", error: null, notified_at: attemptedAt, sent_at: sentAt };
}

function collapseSpaces(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * Checks every source.work_digest against its note before anything is saved:
 * the note is Brent's, active, titled "Work digest <date> AM|PM" for that
 * edition, of the brief's own day (the morning brief cites today's AM note,
 * the EOD today's AM or PM), readable by the same checks the digest makes
 * (`checkWorkDigestBody`: it parses and its body's date and edition match the
 * title), every cited block exists, and the lines are exactly those blocks'
 * `what` lines. Returns the items with each citation rebuilt from the note
 * (its lines in block order, date and where) and with no `detail` (the only
 * digest text a brief keeps is the cited lines), so the page, the task
 * description and the item key never carry text the note doesn't have.
 */
async function resolveWorkDigestCitations(
  supabase: AnySupabase,
  userId: string,
  input: Pick<SaveBriefInput, "edition" | "brief_date" | "items">
): Promise<{ items: SaveBriefInput["items"]; noteUpdatedAt: Map<string, string | null> }> {
  const items = input.items;
  const citable = workDigestEditionsForMode(input.edition === "eod" ? "eod" : "morning");
  const noteIds = [...new Set(items.map((item) => item.source.work_digest?.note_id).filter((id): id is string => Boolean(id)))];
  if (noteIds.length === 0) return { items, noteUpdatedAt: new Map() };

  const { data, error } = await supabase
    .from("notes")
    .select("id, title, body_markdown, status, updated_at")
    .eq("user_id", userId)
    .in("id", noteIds);
  if (error) throw error;
  const notes = new Map(
    ((data ?? []) as Array<{ id: string; title: string; body_markdown: string | null; status: string | null; updated_at?: string | null }>).map((note) => [note.id, note])
  );
  // The notes the digest reader would choose from (exact title, the brief's day), so a
  // citation can only name the note get_brief_digest serves: never a title with a stray
  // space or an older copy of the same title (fr1 L1).
  const { data: titled, error: titledError } = await supabase
    .from("notes")
    .select("id, title, body_markdown, status, updated_at")
    .eq("user_id", userId)
    .in("title", (["am", "pm"] as const).map((edition) => workDigestTitle(input.brief_date, edition)));
  if (titledError) throw titledError;
  const titledRows = (titled ?? []) as WorkDigestNoteRow[];

  const errors: string[] = [];
  const resolved = items.map((item, index) => {
    const ref = item.source.work_digest;
    if (!ref) return item;
    const path = `items[${index}].source.work_digest`;
    const note = notes.get(ref.note_id);
    const named = note ? parseWorkDigestTitle(note.title) : null;
    if (!note || !named || (note.status ?? "active") !== "active") {
      errors.push(`${path}.note_id is not an active work digest note of yours`);
      return item;
    }
    if (named.edition !== ref.edition) {
      errors.push(`${path}.edition is ${ref.edition} but the note is the ${named.edition.toUpperCase()} digest`);
      return item;
    }
    if (named.date !== input.brief_date) {
      errors.push(`${path}: the note is the ${named.date} ${named.edition.toUpperCase()} digest; this brief (${input.brief_date}) may cite only that day's notes`);
      return item;
    }
    if (!citable.includes(named.edition)) {
      errors.push(`${path}: the morning brief cites only the AM digest`);
      return item;
    }
    const served = readWorkDigestNote(titledRows, named.date, named.edition);
    if (served.status === "missing" || served.note_id !== ref.note_id) {
      errors.push(
        `${path}.note_id isn't the ${named.edition.toUpperCase()} digest the brief reads: its title must be exactly "${workDigestTitle(named.date, named.edition)}" and, when there are copies, the newest one counts`
      );
      return item;
    }
    const parsed = checkWorkDigestBody(note.body_markdown, named.date, named.edition);
    if (!parsed.ok) {
      errors.push(`${path}: the note can't be read (${parsed.reason}), so it can't be cited`);
      return item;
    }
    const blocks = ref.blocks.map((block) => parsed.value.items.find((entry) => entry.block === block));
    const missing = ref.blocks.filter((_, blockIndex) => !blocks[blockIndex]);
    if (missing.length) {
      errors.push(`${path}.blocks ${missing.join(", ")} not in the note`);
      return item;
    }
    const expected = blocks.map((entry) => entry!.what);
    const given = new Set(ref.lines.map(collapseSpaces));
    const wanted = new Set(expected.map(collapseSpaces));
    if (given.size !== wanted.size || [...given].some((line) => !wanted.has(line))) {
      errors.push(`${path}.lines must be the what line of each cited block, copied exactly (${ref.blocks.join(", ")})`);
      return item;
    }
    const wheres = [...new Set(blocks.map((entry) => entry!.where))].sort();
    const citation: BriefWorkDigestRef = {
      note_id: ref.note_id,
      edition: ref.edition,
      blocks: ref.blocks,
      lines: expected,
      date: named.date,
      where: wheres.length > 1 ? "Mail and Teams" : wheres[0],
    };
    // No detail on a digest proposal: it would reach the page and the task uncited.
    const { detail: _uncited, ...payload } = item.payload;
    void _uncited;
    return { ...item, payload, source: { ...item.source, work_digest: citation } };
  });
  if (errors.length) throw new BriefServiceError(400, errors[0], { errors });
  return { items: resolved, noteUpdatedAt: new Map([...notes.values()].map((note) => [note.id, note.updated_at ?? null])) };
}

/**
 * What "Recently unblocked" needs on a save. A failed read never fails the save
 * (the brief matters more than one section, and 067 may be rolled back with the
 * app still live); it logs a code and the reply says so. `stuck` null = unknown.
 */
async function readUnblockedForSave(supabase: AnySupabase, userId: string): Promise<{ pills: UnblockPill[]; stuck: number | null; readFailed: boolean }> {
  const [pills, stuck] = await Promise.allSettled([readOpenUnblockPills(supabase, userId), countStuckUnblockRetries(supabase, userId)]);
  for (const result of [pills, stuck]) {
    if (result.status === "rejected") {
      console.warn("[briefs] Recently unblocked read failed", { code: (result.reason as { code?: unknown } | null)?.code ?? "unknown" });
    }
  }
  return {
    pills: pills.status === "fulfilled" ? pills.value : [],
    stuck: stuck.status === "fulfilled" ? stuck.value : null,
    readFailed: pills.status === "rejected" || stuck.status === "rejected",
  };
}

/** The caller's content without the fields only the server writes (`refreshes`). */
function withoutServerFields(content: BriefContent): BriefContent {
  const { refreshes: _sent, ...rest } = content;
  void _sent;
  return rest;
}

/** `content` with the server's stuck count: only a number above zero is ever stored, whatever the caller sent. */
function withStuckCount(content: BriefContent, stuck: number | null): BriefContent {
  const { unblock_stuck: _sent, ...rest } = content;
  void _sent;
  return stuck ? { ...rest, unblock_stuck: stuck } : rest;
}

/** `content` with exactly these note versions (none = the field is left out). */
function withNoteVersions(content: BriefContent, versions: NoteVersions): BriefContent {
  const { work_digest_note_versions: _sent, ...rest } = content;
  void _sent;
  return Object.keys(versions).length ? { ...rest, work_digest_note_versions: versions } : rest;
}

/**
 * The version this save records for each digest note it read (the notes in
 * content.work_digest_note_ids and every cited note): the version the caller
 * sent in content.work_digest_note_versions (the updated_at get_brief_digest
 * gave it) when it isn't later than the note's current updated_at, else the
 * current one. `current` is each note's updated_at now (database clock); a
 * note that isn't Brent's, or can't be read, records nothing.
 */
async function readSaveNoteVersions(
  supabase: AnySupabase,
  userId: string,
  input: Pick<SaveBriefInput, "content" | "items">,
  known: Map<string, string | null>
): Promise<{ current: Map<string, string | null>; recorded: NoteVersions; report: SaveBriefResult["work_digest_versions"] }> {
  const ids = [
    ...new Set([
      ...(input.content.work_digest_note_ids ?? []),
      ...input.items.map((item) => item.source.work_digest?.note_id).filter((id): id is string => Boolean(id)),
    ].map((id) => id.toLowerCase())),
  ];
  const current = new Map<string, string | null>([...known].map(([id, at]) => [id.toLowerCase(), at]));
  const unread = ids.filter((id) => !current.has(id));
  if (unread.length) {
    const { data, error } = await supabase.from("notes").select("id, updated_at").eq("user_id", userId).in("id", unread);
    if (error) throw error;
    for (const row of (data ?? []) as Array<{ id: string; updated_at?: string | null }>) current.set(row.id.toLowerCase(), row.updated_at ?? null);
  }
  const sent = input.content.work_digest_note_versions ?? {};
  const recorded: NoteVersions = {};
  const report: SaveBriefResult["work_digest_versions"] = [];
  for (const id of ids) {
    const version = versionToRecord(sent[id], current.get(id));
    if (!version) continue;
    recorded[id] = version.version;
    report.push({ note_id: id, ...version });
  }
  return { current, recorded, report };
}

/** The refresh reason a forced rebuild records when the caller gives none. */
export const FORCED_REBUILD_REASON = "Rebuilt on request";

export async function saveBrief(
  supabase: AnySupabase,
  userId: string,
  input: SaveBriefInput,
  options: { appUrl: string; notifier?: BriefNotifier; now?: Date }
): Promise<SaveBriefResult> {
  const now = options.now ?? new Date();
  const referencedTaskIds = input.items.flatMap((item) => [
    ...item.task_ids,
    ...(item.payload.maybe_tracked ? [item.payload.maybe_tracked.task_id] : []),
  ]);
  await assertTasksOwned(supabase, userId, referencedTaskIds);
  const citations = await resolveWorkDigestCitations(supabase, userId, input);
  input = { ...input, items: citations.items };
  // The version of each digest note this save read (Baseline task 483846c2).
  const noteVersions = await readSaveNoteVersions(supabase, userId, input, citations.noteUpdatedAt);
  input = { ...input, content: withNoteVersions(input.content, noteVersions.recorded) };

  const unblocked = await readUnblockedForSave(supabase, userId);
  input = {
    ...input,
    content: withStuckCount(withoutServerFields(input.content), unblocked.stuck),
    items: squareItemsWithPills(input.items, unblocked.pills, now),
  };

  let brief = await loadBriefByDate(supabase, userId, input.edition, input.brief_date);
  let created = false;
  // A forced rebuild ("rebuild am") only ever rewrites a brief that exists: it
  // never creates one, so it can never send the brief's one notice.
  if (!brief && input.force) {
    throw new BriefServiceError(
      409,
      `There is no ${input.edition.toUpperCase()} brief for ${input.brief_date} to rebuild yet. Build it with a normal save (no mode, no force).`
    );
  }
  if (!brief) {
    brief = await createBrief(supabase, userId, input);
    created = brief !== null;
    brief ??= await loadBriefByDate(supabase, userId, input.edition, input.brief_date);
    if (!brief) throw new BriefServiceError(500, "Brief could not be created");
  }

  // A refresh rewrites an existing brief. A refresh that found no brief made it
  // just now: that is a first save like any other (content as sent, the notice).
  const refresh = input.mode === "refresh" && !created;
  const ownKeys = refresh ? await loadOwnItemKeys(supabase, userId, brief.id) : new Map<string, number>();

  const covered = new Set(created ? [] : brief.covered_meeting_ids);
  const coveredNotes = new Set(created ? [] : brief.content.work_digest_note_ids ?? []);
  // A refresh also takes in a recorded note that was re-filed (updated) after
  // the version this brief recorded for it (no version: after the brief was
  // last built or refreshed): the brief has its old text. Keys still dedupe,
  // so an item it already has is kept_on_refresh, not doubled.
  const builtAt = briefLastBuiltAt(brief.created_at, brief.content.refreshes);
  const briefVersions = created ? {} : (brief.content.work_digest_note_versions ?? {});
  const refiledNotes = new Set(
    refresh
      ? [...coveredNotes].filter((noteId) =>
          noteRefiledSince({ noteUpdatedAt: noteVersions.current.get(noteId), recordedVersion: briefVersions[noteId], briefBuiltAt: builtAt })
        )
      : []
  );
  const skipped: SaveBriefSkip[] = [];
  const candidates: Array<{ index: number; key: string; item: SaveBriefInput["items"][number] }> = [];
  const keysInRequest = new Set<string>();
  const nByIndex = new Map<number, number>();

  input.items.forEach((item, index) => {
    const key = computeBriefItemKey(input.edition, input.brief_date, item);
    // Refresh: an item with the key of one already on this brief IS that item
    // (the same key Accept uses as the task's external id). It stays exactly as
    // it is: number, state, choice, acted_at, created task and payload.
    const keptN = refresh ? ownKeys.get(key) : undefined;
    if (keptN !== undefined) {
      skipped.push({ index, reason: "kept_on_refresh", item_key: key, n: keptN });
      nByIndex.set(index, keptN);
      return;
    }
    if (!created) {
      // A rerun appends only items with a source this brief hasn't covered yet:
      // a meeting not in covered_meeting_ids, or a work digest note not in
      // content.work_digest_note_ids (the late PM note on an EOD rerun).
      const meetingIds = item.source.meetings.map((meeting) => meeting.id);
      const digestNoteId = item.source.work_digest?.note_id ?? null;
      if (meetingIds.length === 0 && !digestNoteId) {
        skipped.push({ index, reason: "rerun_only_appends_meeting_items", item_key: key });
        return;
      }
      const newMeeting = meetingIds.some((id) => !covered.has(id));
      const newNote = digestNoteId !== null && (!coveredNotes.has(digestNoteId) || refiledNotes.has(digestNoteId));
      if (!newMeeting && !newNote) {
        skipped.push({ index, reason: meetingIds.length ? "meeting_already_covered" : "work_digest_already_covered", item_key: key });
        return;
      }
    }
    if (keysInRequest.has(key)) {
      skipped.push({ index, reason: "duplicate_in_request", item_key: key });
      return;
    }
    keysInRequest.add(key);
    candidates.push({ index, key, item });
  });

  // The server's own rows, on every save (the routine can't forget them, and a
  // pill that appeared after the first save still gets its row). One row per task
  // per brief: the key is the carry_over key, so a task the routine already listed,
  // or a task this brief already has, is not added twice.
  const serverRows = unblocked.pills
    .map((pill, offset) => {
      const item = unblockedItem(pill, now);
      return { index: input.items.length + offset, key: computeBriefItemKey(input.edition, input.brief_date, item), item };
    })
    .filter((row) => !keysInRequest.has(row.key));

  if (candidates.length || serverRows.length) {
    const taken = new Set<string>();
    for (const keys of inChunks([...candidates, ...serverRows].map((candidate) => candidate.key))) {
      const { data: existingKeys, error: keyError } = await supabase
        .from("brief_items")
        .select("item_key")
        .eq("user_id", userId)
        .in("item_key", keys);
      if (keyError) throw keyError;
      for (const row of existingKeys ?? []) taken.add((row as { item_key: string }).item_key);
    }
    for (let i = candidates.length - 1; i >= 0; i--) {
      if (taken.has(candidates[i].key)) {
        skipped.push({ index: candidates[i].index, reason: "already_in_a_brief", item_key: candidates[i].key });
        candidates.splice(i, 1);
      }
    }
    candidates.push(...serverRows.filter((row) => !taken.has(row.key)));
  }
  skipped.sort((a, b) => a.index - b.index);
  const added = candidates.filter((candidate) => candidate.index >= input.items.length).length;

  const appended: SaveBriefResult["appended"] = [];
  if (candidates.length) {
    const { data: maxRow, error: maxError } = await supabase
      .from("brief_items")
      .select("n")
      .eq("user_id", userId)
      .eq("brief_id", brief.id)
      .order("n", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (maxError) throw maxError;
    let n = (maxRow as { n: number } | null)?.n ?? 0;
    const briefId = brief.id;

    const rows = candidates.map(({ index, key, item }) => {
      n += 1;
      nByIndex.set(index, n);
      appended.push({ n, kind: item.kind, item_key: key, title: item.payload.title });
      return {
        user_id: userId,
        brief_id: briefId,
        n,
        item_key: key,
        kind: item.kind,
        payload: item.payload,
        task_ids: item.task_ids,
        source: item.source,
      };
    });

    const { error: insertError } = await supabase.from("brief_items").insert(rows);
    if (insertError) {
      if (String(insertError.code) === "23505") {
        throw new BriefServiceError(409, "Another save for this brief ran at the same time. Run it again; it only appends what's missing.");
      }
      throw insertError;
    }
  }

  // Covered = what the caller says it read, plus every meeting an appended item cites.
  const nextCovered = new Set([...brief.covered_meeting_ids, ...input.covered_meeting_ids]);
  for (const candidate of candidates) for (const meeting of candidate.item.source.meetings) nextCovered.add(meeting.id);

  let revisionId: string | null = null;
  const briefUpdates: Record<string, unknown> = {};
  // The page's "Refreshed 10:30 AM: <reason>" line says a forced rebuild was one when no reason was given.
  const refreshReason = input.refresh_reason || (input.force ? FORCED_REBUILD_REASON : null);
  if (refresh) {
    const refreshed = await refreshBriefContent(supabase, userId, brief, {
      // Versions: the old ones for notes this refresh didn't read, this read's for the rest.
      content: withNoteVersions(refreshContent(input.content, brief.content, unblocked.stuck, nByIndex, candidates), { ...briefVersions, ...noteVersions.recorded }),
      covered: [...input.covered_meeting_ids, ...candidates.flatMap((candidate) => candidate.item.source.meetings.map((meeting) => meeting.id))],
      refresh: { at: now.toISOString(), ...(refreshReason ? { reason: refreshReason } : {}) },
    });
    brief = refreshed.brief;
    revisionId = refreshed.revisionId;
  } else {
    if (nextCovered.size !== brief.covered_meeting_ids.length) briefUpdates.covered_meeting_ids = [...nextCovered];
    if (created && brief.content.next?.agenda.some((line) => line.choice_item !== undefined)) {
      briefUpdates.content = {
        ...brief.content,
        next: { ...brief.content.next, agenda: resolveAgendaChoices(brief.content.next.agenda, nByIndex) },
      };
    }
    if (!created && input.content.meetings?.length) {
      // Only the timeline grows on a rerun, so new items have their meeting on the page.
      briefUpdates.content = { ...brief.content, meetings: mergeMeetings(brief.content.meetings, input.content.meetings) };
    }
    // Work digest notes read = what the brief had, what the caller says it read, and every note an appended item cites.
    const knownNotes = brief.content.work_digest_note_ids ?? [];
    const nextNotes = [...new Set([...knownNotes, ...(input.content.work_digest_note_ids ?? [])])];
    for (const candidate of candidates) {
      const noteId = candidate.item.source.work_digest?.note_id;
      if (noteId && !nextNotes.includes(noteId)) nextNotes.push(noteId);
    }
    if (nextNotes.length !== knownNotes.length) {
      const base = (briefUpdates.content as BriefContent | undefined) ?? brief.content;
      briefUpdates.content = { ...base, work_digest_note_ids: nextNotes.slice(0, 4) };
    }
    // Versions on a plain rerun: a note new to the brief gets this read's
    // version; a note it already had keeps its old one (a rerun never takes in
    // a re-filed note's new items, so the brief still has that note's old text).
    if (!created) {
      const known = new Set(knownNotes);
      const added = Object.entries(noteVersions.recorded).filter(([noteId]) => !known.has(noteId) && !(noteId in briefVersions));
      if (added.length) {
        const base = (briefUpdates.content as BriefContent | undefined) ?? brief.content;
        briefUpdates.content = withNoteVersions(base, { ...briefVersions, ...Object.fromEntries(added) });
      }
    }
    // A rerun refreshes the stuck count; an unknown count (a failed read) leaves it as it was.
    if (!created && unblocked.stuck !== null && (brief.content.unblock_stuck ?? 0) !== unblocked.stuck) {
      const base = (briefUpdates.content as BriefContent | undefined) ?? brief.content;
      briefUpdates.content = withStuckCount(base, unblocked.stuck);
    }
  }
  if (Object.keys(briefUpdates).length) {
    const { error: updateError } = await supabase.from("briefs").update(briefUpdates).eq("id", brief.id).eq("user_id", userId);
    if (updateError) throw updateError;
    if (briefUpdates.content) brief = { ...brief, content: briefUpdates.content as BriefContent };
  }

  const { data: allItems, error: itemsError } = await supabase
    .from("brief_items")
    .select("kind, state, source")
    .eq("user_id", userId)
    .eq("brief_id", brief.id);
  if (itemsError) throw itemsError;
  const counts = countItems((allItems ?? []) as Pick<BriefItemRow, "kind" | "state" | "source">[]);
  const url = briefUrl(options.appUrl, brief.code);

  // A refresh never notifies: Brent already had the one notice for this brief.
  const notify: SaveBriefResult["notify"] = refresh
    ? { status: "skipped_refresh", error: brief.notify_error, notified_at: brief.notified_at, sent_at: brief.notify_sent_at }
    : await notifyOnce(supabase, userId, brief, buildBriefNotice(brief.code, url, counts, brief.content), options.notifier);

  return {
    code: brief.code,
    url,
    brief_id: brief.id,
    brief_date: brief.brief_date,
    created,
    appended,
    skipped,
    counts,
    unblocked: { added, stuck: unblocked.stuck, read_failed: unblocked.readFailed },
    notify,
    mode: refresh ? "refresh" : "append",
    ...(input.force ? { forced: true as const } : {}),
    work_digest_versions: noteVersions.report,
    revision_id: revisionId,
    warnings: input.warnings ?? [],
  };
}

/** item_key → n for every item already on the brief (a refresh keeps those as they are). */
async function loadOwnItemKeys(supabase: AnySupabase, userId: string, briefId: string): Promise<Map<string, number>> {
  const { data, error } = await supabase.from("brief_items").select("n, item_key").eq("user_id", userId).eq("brief_id", briefId);
  if (error) throw error;
  return new Map(((data ?? []) as Array<{ n: number; item_key: string }>).map((row) => [row.item_key, row.n] as const));
}

/**
 * The content a refresh writes: everything the caller sent (every field is
 * replaced; a field left out is gone, and the old one is in brief_revisions),
 * with the agenda's choice_item swapped for the n of the item it names (kept
 * or appended), the notes the appended items cite added to
 * work_digest_note_ids, and the stuck count: the server's, or the brief's own
 * when it couldn't be read. The database adds the old notes and the refresh
 * record under its row lock (brief_refresh_content, 068).
 */
function refreshContent(
  sent: BriefContent,
  current: BriefContent,
  stuck: number | null,
  nByIndex: Map<number, number>,
  appended: Array<{ item: SaveBriefInput["items"][number] }>
): BriefContent {
  let content: BriefContent = { ...sent };
  if (content.next) content = { ...content, next: { ...content.next, agenda: resolveAgendaChoices(content.next.agenda, nByIndex) } };
  const notes = [...(content.work_digest_note_ids ?? [])];
  for (const candidate of appended) {
    const noteId = candidate.item.source.work_digest?.note_id;
    if (noteId && !notes.includes(noteId)) notes.push(noteId);
  }
  if (notes.length) content.work_digest_note_ids = notes;
  if (stuck === null) content = withStuckCount(content, current.unblock_stuck ?? null);
  return content;
}

/**
 * One call to brief_refresh_content (068): under a row lock it saves the
 * content and coverage being replaced as a brief_revisions row, then writes the
 * new content (notes read and coverage unioned with what the row has, the
 * refresh appended to content.refreshes). Items and notified_at are never touched.
 */
async function refreshBriefContent(
  supabase: AnySupabase,
  userId: string,
  brief: BriefRow,
  change: { content: BriefContent; covered: string[]; refresh: { at: string; reason?: string } }
): Promise<{ brief: BriefRow; revisionId: string }> {
  const { data, error } = await supabase.rpc("brief_refresh_content", {
    p_user_id: userId,
    p_brief_id: brief.id,
    p_content: change.content,
    p_covered_meeting_ids: [...new Set(change.covered)],
    p_refresh: change.refresh,
  });
  if (error) throw error;
  const outcome = data as { ok: boolean; reason?: string; revision_id?: string; content?: unknown; covered_meeting_ids?: string[] };
  if (!outcome?.ok || !outcome.revision_id) throw new BriefServiceError(404, `No brief ${brief.code} to refresh`);
  return {
    brief: { ...brief, content: normalizeBriefContent(outcome.content), covered_meeting_ids: outcome.covered_meeting_ids ?? brief.covered_meeting_ids },
    revisionId: outcome.revision_id,
  };
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

async function loadBriefByCode(supabase: AnySupabase, userId: string, code: string): Promise<BriefRow> {
  const { data, error } = await supabase
    .from("briefs")
    .select(BRIEF_SELECT)
    .eq("user_id", userId)
    .eq("code", normalizeBriefCode(code))
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new BriefServiceError(404, `No brief ${normalizeBriefCode(code)}`);
  return asBriefRow(data as Record<string, unknown>);
}

/**
 * The brief and its items in ONE request (items embedded through the
 * brief_items (brief_id, user_id) → briefs (id, user_id) key, ordered by n and
 * filtered by user like the separate read was). Speed check fix 2: the page
 * used to wait for the brief, then its items, then the tasks.
 */
async function loadBriefWithItems(
  supabase: AnySupabase,
  userId: string,
  code: string
): Promise<{ brief: BriefRow; itemRows: Record<string, unknown>[] }> {
  const { data, error } = await supabase
    .from("briefs")
    .select(`${BRIEF_SELECT}, brief_items(${ITEM_SELECT})`)
    .eq("user_id", userId)
    .eq("code", normalizeBriefCode(code))
    .eq("brief_items.user_id", userId)
    .order("n", { referencedTable: "brief_items", ascending: true })
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new BriefServiceError(404, `No brief ${normalizeBriefCode(code)}`);
  const { brief_items: embedded, ...briefFields } = data as Record<string, unknown>;
  const itemRows = (Array.isArray(embedded) ? embedded : []) as Record<string, unknown>[];
  return { brief: asBriefRow(briefFields), itemRows };
}

export async function getBrief(supabase: AnySupabase, userId: string, code: string, options: { appUrl: string }): Promise<BriefView> {
  const { brief, itemRows } = await loadBriefWithItems(supabase, userId, code);
  const items = itemRows.map((row) => toViewItem(asItemRow(row)));

  const taskIds = new Set<string>();
  for (const item of items) {
    item.task_ids.forEach((id) => taskIds.add(id));
    if (item.created_task_id) taskIds.add(item.created_task_id);
    if (item.payload.maybe_tracked?.task_id) taskIds.add(item.payload.maybe_tracked.task_id);
  }
  for (const tile of brief.content.tiles ?? []) {
    for (const group of tile.groups ?? []) for (const row of group.rows) if (row.task_id) taskIds.add(row.task_id);
  }
  for (const meeting of brief.content.meetings ?? []) for (const id of meeting.task_ids ?? []) taskIds.add(id);

  const tasks: Record<string, BriefTaskSummary> = {};
  if (taskIds.size) {
    const reads = await Promise.all(
      inChunks([...taskIds]).map((ids) => supabase.from("tasks").select("id, title, status, due_at, plan_day, owner").eq("user_id", userId).in("id", ids))
    );
    for (const { data: taskRows, error: taskError } of reads) {
      if (taskError) throw taskError;
      for (const row of taskRows ?? []) tasks[(row as BriefTaskSummary).id] = row as BriefTaskSummary;
    }
  }

  return { brief, items, tasks, counts: countItems(items), url: briefUrl(options.appUrl, brief.code) };
}

/**
 * The most recent brief of an edition dated today or earlier (ET), e.g. the
 * last EOD for a morning run: Friday's on a Monday. Future-dated briefs never
 * count. `before` (YYYY-MM-DD) also excludes that date and later, for "the one before".
 */
export async function getLatestBrief(
  supabase: AnySupabase,
  userId: string,
  edition: string,
  options: { appUrl: string; now?: Date; before?: string }
): Promise<BriefView> {
  let query = supabase
    .from("briefs")
    .select("code")
    .eq("user_id", userId)
    .eq("edition", edition)
    .lte("brief_date", todayInBriefTimeZone(options.now ?? new Date()));
  // `before` only tightens the bound; it never reaches past today.
  if (options.before) query = query.lt("brief_date", options.before);
  const { data, error } = await query
    .order("brief_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new BriefServiceError(404, `No ${edition.toUpperCase()} brief yet`);
  return getBrief(supabase, userId, (data as { code: string }).code, { appUrl: options.appUrl });
}

/**
 * The newest briefs of either edition first saved before `before`, newest
 * first, for the digest's "since the last brief" window. Callers skip the
 * brief they are building (a same-day rerun) with `pickPreviousBrief`.
 */
export async function listRecentBriefSaves(
  supabase: AnySupabase,
  userId: string,
  options: { before: Date; limit?: number }
): Promise<Array<{ code: string; edition: string; brief_date: string; created_at: string }>> {
  const { data, error } = await supabase
    .from("briefs")
    .select("code, edition, brief_date, created_at")
    .eq("user_id", userId)
    .lt("created_at", options.before.toISOString())
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 3);
  if (error) throw error;
  return (data ?? []) as Array<{ code: string; edition: string; brief_date: string; created_at: string }>;
}

/**
 * Today's brief for the app-shell button (ET date, never UTC) and how many of
 * its items are still open. With several editions today, the one saved last
 * wins: the morning brief until the EOD saves, then the EOD.
 */
export async function getTodayBriefStatus(
  supabase: AnySupabase,
  userId: string,
  options: { now?: Date; edition?: string } = {}
): Promise<TodayBriefStatus | null> {
  const briefDate = todayInBriefTimeZone(options.now ?? new Date());
  // One request: the brief with its items' states embedded (was two in a row;
  // this runs in the root layout on every page).
  let query = supabase
    .from("briefs")
    .select("id, code, brief_date, brief_items(state)")
    .eq("user_id", userId)
    .eq("brief_date", briefDate)
    .eq("brief_items.user_id", userId);
  if (options.edition) query = query.eq("edition", options.edition);
  const { data: brief, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!brief) return null;

  const embedded = (brief as { brief_items?: unknown }).brief_items;
  const rows = (Array.isArray(embedded) ? embedded : []) as Array<{ state: string }>;
  return {
    code: (brief as { code: string }).code,
    brief_date: (brief as { brief_date: string }).brief_date,
    open: rows.filter((row) => row.state === "open").length,
    total: rows.length,
  };
}

/**
 * brief_status: whether the edition's brief for `date` exists, when it was
 * built and last refreshed, the notes it read, and whether a work digest note
 * it should cover came in after it was built. Two reads (three for the EOD:
 * this morning's brief too), no items, no digest. Used by the routines first
 * and by the page's late-digest banner.
 */
export async function getBriefStatus(
  supabase: AnySupabase,
  userId: string,
  edition: BriefEdition,
  date: string
): Promise<BriefStatus> {
  const editions = edition === "eod" ? ["eod", "am"] : [edition];
  const titles = workDigestEditionsForMode(edition === "eod" ? "eod" : "morning").map((digestEdition) => workDigestTitle(date, digestEdition));
  const [briefs, notes] = await Promise.all([
    supabase
      .from("briefs")
      .select("edition, code, created_at, content, covered_meeting_ids")
      .eq("user_id", userId)
      .eq("brief_date", date)
      .in("edition", editions),
    supabase
      .from("notes")
      .select("id, title, body_markdown, status, created_at, updated_at")
      .eq("user_id", userId)
      .eq("status", "active")
      .in("title", titles),
  ]);
  if (briefs.error) throw briefs.error;
  if (notes.error) throw notes.error;
  const rows = (briefs.data ?? []) as Array<{ edition: string; code: string; created_at: string; content: unknown; covered_meeting_ids: string[] | null }>;
  const own = rows.find((row) => row.edition === edition) ?? null;
  const morning = edition === "eod" ? (rows.find((row) => row.edition === "am") ?? null) : null;
  return buildBriefStatus({
    edition,
    date,
    brief: own ? { code: own.code, created_at: own.created_at, content: normalizeBriefContent(own.content), covered_meeting_ids: own.covered_meeting_ids ?? [] } : null,
    morningNoteIds: morning ? (normalizeBriefContent(morning.content).work_digest_note_ids ?? []) : null,
    morningBuiltAt: morning ? briefLastBuiltAt(morning.created_at, normalizeBriefContent(morning.content).refreshes) : null,
    morningNoteVersions: morning ? (normalizeBriefContent(morning.content).work_digest_note_versions ?? null) : null,
    notes: (notes.data ?? []) as BriefStatusNoteRow[],
  });
}

// ---------------------------------------------------------------------------
// Act: the one code path behind the page buttons and act_on_brief_items.
// Validates every action before executing any of them.
// ---------------------------------------------------------------------------

export interface BriefActionResult {
  n: number;
  action: BriefAction;
  ok: boolean;
  state?: BriefItemState;
  already?: boolean;
  task_id?: string;
  task_ids?: string[];
  /**
   * Tomorrow / Move: the new due date, only when at least one task's due date moved (D1). Accept: the
   * created task's due date (null = no date), only when this call created it.
   */
  due_at?: string | null;
  /** Tomorrow / Move: the plan day the database saved, only when at least one task's plan moved (D1, 082). */
  plan_day?: string;
  /**
   * Tomorrow / Move: what the database applied (082's snapshot, after 081's rules): which tasks had their
   * plan moved, which their due date, and which were not moved (refused: they can't hold a plan).
   */
  deferral?: BriefDeferral;
  /** Tomorrow / Move: the tasks refused because they can't hold a plan (Brent 12/18); they were left as they were. */
  refused_task_ids?: string[];
  /** Tomorrow / Move of a group: why some of its tasks were not moved, while the rest were. */
  warning?: string;
  /** Accept: who holds the created task ("brent"), only when this call created it. */
  owner?: string;
  choice?: string;
  error?: string;
  /** The item changed between validation and the write; nothing was applied. Re-read and decide again. */
  conflict?: boolean;
  current_state?: BriefItemState;
  /** Undo was refused for a reason that will not go away on its own (a task's date was changed since, or no snapshot): the page stops offering Undo. */
  undo_blocked?: boolean;
}

/** "Work digest 2026-10-29 AM, W3" for a digest citation. */
export function workDigestCitationLabel(ref: BriefWorkDigestRef, fallbackDate: string): string {
  return `Work digest ${ref.date ?? fallbackDate} ${ref.edition.toUpperCase()}, ${ref.blocks.join(", ")}`;
}

function describeSources(item: BriefItemRow, briefDate: string): string {
  const digest = item.source.work_digest;
  const digestLines = digest
    ? [[`- ${workDigestCitationLabel(digest, briefDate)}${digest.where ? ` (${digest.where})` : ""}`, ...digest.lines.map((line) => `  "${line}"`)].join("\n")]
    : [];
  const meetingLines = item.source.meetings
    .map((meeting) => {
      const when = meeting.start
        ? new Date(meeting.start).toLocaleString("en-US", {
            timeZone: BRIEF_TIME_ZONE,
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })
        : null;
      const head = `- ${meeting.title}${when ? ` (${when})` : ""}${meeting.url ? ` ${meeting.url}` : ""}`;
      return [head, ...meeting.lines.map((line) => `  "${line}"`)].join("\n");
    });
  return [...meetingLines, ...digestLines].join("\n");
}

/**
 * Where an accepted proposal says it came from. Meeting proposals are
 * unchanged; a work digest citation adds the "from-work-digest" tag, and a
 * digest-only proposal is source_type "Work digest" linking its note.
 */
export function proposalTaskSource(item: Pick<BriefItemRow, "source">): { tags: string[]; source_type: string; source_url: string | null } {
  const hasMeetings = item.source.meetings.length > 0;
  const digest = item.source.work_digest;
  const tags = [...(hasMeetings || !digest ? ["from-meeting"] : []), ...(digest ? ["from-work-digest"] : [])];
  const meetingUrl = item.source.meetings.find((meeting) => meeting.url)?.url ?? null;
  return {
    tags,
    source_type: hasMeetings || !digest ? "Meeting" : "Work digest",
    source_url: meetingUrl ?? (digest ? `/r/note/${digest.note_id}` : null),
  };
}

/**
 * The task Accept creates. brief_item_transition inserts it in the same
 * transaction as the state change, owned by Brent (058) with this due date
 * (null = none), so the due-date boost is part of its first priority score.
 */
async function buildProposalTask(supabase: AnySupabase, userId: string, brief: BriefRow, rawItem: BriefItemRow, dueAt: string | null) {
  // A suggestion from mail is rebuilt from the allow-list first: nothing else reaches the task.
  const item = screenDigestProposal(rawItem, "").item;
  const title = item.payload.title.slice(0, 500);
  // A proposal that cites the work digest carries only its attribution and the
  // validated lines: never `detail`, even on a row stored with one.
  const detail = item.source.work_digest ? null : item.payload.detail;
  const description = [detail, `From ${brief.code} #${item.n}:`, describeSources(item, brief.brief_date)]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 8000);
  const highPriorityNames = await getHighPriorityStakeholderNames(supabase, userId);
  const boosts = calculatePriorityBoosts([], dueAt, title, "Backlog", highPriorityNames);
  return {
    title,
    description,
    due_at: dueAt,
    base_priority: 50,
    priority_score: calculateFinalPriorityScore(50, boosts),
    ...proposalTaskSource(item),
  };
}

interface TransitionOutcome {
  ok: boolean;
  reason?: "conflict" | "not_found";
  state?: BriefItemState;
  created_task_id?: string | null;
  choice?: string | null;
  task_inserted?: boolean;
  /** 082, a call with task updates: the snapshot entries of what it applied (after 081's rules). */
  applied?: BriefPriorDue[];
}

/**
 * Compare-and-set on the item row (see brief_item_transition in 055): the
 * change applies only if the item is still in `expected`, under a row lock.
 */
async function transitionItem(
  supabase: AnySupabase,
  userId: string,
  item: BriefItemRow,
  expected: BriefItemState,
  next: BriefItemState,
  fields: Record<string, unknown>,
  task: Record<string, unknown> | null = null,
  taskUpdates: Array<Record<string, unknown>> | null = null,
  authSource: string | null = null
): Promise<TransitionOutcome> {
  const call = supabase.rpc("brief_item_transition", {
    p_user_id: userId,
    p_item_id: item.id,
    p_expected_state: expected,
    p_state: next,
    p_fields: fields,
    p_task: task,
    p_task_updates: taskUpdates,
  });
  // The plan log (081) says who moved a plan: 'user' from the brief page, 'agent' from act_on_brief_items (D3).
  const { data, error } = await (authSource ? withPlanSource(call, authSource) : call);
  if (error) throw error;
  return data as TransitionOutcome;
}

/** PostgREST errors are plain objects, not Error instances. */
function errorMessage(caught: unknown): string {
  if (caught instanceof Error) return caught.message;
  if (caught && typeof caught === "object" && "message" in caught) return String((caught as { message: unknown }).message);
  return String(caught);
}

/** Undo refused by the database because a task's date changed after the move (064, SQLSTATE MC064). */
const TASK_CHANGED_SQLSTATE = "MC064";
/** Undo refused by the database because a task's plan changed after the move (082, SQLSTATE MC082). */
const TASK_PLAN_CHANGED_SQLSTATE = "MC082";
/** Tomorrow / Move refused by the database because a task changed after the service read it (082, SQLSTATE MC82S). */
const TASK_STALE_SQLSTATE = "MC82S";

function errorCode(caught: unknown): unknown {
  return caught && typeof caught === "object" ? (caught as { code?: unknown }).code : undefined;
}

function actionErrorMessage(item: BriefItemRow, caught: unknown): string {
  if (errorCode(caught) === TASK_CHANGED_SQLSTATE) {
    return `#${item.n} can't be undone: a task's due date was changed after the move, and Undo would overwrite it. Change it in Baseline.`;
  }
  if (errorCode(caught) === TASK_PLAN_CHANGED_SQLSTATE) {
    return `#${item.n} can't be undone: a task's plan day was changed after the move, and Undo would overwrite it. Change it in Baseline.`;
  }
  if (errorCode(caught) === TASK_STALE_SQLSTATE) {
    return `#${item.n} wasn't moved: a task changed while this was saving, so nothing was applied. Refresh and decide again.`;
  }
  // A lock wait that ran out (the pill clear's 067 lock_timeout, among others): the whole transition rolled back.
  if (TASK_BUSY_SQLSTATES.has(String(errorCode(caught)))) {
    return `#${item.n}: the task is busy right now; nothing changed. Try again.`;
  }
  return errorMessage(caught);
}

function conflictResult(item: BriefItemRow, action: BriefAction, outcome: TransitionOutcome): BriefActionResult {
  const current = outcome.state;
  return {
    n: item.n,
    action,
    ok: false,
    conflict: true,
    ...(current ? { current_state: current } : {}),
    error:
      outcome.reason === "not_found"
        ? `#${item.n} no longer exists`
        : `#${item.n} changed to ${current} while this was saving; nothing was applied. Refresh and decide again.`,
  };
}

/**
 * The task changes a carry action makes, computed from the tasks as they are
 * now. brief_item_transition applies them in the same transaction as the item's
 * new state, so they land together or not at all. A deferral (Tomorrow, or Move
 * to a picked day) moves each task by its own rule (D1, `carryMoveKind`):
 *   - the day is after its due day: its due date moves, with the recomputed
 *     priority, exactly like Tomorrow always has, and the plan is cleared in the
 *     same write so the task sits on its new due day;
 *   - otherwise (on or before its due day, or no due date): only its plan moves
 *     (Q12). due_at, due_change_id and priority stay as they are;
 *   - except a task that can't hold a plan (multi-day, Parked, a repeating
 *     pattern): it is refused and nothing is written to it (Brent 12/18). The
 *     caller refuses the whole action when every task is refused; in a group the
 *     others still move, and the refused ones go to the database with no change.
 * Every deferral update also carries `expect_task`, the fields this choice read:
 * 082 checks them under the task lock and refuses the whole call (MC82S, nothing
 * changed) if any task changed after this read, so the choice is never applied
 * to a task it wasn't made for.
 * Nothing here touches the date cascade (the brief's write path never has), so a
 * moved task's dependents stay where they are either way.
 */
async function buildCarryUpdates(
  supabase: AnySupabase,
  userId: string,
  brief: BriefRow,
  item: BriefItemRow,
  action: { action: "done" | "tomorrow" | "park" | "move"; date?: string | null },
  now: Date
) {
  const tasks = await assertTasksOwned(supabase, userId, item.task_ids);
  const highPriorityNames = await getHighPriorityStakeholderNames(supabase, userId);
  const dueAt =
    action.action === "tomorrow"
      ? resolveTomorrowDueAt(brief.brief_date, now)
      : action.action === "move"
        ? resolvePickedDueAt(action.date ?? "", now)
        : undefined;
  const day = dueAt ? etDateOfDueAt(dueAt) : null;

  const updates = item.task_ids.map((taskId) => {
    const task = tasks.get(taskId)!;
    const kind: CarryMoveKind | null = day ? carryMoveKind(task, day) : null;
    const from_status = task.status as TaskStatus;
    if (kind !== null) {
      const expect_task = carryExpectation(task);
      // A refused task: nothing to write, only the check that it is still the task this choice was made for.
      if (kind === "refused") return { id: taskId, kind, from_status, write: { expect_task } };
      // A plan move writes plan_day alone: no due date, no priority (priority follows the due date only).
      if (kind === "plan") return { id: taskId, kind, from_status, write: { plan_day: day, expect_task } };
      const moved = { ...task, due_at: dueAt, plan_day: null } as Task;
      return {
        id: taskId,
        kind,
        from_status,
        write: { due_at: dueAt, plan_day: null, priority_score: recalculateTaskPriority(moved, highPriorityNames), expect_task },
      };
    }
    const status: TaskStatus = action.action === "done" ? "Done" : "Parked";
    return {
      id: taskId,
      kind,
      from_status,
      status,
      write: { status, priority_score: recalculateTaskPriority({ ...task, status } as Task, highPriorityNames) },
    };
  });
  // Nothing moves a due date (plan moves and refusals only): 067's "any due change" won't
  // clear a Recently unblocked pill then, so the caller clears it.
  const dueUnchanged = dueAt !== undefined && updates.every((update) => update.kind !== "due");
  const refused = updates.filter((update) => update.kind === "refused").map((update) => update.id);
  return { updates, dueUnchanged, refused };
}

/** SQLSTATEs of a lock wait that ran out: the task is held by another write. */
const TASK_BUSY_SQLSTATES: ReadonlySet<string> = new Set(["55P03", "57014"]);

/**
 * A Recently unblocked row's pill, for an action whose own write won't clear it
 * (Keep writes nothing to the task; a Tomorrow / Move that only moves the plan
 * leaves the due date, so 067's "any due change" trigger doesn't fire). The
 * update asks brief_item_transition (082) to clear it with 067's
 * clear_task_unblock(user, task, 'brief') INSIDE the same transaction, after its
 * checks: a refused, stale or failed move leaves the pill, unblocked_at and the
 * unblock record untouched (fix round 2, Codex P2-3). Clearing a pill that's
 * already gone is a no-op.
 */
const CLEAR_UNBLOCK = { clear_unblock: true } as const;

/**
 * Undo of a deferral: every task goes back to exactly what the transition saved.
 *   - A due move puts the due date back (null = it had none), priority recomputed
 *     for that date; since 082 also the plan it cleared.
 *   - A plan move (082) puts the plan back and writes no due date or priority.
 * Each update carries `expect_due_at` (the date the move left) and, since 082,
 * `expect_plan_day` (the plan the move left): the database refuses the whole
 * undo if any task has been edited since, rather than overwrite a newer date or
 * plan (MC064 / MC082). An item saved before 082 has no plan keys: its Undo is
 * 064's, due date only.
 * A task of a group that the move refused (it can't hold a plan) has no entry in
 * an 082 snapshot: the move never touched it, so Undo leaves it alone too (it is
 * sent with no change and no check, so editing it since never blocks the Undo,
 * and neither does deleting it: it isn't looked up, fix round 2).
 */
async function buildUndoUpdates(supabase: AnySupabase, userId: string, item: BriefItemRow) {
  const snapshot = new Map((item.prior_due ?? []).map((entry) => [entry.id, entry] as const));
  const missing = item.task_ids.filter((id) => !snapshot.has(id));
  const refusedOnly = snapshot.size > 0 && [...snapshot.values()].every(hasPlanKeys);
  if (snapshot.size === 0 || (missing.length && !refusedOnly)) {
    throw new BriefServiceError(409, `#${item.n} can't be undone: its earlier due dates weren't saved. Change the task dates in Baseline.`);
  }
  // Only the tasks the move wrote are read (and must still exist); a refused one is sent bare.
  const tasks = await assertTasksOwned(supabase, userId, item.task_ids.filter((id) => snapshot.has(id)));
  const highPriorityNames = await getHighPriorityStakeholderNames(supabase, userId);
  return [...new Set(item.task_ids)].map((taskId): Record<string, unknown> => {
    const before = snapshot.get(taskId);
    if (!before) return { id: taskId };
    const task = tasks.get(taskId)!;
    if (!hasPlanKeys(before)) {
      return {
        id: taskId,
        due_at: before.due_at,
        expect_due_at: before.applied_due_at,
        priority_score: recalculateTaskPriority({ ...task, due_at: before.due_at } as Task, highPriorityNames),
      };
    }
    const update: Record<string, unknown> = {
      id: taskId,
      expect_due_at: before.applied_due_at ?? null,
      expect_plan_day: before.applied_plan_day ?? null,
      plan_day: before.plan_day ?? null,
    };
    if (entryMoveKind(before) === "due") {
      update.due_at = before.due_at;
      update.priority_score = recalculateTaskPriority({ ...task, due_at: before.due_at } as Task, highPriorityNames);
    }
    return update;
  });
}

export async function actOnBriefItems(
  supabase: AnySupabase,
  userId: string,
  code: string,
  actions: BriefActionInput[],
  options: { now?: Date; authSource?: string | null } = {}
): Promise<{ code: string; results: BriefActionResult[]; counts: BriefCounts }> {
  const now = options.now ?? new Date();
  // Who the plan log (081) records for a plan this call moves: the route passes the request's auth source.
  const authSource = options.authSource ?? null;
  const brief = await loadBriefByCode(supabase, userId, code);

  const { data, error } = await supabase
    .from("brief_items")
    .select(ITEM_SELECT)
    .eq("user_id", userId)
    .eq("brief_id", brief.id)
    .in("n", actions.map((action) => action.n));
  if (error) throw error;
  const byN = new Map((data ?? []).map((row) => {
    const item = asItemRow(row as Record<string, unknown>);
    return [item.n, item] as const;
  }));

  // Validate everything first; execute nothing if anything is off.
  const problems: string[] = [];
  for (const action of actions) {
    const item = byN.get(action.n);
    if (!item) {
      problems.push(`#${action.n} isn't in ${brief.code}`);
      continue;
    }
    const rule = ACTION_RULES[item.kind][action.action];
    if (!rule) {
      problems.push(`#${action.n} is a ${item.kind}; "${action.action}" doesn't apply (use ${allowedActionsForKind(item.kind).join(", ")})`);
      continue;
    }
    if (!rule.from.includes(item.state) && !isRepeat(item, action, brief, now)) {
      const movedTo = (action.action === "move" || action.action === "tomorrow") && item.state === "deferred" ? deferredToDate(item) : null;
      problems.push(
        item.state === "accepted"
          ? `#${action.n} was already accepted (task ${item.created_task_id ?? "deleted"}); change it in Baseline`
          : movedTo
            ? `#${action.n} is already moved to ${movedTo}; undo it first to pick another day`
            : `#${action.n} is ${item.state}; "${action.action}" isn't possible from there`
      );
      continue;
    }
    if (action.action === "move") {
      const problem = pickedDateProblem(action.date, now);
      if (problem) problems.push(`#${action.n}: ${problem}`);
    }
    if (action.action === "keep" && !isUnblockedRow(item)) {
      problems.push(`#${action.n} isn't a Recently unblocked row; "keep" doesn't apply (use ${allowedActionsForKind(item.kind).filter((name) => name !== "keep").join(", ")})`);
    }
    if (action.action === "undo" && item.state === "deferred" && !item.prior_due?.length) {
      problems.push(`#${action.n} can't be undone: it was moved before earlier due dates were saved. Change the task dates in Baseline`);
    }
    if (action.date && action.action !== "move") {
      problems.push(`#${action.n}: date only applies to move`);
    }
    // A suggestion from the work digest saved before every field was checked (2c7f07d5):
    // Accept walks the same allow-list as Save, the cited digest lines included. An
    // item already accepted is a repeat (no-op below), never refused.
    if (action.action === "accept" && item.kind === "proposed_task" && item.source.work_digest && item.state !== "accepted") {
      const { problems: fieldProblems } = screenDigestProposal(item, `#${action.n}`);
      if (fieldProblems.length) problems.push(`${fieldProblems.join("; ")}. Dismiss it instead`);
    }
    if (action.action === "pick") {
      const keys = (item.payload.options ?? []).map((option) => option.key);
      if (!action.choice || !keys.includes(action.choice)) {
        problems.push(`#${action.n}: choice must be one of ${keys.join(", ")}`);
      }
    }
    if (action.action === "dismiss" && !action.reason && !action.note) {
      problems.push(`#${action.n}: dismiss needs a reason or a note`);
    }
    if (action.due && action.action !== "accept") {
      problems.push(`#${action.n}: due only applies to accept`);
    }
    if (action.action === "accept" && action.due && !isAcceptDuePreset(action.due)) {
      const problem = pickedDateProblem(action.due, now);
      if (problem) problems.push(`#${action.n}: ${problem}; otherwise use today, tomorrow, this_week or none`);
    }
  }
  if (problems.length) {
    throw new BriefServiceError(400, problems.join("; "), { problems });
  }

  const results: BriefActionResult[] = [];
  for (const action of actions) {
    const item = byN.get(action.n)!;
    const rule = ACTION_RULES[item.kind][action.action]!;
    const actedAt = now.toISOString();
    try {
      if (isRepeat(item, action, brief, now)) {
        results.push({
          n: item.n,
          action: action.action,
          ok: true,
          already: true,
          state: item.state,
          ...(item.created_task_id ? { task_id: item.created_task_id } : {}),
        });
        continue;
      }

      const next = rule.to as BriefItemState;
      const result: BriefActionResult = { n: item.n, action: action.action, ok: true, state: next };

      switch (action.action) {
        case "accept": {
          const dueAt = resolveAcceptDueAt(action.due ?? DEFAULT_ACCEPT_DUE, brief.brief_date, now);
          const task = await buildProposalTask(supabase, userId, brief, item, dueAt);
          const outcome = await transitionItem(
            supabase,
            userId,
            item,
            item.state,
            "accepted",
            { acted_at: actedAt, dismissed_reason: null, dismissed_note: null },
            task,
            null,
            authSource
          );
          if (!outcome.ok) {
            // Another Accept got there first: same item, same task, so this is a repeat, not a conflict.
            if (outcome.state === "accepted") {
              results.push({
                n: item.n,
                action: action.action,
                ok: true,
                already: true,
                state: "accepted",
                ...(outcome.created_task_id ? { task_id: outcome.created_task_id } : {}),
              });
            } else {
              results.push(conflictResult(item, action.action, outcome));
            }
            continue;
          }
          result.task_id = outcome.created_task_id ?? undefined;
          if (outcome.task_inserted && outcome.created_task_id) {
            result.due_at = dueAt;
            result.owner = "brent";
            queueTaskStatusTransition(supabase, { userId, taskId: outcome.created_task_id, fromStatus: null, toStatus: "Backlog" });
          }
          break;
        }
        case "keep": {
          // The task isn't written; the pill clears in the same transaction as the row's new state.
          const outcome = await transitionItem(
            supabase,
            userId,
            item,
            item.state,
            next,
            { acted_at: actedAt, choice: KEEP_CHOICE },
            null,
            [...new Set(item.task_ids)].map((id) => ({ id, ...CLEAR_UNBLOCK })),
            authSource
          );
          if (!outcome.ok) {
            results.push(conflictResult(item, action.action, outcome));
            continue;
          }
          result.choice = KEEP_CHOICE;
          result.task_ids = item.task_ids;
          break;
        }
        case "dismiss":
        case "pick":
        case "undo": {
          // Undo of a deferral puts the dates back. Undo of a Keep only reopens the row: the
          // task never changed, and a cleared pill can't come back (067 has no way to set one).
          if (action.action === "undo" && item.state === "deferred") {
            // One transaction: each task's due date and plan go back from the saved snapshot and the card reopens.
            const updates = await buildUndoUpdates(supabase, userId, item);
            const outcome = await transitionItem(supabase, userId, item, item.state, next, { acted_at: null }, null, updates, authSource);
            if (!outcome.ok) {
              results.push(conflictResult(item, action.action, outcome));
              continue;
            }
            result.task_ids = item.task_ids;
            break;
          }
          const fields =
            action.action === "dismiss"
              ? { acted_at: actedAt, dismissed_reason: action.reason, dismissed_note: action.note }
              : action.action === "pick"
                ? { acted_at: actedAt, choice: action.choice }
                : { acted_at: null, dismissed_reason: null, dismissed_note: null, choice: null };
          const outcome = await transitionItem(supabase, userId, item, item.state, next, fields, null, null, authSource);
          if (!outcome.ok) {
            results.push(conflictResult(item, action.action, outcome));
            continue;
          }
          if (action.action === "pick") result.choice = action.choice ?? undefined;
          break;
        }
        case "done":
        case "tomorrow":
        case "move":
        case "park": {
          // One transaction: the item's new state and every task write commit together or not at all.
          // So "already" below can only ever mean the tasks really were updated.
          const { updates, dueUnchanged, refused } = await buildCarryUpdates(
            supabase,
            userId,
            brief,
            item,
            { action: action.action, date: action.date },
            now
          );
          // Every task refused (it can't hold a plan, and the day is on or before its due day or it
          // has none): nothing is written and the row stays open (Brent 12/18).
          if (refused.length && refused.length === updates.length) {
            results.push({
              n: item.n,
              action: action.action,
              ok: false,
              refused_task_ids: refused,
              error:
                updates.length > 1
                  ? `#${item.n}: None of these tasks can be planned. Change their due dates in the tasks.`
                  : `#${item.n}: ${CARRY_REFUSED_MESSAGE}`,
            });
            continue;
          }
          // No due date moves, so 067 won't clear a Recently unblocked pill: 082 clears it in this same
          // transaction, after its stale check, so a refused move leaves the pill as it was.
          const clearPill = dueUnchanged && isUnblockedRow(item);
          const outcome = await transitionItem(
            supabase,
            userId,
            item,
            item.state,
            next,
            { acted_at: actedAt },
            null,
            updates.map((update) => ({
              id: update.id,
              ...update.write,
              ...(clearPill && update.kind !== "refused" ? CLEAR_UNBLOCK : {}),
            })),
            authSource
          );
          if (!outcome.ok) {
            results.push(
              outcome.state === next
                ? { n: item.n, action: action.action, ok: true, already: true, state: next, task_ids: item.task_ids }
                : conflictResult(item, action.action, outcome)
            );
            continue;
          }
          for (const update of updates) {
            if (update.status && update.status !== update.from_status) {
              queueTaskStatusTransition(supabase, {
                userId,
                taskId: update.id,
                fromStatus: update.from_status,
                toStatus: update.status,
              });
            }
          }
          if (action.action === "tomorrow" || action.action === "move") {
            // Report what the database applied (its snapshot, after 081's rules), never the choice made
            // before the write: the row, a reload and this result all read the same entries.
            const applied = Array.isArray(outcome.applied) ? outcome.applied : [];
            const deferral = deferralSummary(applied, item.task_ids);
            if (deferral) {
              result.deferral = deferral;
              const firstPlan = applied.find((entry) => entryMoveKind(entry) === "plan");
              const firstDue = applied.find((entry) => entryMoveKind(entry) === "due");
              if (firstPlan?.applied_plan_day) result.plan_day = firstPlan.applied_plan_day;
              if (firstDue?.applied_due_at) result.due_at = new Date(firstDue.applied_due_at).toISOString();
            }
            if (refused.length) {
              result.refused_task_ids = refused;
              result.warning =
                refused.length === 1
                  ? `#${item.n}: 1 task wasn't moved. ${CARRY_REFUSED_MESSAGE}`
                  : `#${item.n}: ${refused.length} tasks weren't moved. They can't be planned. Change their due dates in the tasks.`;
            }
          }
          result.task_ids = item.task_ids;
          break;
        }
      }

      results.push(result);
    } catch (caught) {
      const undoBlocked =
        action.action === "undo" &&
        (caught instanceof BriefServiceError ||
          errorCode(caught) === TASK_CHANGED_SQLSTATE ||
          errorCode(caught) === TASK_PLAN_CHANGED_SQLSTATE);
      // A task changed between the read and the locked write (082, MC82S): nothing was applied, so it
      // is a conflict like an item that changed. Re-read and decide again.
      const stale = errorCode(caught) === TASK_STALE_SQLSTATE;
      results.push({
        n: item.n,
        action: action.action,
        ok: false,
        error: actionErrorMessage(item, caught),
        ...(undoBlocked ? { undo_blocked: true } : {}),
        ...(stale ? { conflict: true } : {}),
      });
    }
  }

  const { data: allItems, error: countError } = await supabase
    .from("brief_items")
    .select("kind, state, source")
    .eq("user_id", userId)
    .eq("brief_id", brief.id);
  if (countError) throw countError;

  return { code: brief.code, results, counts: countItems((allItems ?? []) as Pick<BriefItemRow, "kind" | "state" | "source">[]) };
}
