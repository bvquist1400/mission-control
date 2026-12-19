// Stored brief pages (migration 055). A brief is content-as-data plus a list of
// actionable items; each item has a stable item_key so its state survives
// reruns and so Accept can use the key as the created task's external id.

import type { AcceptDueChoice } from "@/lib/briefs/due";
import type { SaveWarning } from "@/lib/briefs/text-cut";

/** "eod" = end of day (EOD-MMDD), "am" = morning (AM-MMDD). Behavior never branches on edition. */
export const BRIEF_EDITIONS = ["eod", "am"] as const;
export type BriefEdition = (typeof BRIEF_EDITIONS)[number];

export const BRIEF_ITEM_KINDS = ["proposed_task", "carry_over", "carry_group", "choice"] as const;
export type BriefItemKind = (typeof BRIEF_ITEM_KINDS)[number];

export const BRIEF_ITEM_STATES = [
  "open",
  "accepted",
  "dismissed",
  "done",
  "deferred",
  "parked",
  "decided",
  "expired",
] as const;
export type BriefItemState = (typeof BRIEF_ITEM_STATES)[number];

export const DISMISS_REASONS = ["already_tracked", "not_mine", "not_worth_it"] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export const BRIEF_ACTIONS = ["accept", "dismiss", "done", "tomorrow", "move", "keep", "park", "pick", "undo"] as const;
export type BriefAction = (typeof BRIEF_ACTIONS)[number];

/** Accepting a proposed_task creates a task with this external source system; the id is the item_key. */
export const EOD_PROPOSAL_SOURCE_SYSTEM = "eod_proposal";

export const DISMISS_NOTE_MAX = 500;

export interface BriefMeetingRef {
  /** Granola meeting id. */
  id: string;
  title: string;
  /** ISO timestamp of the meeting start. */
  start: string | null;
  url: string | null;
  /** The note line(s) the item came from. */
  lines: string[];
}

/**
 * A proposal that comes from the work digest (Baseline task edb01f58): the
 * Baseline note "Work digest <date> AM|PM" and the W block(s) it cites. The
 * server checks every cited line against the note (it must be that block's
 * `what` line, verbatim) and fills `date` and `where` from the note.
 */
export interface BriefWorkDigestRef {
  note_id: string;
  edition: "am" | "pm";
  /** "W3", in the order given. */
  blocks: string[];
  /** The cited blocks' `what` lines, verbatim. The item key hashes these, never the note id. */
  lines: string[];
  /** The note's date (YYYY-MM-DD, ET), from its title. */
  date?: string;
  /** Where the cited items came from: "Mail", "Teams" or "Mail and Teams". */
  where?: string;
}

export interface BriefItemSource {
  meetings: BriefMeetingRef[];
  /** proposed_task only. A proposal cites meetings, a work digest item, or both. */
  work_digest?: BriefWorkDigestRef;
}

export interface BriefChoiceOption {
  key: string;
  label: string;
  recommended: boolean;
}

export interface BriefItemPayload {
  title: string;
  detail?: string;
  why?: string;
  group?: string;
  /** Short kind-neutral eyebrow, e.g. "Due today" or "Tomorrow 10 AM". */
  label?: string;
  maybe_tracked?: { task_id: string; text: string };
  options?: BriefChoiceOption[];
  /**
   * proposed_task only: a due date the meeting notes themselves give
   * (YYYY-MM-DD, ET). Offered and pre-selected on Accept; never invented.
   */
  suggested_due?: string;
}

/**
 * One calendar event on the day timeline. Events without notes have no id.
 * A meeting that starts after the brief was saved is "upcoming": it draws solid,
 * and may carry a prep line and the tasks that prepare for it.
 */
export interface BriefMeeting {
  id: string | null;
  title: string;
  short: string | null;
  start: string;
  end: string | null;
  url: string | null;
  has_notes: boolean;
  /** One or two lines on how to go in (upcoming meetings). */
  prep?: string;
  /** Brent's tasks that prepare for this meeting. */
  task_ids?: string[];
}

export interface BriefStat {
  key: string;
  label: string;
  value: number;
}

export interface BriefAgendaLine {
  time: string;
  title: string;
  /** A free-time line ("Free until 10"); shown quieter. */
  free?: boolean;
  /** When set, this line shows the pick of the choice item with this n. */
  choice_n?: number;
  /**
   * Save input only: 0-based position of a choice item in the request's items.
   * The server swaps it for that item's n, since callers can't know n up front.
   */
  choice_item?: number;
}

export interface BriefTileRow {
  title: string;
  meta?: string;
  task_id?: string;
}

export interface BriefTileGroup {
  label?: string;
  rows: BriefTileRow[];
}

export const BRIEF_TILE_TYPES = ["narrative", "list"] as const;
export type BriefTileType = (typeof BRIEF_TILE_TYPES)[number];

export interface BriefTile {
  key: string;
  type: BriefTileType;
  label: string;
  value?: number;
  suffix?: string;
  summary?: string;
  text?: string;
  /** Extra ordered lines shown under the text in the sheet (e.g. first moves). */
  list?: string[];
  list_label?: string;
  groups?: BriefTileGroup[];
  footnote?: string;
  /** Link to another brief page. Only same-app /briefs/<CODE> paths survive validation. */
  href?: string;
}

export interface BriefContent {
  /** Human date line, e.g. "Thu, Sep 24". */
  heading?: string;
  narrative?: string;
  first_moves?: string[];
  /** In display order. The first one is the headline the ready notice quotes ("19 done", "9 due today"). */
  stats?: BriefStat[];
  next?: { label: string; agenda: BriefAgendaLine[] };
  meetings?: BriefMeeting[];
  tiles?: BriefTile[];
  footnote?: string;
  /**
   * The work digest notes this brief read (Baseline note ids). The EOD uses
   * the AM note's items only when this morning's brief didn't record it; a
   * same-day rerun only appends digest proposals from notes not recorded here.
   */
  work_digest_note_ids?: string[];
  /**
   * Which version of each digest note this brief was built from: note id ->
   * that note's updated_at as the routine read it (get_brief_digest's
   * work_digest.am/pm.updated_at), or as the server read it at save time when
   * the routine didn't send it. The server writes the stored map on every save
   * (a version later than the note's current one is replaced by the current
   * one). A note updated after its version was re-filed: the brief has old
   * text (Baseline task 483846c2; note-version.ts).
   */
  work_digest_note_versions?: Record<string, string>;
  /**
   * Server side only (a save overwrites whatever the caller sends): how many
   * "Now unblocked" retries had given up when the brief was saved (067:
   * task_unblock_retries still open after 8 attempts). Absent when 0; the page
   * shows a plain line only then.
   */
  unblock_stuck?: number;
  /**
   * Server side only (a save ignores whatever the caller sends): one entry per
   * `mode: "refresh"` save, oldest first, so the page can say "Refreshed 8:45 AM:
   * AM digest added". The content each refresh replaced is in brief_revisions (068).
   */
  refreshes?: BriefRefresh[];
}

/** One refresh of a brief: when it was saved and the routine's one-line reason. */
export interface BriefRefresh {
  /** ISO timestamp of the refresh save. */
  at: string;
  reason?: string;
}

export interface BriefItemInput {
  kind: BriefItemKind;
  payload: BriefItemPayload;
  task_ids: string[];
  source: BriefItemSource;
}

export interface SaveBriefInput {
  edition: BriefEdition;
  brief_date: string;
  content: BriefContent;
  covered_meeting_ids: string[];
  items: BriefItemInput[];
  /**
   * Absent = the default save (create, or append to a same-day brief).
   * "refresh" = rewrite the brief's content (snapshot first) and keep every
   * existing item as it is; a refresh before the brief exists is a first save.
   */
  mode?: "refresh";
  /** mode "refresh" only: one short line on why ("AM digest added"). */
  refresh_reason?: string | null;
  /**
   * mode "refresh" only: a rebuild on command ("rebuild am"), whether or not
   * brief_status found anything new. Same refresh rules; the brief must exist
   * (a forced rebuild never creates a brief, so it can never send the notice).
   */
  force?: true;
  /** Text the parse cut to fit (field, original length); the save result passes them back. */
  warnings?: SaveWarning[];
}

export interface BriefActionInput {
  n: number;
  action: BriefAction;
  reason: DismissReason | null;
  note: string | null;
  choice: string | null;
  /** accept only. Absent = "tomorrow". A date is any real YYYY-MM-DD from today (ET) to 2 years ahead. */
  due?: AcceptDueChoice | null;
  /** move only (carry_over / carry_group): the ET day the task(s) move to, YYYY-MM-DD, from today (ET) to 2 years ahead. */
  date?: string | null;
}

export interface BriefRow {
  id: string;
  user_id: string;
  edition: string;
  brief_date: string;
  code: string;
  content: BriefContent;
  covered_meeting_ids: string[];
  notified_at: string | null;
  notify_sent_at: string | null;
  notify_error: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * What a Tomorrow / Move wrote, saved by brief_item_transition (064) in the same
 * transaction, so Undo is exact: each task's due date before the move (null = it
 * had none) and the one the move set (Undo only restores a task still on it).
 * Since 082 there is one entry per task the move wrote; a task of the item with no
 * entry was refused (it can't hold a plan) and the move left it as it was.
 */
export interface BriefPriorDue {
  id: string;
  due_at: string | null;
  /** The due date the move left (082: the unchanged one, possibly none, when only the plan moved). */
  applied_due_at: string | null;
  /** 082 only (absent on items saved before it): the plan before the move and the plan the move left. */
  plan_day?: string | null;
  applied_plan_day?: string | null;
}

/**
 * A deferred carry item's move, as the page and the API see it (082; null for an
 * item saved before it), read from what the database applied: the ET day, which
 * tasks had their plan moved, which their due date (D1), and which were not moved
 * (a task that can't hold a plan, refused while the rest of its group moved). The
 * snapshot itself stays on the server.
 */
export interface BriefDeferral {
  day: string;
  planned_task_ids: string[];
  due_moved_task_ids: string[];
  unmoved_task_ids: string[];
}

export interface BriefItemRow {
  id: string;
  user_id: string;
  brief_id: string;
  n: number;
  item_key: string;
  kind: BriefItemKind;
  payload: BriefItemPayload;
  task_ids: string[];
  source: BriefItemSource;
  state: BriefItemState;
  dismissed_reason: DismissReason | null;
  dismissed_note: string | null;
  choice: string | null;
  created_task_id: string | null;
  /** Server side only: the saved snapshot (064). The brief view replaces it with can_undo. */
  prior_due?: BriefPriorDue[] | null;
  /** A deferred carry item whose move can be undone (it has a saved snapshot), or a kept Recently unblocked row. */
  can_undo?: boolean;
  /** A deferred carry item saved since 082: what its Tomorrow / Move changed (plan or due date). */
  deferral?: BriefDeferral | null;
  acted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BriefTaskSummary {
  id: string;
  title: string;
  status: string;
  due_at: string | null;
  /** The ET day it is planned for (081), or null. */
  plan_day?: string | null;
  /** "brent" | "agent" (migration 056). */
  owner?: string | null;
}

export interface BriefCounts {
  total: number;
  open: number;
  /** Open proposals citing a meeting (meeting + digest counts here). */
  from_meetings: number;
  /** Open proposals citing only the work digest; absent when 0. */
  from_mail?: number;
  calls: number;
}

export interface BriefView {
  brief: BriefRow;
  items: BriefItemRow[];
  tasks: Record<string, BriefTaskSummary>;
  counts: BriefCounts;
  url: string;
}
