/**
 * Server-only: the craft screen's writes (S2). Each is ONE call to a migration 073 function with the caller's client
 * (RLS on, SECURITY INVOKER), after checking that the part belongs to the project in the URL (a missing row is the
 * 404, PGRST116). Notes are a plain insert/delete on craft_notes (071's ownership trigger checks the part and
 * session). Every reply carries the fresh view, so the screen never shows a count the server doesn't have.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/supabase.generated";
import { loadCraftView, recordedChecks } from "@/lib/craft/loader";
import { stepWithLength } from "@/lib/craft/counter";
import { withSavedLength } from "@/lib/craft/measure-words";
import { CRAFT_CHECK_IDS_MAX, CRAFT_MAX_ROWS, LOWERING_RETIRED_TEXT, addRowsRefusal, raiseWhereText, setTotalRefusalText, type RowWord } from "@/lib/craft/actions";
import { reachRefusalText, undoRefusalText, type ReachPlan } from "@/lib/craft/counter";
import { counterRefusalText, inSittingText } from "@/lib/craft/measured";
import { LINE_WORDS_MAX, MEASURE_TEXT_MAX, REPEAT_LINES_MAX, STITCH_TYPE, carriedSide, periodOf, rowWords, suggestRepeat, type EarlierSection, type RepeatLine } from "@/lib/craft/section-edit";
import { chunks } from "@/lib/supabase/batch";
import { queueTaskStatusTransition } from "@/lib/task-status-transitions";

type Client = SupabaseClient<Database>;

/** A refusal with plain words; the route answers with this status, the reason and any extra fields. */
export class CraftWriteError extends Error {
  status: number;
  reason: string;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, reason: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status; this.reason = reason; this.extra = extra;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (message: string): never => { throw new CraftWriteError(400, message, "invalid"); };

function record(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) bad("Body must be a JSON object");
  return body as Record<string, unknown>;
}
function onlyKeys(body: Record<string, unknown>, allowed: string[]) {
  const extra = Object.keys(body).filter((key) => !allowed.includes(key));
  if (extra.length) bad(`Unknown fields: ${extra.join(", ")}`);
}
function uuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value)) bad(`${field} must be a UUID`);
  return (value as string).toLowerCase();
}
function int(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) bad(`${field} must be a whole number from ${min} to ${max}`);
  return value as number;
}
const optional = <T>(value: unknown, read: (v: unknown) => T): T | null => (value === undefined || value === null ? null : read(value));

/** The part, owned by the caller and in this project (single(): none = PGRST116 = 404). */
async function partIn(client: Client, userId: string, projectId: string, partId: string) {
  const { data, error } = await client.from("craft_parts").select("id, project_id, row_word, total_rows")
    .eq("user_id", userId).eq("project_id", projectId).eq("id", partId).single();
  if (error) throw error;
  return data;
}

/** 073 errors → plain refusals. Anything else is rethrown (a 500). */
function rpcFailure(error: { code?: string; message?: string }): never {
  const message = error.message ?? "Database error";
  switch (error.code) {
    case "22023": case "23514": case "22P02": case "23503": case "22003":
      throw new CraftWriteError(400, message, "invalid");
    case "42501":
      throw new CraftWriteError(403, "Not allowed", "forbidden");
    case "P0002":
      throw new CraftWriteError(404, "Craft project or part not found", "not_found");
    case "40001": case "40P01": case "55P03":
      throw new CraftWriteError(409, "Not saved: the rows were busy. Try again.", "busy");
    default:
      throw Object.assign(new Error(message), error);
  }
}

const view = (client: Client, userId: string, projectId: string) => loadCraftView(client, userId, projectId);
type RpcResult = { status: string; [key: string]: unknown };

const STALE_ROW = "Not saved: the count changed on another screen. The screen now shows the latest.";
/** 085: the old part-wide Fix count is retired (the route and craft_rows say the same words). */
export const FIX_RETIRED_TEXT = "Fix count works on one section now. Use Fix count… in the ⋯ menu. Nothing was changed.";

// ── Row done / Undo / Fix count / band close ─────────────────────────────────
/**
 * 084: a counter tap's one-time key (1–190 characters, fresh per tap; a retry sends the same one) and the place the screen
 * showed ({ section_key, done }).
 */
function clientKey(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 190) bad("client_key must be 1 to 190 characters");
  return (value as string).trim();
}
function screenPosition(value: unknown): { section_key: string; done: number } {
  const position = record(value);
  onlyKeys(position, ["section_key", "done"]);
  if (typeof position.section_key !== "string" || !/^[st]:[0-9a-f-]{36}$/i.test(position.section_key)) bad("position.section_key must be a section key");
  return { section_key: (position.section_key as string).toLowerCase(), done: int(position.done, "position.done", 0, 100_000) };
}

/**
 * POST /api/craft/[id]/row. 084: `next` (Next round / Row done) and `correct` (Fix count in the section: `to_row` is the
 * section's count) carry the tap's one-time `client_key` and the screen's `position`. The same key again answers the
 * first reply (`duplicate`); a second tap from the same screen, or one within 3 seconds, is `ignored` and counts nothing
 * (200, never an error); a position the server no longer has is 409 `stale` with the fresh view. 073/074's modes (done,
 * undo, undo_one, close) are unchanged. 085 (slice 2): the old part-wide Fix count (`fix`) is retired: refused 409
 * `fix_retired` in plain words before anything is read (085's craft_rows refuses it too). Fix count… is `correct`.
 */
export async function writeRows(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  if (body.mode === "next" || body.mode === "correct") return writeCount(client, userId, projectId, body);
  onlyKeys(body, ["part_id", "mode", "expected_row", "to_row", "segment_id"]);
  const mode = body.mode;
  // 085: retired before any read, whatever else the body says (nothing is changed).
  if (mode === "fix") throw new CraftWriteError(409, FIX_RETIRED_TEXT, "fix_retired");
  const partId = uuid(body.part_id, "part_id");
  // S3 (074) F2: undo_one is the Row done toast's Undo (exactly one row; refused when rows after it are ticked).
  if (mode !== "done" && mode !== "undo" && mode !== "undo_one" && mode !== "close") bad("mode must be next, correct, done, undo, undo_one or close");
  const expected = mode === "close" ? optional(body.expected_row, (v) => int(v, "expected_row", 1, 100_000)) : int(body.expected_row, "expected_row", 1, 100_000);
  const withRow = mode === "undo" || mode === "undo_one";
  const toRow = withRow ? int(body.to_row, "to_row", 1, 100_000) : null;
  if (!withRow && body.to_row !== undefined && body.to_row !== null) bad("to_row is only for undo and undo_one");
  const segmentId = mode === "close" ? uuid(body.segment_id, "segment_id") : null;
  if (mode !== "close" && body.segment_id !== undefined && body.segment_id !== null) bad("segment_id is only for close");
  await partIn(client, userId, projectId, partId);
  if (mode === "close" && segmentId) await notOpenMeasured(client, userId, partId, segmentId);
  const { data, error } = await client.rpc("craft_rows", {
    p_user_id: userId, p_part_id: partId, p_expected_row: expected as number, p_to_row: toRow as number, p_mode: mode as string,
    ...(segmentId ? { p_segment_id: segmentId } : {}),
  });
  if (error) rpcFailure(error);
  const result = data as RpcResult;
  const closed = result.closed as { task_id: string; from_status: string | null } | null | undefined;
  if (result.status === "ok" && closed?.from_status && closed.from_status !== "Done") {
    queueTaskStatusTransition(client, { userId, taskId: closed.task_id, fromStatus: closed.from_status as never, toStatus: "Done" });
  }
  const fresh = await view(client, userId, projectId);
  if (result.status === "stale") throw new CraftWriteError(409, mode === "undo_one"
    ? "Not undone: rows after it were counted since. Use Undo rows… to choose." : STALE_ROW, "stale", { result, view: fresh });
  if (result.status === "finished") throw new CraftWriteError(409, "Not saved: every row of this piece is already done.", "finished", { result, view: fresh });
  if (result.status === "open_rows") throw new CraftWriteError(409, "Not closed: a row of this section isn't done any more.", "open_rows", { result, view: fresh });
  // 084 fix round 1: a round of a reached measured section is never unticked here (its Undo Mark reached comes first).
  if (result.status === "refused") throw new CraftWriteError(409, typeof result.message === "string" ? result.message : "Not changed. Nothing was changed.", String(result.reason ?? "refused"), { result, view: fresh });
  return { result, view: fresh };
}

/** 084 (rule 8b): a measured section still open is never closed by Baseline, so its task is never marked Done here. */
async function notOpenMeasured(client: Client, userId: string, partId: string, segmentId: string) {
  const { data, error } = await client.from("craft_segments").select("id, kind, reached_at").eq("user_id", userId).eq("part_id", partId).eq("id", segmentId).maybeSingle();
  if (error) {
    if ((error as { code?: string }).code === "42703") return; // before 084: no measured sections
    rpcFailure(error);
  }
  const segment = data as { kind?: string; reached_at?: string | null } | null;
  if (segment?.kind === "measured" && !segment.reached_at) {
    throw new CraftWriteError(409, "Not closed: this section is measured and still open. Use Mark reached when it measures.", "open_measured");
  }
}

async function writeCount(client: Client, userId: string, projectId: string, body: Record<string, unknown>) {
  onlyKeys(body, ["part_id", "mode", "client_key", "position", "to_row"]);
  const partId = uuid(body.part_id, "part_id");
  const mode = body.mode as "next" | "correct";
  const key = clientKey(body.client_key);
  const position = screenPosition(body.position);
  const target = mode === "correct" ? int(body.to_row, "to_row", 0, 2000) : null;
  if (mode === "next" && body.to_row !== undefined && body.to_row !== null) bad("to_row is only for correct");
  const part = await partIn(client, userId, projectId, partId);
  const { data, error } = await client.rpc("craft_rows", {
    p_user_id: userId, p_part_id: partId, p_expected_row: null as unknown as number, p_to_row: target as number, p_mode: mode,
    p_client_key: key, p_position: position as unknown as Json,
  });
  if (error) {
    if (error.code === "23505") throw new CraftWriteError(409, "Not saved: this tap's key was already used on another piece.", "key_used");
    rpcFailure(error);
  }
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  // A repeat of a tap already counted, or a second tap of the same screen: nothing more is counted, and it isn't an error.
  if (result.status === "ok") return { result, view: fresh, duplicate: result.duplicate === true };
  if (result.status === "ignored") return { result, view: fresh, ignored: String(result.reason ?? "ignored") };
  // Fix round 1 (Codex P2-4): the section's own word (the view's), else the piece's.
  const word: RowWord = (fresh.parts.find((entry) => entry.id === partId)?.row_word ?? part.row_word) === "round" ? "round" : "row";
  if (result.status === "stale") throw new CraftWriteError(409, STALE_ROW, "stale", { result, view: fresh });
  if (result.status === "finished") throw new CraftWriteError(409, `Not saved: every ${word} of this piece is already done.`, "finished", { result, view: fresh });
  if (result.status === "refused" && result.reason === "past_end") {
    const rows = Number(result.rows ?? 0);
    throw new CraftWriteError(409, `Not saved: this section has ${rows} ${rows === 1 ? word : `${word}s`}. Fix count stays inside the section.`, "past_end", { result, view: fresh });
  }
  throw new CraftWriteError(409, "Not saved.", String(result.reason ?? result.status), { result, view: fresh });
}

// ── Timer ───────────────────────────────────────────────────────────────────
const TIMER_ACTIONS = ["start", "pause", "resume", "toggle", "discard", "adjust", "stopped_ago"] as const;
const TIMER_WORDS: Record<string, string> = {
  stale: "Not saved: the timer changed on another screen. The screen now shows it.",
  conflict: "Another project's timer has time that isn't saved yet.",
  new_day: "This session started on an earlier day.",
  none: "There is no timer running on this project.",
  not_running: "The timer isn't running.",
};
export async function writeTimer(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["action", "part_id", "minutes", "expected_version", "force", "sitting_started_at"]);
  if (!TIMER_ACTIONS.includes(body.action as (typeof TIMER_ACTIONS)[number])) bad(`action must be one of ${TIMER_ACTIONS.join(", ")}`);
  const partId = optional(body.part_id, (v) => uuid(v, "part_id"));
  const minutes = optional(body.minutes, (v) => int(v, "minutes", -1440, 1440));
  const version = optional(body.expected_version, (v) => int(v, "expected_version", 0, 2_000_000_000));
  if (body.force !== undefined && typeof body.force !== "boolean") bad("force must be true or false");
  const startedAt = optional(body.sitting_started_at, (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : bad("sitting_started_at must be a time")));
  if (partId) await partIn(client, userId, projectId, partId);
  if (startedAt) {
    // Versions start again at 1 with a new sitting, so the version alone can't tell it from the one the screen shows.
    const { data: now, error: failed } = await client.from("craft_timers").select("*").eq("user_id", userId).eq("project_id", projectId).maybeSingle();
    if (failed) throw failed;
    if (now && Date.parse(now.sitting_started_at) !== Date.parse(startedAt)) {
      throw new CraftWriteError(409, TIMER_WORDS.stale, "stale", { result: { status: "stale", timer: now }, view: await view(client, userId, projectId) });
    }
  }
  const { data, error } = await client.rpc("craft_timer", {
    p_user_id: userId, p_action: body.action as string, p_project_id: projectId,
    ...(partId ? { p_part_id: partId } : {}), ...(minutes !== null ? { p_minutes: minutes } : {}),
    ...(version !== null ? { p_expected_version: version } : {}), p_force: body.force === true,
  });
  if (error) rpcFailure(error);
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok") return { result, view: fresh };
  throw new CraftWriteError(409, TIMER_WORDS[result.status] ?? "Not saved.", result.status, { result, view: fresh });
}

// ── The quiet timer (085, rule 6) ───────────────────────────────────────────
const QUIET_ACTIONS = ["start", "pause", "settle", "switch"] as const;
/**
 * POST /api/craft/[id]/quiet-timer: { action: start | pause | settle | switch, client_key, part_id?, expected_version? }.
 * One call to 085's craft_timer_quiet: start (a running timer elsewhere, or a paused one, is saved first), pause (the
 * sitting is saved now, or cut at the last tap + break time), settle (saved only when past the break time; the screen
 * sends it on load and when it is visible again) and switch (this project was chosen in the app: a timer running on
 * another one is saved, and none starts here). `client_key` is the tap's one-time key: a retry sends the same
 * one and gets the first reply (`duplicate`). Replies `{ result, view }`: result.saved is the sitting saved (or null),
 * result.timer the timer (or null; it can be another project's), result.today_minutes this project's minutes today.
 * Pause with nothing running here is 200 with status `none`; a pause from an out-of-date screen is 409 `stale`.
 */
export async function writeQuietTimer(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["action", "client_key", "part_id", "expected_version"]);
  if (!QUIET_ACTIONS.includes(body.action as (typeof QUIET_ACTIONS)[number])) bad(`action must be one of ${QUIET_ACTIONS.join(", ")}`);
  if (typeof body.client_key !== "string" || !body.client_key.trim() || body.client_key.trim().length > 180) bad("client_key must be 1 to 180 characters");
  const key = (body.client_key as string).trim();
  const partId = optional(body.part_id, (v) => uuid(v, "part_id"));
  const version = optional(body.expected_version, (v) => int(v, "expected_version", 0, 2_000_000_000));
  if (partId) await partIn(client, userId, projectId, partId);
  else await craftProjectIn(client, userId, projectId);
  const { data, error } = await client.rpc("craft_timer_quiet", {
    p_user_id: userId, p_action: body.action as string, p_project_id: projectId, p_client_key: key,
    ...(partId ? { p_part_id: partId } : {}), ...(version !== null ? { p_expected_version: version } : {}),
  });
  if (error) {
    // Two identical retries at once: the sitting's key is taken by the other; the screen sends it again and gets that reply.
    if (error.code === "23505") throw new CraftWriteError(409, "Not saved: the timer was busy. Try again.", "busy");
    rpcFailure(error);
  }
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok" || result.status === "none") return { result, view: fresh, duplicate: result.duplicate === true };
  throw new CraftWriteError(409, result.status === "stale" ? "Not saved: the timer changed on another screen. The screen now shows it." : "Not saved.",
    String(result.status), { result, view: fresh });
}

// ── Row gauge (085) ─────────────────────────────────────────────────────────
/**
 * POST /api/craft/[id]/row-gauge: { rows_per_inch: number | null }. The project's row gauge (rows or rounds per inch,
 * more than 0 and at most 1000; null clears it), so a measured section's cue reads "about 16 in so far".
 */
export async function writeRowGauge(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["rows_per_inch"]);
  if (body.rows_per_inch === undefined) bad("rows_per_inch is required (a number, or null to clear it)");
  const gauge = body.rows_per_inch;
  if (gauge !== null && (typeof gauge !== "number" || !Number.isFinite(gauge) || gauge <= 0 || gauge > 1000)) bad("rows_per_inch must be more than 0 and at most 1000, or null");
  await craftProjectIn(client, userId, projectId);
  const { data, error } = await client.rpc("craft_set_row_gauge", { p_user_id: userId, p_project_id: projectId, p_rows_per_inch: gauge as number });
  if (error) rpcFailure(error);
  return { result: data as RpcResult, view: await view(client, userId, projectId) };
}

// ── Log sitting ─────────────────────────────────────────────────────────────
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export async function writeSitting(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["part_id", "use_timer", "timer_version", "minutes", "date", "started_at", "ended_at", "from_row", "to_row", "to_quarter", "expected_row", "note", "idempotency_key", "in_progress"]);
  const partId = uuid(body.part_id, "part_id");
  if (typeof body.use_timer !== "boolean") bad("use_timer must be true or false");
  const useTimer = body.use_timer as boolean;
  const timerVersion = useTimer ? int(body.timer_version, "timer_version", 0, 2_000_000_000) : null;
  const minutes = optional(body.minutes, (v) => int(v, "minutes", 1, 1440));
  if (!useTimer && minutes === null) bad("minutes are required without the timer");
  const date = optional(body.date, (v) => { if (typeof v !== "string" || !DATE.test(v)) bad("date must be YYYY-MM-DD"); return v as string; });
  const instant = (v: unknown, field: string) => { if (typeof v !== "string" || Number.isNaN(Date.parse(v)) || !/T/.test(v)) bad(`${field} must be an ISO time`); return new Date(v as string).toISOString(); };
  const startedAt = optional(body.started_at, (v) => instant(v, "started_at"));
  const endedAt = optional(body.ended_at, (v) => instant(v, "ended_at"));
  if (useTimer && (startedAt || endedAt || date)) bad("times and date come from the timer");
  const fromRow = optional(body.from_row, (v) => int(v, "from_row", 0, 100_000));
  if (!useTimer && fromRow === null) bad("from_row is required without the timer");
  const toRow = int(body.to_row, "to_row", 0, 100_000);
  const toQuarter = optional(body.to_quarter, (v) => int(v, "to_quarter", 0, 3)) ?? 0;
  const expected = int(body.expected_row, "expected_row", 1, 100_000);
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") bad("note must be text");
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length > 2000) bad("note must be 2000 characters or fewer");
  if (typeof body.idempotency_key !== "string" || !body.idempotency_key.trim() || body.idempotency_key.trim().length > 190) bad("idempotency_key must be 1 to 190 characters");
  const key = (body.idempotency_key as string).trim();
  if (body.in_progress !== undefined && typeof body.in_progress !== "boolean") bad("in_progress must be true or false");
  await partIn(client, userId, projectId, partId);
  // S3 (074): craft_save_sitting = 073's Log sitting plus "Partway through row N" (the next row linked in progress).
  const { data, error } = await client.rpc("craft_save_sitting", {
    p_user_id: userId, p_part_id: partId, p_use_timer: useTimer, p_timer_version: timerVersion as number, p_minutes: minutes as number,
    p_date: date as string, p_started_at: startedAt as string, p_ended_at: endedAt as string, p_from_row: fromRow as number,
    p_to_row: toRow, p_to_quarter: toQuarter, p_expected_row: expected, p_note: note || (null as unknown as string), p_idempotency_key: key,
    p_in_progress: body.in_progress === true,
  });
  if (error) {
    // Two identical retries at once: the loser's insert hits the source_ref index; answer with the winner.
    if (error.code === "23505") {
      const { data: found } = await client.from("work_sessions").select("id, project_id").eq("user_id", userId).eq("source_ref", `client:${key}`).maybeSingle();
      if (found && found.project_id === projectId) return { result: { status: "duplicate", session_id: found.id }, view: await view(client, userId, projectId), duplicate: true };
      throw new CraftWriteError(409, "This sitting key was already used for another project's sitting.", "key_used");
    }
    rpcFailure(error);
  }
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok") return { result, view: fresh, duplicate: false };
  if (result.status === "duplicate") return { result, view: fresh, duplicate: true };
  const words: Record<string, string> = {
    stale: STALE_ROW,
    stale_timer: "Not saved: the timer changed on another screen. Check the minutes and save again.",
    no_timer: "Not saved: there is no timer on this project any more. Type the minutes instead.",
  };
  throw new CraftWriteError(409, words[result.status] ?? "Not saved.", result.status, { result, view: fresh });
}

// ── Ripped back (S3, 074) ───────────────────────────────────────────────────
export async function writeFrog(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["part_id", "expected_row", "from_row", "to_row", "note", "exclude_session_ids", "idempotency_key"]);
  const partId = uuid(body.part_id, "part_id");
  const expected = int(body.expected_row, "expected_row", 1, 100_000);
  const fromRow = int(body.from_row, "from_row", 1, 100_000);
  const toRow = int(body.to_row, "to_row", 1, 100_000);
  if (toRow < fromRow) bad("to_row must be at least from_row");
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") bad("note must be text");
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if ([...note].length > 1000) bad("note must be 1000 characters or fewer");
  const raws = body.exclude_session_ids ?? [];
  if (!Array.isArray(raws) || raws.length > 500) bad("exclude_session_ids must be a list of sitting ids");
  const exclude = [...new Set((raws as unknown[]).map((v) => uuid(v, "exclude_session_ids[]")))];
  if (typeof body.idempotency_key !== "string" || !body.idempotency_key.trim() || body.idempotency_key.trim().length > 190) bad("idempotency_key must be 1 to 190 characters");
  await partIn(client, userId, projectId, partId);
  const { data, error } = await client.rpc("craft_frog", {
    p_user_id: userId, p_part_id: partId, p_expected_row: expected, p_from_row: fromRow, p_to_row: toRow,
    p_note: note || (null as unknown as string), p_exclude_session_ids: exclude, p_idempotency_key: (body.idempotency_key as string).trim(),
  });
  if (error) {
    if (error.code === "23505") throw new CraftWriteError(409, "This rip-back key was already used for another part.", "key_used");
    rpcFailure(error);
  }
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok") return { result, view: fresh, duplicate: false };
  if (result.status === "duplicate") return { result, view: fresh, duplicate: true };
  const words: Record<string, string> = {
    stale: STALE_ROW,
    other_part: "Not saved: the screen moved to another piece. Rip back on the piece the screen shows.",
  };
  // 084 fix round 1: a rip into a reached measured section is refused with the database's own sentence.
  if (result.status === "refused") throw new CraftWriteError(409, typeof result.message === "string" ? result.message : "Not saved. Nothing was changed.", String(result.reason ?? "refused"), { result, view: fresh });
  throw new CraftWriteError(409, words[result.status] ?? "Not saved.", result.status, { result, view: fresh });
}

// ── Change total rows/rounds ─────────────────────────────────────────────────
/**
 * 083 (rule 5): raise only. A total below the one the screen showed, or `how: "take_back"`, is refused here with
 * reason `lowering_retired` before any database call; 083's craft_set_total refuses any lowering the same way (a stale
 * screen that shows a higher total than the part has gets the database's refusal).
 */
export async function writeTotal(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["part_id", "total", "expected_total", "text", "work_type", "how"]);
  const partId = uuid(body.part_id, "part_id");
  const total = int(body.total, "total", 1, 2000);
  const expected = int(body.expected_total, "expected_total", 1, 100_000);
  if (body.how === "take_back" || total < expected) throw new CraftWriteError(400, LOWERING_RETIRED_TEXT, "lowering_retired");
  // S3 FR3: the pattern text and work type of rows Change total adds ("knit (US 7)", stockinette); none = the last row's type, a bare label.
  if (body.text !== undefined && body.text !== null && typeof body.text !== "string") bad("text must be text");
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if ([...text].length > 200) bad("text must be 200 characters or fewer");
  if (body.work_type !== undefined && body.work_type !== null && (typeof body.work_type !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(body.work_type))) bad("work_type must be a lowercase work type (letters, numbers, dashes)");
  const workType = typeof body.work_type === "string" ? body.work_type : null;
  // S3 FR4: where raised rows go ("after_row" = right after the part's last row, before a step after it; "after_steps" =
  // after that step). None = the default rules.
  if (body.how !== undefined && body.how !== null && !["after_row", "after_steps"].includes(body.how as string)) bad("how must be after_row or after_steps");
  const how = typeof body.how === "string" ? body.how : null;
  if (how && total <= expected) bad("after_row and after_steps only raise a total");
  const part = await partIn(client, userId, projectId, partId);
  const { data, error } = await client.rpc("craft_set_total", { p_user_id: userId, p_part_id: partId, p_total: total, p_expected_total: expected,
    ...(text ? { p_text: text } : {}), ...(workType ? { p_work_type: workType } : {}), ...(how ? { p_how: how } : {}) });
  if (error) rpcFailure(error);
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok") return { result, view: fresh };
  if (result.status === "stale") throw new CraftWriteError(409, "Not saved: the total changed on another screen. The screen now shows it.", "stale", { result, view: fresh });
  const word: RowWord = part.row_word === "round" ? "round" : "row";
  const reason = String(result.reason ?? "refused"), rows = (result.rows as number[] | undefined) ?? [];
  if (reason === "lowering_retired") throw new CraftWriteError(409, LOWERING_RETIRED_TEXT, reason, { result, view: fresh });
  // 084: a piece that ends in a measured section has no total to raise; it is knitted until it measures.
  if (reason === "measured") throw new CraftWriteError(409, `This piece ends in a measured section, so there's no total to change. Keep knitting and use Mark reached when it measures.`, reason, { result, view: fresh });
  // FR5: a raise with no `how` while a step follows the last row says to pick before or after it.
  const message = reason === "where" ? raiseWhereText(word, ((result.steps as string[] | undefined) ?? []), (result.after_row as number | undefined) ?? null)
    : setTotalRefusalText(word, { reason, rows, need: result.need as number | undefined });
  throw new CraftWriteError(409, message, reason, { result, view: fresh });
}

// ── Mark reached (083, rules 2 and 3) ────────────────────────────────────────
const FINGERPRINT = /^[0-9a-f]{64}$/;
function fingerprint(value: unknown): string {
  if (typeof value !== "string" || !FINGERPRINT.test(value)) bad("fingerprint must be the preview's fingerprint");
  return value as string;
}
async function craftProjectIn(client: Client, userId: string, projectId: string) {
  const craft = await client.from("craft_projects").select("project_id").eq("user_id", userId).eq("project_id", projectId).single();
  if (craft.error) throw craft.error;
}
/** The stored change, the caller's and in this project (none = PGRST116 = 404). */
async function changeIn(client: Client, userId: string, projectId: string, changeId: string, kind: "reached" | "relabel" | "numbers" | ("relabel" | "numbers")[]) {
  const { data, error } = await client.from("craft_counter_changes").select("id, kind, part_id, section_name").eq("user_id", userId).eq("project_id", projectId)
    .eq("id", changeId).in("kind", Array.isArray(kind) ? kind : [kind]).single();
  if (error) throw error;
  return data;
}

/**
 * POST /api/craft/[id]/reach. `preview` (part_id): what Mark reached would do, with its fingerprint; nothing is
 * written. `commit` (part_id, fingerprint): one 083 call that recomputes the plan under the part's lock and refuses
 * the whole change (409 stale) when anything differs from the preview; the same fingerprint again answers
 * `duplicate` and changes nothing. `undo` (change_id): reads only the stored change; refused (409) once later work
 * exists, nothing changed.
 */
export async function writeReach(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  const action = body.action;
  if (action === "preview") {
    onlyKeys(body, ["action", "part_id"]);
    const partId = uuid(body.part_id, "part_id");
    await partIn(client, userId, projectId, partId);
    const { data, error } = await client.rpc("craft_reach_preview", { p_user_id: userId, p_part_id: partId });
    if (error) rpcFailure(error);
    const plan = data as unknown as ReachPlan;
    const said = await savedLengthWords(client, userId, [plan.section?.segment_id]);
    return { result: plan.check ? { ...plan, check: { ...plan.check, text: said(plan.section?.segment_id, plan.check.text) } } : plan };
  }
  if (action === "commit") {
    onlyKeys(body, ["action", "part_id", "fingerprint"]);
    const partId = uuid(body.part_id, "part_id");
    const print = fingerprint(body.fingerprint);
    const part = await partIn(client, userId, projectId, partId);
    const { data, error } = await client.rpc("craft_reach", { p_user_id: userId, p_part_id: partId, p_fingerprint: print });
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    if (result.status === "duplicate") return { result, view: fresh, duplicate: true };
    const plan = result.plan as ReachPlan | undefined;
    if (result.status === "stale") {
      const why = plan && !plan.offered ? reachRefusalText(plan)
        : `Not saved: the ${part.row_word === "round" ? "rounds" : "rows"} changed on another screen. Nothing was changed; check the new preview.`;
      throw new CraftWriteError(409, why, "stale", { result, view: fresh });
    }
    throw new CraftWriteError(409, reachRefusalText(plan), String(result.reason ?? "refused"), { result, view: fresh });
  }
  if (action === "undo") {
    onlyKeys(body, ["action", "change_id"]);
    const changeId = uuid(body.change_id, "change_id");
    const change = await changeIn(client, userId, projectId, changeId, "reached");
    const { data, error } = await client.rpc("craft_reach_undo", { p_user_id: userId, p_change_id: changeId });
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    const word: RowWord = fresh.parts.find((entry) => entry.id === change.part_id)?.row_word === "row" ? "row" : "round";
    throw new CraftWriteError(409, undoRefusalText(result as Parameters<typeof undoRefusalText>[0], word, "reached"), String(result.reason ?? "refused"), { result, view: fresh });
  }
  return bad("action must be preview, commit or undo");
}

// ── Check round labels… (083, rules 4 and 4b), per section ───────────────────
/**
 * POST /api/craft/[id]/relabel. `preview`: the sections whose labels differ from their counted numbers, each with its two
 * opt-in choices (nothing written); `commit` (choices: [{ part_id, key, action: fix | keep, fingerprint }]): only the
 * sections chosen change, refused whole (409 stale) when any chosen section differs from the preview; `undo`
 * (change_id): one section's label fix or kept numbering, from the stored change.
 */
export async function writeRelabel(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  const action = body.action;
  if (action === "preview") {
    onlyKeys(body, ["action"]);
    await craftProjectIn(client, userId, projectId);
    const { data, error } = await client.rpc("craft_relabel_preview", { p_user_id: userId, p_project_id: projectId });
    if (error) rpcFailure(error);
    return { result: data as unknown as RpcResult };
  }
  if (action === "commit") {
    onlyKeys(body, ["action", "choices"]);
    const raws = body.choices;
    if (!Array.isArray(raws) || raws.length < 1 || raws.length > 200) bad("choices must be a list of 1 to 200 section choices");
    const choices = (raws as unknown[]).map((entry) => {
      const choice = record(entry);
      onlyKeys(choice, ["part_id", "key", "action", "fingerprint"]);
      if (typeof choice.key !== "string" || !/^[st]:[0-9a-f-]{36}$/.test(choice.key)) bad("key must be a section key");
      if (choice.action !== "fix" && choice.action !== "keep") bad("action must be fix or keep");
      return { part_id: uuid(choice.part_id, "part_id"), key: choice.key as string, action: choice.action as "fix" | "keep", fingerprint: fingerprint(choice.fingerprint) };
    });
    await craftProjectIn(client, userId, projectId);
    const { data, error } = await client.rpc("craft_relabel", { p_user_id: userId, p_project_id: projectId, p_choices: choices });
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    // Fix round 3: craft_relabel answers duplicate only when every chosen section is already applied exactly as asked (a
    // retry); one applied elsewhere beside a new one comes back stale (refused whole, with the fresh plan) below.
    if (result.status === "duplicate") return { result, view: fresh, duplicate: true };
    throw new CraftWriteError(409, "Not saved: a label or a section changed on another screen. Nothing was changed; check the new preview.", "stale", { result, view: fresh });
  }
  if (action === "undo") {
    onlyKeys(body, ["action", "change_id"]);
    const changeId = uuid(body.change_id, "change_id");
    const change = await changeIn(client, userId, projectId, changeId, ["relabel", "numbers"]);
    const { data, error } = await client.rpc("craft_relabel_undo", { p_user_id: userId, p_change_id: changeId });
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    const word: RowWord = fresh.parts.find((entry) => entry.id === change.part_id)?.row_word === "row" ? "row" : "round";
    throw new CraftWriteError(409, undoRefusalText(result as Parameters<typeof undoRefusalText>[0], word, change.kind === "numbers" ? "numbers" : "relabel"), String(result.reason ?? "refused"), { result, view: fresh });
  }
  return bad("action must be preview, commit or undo");
}

// ── Checks (S3 FR3) ──────────────────────────────────────────────────────────
/** Done on a check card (or Yes on Row done's "Not done yet"): ticks those plain checklist items, only if they're this project's checks. */
export async function writeCheck(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["item_ids"]);
  const raws = body.item_ids;
  // FR5 (Sol 2): "Mark all done" can send more than 50 (074's craft_check takes up to 500; the screen sends batches).
  if (!Array.isArray(raws) || raws.length < 1 || raws.length > CRAFT_CHECK_IDS_MAX) bad(`item_ids must be a list of 1 to ${CRAFT_CHECK_IDS_MAX} check ids`);
  const ids = [...new Set((raws as unknown[]).map((v) => uuid(v, "item_ids[]")))];
  const craft = await client.from("craft_projects").select("project_id").eq("user_id", userId).eq("project_id", projectId).single();
  if (craft.error) throw craft.error;
  const check = async (itemIds: string[]) => {
    const { data, error } = await client.rpc("craft_check", { p_user_id: userId, p_project_id: projectId, p_item_ids: itemIds });
    if (error) rpcFailure(error);
    return data as RpcResult;
  };
  let result = await check(ids);
  // 074 only takes a step on a task that already holds one of the project's rows. A measured section with no round saved
  // yet has none, and the screen shows the step before it ("Cast on 60"): that one is ticked here.
  const refused = result.status === "stale" && Array.isArray(result.not_checks) ? result.not_checks.map(String) : [];
  const tasks = refused.length ? await stepsAwaitingRows(client, userId, projectId, refused) : null;
  if (tasks) {
    const rest = ids.filter((id) => !refused.includes(id));
    result = rest.length ? await check(rest) : { status: "ok", project_id: projectId, ticked: [], already: [] };
    if (result.status === "ok") {
      // The write itself holds to what was checked: still a plain step, on one of those tasks.
      const ticked = await client.from("task_checklist_items").update({ is_done: true }).eq("user_id", userId).in("id", refused).in("task_id", tasks)
        .is("craft_part_id", null).eq("is_done", false).select("id");
      if (ticked.error) throw ticked.error;
      result = { ...result, ticked: [...(Array.isArray(result.ticked) ? result.ticked : []), ...ticked.data.map((item) => item.id)] };
      if (ticked.data.length < refused.length) {
        // Ticked already by someone else is fine; anything else changed under us.
        const left = await client.from("task_checklist_items").select("id").eq("user_id", userId).in("id", refused).in("task_id", tasks).is("craft_part_id", null).eq("is_done", true);
        if (left.error) throw left.error;
        if (left.data.length < refused.length) result = { ...result, status: "stale" };
      }
    }
  }
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok") return { result, view: fresh };
  throw new CraftWriteError(409, "Not saved: that check changed on another screen. The screen now shows the latest.", String(result.status), { result, view: fresh });
}

/**
 * The tasks of these items when every one is a plain step on a measured section's task of this project that holds no round
 * yet, and none is a count check's "Count …" (074 keeps that for the count's own Confirm); else null.
 */
async function stepsAwaitingRows(client: Client, userId: string, projectId: string, ids: string[]): Promise<string[] | null> {
  const items = await client.from("task_checklist_items").select("id, task_id, text").eq("user_id", userId).in("id", ids).is("craft_part_id", null);
  if (items.error) throw items.error;
  if (items.data.length !== ids.length) return null;
  const tasks = [...new Set(items.data.map((item) => item.task_id))];
  const parts = await client.from("craft_parts").select("id").eq("user_id", userId).eq("project_id", projectId);
  if (parts.error) throw parts.error;
  const partIds = parts.data.map((part) => part.id);
  if (!partIds.length) return null;
  const [segments, rows, counted] = await Promise.all([
    client.from("craft_segments").select("task_id").eq("user_id", userId).eq("kind", "measured").in("task_id", tasks).in("part_id", partIds),
    client.from("task_checklist_items").select("task_id").eq("user_id", userId).in("task_id", tasks).in("craft_part_id", partIds).limit(1),
    client.from("craft_segments").select("task_id").eq("user_id", userId).eq("close_check", true).in("task_id", tasks),
  ]);
  if (segments.error) throw segments.error;
  if (rows.error) throw rows.error;
  if (counted.error) throw counted.error;
  const measured = new Set(segments.data.map((segment) => segment.task_id)), checked = new Set(counted.data.map((segment) => segment.task_id));
  if (items.data.some((item) => checked.has(item.task_id) && /^\s*count/i.test(item.text))) return null;
  return !rows.data.length && tasks.every((task) => measured.has(task)) ? tasks : null;
}

/** A preview that quotes a section's measuring step says its saved length, as the counter does. Nothing is written. */
async function savedLengthWords(client: Client, userId: string, segmentIds: (string | null | undefined)[]) {
  const ids = segmentIds.filter((id): id is string => Boolean(id));
  if (!ids.length) return (_: string | null | undefined, line: string) => line;
  const [segments, recorded] = await Promise.all([
    client.from("craft_segments").select("id, measure_text, measure_amount, measure_unit").eq("user_id", userId).in("id", ids),
    recordedChecks(client, userId, ids),
  ]);
  if (segments.error && !["42703", "PGRST204"].includes(segments.error.code ?? "")) throw segments.error;
  return (segmentId: string | null | undefined, line: string) => {
    const segment = segments.data?.find((entry) => entry.id === segmentId);
    return segment ? stepWithLength(line, recorded.find((entry) => entry.segment_id === segmentId)?.text, segment) : line;
  };
}

// ── Work on this part (S3 FR3) ──────────────────────────────────────────────
export async function writePart(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["part_id", "expected_part_id"]);
  const partId = uuid(body.part_id, "part_id");
  const expected = optional(body.expected_part_id, (v) => uuid(v, "expected_part_id"));
  await partIn(client, userId, projectId, partId);
  const { data, error } = await client.rpc("craft_pick_part", { p_user_id: userId, p_part_id: partId, p_expected_part_id: expected as string });
  if (error) rpcFailure(error);
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok") return { result, view: fresh };
  const words: Record<string, string> = {
    stale: "Not saved: the screen's piece changed on another screen. The screen now shows it.",
    finished: "Every row of that piece is done. Change total… adds rows to it.",
  };
  throw new CraftWriteError(409, words[result.status] ?? "Not saved.", result.status, { result, view: fresh });
}

// ── Notes ───────────────────────────────────────────────────────────────────
export async function writeNote(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["part_id", "row", "text"]);
  const partId = optional(body.part_id, (v) => uuid(v, "part_id"));
  const row = optional(body.row, (v) => int(v, "row", 1, 100_000));
  if (row !== null && partId === null) bad("a row note needs part_id");
  if (typeof body.text !== "string" || !body.text.trim()) bad("text is required");
  const text = (body.text as string).trim();
  if ([...text].length > 1000) bad("text must be 1000 characters or fewer");
  // The craft project row is the 404 for a project that isn't on the craft screen.
  const craft = await client.from("craft_projects").select("project_id").eq("user_id", userId).eq("project_id", projectId).single();
  if (craft.error) throw craft.error;
  if (partId) await partIn(client, userId, projectId, partId);
  const { data, error } = await client.from("craft_notes").insert({ user_id: userId, project_id: projectId, part_id: partId, row, text })
    .select("id, part_id, row, text, created_at, session_id").single();
  if (error) rpcFailure(error);
  return { note: data, view: await view(client, userId, projectId) };
}

export async function deleteNote(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["id"]);
  const id = uuid(body.id, "id");
  const { data, error } = await client.from("craft_notes").delete().eq("user_id", userId).eq("project_id", projectId).eq("id", id).select("id").single();
  if (error) throw error;
  return { deleted: data.id, view: await view(client, userId, projectId) };
}

// ── Craft estimates E3: add rows to a sitting already logged ─────────────────
const rowList = (detail: string | undefined) => (detail ?? "").split(",").map((v) => Number(v.trim())).filter((n) => Number.isInteger(n) && n > 0);
/**
 * POST /api/craft/[id]/sitting-rows { session_id, part_id, expected_row, from_row, to_row }: rows from–to of the part
 * become finished rows of a sitting already logged in this project, in ONE call to migration 076's
 * `craft_add_sitting_rows` (one transaction): it locks the sitting, the project's tasks, the part and the rows,
 * refuses (raises, nothing written) a changed count, rows another sitting finished and unticked rows before them,
 * then ticks the unticked ones and links them through work_session_update. The sitting's minutes, date, task and
 * left-out flag are never sent. Refusals keep the words and codes the sheet shows (`addRowsRefusal`).
 */
export async function writeSittingRows(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["session_id", "part_id", "expected_row", "from_row", "to_row"]);
  const sessionId = uuid(body.session_id, "session_id");
  const partId = uuid(body.part_id, "part_id");
  const expected = int(body.expected_row, "expected_row", 1, 100_000);
  const fromRow = int(body.from_row, "from_row", 1, 100_000);
  const toRow = int(body.to_row, "to_row", 1, 100_000);
  if (toRow < fromRow) bad("to_row must be at least from_row");
  if (toRow - fromRow + 1 > CRAFT_MAX_ROWS) bad(`At most ${CRAFT_MAX_ROWS} rows at a time`);
  const part = await partIn(client, userId, projectId, partId);
  const word: RowWord = part.row_word === "round" ? "round" : "row";
  const { data, error } = await client.rpc("craft_add_sitting_rows", {
    p_user_id: userId, p_project_id: projectId, p_session_id: sessionId, p_part_id: partId,
    p_expected_row: expected, p_from_row: fromRow, p_to_row: toRow,
  });
  if (error) {
    if (error.code === "MC076") {
      const rows = rowList(error.details);
      if (error.message === "stale") throw new CraftWriteError(409, STALE_ROW, "stale", { result: { status: "stale", current_row: rows[0] ?? null }, view: await view(client, userId, projectId) });
      const plan = { rows: error.message === "no_rows" ? [] : [fromRow], tick: [], add: [], in_sitting: error.message === "in_sitting" ? rows : [], earlier: error.message === "earlier" ? rows : [] };
      const reason = error.message === "no_rows" ? "no_rows" : error.message === "in_sitting" ? "in_sitting" : "earlier";
      throw new CraftWriteError(reason === "no_rows" ? 400 : 409, `Not saved: ${addRowsRefusal(word, plan, fromRow, toRow)}`, reason, { rows });
    }
    if (error.code === "P0002" && /SITTING/.test(error.message ?? "")) throw new CraftWriteError(404, "Sitting not found in this project", "not_found");
    rpcFailure(error);
  }
  return { result: data as RpcResult, view: await view(client, userId, projectId) };
}

// ── A section's structure (084, rule 12): craft_section for assistants ───────
/** What a preview of the counter needs beside the structure: the piece's stitch count, and the side carried in. */
async function sectionSurroundings(client: Client, userId: string, partId: string, segmentId: string) {
  const [part, segments] = await Promise.all([
    client.from("craft_parts").select("stitch_count").eq("id", partId).eq("user_id", userId).single(),
    client.from("craft_segments").select("id, flat, start_side, kind, reached_count, from_row, to_row, sort_order").eq("user_id", userId).eq("part_id", partId)
      .order("sort_order").order("from_row").order("id"),
  ]);
  if (part.error) throw part.error;
  if (segments.error) throw segments.error;
  const at = segments.data.findIndex((entry) => entry.id === segmentId);
  const earlier = await Promise.all(segments.data.slice(0, Math.max(at, 0)).map(async (entry): Promise<EarlierSection> => {
    let rows = entry.kind === "measured" ? entry.reached_count : null;
    if (entry.flat && rows === null) {
      const counted = await client.from("task_checklist_items").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("craft_part_id", partId)
        .gte("craft_row", entry.from_row).lte("craft_row", entry.to_row);
      if (counted.error) throw counted.error;
      rows = counted.count;
    }
    return { flat: entry.flat, start_side: entry.start_side === "rs" || entry.start_side === "ws" ? entry.start_side : null, rows: rows ?? 0 };
  }));
  return { part_stitches: part.data.stitch_count, carried_side: carriedSide(earlier) };
}

/**
 * POST /api/craft/[id]/section (the craft_section MCP tool). `read` (segment_id): the section's word, flat / side,
 * fixed or measured, measurement, estimate, repeat lines and shaping, with what the counter shows now and a
 * fingerprint; `preview` (segment_id, changes): before and after, nothing written; `commit` (segment_id, changes,
 * fingerprint): writes it, refused whole (409 stale) if the section changed since the preview. A section that still
 * lists rounds not knitted becomes measured only through Convert this project…; a measured one goes back to listed
 * rounds only through Switch back (both keep every round knitted). A length saved where the words wouldn't show it was set
 * brings its words along (withSavedLength), in the preview and the commit alike, whoever sends it; `undo` (the editor's
 * Undo) puts words and length back exactly as sent.
 */
export async function writeSection(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  const action = body.action;
  if (action !== "read" && action !== "preview" && action !== "commit") return bad("action must be read, preview or commit");
  onlyKeys(body, action === "read" ? ["action", "segment_id"] : action === "preview" ? ["action", "segment_id", "changes", "undo"] : ["action", "segment_id", "changes", "fingerprint", "done", "undo"]);
  if (body.undo !== undefined && typeof body.undo !== "boolean") return bad("undo must be true or false");
  const segmentId = uuid(body.segment_id, "segment_id");
  const { data: seg, error: segError } = await client.from("craft_segments").select("id, part_id, measure_text, measure_amount, measure_unit").eq("id", segmentId).eq("user_id", userId).maybeSingle();
  if (segError) rpcFailure(segError);
  if (!seg) throw new CraftWriteError(404, "Craft section not found", "not_found");
  await partIn(client, userId, projectId, seg.part_id);
  const sent = (action === "read" ? null : body.changes) as Record<string, unknown> | null;
  if (action !== "read" && (!sent || typeof sent !== "object" || Array.isArray(sent))) return bad("changes must be an object");
  // Worked out from the section as it is now; one changed since the preview is refused by the commit's fingerprint.
  const changes = sent && body.undo !== true ? withSavedLength(seg, sent) : sent;
  const words = changes?.measure_text;
  if (typeof words === "string" && words !== sent?.measure_text && words.length > MEASURE_TEXT_MAX) {
    throw new CraftWriteError(400, "Not saved: Where to measure is too long to show the new length with it. Shorten those words, then try again.", "invalid");
  }
  const print = action === "commit" ? fingerprint(body.fingerprint) : null;
  // The completed count the preview was drawn from. The fingerprint doesn't cover it (a round counted since adds a ticked
  // row), so it is read again right before the commit.
  const done = action === "commit" ? optional(body.done, (v) => int(v, "done", 0, 100_000)) : null;
  if (done !== null && done !== undefined) {
    const now = await client.rpc("craft_section_structure", { p_user_id: userId, p_segment_id: segmentId, p_action: "read", p_changes: null as unknown as Json, p_fingerprint: null as unknown as string });
    if (now.error) rpcFailure(now.error);
    const reading = now.data as RpcResult;
    if (reading.status === "ok" && (reading.facts as { done?: number } | undefined)?.done !== done) {
      throw new CraftWriteError(409, "Not saved: your count changed since the preview. Nothing was changed; preview again.", "stale", { result: { status: "stale", segment_id: segmentId } });
    }
  }
  const { data, error } = await client.rpc("craft_section_structure", {
    p_user_id: userId, p_segment_id: segmentId, p_action: action, p_changes: changes as Json, p_fingerprint: print as string,
  });
  if (error) rpcFailure(error);
  const result = data as RpcResult;
  if (result.status === "ok") return { result: action === "read" ? { ...result, ...(await sectionSurroundings(client, userId, seg.part_id, segmentId)) } : result };
  if (result.status === "invalid") throw new CraftWriteError(400, ((result.errors as string[]) ?? []).join("; ") || "Invalid change", "invalid", { result });
  if (result.status === "stale") throw new CraftWriteError(409, "Not saved: the section changed since the preview. Nothing was changed; preview again.", "stale", { result });
  throw new CraftWriteError(409, String(result.message ?? "Not saved."), String(result.reason ?? "refused"), { result });
}

// ── 084: Mark reached on a measured section, and its Undo ────────────────────
/** The change, the caller's and in this project, of one of 084's kinds (none = PGRST116 = 404). */
async function change084In(client: Client, userId: string, projectId: string, changeId: string, kind: "mark_reached" | "raise" | "switch_back") {
  const { data, error } = await client.from("craft_counter_changes").select("id, kind, part_id, section_name").eq("user_id", userId).eq("project_id", projectId)
    .eq("id", changeId).eq("kind", kind).single();
  if (error) throw error;
  return data;
}
const wordOf = (fresh: Awaited<ReturnType<typeof view>>, partId: string | null): RowWord => (fresh.parts.find((entry) => entry.id === partId)?.row_word === "row" ? "row" : "round");

/**
 * POST /api/craft/[id]/reached. `mark` (part_id, segment_id, confirm?): Mark reached on a measured section. With shaping
 * left it answers `needs_confirm` first ("One decrease remaining. …") and changes nothing; `confirm: true` is Finish anyway.
 * The count stays, the measuring step is ticked, the piece moves on. `undo` (change_id): back to the same count, refused
 * once anything was knitted after it.
 */
export async function writeReached(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  if (body.action === "mark") {
    onlyKeys(body, ["action", "part_id", "segment_id", "confirm"]);
    const partId = uuid(body.part_id, "part_id"), segmentId = uuid(body.segment_id, "segment_id");
    if (body.confirm !== undefined && typeof body.confirm !== "boolean") bad("confirm must be true or false");
    await partIn(client, userId, projectId, partId);
    const { data, error } = await client.rpc("craft_mark_reached", { p_user_id: userId, p_part_id: partId, p_segment_id: segmentId, p_confirm: body.confirm === true });
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    if (result.status === "needs_confirm") return { result };
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    const word = wordOf(fresh, partId);
    throw new CraftWriteError(409, result.reason === "in_sitting" ? inSittingText(fresh, result as never, word) : counterRefusalText(result as never, word, "reached"), String(result.reason ?? "refused"), { result, view: fresh });
  }
  if (body.action === "undo") {
    onlyKeys(body, ["action", "change_id"]);
    const changeId = uuid(body.change_id, "change_id");
    const change = await change084In(client, userId, projectId, changeId, "mark_reached");
    const { data, error } = await client.rpc("craft_unreach", { p_user_id: userId, p_change_id: changeId });
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    throw new CraftWriteError(409, counterRefusalText(result as never, wordOf(fresh, change.part_id), "reached"), String(result.reason ?? "refused"), { result, view: fresh });
  }
  return bad("action must be mark or undo");
}

// ── 084: Convert this project… (rule 2) ──────────────────────────────────────
type ConvertEntry = { key: string; offered?: boolean; first_row?: number; section_first_row?: number; rows?: { id: string; row: number; text: string }[]; row_word?: string };
type ConvertReply = RpcResult & { sections: ConvertEntry[] };

/**
 * Each offered section also says which lines its repeat has (F2: a repeat of 2 or more rows was saved as its last row's
 * words only). Where the knitter hasn't moved the stretch's start and the section lists other rows before it, the whole
 * list is looked at (suggestRepeat) and the stretch may start earlier. Nothing is converted by this.
 */
async function convertPreviewOf(client: Client, userId: string, projectId: string, given: Record<string, number> | null) {
  const read = async (first: Record<string, number> | null) => {
    const { data, error } = await client.rpc("craft_convert_preview", { p_user_id: userId, p_project_id: projectId, ...(first && Object.keys(first).length ? { p_first: first as Json } : {}) });
    if (error) rpcFailure(error);
    return data as unknown as ConvertReply;
  };
  let plan = await read(given);
  const open = (plan.sections ?? []).filter((entry) => entry.offered && given?.[entry.key] === undefined && entry.section_first_row !== entry.first_row);
  if (open.length) {
    const whole = await read({ ...given, ...Object.fromEntries(open.map((entry) => [entry.key, entry.section_first_row as number])) });
    const moved: Record<string, number> = {};
    for (const entry of open) {
      const all = whole.sections.find((other) => other.key === entry.key);
      if (!all?.offered || !all.rows) continue;
      const pick = suggestRepeat(all.rows, entry.first_row as number);
      if (pick.first_row !== entry.first_row) moved[entry.key] = pick.first_row;
    }
    if (Object.keys(moved).length) plan = await read({ ...given, ...moved });
  }
  const offered = (plan.sections ?? []).filter((entry) => entry.offered && entry.rows?.length);
  if (!offered.length) return plan;
  const ids = offered.flatMap((entry) => entry.rows!.map((row) => row.id));
  const types = new Map<string, string | null>();
  for (const batch of chunks(ids)) {
    const { data, error } = await client.from("task_checklist_items").select("id, work_type").eq("user_id", userId).in("id", batch);
    if (error) throw error;
    for (const item of data) types.set(item.id, item.work_type && STITCH_TYPE.test(item.work_type) ? item.work_type : null);
  }
  return { ...plan, sections: plan.sections.map((entry) => {
    if (!entry.offered || !entry.rows?.length) return entry;
    const size = periodOf(entry.rows.map((row) => row.text));
    // One row keeps the last one's words and type, as craft_convert writes it; a longer repeat starts at its first row.
    const taken = size > 1 && size <= REPEAT_LINES_MAX ? entry.rows.slice(0, size) : entry.rows.slice(-1);
    const fallback = entry.row_word === "round" ? "Round" : "Row";
    const lines: RepeatLine[] = taken.map((row) => ({ words: (rowWords(row.text) || fallback).slice(0, LINE_WORDS_MAX), stitch_type: types.get(row.id) ?? null, stitch_change: 0 }));
    return { ...entry, repeat: { lines, rows: entry.rows.length } };
  }) };
}

function repeatLines(value: unknown): RepeatLine[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > REPEAT_LINES_MAX) bad(`lines must be a list of 1 to ${REPEAT_LINES_MAX}`);
  return (value as unknown[]).map((entry) => {
    const line = record(entry);
    onlyKeys(line, ["words", "stitch_type", "stitch_change"]);
    const words = typeof line.words === "string" ? line.words.trim() : "";
    if (!words || words.length > LINE_WORDS_MAX) bad(`Each line needs words, up to ${LINE_WORDS_MAX} characters`);
    if (line.stitch_type !== undefined && line.stitch_type !== null && (typeof line.stitch_type !== "string" || !STITCH_TYPE.test(line.stitch_type))) bad("stitch_type must be a stitch type name");
    return { words, stitch_type: (line.stitch_type as string | null | undefined) ?? null, stitch_change: line.stitch_change === undefined ? 0 : int(line.stitch_change, "stitch_change", -1000, 1000) };
  });
}

/**
 * POST /api/craft/[id]/convert. `preview` (first?: { "<section key>": first_row }): every section's stretch that would become
 * a measured repeat, exactly, with its repeat's lines and fingerprint; nothing is written. `commit` (choices: [{ part_id,
 * key, first_row?, fingerprint, lines?, estimate_repeats? }]): only the chosen sections change, refused whole (409 stale)
 * when any differs from its preview. Lines and an estimate are saved with the conversion (087) or nothing is.
 */
export async function writeConvert(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  const firsts = (value: unknown) => {
    if (value === undefined || value === null) return null;
    const map = record(value);
    const keys = Object.keys(map);
    if (keys.length > 200) bad("first may name at most 200 sections");
    for (const key of keys) { if (!/^[st]:[0-9a-f-]{36}$/i.test(key)) bad("first must map section keys to a first row"); int(map[key], "first row", 1, 100_000); }
    return map as Record<string, number>;
  };
  if (body.action === "preview") {
    onlyKeys(body, ["action", "first"]);
    const first = firsts(body.first);
    await craftProjectIn(client, userId, projectId);
    return { result: await convertPreviewOf(client, userId, projectId, first) as unknown as RpcResult };
  }
  if (body.action === "commit") {
    onlyKeys(body, ["action", "choices"]);
    const raws = body.choices;
    if (!Array.isArray(raws) || raws.length < 1 || raws.length > 200) bad("choices must be a list of 1 to 200 sections");
    const choices = (raws as unknown[]).map((entry) => {
      const choice = record(entry);
      onlyKeys(choice, ["part_id", "key", "first_row", "fingerprint", "lines", "estimate_repeats"]);
      if (typeof choice.key !== "string" || !/^[st]:[0-9a-f-]{36}$/i.test(choice.key)) bad("key must be a section key");
      return { part_id: uuid(choice.part_id, "part_id"), key: (choice.key as string).toLowerCase(), fingerprint: fingerprint(choice.fingerprint),
        ...(choice.first_row !== undefined && choice.first_row !== null ? { first_row: int(choice.first_row, "first_row", 1, 100_000) } : {}),
        ...(choice.lines !== undefined ? { lines: repeatLines(choice.lines) } : {}),
        ...(choice.estimate_repeats !== undefined ? { estimate_repeats: optional(choice.estimate_repeats, (v) => int(v, "estimate_repeats", 0, 2000)) } : {}) };
    });
    await craftProjectIn(client, userId, projectId);
    const withLines = choices.some((choice) => "lines" in choice || "estimate_repeats" in choice);
    const { data, error } = await client.rpc(withLines ? "craft_convert_lines" : "craft_convert", { p_user_id: userId, p_project_id: projectId, p_choices: choices as unknown as Json });
    // PGRST202: the database doesn't have craft_convert_lines yet (the minutes between the app and 087).
    if (error?.code === "PGRST202") throw new CraftWriteError(409, "Not converted: saving the repeat’s lines isn’t available yet. Nothing was changed; try again later.", "not_ready");
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    if (result.status === "stale") throw new CraftWriteError(409, "Not converted: a section changed since the preview. Nothing was changed; check the new preview.", "stale", { result, view: fresh });
    throw new CraftWriteError(409, "Not converted: that section can't be converted any more. Nothing was changed; check the new preview.", String(result.reason ?? "refused"), { result, view: fresh });
  }
  return bad("action must be preview or commit");
}

// ── 084: Switch back to listed rounds… ───────────────────────────────────────
/** Each completed section with its repeat length and word, so its reached count reads in repeats and rows. */
async function withRepeats(client: Client, userId: string, plan: RpcResult): Promise<RpcResult> {
  const completed = (plan as { completed?: { segment_id?: string; part_id?: string }[] }).completed ?? [];
  const ids = completed.flatMap((entry) => entry.segment_id ?? []);
  if (!ids.length) return plan;
  const [segments, parts] = await Promise.all([
    client.from("craft_segments").select("id, repeat_rows, row_word").eq("user_id", userId).in("id", ids),
    client.from("craft_parts").select("id, row_word").eq("user_id", userId).in("id", completed.flatMap((entry) => entry.part_id ?? [])),
  ]);
  if (segments.error) throw segments.error;
  if (parts.error) throw parts.error;
  return { ...plan, completed: completed.map((entry) => {
    const own = segments.data.find((segment) => segment.id === entry.segment_id);
    return { ...entry, repeat_rows: own?.repeat_rows ?? 1, row_word: own?.row_word ?? parts.data.find((part) => part.id === entry.part_id)?.row_word ?? null };
  }) } as RpcResult;
}

/**
 * POST /api/craft/[id]/switch-back. `preview`: the open converted sections and the rounds that would be listed again after
 * the last knitted one; `commit` (fingerprint): exactly that, refused whole (409 stale) if anything changed; `undo`
 * (change_id): takes those listed rounds out again while none is touched. Rows knitted, ticks and sittings never change.
 */
export async function writeSwitchBack(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  if (body.action === "preview") {
    onlyKeys(body, ["action"]);
    await craftProjectIn(client, userId, projectId);
    const { data, error } = await client.rpc("craft_switch_back_preview", { p_user_id: userId, p_project_id: projectId });
    if (error) rpcFailure(error);
    const plan = await withRepeats(client, userId, data as unknown as RpcResult);
    type Quoted = { segment_id?: string; check?: { id: string; text: string } | null; summary?: string };
    const sections = ((plan as { sections?: Quoted[] }).sections ?? []);
    const said = await savedLengthWords(client, userId, sections.map((section) => section.segment_id));
    return { result: { ...plan, sections: sections.map((section) => {
      if (!section.check) return section;
      const text = said(section.segment_id, section.check.text);
      return { ...section, check: { ...section.check, text }, ...(section.summary ? { summary: section.summary.replace(section.check.text, () => text) } : {}) };
    }) } as RpcResult };
  }
  if (body.action === "commit") {
    onlyKeys(body, ["action", "fingerprint"]);
    const print = fingerprint(body.fingerprint);
    await craftProjectIn(client, userId, projectId);
    const { data, error } = await client.rpc("craft_switch_back", { p_user_id: userId, p_project_id: projectId, p_fingerprint: print });
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    if (result.status === "stale") throw new CraftWriteError(409, "Not switched back: a section changed since the preview. Nothing was changed; check the new preview.", "stale", { result, view: fresh });
    throw new CraftWriteError(409, "Nothing to switch back: every converted section is completed or already listed. Nothing was changed.", String(result.reason ?? "refused"), { result, view: fresh });
  }
  if (body.action === "undo") {
    onlyKeys(body, ["action", "change_id"]);
    const changeId = uuid(body.change_id, "change_id");
    const change = await change084In(client, userId, projectId, changeId, "switch_back");
    const { data, error } = await client.rpc("craft_switch_back_undo", { p_user_id: userId, p_change_id: changeId });
    if (error) rpcFailure(error);
    const result = data as RpcResult;
    const fresh = await view(client, userId, projectId);
    if (result.status === "ok") return { result, view: fresh };
    throw new CraftWriteError(409, counterRefusalText(result as never, wordOf(fresh, change.part_id), "switch_back"), String(result.reason ?? "refused"), { result, view: fresh });
  }
  return bad("action must be preview, commit or undo");
}

// ── 084 (follow-up 2): Undo of the most recent raise ─────────────────────────
/**
 * POST /api/craft/[id]/raise-undo. `preview` (change_id): exactly the rows that raise added, and whether they can go (none
 * ticked, sat or edited); `commit` (change_id, fingerprint): removes only those rows, refused (409 stale) when anything
 * changed since the preview (another screen).
 */
export async function writeRaiseUndo(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  if (body.action !== "preview" && body.action !== "commit") return bad("action must be preview or commit");
  onlyKeys(body, body.action === "preview" ? ["action", "change_id"] : ["action", "change_id", "fingerprint"]);
  const changeId = uuid(body.change_id, "change_id");
  const change = await change084In(client, userId, projectId, changeId, "raise");
  if (body.action === "preview") {
    const { data, error } = await client.rpc("craft_raise_undo_preview", { p_user_id: userId, p_change_id: changeId });
    if (error) rpcFailure(error);
    return { result: data as unknown as RpcResult };
  }
  const print = fingerprint(body.fingerprint);
  const { data, error } = await client.rpc("craft_raise_undo", { p_user_id: userId, p_change_id: changeId, p_fingerprint: print });
  if (error) rpcFailure(error);
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok") return { result, view: fresh };
  const word = wordOf(fresh, change.part_id);
  if (result.status === "stale") throw new CraftWriteError(409, `Not undone: the added ${word}s changed on another screen. Nothing was changed; check again.`, "stale", { result, view: fresh });
  throw new CraftWriteError(409, counterRefusalText(result as never, word, "raise"), String(result.reason ?? "refused"), { result, view: fresh });
}

// ── 084: Match (a reference only), Add back, break time ──────────────────────
/** POST /api/craft/[id]/match. `match` (segment_id, match_segment_id) / `unmatch` (segment_id): a reference only, never a count. */
export async function writeMatch(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  if (body.action !== "match" && body.action !== "unmatch") return bad("action must be match or unmatch");
  onlyKeys(body, body.action === "match" ? ["action", "segment_id", "match_segment_id"] : ["action", "segment_id"]);
  const segmentId = uuid(body.segment_id, "segment_id");
  const { data: seg, error: segError } = await client.from("craft_segments").select("id, part_id").eq("id", segmentId).eq("user_id", userId).maybeSingle();
  if (segError) rpcFailure(segError);
  if (!seg) throw new CraftWriteError(404, "Craft section not found", "not_found");
  await partIn(client, userId, projectId, seg.part_id);
  const { data, error } = body.action === "match"
    ? await client.rpc("craft_match", { p_user_id: userId, p_segment_id: segmentId, p_match_segment_id: uuid(body.match_segment_id, "match_segment_id") })
    : await client.rpc("craft_unmatch", { p_user_id: userId, p_segment_id: segmentId });
  if (error) rpcFailure(error);
  const result = data as RpcResult;
  const fresh = await view(client, userId, projectId);
  if (result.status === "ok") return { result, view: fresh };
  throw new CraftWriteError(409, "Not matched: that section isn't the same section of the matching piece. Nothing was changed.", String(result.reason ?? "refused"), { result, view: fresh });
}

/** POST /api/craft/[id]/add-back. `add` (session_id): the minutes the timer cut go back on that sitting; `undo` (change_id). */
export async function writeAddBack(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  if (body.action !== "add" && body.action !== "undo") return bad("action must be add or undo");
  onlyKeys(body, body.action === "add" ? ["action", "session_id"] : ["action", "change_id"]);
  await craftProjectIn(client, userId, projectId);
  let data: unknown, error: { code?: string; message?: string } | null;
  if (body.action === "add") {
    const sessionId = uuid(body.session_id, "session_id");
    const owned = await client.from("work_sessions").select("id").eq("user_id", userId).eq("project_id", projectId).eq("id", sessionId).single();
    if (owned.error) throw owned.error;
    ({ data, error } = await client.rpc("craft_add_back", { p_user_id: userId, p_session_id: sessionId }));
  } else {
    const changeId = uuid(body.change_id, "change_id");
    const owned = await client.from("craft_counter_changes").select("id").eq("user_id", userId).eq("project_id", projectId).eq("id", changeId).eq("kind", "add_back").single();
    if (owned.error) throw owned.error;
    ({ data, error } = await client.rpc("craft_add_back_undo", { p_user_id: userId, p_change_id: changeId }));
  }
  if (error) rpcFailure(error);
  const result = data as RpcResult;
  if (result.status === "ok") return { result, view: await view(client, userId, projectId) };
  const words: Record<string, string> = {
    not_cut: "Nothing to add back: the timer didn't cut this session.", already_added: "Those minutes were already added back.",
    already_undone: "That was already undone.", sitting_gone: "That session was deleted since.", later_change: "A later change is still in effect. Undo that first.",
    too_long: "With those minutes the session would be over 24 hours.", changed_since: "That session was changed since, so this can't be undone.",
  };
  throw new CraftWriteError(409, `${words[String(result.reason)] ?? "Not saved."} Nothing was changed.`, String(result.reason ?? "refused"), { result });
}

/** GET /api/craft/[id]/break?part_id=&row=: the break time the timer would use on that round now (a slow one gets longer). Reads only. */
export async function readBreak(client: Client, userId: string, projectId: string, query: URLSearchParams) {
  const partId = query.get("part_id") ?? "", row = int(Number(query.get("row")), "row", 1, 100000);
  await craftProjectIn(client, userId, projectId);
  const part = await client.from("craft_parts").select("id").eq("user_id", userId).eq("project_id", projectId).eq("id", partId).single();
  if (part.error) throw part.error;
  const { data, error } = await client.rpc("craft_break_minutes", { p_user_id: userId, p_project_id: projectId, p_part_id: partId, p_row: row });
  if (error) rpcFailure(error);
  return { minutes_now: data as number };
}
/** POST /api/craft/[id]/break. `minutes`: the project's break time (0 = only when I pause). */
export async function writeBreak(client: Client, userId: string, projectId: string, raw: unknown) {
  const body = record(raw);
  onlyKeys(body, ["minutes"]);
  const minutes = int(body.minutes, "minutes", 0, 1440);
  await craftProjectIn(client, userId, projectId);
  const { data, error } = await client.rpc("craft_set_break", { p_user_id: userId, p_project_id: projectId, p_minutes: minutes });
  if (error) rpcFailure(error);
  return { result: data as RpcResult };
}
