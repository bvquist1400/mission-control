/**
 * Work sessions and the pace forecast: the one service path behind
 * `/api/work-sessions`, `/api/projects/[id]/forecast`, `/api/pace-rates` and the
 * MCP tools (`log_work_session`, `list_work_sessions`, `update_work_session`,
 * `delete_work_session`, `get_project_forecast`, `get_pace_rates`).
 *
 * Every query filters by user_id: API-key and MCP callers use the service-role
 * client, which bypasses RLS. Migration 059's triggers re-check ownership and
 * that linked rows belong to the session's project.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { openSectionsOf, type MeasuredSegment } from "@/lib/craft/measured";
import {
  computeForecast,
  computePooledRates,
  formatForecastLine,
  minutesInSpeed,
  normalizeUnitCount,
  normalizeWorkType,
  type CrossProjectRate,
  type PaceForecast,
  type PaceInput,
  type PaceItemInput,
  type PaceSessionInput,
  type PaceTaskInput,
} from "@/lib/pace";
import {
  buildSessionRows,
  defaultSittingTask,
  type SessionRow,
} from "@/lib/pace-view";
import {
  etDateOf,
  isDateOnly,
  itemRowNumber,
  matchRows,
  parseRowsSpec,
  reanchorInstant,
  reanchorSession,
  resolveSessionTiming,
  startForMinutes,
} from "@/lib/work-sessions/parse";
import { minutesToLastTap } from "@/lib/work-sessions/speed-minutes";
import { ID_CHUNK, chunks, limiter, pagedSelect } from "@/lib/supabase/batch";
import type { WorkSession } from "@/types/database";

export class WorkSessionServiceError extends Error {
  status: number;
  details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = "WorkSessionServiceError";
    this.status = status;
    this.details = details;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_SOURCES = ["manual", "agent", "backfill"] as const;
type SessionSource = (typeof SESSION_SOURCES)[number];

export interface WorkSessionView extends WorkSession {
  /** Rows this sitting finished (its linked rows, as before 074). */
  item_ids: string[];
  /** 074: rows worked on in this sitting but not finished (no tick, no units); never also in item_ids. */
  in_progress_item_ids: string[];
}

function bad(message: string, details?: unknown): never {
  throw new WorkSessionServiceError(400, message, details);
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value.trim())) bad(`${field} must be a UUID`);
  return (value as string).trim();
}

function optionalString(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") bad(`${field} must be a string`);
  const trimmed = (value as string).trim();
  if (trimmed.length > max) bad(`${field} must be ${max} characters or fewer`);
  return trimmed || null;
}

function asRecord(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) bad("Body must be a JSON object");
  return body as Record<string, unknown>;
}

// ── Loading ─────────────────────────────────────────────────────────────────

interface ProjectRow {
  id: string;
  name: string;
  unit_label: string | null;
  target_date: string | null;
  pace_settings: unknown;
}

interface TaskRow extends PaceTaskInput {
  project_id: string | null;
  title: string;
}

interface ItemRow extends PaceItemInput {
  text: string;
  sort_order: number;
  completed_at: string | null;
}

async function loadProject(supabase: SupabaseClient, userId: string, projectId: string): Promise<ProjectRow> {
  const { data, error } = await supabase
    .from("projects")
    .select("id, name, unit_label, target_date, pace_settings")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new WorkSessionServiceError(404, "Project not found");
  return data as ProjectRow;
}

async function loadProjectTasks(supabase: SupabaseClient, userId: string, projectId: string): Promise<TaskRow[]> {
  return pagedSelect<TaskRow>((from, to) =>
    supabase
      .from("tasks")
      .select("id, title, project_id, status, estimated_minutes, unit_count, work_type, is_sample, section_id, source_checklist_item_id")
      .eq("user_id", userId)
      .eq("project_id", projectId)
      .eq("is_recurring_template", false)
      .order("id", { ascending: true })
      .range(from, to)
  ).then((rows) => rows.map((row) => ({ ...row, unit_count: row.unit_count === null ? null : Number(row.unit_count) })));
}

let warnedNoCraftColumns = false;

/**
 * FR2 (craft estimates): the items carry their craft part and row (071), so the forecast can price a craft row with no
 * stitch count once. Before 071 (no such columns, 42703) every item reads as a plain item, as it did.
 */
async function loadItems(supabase: SupabaseClient, userId: string, taskIds: string[]): Promise<ItemRow[]> {
  const out: ItemRow[] = [];
  const base = "id, task_id, text, is_done, sort_order, unit_count, work_type, completed_at";
  const read = (ids: string[], columns: string) => pagedSelect<ItemRow>((from, to) =>
    supabase
      .from("task_checklist_items")
      .select(columns)
      .eq("user_id", userId)
      .in("task_id", ids)
      .order("id", { ascending: true })
      .range(from, to)
  );
  for (const ids of chunks(taskIds)) {
    try {
      out.push(...(await read(ids, `${base}, craft_part_id, craft_row`)));
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "42703") throw error;
      if (!warnedNoCraftColumns) console.error("task_checklist_items has no craft columns (migration 071 not applied); reading plain items");
      warnedNoCraftColumns = true;
      out.push(...(await read(ids, base)));
    }
  }
  return out.map((row) => ({ ...row, unit_count: row.unit_count === null ? null : Number(row.unit_count) }));
}

interface SessionLinks { finished: string[]; in_progress: string[] }
let warnedNoInProgress = false;

/**
 * Each session's links: finished rows and (074) rows in progress, kept apart. Before 074 is applied
 * (no in_progress column, 42703) every link is a finished one, as it was, so the pace routes keep
 * working on a database that hasn't had 074 yet.
 */
async function loadSessionItemIds(supabase: SupabaseClient, userId: string, sessionIds: string[]): Promise<Map<string, SessionLinks>> {
  const map = new Map<string, SessionLinks>();
  const read = (ids: string[], columns: string) => pagedSelect<{ session_id: string; checklist_item_id: string; in_progress?: boolean }>((from, to) =>
    supabase
      .from("work_session_items")
      .select(columns)
      .eq("user_id", userId)
      .in("session_id", ids)
      .order("session_id", { ascending: true })
      .order("checklist_item_id", { ascending: true })
      .range(from, to)
  );
  for (const ids of chunks(sessionIds)) {
    let rows;
    try {
      rows = await read(ids, "session_id, checklist_item_id, in_progress");
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "42703") throw error;
      if (!warnedNoInProgress) console.error("work_session_items.in_progress is missing (migration 074 not applied); reading every link as finished");
      warnedNoInProgress = true;
      rows = await read(ids, "session_id, checklist_item_id");
    }
    for (const row of rows) {
      const links = map.get(row.session_id) ?? { finished: [], in_progress: [] };
      (row.in_progress ? links.in_progress : links.finished).push(row.checklist_item_id);
      map.set(row.session_id, links);
    }
  }
  return map;
}

function withLinks(session: WorkSession, links: Map<string, SessionLinks>): WorkSessionView {
  const own = links.get(session.id);
  return { ...session, item_ids: own?.finished ?? [], in_progress_item_ids: own?.in_progress ?? [] };
}

function normalizeSessionRow(row: Record<string, unknown>): WorkSession {
  return {
    ...(row as unknown as WorkSession),
    extra_units: row.extra_units === null || row.extra_units === undefined ? null : Number(row.extra_units),
  };
}

async function loadProjectSessions(supabase: SupabaseClient, userId: string, projectId: string): Promise<WorkSessionView[]> {
  const rows = await pagedSelect<Record<string, unknown>>((from, to) =>
    supabase
      .from("work_sessions")
      .select("*")
      .eq("user_id", userId)
      .eq("project_id", projectId)
      .order("session_date", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to)
  );
  const sessions = rows.map(normalizeSessionRow);
  const links = await loadSessionItemIds(supabase, userId, sessions.map((session) => session.id));
  return sessions.map((session) => withLinks(session, links));
}

/** Where 085's quiet timer saves a sitting (`source_ref`). */
const QUIET_SITTING = "client:quiet:";
let warnedNoPartwayRounds = false;
/**
 * Craft slice 2 (085's craft_partway_rounds): on an open measured section the quiet timer saves a pause with no finished
 * round as minutes with no row (a link to an unticked round would stop Mark reached). Once the round is finished, this
 * names it per sitting, so its speed counts all its minutes. Asked only when the project has such a sitting; before 085: none.
 */
async function loadPartwayRounds(supabase: SupabaseClient, userId: string, projectId: string, sessions: WorkSessionView[]): Promise<Map<string, string[]>> {
  const rounds = new Map<string, string[]>();
  if (!sessions.some((session) => session.source_ref?.startsWith(QUIET_SITTING) && !session.item_ids.length && !session.in_progress_item_ids.length)) return rounds;
  let rows: Array<{ session_id: string; item_id: string }>;
  try {
    rows = await pagedSelect((from, to) => supabase.rpc("craft_partway_rounds", { p_user_id: userId, p_project_id: projectId })
      .order("session_id", { ascending: true }).range(from, to));
  } catch (error) {
    const { code } = error as { code?: string };
    if (code !== "PGRST202" && code !== "42883") throw error;
    if (!warnedNoPartwayRounds) console.error("craft_partway_rounds is missing (migration 085 not applied); minutes before a pause are left out of speed");
    warnedNoPartwayRounds = true;
    return rounds;
  }
  for (const row of rows) rounds.set(row.session_id, [row.item_id]);
  return rounds;
}

/** Where 084 saves a sitting a Next past the break time ended. */
const CUT_SITTING = "client:cut:";
/** The kinds of craft_counter_changes that are taps on the counter. */
const TAP_KINDS = ["next", "minus", "plus", "fix"];
/** Tables or columns a database before 084 doesn't have. */
const NOT_THERE = ["42703", "42P01", "PGRST204", "PGRST205"];

/**
 * Craft slice 3 (Brent, 12/22): of each sitting the timer ended at the break time, the minutes of knitting: up to the
 * last tap (`minutesToLastTap`), unless its Add back is in effect. Asked only when the project has a sitting the timer
 * could have ended; before 084: none.
 */
async function loadSpeedMinutes(supabase: SupabaseClient, userId: string, projectId: string, sessions: WorkSessionView[], items: ItemRow[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const timed = new Map(sessions.filter((session) => [QUIET_SITTING, CUT_SITTING].some((ref) => session.source_ref?.startsWith(ref))).map((session) => [session.id, session]));
  if (!timed.size) return out;
  const cut: WorkSessionView[] = [];
  try {
    // This project's sittings only, a batch and a page at a time: a capped answer would put a wait back into speed.
    for (const ids of chunks([...timed.keys()].sort())) {
      const ended = await pagedSelect<{ session_id: string }>((from, to) => supabase.from("craft_sitting_details").select("session_id")
        .eq("user_id", userId).eq("ended_by", "break").in("session_id", ids).order("session_id", { ascending: true }).range(from, to));
      cut.push(...ended.flatMap(({ session_id }) => timed.get(session_id) ?? []));
    }
  } catch (error) {
    if (NOT_THERE.includes((error as { code?: string } | null)?.code ?? "")) return out;
    throw error;
  }
  if (!cut.length) return out;
  const changes = () => supabase.from("craft_counter_changes").select("created_at, details").eq("user_id", userId).eq("project_id", projectId);
  const since = cut.map((session) => session.started_at ?? session.created_at).sort()[0];
  const [added, tapped] = await Promise.all([
    pagedSelect<{ details: { session_id?: string } | null }>((from, to) => changes().eq("kind", "add_back").is("undone_at", null).order("created_at").order("id").range(from, to)),
    pagedSelect<{ created_at: string }>((from, to) => changes().in("kind", TAP_KINDS).gte("created_at", since).order("created_at").order("id").range(from, to)),
  ]);
  const back = new Set(added.map((change) => change.details?.session_id));
  // A round's own tick, and the log (a round undone and counted again later still has its first tap there).
  const taps = [...items.flatMap((item) => (item.is_done && item.craft_part_id && item.completed_at ? [item.completed_at] : [])), ...tapped.map((tap) => tap.created_at)].map((at) => Date.parse(at));
  for (const session of cut) {
    if (back.has(session.id)) continue;
    const minutes = minutesToLastTap(session, taps, session.item_ids.length > 0);
    if (minutes !== null) out.set(session.id, minutes);
  }
  return out;
}

/** What speed needs to know about the saved sittings beyond their rows, by sitting. */
interface SpeedFacts {
  /** Slice 2: the round a quiet sitting with no rows was spent on (`loadPartwayRounds`). */
  rounds: Map<string, string[]>;
  /** Slice 3: the minutes of knitting in a sitting the timer ended (`loadSpeedMinutes`). */
  minutes: Map<string, number>;
}
async function loadSpeedFacts(supabase: SupabaseClient, userId: string, projectId: string, sessions: WorkSessionView[], items: ItemRow[]): Promise<SpeedFacts> {
  const [rounds, minutes] = await Promise.all([loadPartwayRounds(supabase, userId, projectId, sessions), loadSpeedMinutes(supabase, userId, projectId, sessions, items)]);
  return { rounds, minutes };
}

const toPaceSession = (facts: SpeedFacts) => (session: WorkSessionView): PaceSessionInput => {
  const rounds = facts.rounds.get(session.id), speed = facts.minutes.get(session.id);
  return {
    id: session.id,
    task_id: session.task_id,
    session_date: session.session_date,
    started_at: session.started_at,
    ended_at: session.ended_at,
    created_at: session.created_at,
    minutes: session.minutes,
    exclude_from_stats: session.exclude_from_stats,
    item_ids: session.item_ids,
    in_progress_item_ids: session.in_progress_item_ids,
    ...(rounds ? { partway_round_ids: rounds } : {}),
    ...(speed === undefined ? {} : { speed_minutes: speed }),
    extra_units: session.extra_units,
    extra_work_type: session.extra_work_type,
  };
};

/** What a project's own forecast and the other projects' speeds both read. Shared between them, so never changed. */
interface ProjectWork {
  tasks: TaskRow[];
  items: ItemRow[];
  sessions: WorkSessionView[];
  speedFacts: SpeedFacts;
}

async function loadProjectWork(supabase: SupabaseClient, userId: string, projectId: string): Promise<ProjectWork> {
  const [{ tasks, items }, sessions] = await Promise.all([
    loadProjectTasks(supabase, userId, projectId).then(async (rows) => ({ tasks: rows, items: await loadItems(supabase, userId, rows.map((task) => task.id)) })),
    loadProjectSessions(supabase, userId, projectId),
  ]);
  return { tasks, items, sessions, speedFacts: await loadSpeedFacts(supabase, userId, projectId, sessions, items) };
}

/** How many projects are read side by side. */
export const PROJECTS_AT_ONCE = 4;
export type WorkReader = (projectId: string) => Promise<ProjectWork>;
/**
 * Pace speed: each project's work is read once, however many estimates use it. A project whose read fails fails for every
 * one of them, as it did when each read it again. Make one per request (one client, one user); never keep it.
 */
export function workReader(supabase: SupabaseClient, userId: string): WorkReader {
  const run = limiter(PROJECTS_AT_ONCE);
  const reads = new Map<string, Promise<ProjectWork>>();
  return (projectId) => {
    const read = reads.get(projectId) ?? run(() => loadProjectWork(supabase, userId, projectId));
    reads.set(projectId, read);
    return read;
  };
}

interface LoadedProject extends ProjectWork {
  project: ProjectRow;
  sections: Array<{ id: string; name: string; planned_start: string | null; planned_end: string | null }>;
  /** Slice 2 (Pace P3): every open measured section with rows still left (left ≥ 1), whether or not any are unsaved. */
  openSections: OpenMeasuredSection[];
}

/** An open measured section and the rows it still counts as left (rule 8b), from `openSectionsOf`. */
export interface OpenMeasuredSection { segment_id: string; part_id: string; left: number }

async function loadProjectData(supabase: SupabaseClient, userId: string, project: ProjectRow, read: WorkReader): Promise<LoadedProject> {
  const reading = read(project.id);
  const [sectionsResult, work, open] = await Promise.all([
    supabase
      .from("project_sections")
      .select("id, name, planned_start, planned_end")
      .eq("user_id", userId)
      .eq("project_id", project.id),
    reading,
    openMeasuredItems(supabase, userId, project.id, reading),
  ]);
  if (sectionsResult.error) throw sectionsResult.error;
  return {
    ...work,
    project,
    sections: (sectionsResult.data ?? []) as LoadedProject["sections"],
    items: [...work.items, ...open.items],
    openSections: open.sections,
  };
}

/** A project's own data and the other projects' speeds, read side by side. */
async function loadProjectAndRates(supabase: SupabaseClient, userId: string, projectId: string, read = workReader(supabase, userId)): Promise<{ data: LoadedProject; otherRates: CrossProjectRate[] }> {
  const project = await loadProject(supabase, userId, projectId);
  const [data, otherRates] = await Promise.all([
    loadProjectData(supabase, userId, project, read),
    loadOtherProjectRates(supabase, userId, project.unit_label, projectId, read),
  ]);
  return { data, otherRates };
}

/** The id prefix of the rows an open measured section still counts as left (never stored; see `openMeasuredItems`). */
export const OPEN_ROW_ID_PREFIX = "open:";
let warnedNoMeasured = false;
/**
 * Craft slice 1 (084, rule 8b): a measured section still open keeps the rounds it has left (its estimate minus the rounds
 * knitted, at least 1) as work left, so a piece is never "done" before Mark reached and converting a project leaves Pace's
 * numbers as they were: the listed rounds Convert takes away come back here as the same unticked rows. Each copies the
 * section's last row (its stitch count, else the part's, and its work type) and sits on the next free numbers after the
 * section's last row. Fix round 1: where Convert took listed rounds away, the k-th round still to come copies the k-th
 * of those (a section with nothing knitted has no last row to copy); else the repeat line's stitch type and the
 * section's first stitch count. Computed on every read, never stored; their ids start with "open:".
 * Slice 2 (Pace P3): also returns every open section with rows left (left ≥ 1), so a section whose rows left are all
 * saved but unticked (8 estimated, 8 knitted, the 8th undone) still reads "At least" (it adds no "open:" row).
 */
async function openMeasuredItems(supabase: SupabaseClient, userId: string, projectId: string, reading: Promise<ProjectWork>): Promise<{ items: ItemRow[]; sections: OpenMeasuredSection[] }> {
  const none = { items: [] as ItemRow[], sections: [] as OpenMeasuredSection[] };
  // Fix round 1 (Codex P2-2, Fable P2-3): the project's pieces, not only those with a saved row: a converted section with
  // nothing knitted yet can be a piece's only work, and it still counts its rounds.
  const partsResult = await supabase.from("craft_parts").select("id, total_rows, stitch_count").eq("user_id", userId).eq("project_id", projectId);
  const missing = (error: { code?: string } | null) => error && ["42703", "42P01", "PGRST204", "PGRST205"].includes(error.code ?? "");
  if (missing(partsResult.error)) return none;
  if (partsResult.error) throw partsResult.error;
  const parts = (partsResult.data ?? []) as Array<{ id: string; total_rows: number; stitch_count: number | null }>;
  if (!parts.length) return none;
  const [segmentsResult, conversionsResult] = await Promise.all([
    supabase.from("craft_segments").select("id, part_id, task_id, name, from_row, to_row, kind, reached_at, estimate_repeats, repeat_rows, start_stitches")
      .eq("user_id", userId).in("part_id", parts.map((part) => part.id)).eq("kind", "measured").is("reached_at", null),
    supabase.from("craft_conversions").select("segment_id, removed_rows").eq("user_id", userId).eq("project_id", projectId).is("switched_back_at", null),
  ]);
  if (missing(segmentsResult.error)) {
    if (!warnedNoMeasured) console.error("craft_segments has no measured columns (migration 084 not applied); no open measured sections");
    warnedNoMeasured = true;
    return none;
  }
  if (segmentsResult.error) throw segmentsResult.error;
  if (conversionsResult.error && !missing(conversionsResult.error)) throw conversionsResult.error;
  const segments = (segmentsResult.data ?? []) as (MeasuredSegment & { start_stitches?: number | null })[];
  if (!segments.length) return none;
  const linesResult = await supabase.from("craft_repeat_lines").select("segment_id, line, stitch_type").eq("user_id", userId).in("segment_id", segments.map((segment) => segment.id));
  if (linesResult.error && !missing(linesResult.error)) throw linesResult.error;
  const { items } = await reading;
  // The rows Convert took away, per section in their order: the k-th round still to come costs what the k-th taken away
  // did (its stitch count and work type), so converting leaves Pace's minutes and forecast line as they were.
  type Removed = { unit_count?: number | null; work_type?: string | null; craft_row?: number | null };
  const removedBySegment = new Map<string, Removed[]>();
  for (const conversion of (conversionsResult.data ?? []) as Array<{ segment_id: string; removed_rows: unknown }>) {
    const rows = (Array.isArray(conversion.removed_rows) ? conversion.removed_rows : []) as Removed[];
    removedBySegment.set(conversion.segment_id, [...(removedBySegment.get(conversion.segment_id) ?? []), ...rows]
      .sort((a, b) => (a.craft_row ?? 0) - (b.craft_row ?? 0)));
  }
  const lineType = new Map(((linesResult.data ?? []) as Array<{ segment_id: string; line: number; stitch_type: string | null }>)
    .filter((line) => line.line === 1 && line.stitch_type).map((line) => [line.segment_id, line.stitch_type as string]));
  const out: ItemRow[] = [];
  const sections: OpenMeasuredSection[] = [];
  for (const part of parts) {
    for (const open of openSectionsOf(part, items.map((item) => ({ craft_part_id: item.craft_part_id ?? null, craft_row: item.craft_row ?? null, is_done: item.is_done })), segments)) {
      if (open.left >= 1) sections.push({ segment_id: open.segment_id, part_id: part.id, left: open.left });
      if (open.unsaved <= 0 || !open.task_id) continue;
      const mine = items.filter((item) => item.craft_part_id === part.id && item.craft_row !== null && item.craft_row !== undefined
        && item.craft_row >= open.from_row && item.craft_row <= open.to_row).sort((a, b) => (a.craft_row as number) - (b.craft_row as number));
      const last = mine[mine.length - 1] ?? null;
      const lastCounted = [...mine].reverse().find((item) => typeof item.unit_count === "number" && item.unit_count > 0) ?? null;
      const segment = segments.find((entry) => entry.id === open.segment_id);
      const removed = removedBySegment.get(open.segment_id) ?? [];
      // The rounds still to come are the last ones Convert took away (the first ones are knitted by now).
      const skip = removed.length - open.unsaved;
      const from = (last?.craft_row ?? open.from_row - 1) + 1;
      for (let k = 0; k < open.unsaved; k += 1) {
        const taken = skip + k >= 0 ? removed[skip + k] ?? null : null;
        const units = taken ? taken.unit_count ?? null : lastCounted?.unit_count ?? segment?.start_stitches ?? part.stitch_count ?? null;
        out.push({
          id: `${OPEN_ROW_ID_PREFIX}${open.segment_id}:${k + 1}`, task_id: open.task_id, text: "", is_done: false, sort_order: (last?.sort_order ?? 0) + k + 1,
          unit_count: units, work_type: taken ? taken.work_type ?? null : last?.work_type ?? lineType.get(open.segment_id) ?? null, completed_at: null,
          craft_part_id: part.id, craft_row: Math.min(from + k, part.total_rows),
        });
      }
    }
  }
  return { items: out, sections };
}

async function loadOtherProjectRates(
  supabase: SupabaseClient,
  userId: string,
  unitLabel: string | null,
  excludeProjectId: string | null,
  read: WorkReader
): Promise<CrossProjectRate[]> {
  if (!unitLabel) return [];
  const pooled = await pooledRatesForUnit(supabase, userId, unitLabel, excludeProjectId, read);
  return pooled.rates
    .filter((rate) => rate.scope === "main")
    .map((rate) => ({ work_type: rate.work_type, seconds_per_unit: rate.seconds_per_unit, n_sessions: rate.n_sessions }));
}

async function pooledRatesForUnit(
  supabase: SupabaseClient,
  userId: string,
  unitLabel: string,
  excludeProjectId: string | null,
  read = workReader(supabase, userId)
) {
  let query = supabase.from("projects").select("id, name").eq("user_id", userId).eq("unit_label", unitLabel);
  if (excludeProjectId) query = query.neq("id", excludeProjectId);
  const { data, error } = await query;
  if (error) throw error;
  const projects = (data ?? []) as Array<{ id: string; name: string }>;
  const loaded = await Promise.all(projects.map(async (project) => {
    const { tasks, items, sessions, speedFacts } = await read(project.id);
    return { project, tasks, items, sessions: sessions.map(toPaceSession(speedFacts)) };
  }));
  return {
    projects,
    rates: computePooledRates(loaded),
    byProject: loaded.map((entry) => ({
      project_id: entry.project.id,
      project_name: entry.project.name,
      rates: computePooledRates([entry]),
    })),
  };
}

export function etToday(now: Date = new Date()): string {
  return etDateOf(now);
}

function paceInputFrom(data: LoadedProject, today: string, otherProjectRates: CrossProjectRate[]): PaceInput {
  return {
    project: { unit_label: data.project.unit_label, target_date: data.project.target_date, pace_settings: data.project.pace_settings },
    sections: data.sections.map((section) => ({ id: section.id, planned_start: section.planned_start, planned_end: section.planned_end })),
    tasks: data.tasks,
    items: data.items,
    sessions: data.sessions.map(toPaceSession(data.speedFacts)),
    today,
    otherProjectRates,
  };
}

/**
 * Craft estimates (E2): the forecast input `getProjectForecast` builds (the project's sections, tasks, rows and
 * sittings, plus other projects' speeds), for the craft screen's estimate (`src/lib/craft/estimate.ts`). Several projects
 * in one request share a `workReader`.
 */
export async function loadProjectPaceInput(
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
  today: string,
  read?: WorkReader
): Promise<{ project: { id: string; name: string }; input: PaceInput; openSections: OpenMeasuredSection[] }> {
  requireUuid(projectId, "project_id");
  if (!isDateOnly(today)) bad("today must be YYYY-MM-DD");
  const { data, otherRates } = await loadProjectAndRates(supabase, userId, projectId, read);
  return { project: { id: data.project.id, name: data.project.name }, input: paceInputFrom(data, today, otherRates), openSections: data.openSections };
}

export interface ProjectForecastResult {
  project: { id: string; name: string; unit_label: string | null; target_date: string | null };
  line: string;
  forecast: PaceForecast;
}

export async function getProjectForecast(
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
  options: { today?: string; now?: Date; focusType?: string | null } = {}
): Promise<ProjectForecastResult> {
  requireUuid(projectId, "project_id");
  const today = options.today ?? etToday(options.now);
  if (!isDateOnly(today)) bad("today must be YYYY-MM-DD");
  const { data, otherRates } = await loadProjectAndRates(supabase, userId, projectId);
  const forecast = computeForecast(paceInputFrom(data, today, otherRates));
  return {
    project: {
      id: data.project.id,
      name: data.project.name,
      unit_label: data.project.unit_label,
      target_date: data.project.target_date,
    },
    line: formatForecastLine(forecast, options.focusType ?? null),
    forecast,
  };
}

/** A task offered by the "Log a sitting" form. */
export interface PaceTaskOption {
  id: string;
  title: string;
  status: string;
  /** The lowest-numbered "Row N" item not ticked yet; null when none. */
  lowest_undone_row: number | null;
}

export interface ProjectPaceResult {
  project: { id: string; name: string; unit_label: string; target_date: string | null };
  line: string;
  forecast: PaceForecast;
  /** Open tasks for the form, lowest undone row first. */
  tasks: PaceTaskOption[];
  default_task_id: string | null;
  /** Sittings, newest first (at most 100). */
  sessions: SessionRow[];
  session_total: number;
  /** Which open tasks are priced by their estimate ("no units" row), shortened for the speed table. */
  unitless_note: string | null;
}

const MAX_PANEL_SESSIONS = 100;
const CLOSED_TASK_STATUSES = new Set(["Done", "Parked", "Missed"]);

/**
 * Everything the project page's Pace section reads, in one call (computed, never stored): the forecast,
 * the sittings with their task and rows, and the tasks the "Log a sitting" form offers. The UI logs and
 * edits sittings through `/api/work-sessions` (the same service as `log_work_session`).
 */
export async function getProjectPace(
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
  options: { today?: string; now?: Date } = {}
): Promise<ProjectPaceResult> {
  requireUuid(projectId, "project_id");
  const today = options.today ?? etToday(options.now);
  if (!isDateOnly(today)) bad("today must be YYYY-MM-DD");
  const { data, otherRates } = await loadProjectAndRates(supabase, userId, projectId);
  if (!data.project.unit_label) bad("This project doesn't count units (no unit_label), so it has no pace section");
  const input = paceInputFrom(data, today, otherRates);
  const forecast = computeForecast(input);

  const openTasks = data.tasks.filter((task) => !CLOSED_TASK_STATUSES.has(task.status));
  const lowestUndone = new Map<string, number>();
  for (const item of data.items) {
    if (item.is_done) continue;
    const row = itemRowNumber(item.text);
    if (row === null) continue;
    const known = lowestUndone.get(item.task_id);
    if (known === undefined || row < known) lowestUndone.set(item.task_id, row);
  }
  const tasks: PaceTaskOption[] = openTasks
    .map((task) => ({ id: task.id, title: task.title, status: task.status, lowest_undone_row: lowestUndone.get(task.id) ?? null }))
    .sort((a, b) => {
      if (a.lowest_undone_row !== b.lowest_undone_row) {
        if (a.lowest_undone_row === null) return 1;
        if (b.lowest_undone_row === null) return -1;
        return a.lowest_undone_row - b.lowest_undone_row;
      }
      return a.title.localeCompare(b.title);
    });

  const withUnits = new Set<string>();
  for (const task of data.tasks) if ((task.unit_count ?? 0) > 0) withUnits.add(task.id);
  for (const item of data.items) if ((item.unit_count ?? 0) > 0) withUnits.add(item.task_id);
  const unitless = openTasks.filter((task) => !withUnits.has(task.id) && (task.estimated_minutes ?? 0) > 0);
  const shown = unitless.slice(0, 3).map((task) => task.title.replace(/^step\s+\d+\s*:\s*/i, "").trim() || task.title);
  const unitlessNote = unitless.length === 0 ? null : `${shown.join(", ")}${unitless.length > 3 ? ` and ${unitless.length - 3} more` : ""}`;

  const inSpeed = minutesInSpeed(input);
  const rows = buildSessionRows(data.sessions.map((session) => ({ ...session, speed_minutes: inSpeed.get(session.id), wait_minutes: session.minutes - (data.speedFacts.minutes.get(session.id) ?? session.minutes) })), data.tasks, data.items, data.project.unit_label);
  return {
    project: {
      id: data.project.id,
      name: data.project.name,
      unit_label: data.project.unit_label,
      target_date: data.project.target_date,
    },
    line: formatForecastLine(forecast, null),
    forecast,
    tasks,
    default_task_id: defaultSittingTask(openTasks, data.items),
    sessions: rows.slice(0, MAX_PANEL_SESSIONS),
    session_total: rows.length,
    unitless_note: unitlessNote,
  };
}

export async function getPaceRates(
  supabase: SupabaseClient,
  userId: string,
  params: { unit_label: string | null; work_type?: string | null }
) {
  // Stored lowercased (projects PATCH), so match "Stitches" too.
  const unitLabel = params.unit_label?.trim().toLowerCase();
  if (!unitLabel) bad("unit_label is required (e.g. stitches)");
  const workType = normalizeWorkType(params.work_type ?? null);
  if (!workType.ok) bad(workType.error);
  const pooled = await pooledRatesForUnit(supabase, userId, unitLabel as string, null);
  const keep = <T extends { work_type: string }>(rows: T[]) =>
    workType.value ? rows.filter((row) => row.work_type === workType.value) : rows;
  const shape = (rate: ReturnType<typeof computePooledRates>[number]) => ({
    work_type: rate.work_type,
    scope: rate.scope,
    seconds_per_unit: Math.round(rate.seconds_per_unit * 100) / 100,
    n_sessions: rate.n_sessions,
    units: rate.units,
    minutes: Math.round(rate.minutes * 10) / 10,
    label: rate.label,
  });
  return {
    unit_label: unitLabel,
    work_type: workType.value,
    note: "Measured from counted sessions only (the most recent 8 per type and scope). Sample-scope speeds come from a swatch/test piece and are labelled.",
    projects: pooled.projects.map((project) => project.id),
    rates: keep(pooled.rates).map(shape),
    by_project: pooled.byProject.map((entry) => ({
      project_id: entry.project_id,
      project_name: entry.project_name,
      rates: keep(entry.rates).map(shape),
    })),
  };
}

// ── Writes ──────────────────────────────────────────────────────────────────

interface ResolvedTarget {
  projectId: string;
  task: TaskRow | null;
}

async function resolveTarget(
  supabase: SupabaseClient,
  userId: string,
  taskIdInput: unknown,
  projectIdInput: unknown
): Promise<ResolvedTarget> {
  const hasTask = taskIdInput !== undefined && taskIdInput !== null;
  const hasProject = projectIdInput !== undefined && projectIdInput !== null;
  if (!hasTask && !hasProject) bad("Give task_id, or project_id for a sitting that spanned several tasks");
  let task: TaskRow | null = null;
  if (hasTask) {
    const taskId = requireUuid(taskIdInput, "task_id");
    const { data, error } = await supabase
      .from("tasks")
      .select("id, title, project_id, status, estimated_minutes, unit_count, work_type, is_sample, section_id, source_checklist_item_id")
      .eq("id", taskId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new WorkSessionServiceError(404, "Task not found");
    task = data as TaskRow;
    if (!task.project_id) bad("That task is not in a project; work sessions belong to a project");
  }
  const projectId = hasProject ? requireUuid(projectIdInput, "project_id") : (task!.project_id as string);
  if (task && task.project_id !== projectId) bad("task_id is not in project_id");
  await loadProject(supabase, userId, projectId);
  return { projectId, task };
}

async function resolveItemIds(
  supabase: SupabaseClient,
  userId: string,
  target: ResolvedTarget,
  itemIdsInput: unknown,
  rowsInput: unknown
): Promise<string[]> {
  const ids = new Set<string>();
  const hasItemIds = itemIdsInput !== undefined && itemIdsInput !== null;
  const hasRows = rowsInput !== undefined && rowsInput !== null && String(rowsInput).trim() !== "";
  if (!hasItemIds && !hasRows) return [];

  // Items in scope: the task's, or the whole project's for a multi-task sitting.
  const taskIds = target.task
    ? [target.task.id]
    : (await loadProjectTasks(supabase, userId, target.projectId)).map((task) => task.id);
  const items = await loadItems(supabase, userId, taskIds);
  const byId = new Map(items.map((item) => [item.id, item]));

  if (hasItemIds) {
    if (!Array.isArray(itemIdsInput)) bad("item_ids must be an array of checklist item UUIDs");
    const notFound: string[] = [];
    for (const raw of itemIdsInput as unknown[]) {
      const id = requireUuid(raw, "item_ids[]");
      if (!byId.has(id)) notFound.push(id);
      else ids.add(id);
    }
    if (notFound.length > 0) {
      bad(
        target.task ? "Some item_ids are not checklist items of this task" : "Some item_ids are not checklist items in this project",
        { not_found: notFound }
      );
    }
  }
  if (hasRows) {
    if (typeof rowsInput !== "string") bad("rows must be a string like \"11-15\", \"11, 12\" or \"row 10\"");
    const parsed = parseRowsSpec(rowsInput as string);
    // `rows_unreadable` lets the form offer "Save without rows" (F0) instead of losing the sitting.
    if (!parsed.ok) bad(parsed.error, { rows_unreadable: true });
    const match = matchRows(parsed.value, items);
    if (match.missing.length > 0 || match.ambiguous.length > 0) {
      bad(
        `Couldn't match every row${match.missing.length ? `; no item starting "Row N" for: ${match.missing.join(", ")}` : ""}${
          match.ambiguous.length ? `; more than one item for: ${match.ambiguous.map((entry) => entry.row).join(", ")} (give task_id or item_ids)` : ""
        }`,
        {
          missing_rows: match.missing,
          ambiguous_rows: match.ambiguous,
          // 0 = the scope has no "Row N" steps at all (e.g. a scarf planned by inches), so no rows can ever match.
          row_items_in_scope: items.filter((item) => itemRowNumber(item.text) !== null).length,
        }
      );
    }
    for (const id of match.item_ids) ids.add(id);
  }
  return [...ids];
}

function parseSessionFlags(body: Record<string, unknown>, partial: boolean) {
  const out: Record<string, unknown> = {};
  if ("note" in body) out.note = optionalString(body.note, "note", 2000);
  if ("exclude_from_stats" in body) {
    if (typeof body.exclude_from_stats !== "boolean") bad("exclude_from_stats must be true or false");
    out.exclude_from_stats = body.exclude_from_stats;
  }
  if ("exclude_reason" in body) out.exclude_reason = optionalString(body.exclude_reason, "exclude_reason", 200);
  if ("extra_units" in body) {
    const units = normalizeUnitCount(body.extra_units, "extra_units");
    if (!units.ok) bad(units.error);
    out.extra_units = units.value;
  }
  if ("extra_work_type" in body) {
    const type = normalizeWorkType(body.extra_work_type);
    if (!type.ok) bad(type.error);
    out.extra_work_type = type.value;
  }
  if (!partial || "source" in body) {
    const source = body.source ?? "manual";
    if (!SESSION_SOURCES.includes(source as SessionSource)) bad(`source must be one of ${SESSION_SOURCES.join(", ")}`);
    out.source = source;
  }
  if ("source_ref" in body) out.source_ref = optionalString(body.source_ref, "source_ref", 200);
  return out;
}

/** Maps an error from a session RPC (migration 059) to a caller-facing error. */
function rpcError(error: { code?: string; message?: string; details?: string | null }): WorkSessionServiceError {
  const message = error.message ?? "Database error";
  switch (error.code) {
    case "P0002":
      return new WorkSessionServiceError(404, "Work session not found");
    case "23503":
    case "23514":
    case "22023":
    case "22P02":
    case "23502":
      return new WorkSessionServiceError(400, message);
    case "23505":
      return new WorkSessionServiceError(409, "A session with this source_ref already exists");
    case "42501":
      return new WorkSessionServiceError(403, message);
    default:
      return Object.assign(new Error(message), error) as unknown as WorkSessionServiceError;
  }
}

async function readSession(supabase: SupabaseClient, userId: string, id: string): Promise<WorkSessionView> {
  const { data, error } = await supabase.from("work_sessions").select("*").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) throw new WorkSessionServiceError(404, "Work session not found");
  const links = await loadSessionItemIds(supabase, userId, [id]);
  return withLinks(normalizeSessionRow(data as Record<string, unknown>), links);
}

async function findBySourceRef(supabase: SupabaseClient, userId: string, sourceRef: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("work_sessions")
    .select("id")
    .eq("user_id", userId)
    .eq("source_ref", sourceRef)
    .maybeSingle();
  if (error) throw error;
  return (data as { id: string } | null)?.id ?? null;
}

/** The type with the most units among a session's linked rows / extra units (for the summary line). */
async function focusTypeFor(
  supabase: SupabaseClient,
  userId: string,
  session: WorkSessionView,
  task: TaskRow | null
): Promise<string | null> {
  const totals = new Map<string, number>();
  if (session.item_ids.length > 0) {
    const { data, error } = await supabase
      .from("task_checklist_items")
      .select("id, task_id, unit_count, work_type")
      .eq("user_id", userId)
      .in("id", session.item_ids.slice(0, ID_CHUNK));
    if (error) throw error;
    const taskTypes = new Map<string, string | null>();
    for (const row of (data ?? []) as Array<{ task_id: string; unit_count: number | null; work_type: string | null }>) {
      if (!row.unit_count) continue;
      let type = row.work_type;
      if (!type) {
        if (!taskTypes.has(row.task_id)) {
          const { data: taskRow } = await supabase.from("tasks").select("work_type").eq("id", row.task_id).eq("user_id", userId).maybeSingle();
          taskTypes.set(row.task_id, (taskRow as { work_type: string | null } | null)?.work_type ?? null);
        }
        type = taskTypes.get(row.task_id) ?? null;
      }
      if (type) totals.set(type, (totals.get(type) ?? 0) + Number(row.unit_count));
    }
  }
  const extraType = session.extra_work_type ?? task?.work_type ?? null;
  if (session.extra_units && extraType) totals.set(extraType, (totals.get(extraType) ?? 0) + session.extra_units);
  return [...totals].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export interface LogWorkSessionResult {
  session: WorkSessionView;
  marked_done: number;
  /** True when an idempotency_key matched an earlier call: nothing new was written. */
  duplicate: boolean;
  forecast_line: string;
  forecast: PaceForecast;
}

/** Client idempotency keys share the source_ref column, namespaced so they can't collide with backfill refs. */
export function idempotencySourceRef(key: unknown): string | null {
  if (key === undefined || key === null) return null;
  if (typeof key !== "string" || !key.trim() || key.trim().length > 190) {
    bad("idempotency_key must be a non-empty string of at most 190 characters");
  }
  return `client:${(key as string).trim()}`;
}

async function sessionResult(
  supabase: SupabaseClient,
  userId: string,
  sessionId: string,
  projectId: string,
  task: TaskRow | null,
  markedDone: number,
  duplicate: boolean,
  now?: Date
): Promise<LogWorkSessionResult> {
  const session = await readSession(supabase, userId, sessionId);
  const focusType = await focusTypeFor(supabase, userId, session, task);
  const forecast = await getProjectForecast(supabase, userId, projectId, { now, focusType });
  return { session, marked_done: markedDone, duplicate, forecast_line: forecast.line, forecast: forecast.forecast };
}

/**
 * A retry with an idempotency key already used. Same target (project + task):
 * the first session, described from its own project. A different target: 409,
 * because the key names another sitting and answering with it would mislead.
 */
async function duplicateResult(
  supabase: SupabaseClient,
  userId: string,
  existingId: string,
  target: ResolvedTarget,
  now?: Date
): Promise<LogWorkSessionResult> {
  const existing = await readSession(supabase, userId, existingId);
  if (existing.project_id !== target.projectId || existing.task_id !== (target.task?.id ?? null)) {
    throw new WorkSessionServiceError(
      409,
      "This idempotency_key was already used for a different sitting (another task or project); use a new key",
      { session_id: existing.id, project_id: existing.project_id, task_id: existing.task_id }
    );
  }
  return sessionResult(supabase, userId, existing.id, existing.project_id, target.task, 0, true, now);
}

/**
 * Logs one sitting. Inputs are parsed and resolved here (rows → item ids,
 * times); the write itself is one RPC (`work_session_create`): the session,
 * its links and the row ticks commit together or not at all, and the RPC
 * re-checks that every row is in the project.
 */
export async function logWorkSession(
  supabase: SupabaseClient,
  userId: string,
  rawBody: unknown,
  options: { now?: Date; defaultSource?: SessionSource } = {}
): Promise<LogWorkSessionResult> {
  const body = asRecord(rawBody);
  const target = await resolveTarget(supabase, userId, body.task_id, body.project_id);
  const timing = resolveSessionTiming(
    {
      date: body.date === undefined || body.date === null ? null : String(body.date),
      start: body.start === undefined || body.start === null ? null : String(body.start),
      end: body.end === undefined || body.end === null ? null : String(body.end),
      minutes: body.minutes === undefined || body.minutes === null ? null : (body.minutes as number),
    },
    options.now
  );
  if (!timing.ok) bad(timing.error);
  if (body.mark_items_done !== undefined && typeof body.mark_items_done !== "boolean") bad("mark_items_done must be true or false");
  const idempotencyRef = idempotencySourceRef(body.idempotency_key);
  if (idempotencyRef && body.source_ref !== undefined) bad("Give idempotency_key or source_ref, not both");
  const { idempotency_key: _ignored, ...rest } = body;
  void _ignored;
  const flags = parseSessionFlags(
    {
      ...rest,
      ...(rest.source === undefined && options.defaultSource ? { source: options.defaultSource } : {}),
      ...(idempotencyRef ? { source_ref: idempotencyRef } : {}),
    },
    false
  );

  // A retried call with the same idempotency key returns the first session.
  if (idempotencyRef) {
    const existing = await findBySourceRef(supabase, userId, idempotencyRef);
    if (existing) return duplicateResult(supabase, userId, existing, target, options.now);
  }
  const itemIds = await resolveItemIds(supabase, userId, target, body.item_ids, body.rows);

  if (flags.source_ref && !idempotencyRef) {
    const existing = await findBySourceRef(supabase, userId, flags.source_ref as string);
    if (existing) throw new WorkSessionServiceError(409, "A session with this source_ref already exists", { session_id: existing });
  }

  const { data, error } = await supabase.rpc("work_session_create", {
    p_user_id: userId,
    p_session: {
      project_id: target.projectId,
      task_id: target.task?.id ?? null,
      session_date: timing.value.session_date,
      started_at: timing.value.started_at,
      ended_at: timing.value.ended_at,
      minutes: timing.value.minutes,
      ...flags,
    },
    p_item_ids: itemIds,
    p_mark_done: body.mark_items_done !== false,
  });
  if (error) {
    // Two identical retries racing: the loser returns the winner's session.
    if (error.code === "23505" && idempotencyRef) {
      const existing = await findBySourceRef(supabase, userId, idempotencyRef);
      if (existing) return duplicateResult(supabase, userId, existing, target, options.now);
    }
    throw rpcError(error);
  }
  const created = data as { session_id: string; marked_done: number };
  return sessionResult(supabase, userId, created.session_id, target.projectId, target.task, created.marked_done, false, options.now);
}

export async function listWorkSessions(
  supabase: SupabaseClient,
  userId: string,
  params: { project_id?: string | null; task_id?: string | null; since?: string | null }
): Promise<WorkSessionView[]> {
  if (!params.project_id && !params.task_id) bad("Give project_id or task_id");
  if (params.since && !isDateOnly(params.since)) bad("since must be YYYY-MM-DD (ET)");
  const rows = await pagedSelect<Record<string, unknown>>((from, to) => {
    let query = supabase.from("work_sessions").select("*").eq("user_id", userId);
    if (params.project_id) query = query.eq("project_id", requireUuid(params.project_id, "project_id"));
    if (params.task_id) query = query.eq("task_id", requireUuid(params.task_id, "task_id"));
    if (params.since) query = query.gte("session_date", params.since);
    return query.order("session_date", { ascending: false }).order("created_at", { ascending: false }).range(from, to);
  });
  const sessions = rows.map(normalizeSessionRow);
  const links = await loadSessionItemIds(supabase, userId, sessions.map((session) => session.id));
  return sessions.map((session) => withLinks(session, links));
}

/**
 * Changes a session in one RPC (`work_session_update`): the fields and, when
 * item_ids/rows are given, the replacement links commit together or not at all.
 * Changing only the date moves the stored start/end to that day at the same ET
 * clock time; an ISO start/end must fall on the session's date.
 */
export async function updateWorkSession(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  rawBody: unknown,
  options: { now?: Date } = {}
): Promise<{ session: WorkSessionView; forecast_line: string }> {
  requireUuid(id, "id");
  const body = asRecord(rawBody);
  const allowed = [
    "task_id", "date", "start", "end", "minutes", "item_ids", "rows", "note",
    "exclude_from_stats", "exclude_reason", "extra_units", "extra_work_type",
  ];
  const unknownKeys = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknownKeys.length > 0) bad(`Unknown fields: ${unknownKeys.join(", ")}`, { allowed });
  if (Object.keys(body).length === 0) bad("No fields to update");

  const current = await readSession(supabase, userId, id);
  const changes: Record<string, unknown> = parseSessionFlags(body, true);

  let target: ResolvedTarget = { projectId: current.project_id, task: null };
  if ("task_id" in body) {
    if (body.task_id === null) {
      changes.task_id = null;
    } else {
      target = await resolveTarget(supabase, userId, body.task_id, current.project_id);
      changes.task_id = target.task!.id;
    }
  } else if (current.task_id) {
    target = await resolveTarget(supabase, userId, current.task_id, current.project_id);
  }

  if (["date", "start", "end", "minutes"].some((key) => key in body)) {
    const newDate = "date" in body ? (body.date === null ? null : String(body.date)) : current.session_date;
    if (!newDate || !isDateOnly(newDate)) bad("date must be YYYY-MM-DD (ET)");
    // A new date with no new start/end (minutes or not): move the stored times to that day. The start
    // keeps its ET clock time and the end = start + the new minutes when given, else + the stored
    // start–end length, so a DST night keeps its length and a sitting with breaks taken off (minutes
    // shorter than start–end) keeps its real end.
    const dateMoved = !("start" in body) && !("end" in body) && newDate !== current.session_date;
    const moved = dateMoved
      ? reanchorSession(
          current,
          current.session_date,
          newDate as string,
          "minutes" in body && typeof body.minutes === "number" ? body.minutes : null
        )
      : null;
    const moveStored = (stored: string | null) =>
      stored && newDate !== current.session_date ? reanchorInstant(stored, current.session_date, newDate as string) : stored;
    const timingInput = {
      date: newDate,
      // Untouched stored times follow a date change, keeping their ET clock time.
      start: "start" in body ? (body.start === null ? null : String(body.start)) : moved ? moved.started_at : moveStored(current.started_at),
      end: "end" in body ? (body.end === null ? null : String(body.end)) : moved ? moved.ended_at : moveStored(current.ended_at),
      // A new start/end without new minutes recomputes minutes from them.
      minutes: "minutes" in body
        ? (body.minutes as number | null)
        : ("start" in body || "end" in body) ? null : current.minutes,
    };
    const timing = resolveSessionTiming(timingInput, options.now);
    if (!timing.ok) bad(timing.error);
    Object.assign(changes, timing.value);
  }

  const replaceItems = "item_ids" in body || "rows" in body;
  const itemIds = replaceItems ? await resolveItemIds(supabase, userId, target, body.item_ids, body.rows) : null;

  const { error } = await supabase.rpc("work_session_update", {
    p_user_id: userId,
    p_session_id: id,
    p_changes: changes,
    p_item_ids: itemIds,
  });
  if (error) throw rpcError(error);
  const session = await readSession(supabase, userId, id);
  const forecast = await getProjectForecast(supabase, userId, session.project_id, { now: options.now });
  return { session, forecast_line: forecast.line };
}

const ADJUST_KEYS = ["minutes", "expected_minutes", "expected_updated_at"];
/**
 * Adjust time on a saved sitting (Craft): `minutes` is the new time, `expected_minutes` and `expected_updated_at` the
 * sitting as the sheet opened on it. Only the minutes change, and the start when they need the room (startForMinutes): the
 * day, the end, the rows and being left out of speed all stay. One conditional update on that opening version, never on a
 * newer one, so a sitting changed since (and even put back, or given a note) is not overwritten: 409 `changed_since` with
 * the sitting as it is. Already at `minutes` (the same call sent again) is a success that changes nothing.
 */
export async function adjustSessionMinutes(supabase: SupabaseClient, userId: string, id: string, rawBody: unknown, options: { now?: Date } = {}): Promise<{ session: WorkSessionView; forecast_line: string }> {
  requireUuid(id, "id");
  const body = asRecord(rawBody);
  const unknownKeys = Object.keys(body).filter((key) => !ADJUST_KEYS.includes(key));
  if (unknownKeys.length > 0) bad(`Unknown fields with expected_minutes: ${unknownKeys.join(", ")}`, { allowed: ADJUST_KEYS });
  for (const key of ["minutes", "expected_minutes"]) {
    const value = body[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1440) bad(`${key} must be a whole number from 1 to 1440`);
  }
  const minutes = body.minutes as number, expected = body.expected_minutes as number, opened = body.expected_updated_at;
  if (typeof opened !== "string" || !Number.isFinite(Date.parse(opened))) bad("expected_updated_at must be the sitting's updated_at");
  let session = await readSession(supabase, userId, id);
  if (session.minutes !== minutes && session.minutes === expected && session.updated_at === opened) {
    const { error } = await supabase.from("work_sessions")
      .update({ minutes, started_at: startForMinutes(session, session.session_date, minutes) })
      .eq("id", id).eq("user_id", userId).eq("minutes", expected).eq("updated_at", opened).select("id");
    if (error) throw rpcError(error);
    session = await readSession(supabase, userId, id);
  }
  // Another version than the one that opened, or one that came in between.
  if (session.minutes !== minutes) throw new WorkSessionServiceError(409, "Not saved: this sitting changed since. Nothing was changed.", { reason: "changed_since", session });
  const forecast = await getProjectForecast(supabase, userId, session.project_id, { now: options.now });
  return { session, forecast_line: forecast.line };
}

/** Deletes a session and its links in one RPC. Checklist rows it ticked stay ticked. */
export async function deleteWorkSession(supabase: SupabaseClient, userId: string, id: string) {
  requireUuid(id, "id");
  const { data, error } = await supabase.rpc("work_session_delete", { p_user_id: userId, p_session_id: id });
  if (error) throw rpcError(error);
  const result = data as { project_id: string };
  return { deleted: true, id, project_id: result.project_id, note: "Checklist rows it ticked stay ticked." };
}
