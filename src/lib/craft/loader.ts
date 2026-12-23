/** Server-only reads using the caller's client, with RLS and explicit owner filters. */
import { blockersInUse } from "@/lib/craft/crochet-switches";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { buildCraftProjectList, buildCraftView, craftResumeOf, type CraftCounterChange, type CraftInput, type CraftProjectListInput, type CraftScreenView } from "@/lib/craft";
import type { ReachPlan } from "@/lib/craft/counter";
import { UNDOABLE, type LoggedChange } from "@/lib/craft/last-change";
import { openMeasureSteps, type CraftSections, type MeasuredSegment } from "@/lib/craft/measured";
import { chunks, pagedSelect } from "@/lib/supabase/batch";
import { loadRavelryState } from "@/lib/ravelry/state";

type Tables = Database["public"]["Tables"];
export class CraftNotFoundError extends Error {}

async function lastProject(client: SupabaseClient<Database>, userId: string): Promise<string> {
  const projects = await pagedSelect<Tables["craft_projects"]["Row"]>((from, to) => client.from("craft_projects")
    .select("*").eq("user_id", userId).order("created_at", { ascending: false }).order("project_id").range(from, to));
  if (!projects.length) throw new CraftNotFoundError("No craft projects yet");
  const latest = [];
  for (const ids of chunks(projects.map((project) => project.project_id))) {
    const { data, error } = await client.from("work_sessions").select("project_id, session_date, created_at, id")
      .eq("user_id", userId).in("project_id", ids).order("session_date", { ascending: false })
      .order("created_at", { ascending: false }).order("id").limit(1);
    if (error) throw error;
    if (data?.[0]) latest.push(data[0]);
  }
  latest.sort((a, b) => b.session_date.localeCompare(a.session_date) || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
  return latest[0]?.project_id ?? projects[0].project_id;
}

/** Every craft project the caller owns, for the title switcher: 5 reads in all, however many projects (083: rows and segments, for the section's own number). */
export async function loadCraftProjects(client: SupabaseClient<Database>, userId: string) {
  const crafts = await pagedSelect<CraftProjectListInput["craft_projects"][number]>((from, to) => client.from("craft_projects")
    .select("project_id, craft, active_part_id").eq("user_id", userId).order("project_id").range(from, to));
  if (!crafts.length) return [];
  const projectIds = chunks(crafts.map((craft) => craft.project_id));
  const [projects, parts] = await Promise.all([
    Promise.all(projectIds.map((ids) => pagedSelect<CraftProjectListInput["projects"][number]>((from, to) => client.from("projects")
      .select("id, name, stage").eq("user_id", userId).in("id", ids).order("id").range(from, to)))).then((pages) => pages.flat()),
    Promise.all(projectIds.map((ids) => pagedSelect<CraftProjectListInput["parts"][number]>((from, to) => client.from("craft_parts")
      .select("id, project_id, name, sort_order, total_rows, row_word, quarters, quarter, quarter_row, ridges, stitch_count, row_numbering")
      .eq("user_id", userId).in("project_id", ids).order("id").range(from, to)))).then((pages) => pages.flat()),
  ]);
  const partIds = chunks(parts.map((part) => part.id));
  const [items, segments] = await Promise.all([
    Promise.all(partIds.map((ids) => pagedSelect<CraftProjectListInput["items"][number]>((from, to) => client
      .from("task_checklist_items").select("id, craft_part_id, craft_row, is_done, task_id").eq("user_id", userId).in("craft_part_id", ids)
      .order("id").range(from, to)))).then((pages) => pages.flat()),
    // 084 (rule 8b): with kind / reached, so a piece on an open measured section never reads "done" (before 084: plain sections).
    Promise.all(partIds.map((ids) => listSegments(client, userId, ids))).then((pages) => pages.flat()),
  ]);
  return buildCraftProjectList({ craft_projects: crafts, projects, parts, items, segments });
}

const SEGMENT_LIST = "id, part_id, task_id, name, from_row, to_row, sort_order";
let warnedNoMeasured = false;
async function listSegments(client: SupabaseClient<Database>, userId: string, ids: string[]) {
  const read = (columns: string) => pagedSelect<NonNullable<CraftProjectListInput["segments"]>[number]>((from, to) => client
    .from("craft_segments").select(columns).eq("user_id", userId).in("part_id", ids).order("id").range(from, to));
  try {
    // Fix round 1 (Codex P2-4): with each section's own word, so the list says "row 3" on a sock's heel.
    return await read(`${SEGMENT_LIST}, kind, reached_at, reached_count, estimate_repeats, repeat_rows, row_word`);
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "42703") throw error;
    if (!warnedNoMeasured) console.error("craft_segments has no measured columns (migration 084 not applied); reading plain sections");
    warnedNoMeasured = true;
    return read(SEGMENT_LIST);
  }
}

export async function loadCraftView(client: SupabaseClient<Database>, userId: string, projectId?: string, now = new Date()): Promise<CraftScreenView> {
  // The list loads alongside the view; the view's own error (404 vs 500) wins when both fail.
  const [view, projects] = await Promise.allSettled([loadOneCraftView(client, userId, projectId, now), loadCraftProjects(client, userId)]);
  if (view.status === "rejected") throw view.reason;
  if (projects.status === "rejected") throw projects.reason;
  // Ravelry 1/4: the link and imported yarn, from the craft tables only (never a Ravelry call). A failed read never
  // stops the craft screen: it then shows no Ravelry line.
  let ravelry: CraftScreenView["ravelry"] = null;
  try { ravelry = await loadRavelryState(client, userId, view.value.project.id); }
  catch (error) { console.error("Ravelry state read failed:", (error as { code?: string })?.code ?? "unknown"); }
  return { ...view.value, projects: projects.value, ravelry };
}

async function loadOneCraftView(client: SupabaseClient<Database>, userId: string, projectId: string | undefined, now: Date) {
  const id = projectId ?? await lastProject(client, userId);
  const [projectResult, craftResult] = await Promise.all([
    client.from("projects").select("id, name, target_date").eq("user_id", userId).eq("id", id).single(),
    client.from("craft_projects").select("*").eq("user_id", userId).eq("project_id", id).single(),
  ]);
  if (projectResult.error) throw projectResult.error;
  if (craftResult.error) throw craftResult.error;
  // S2: the caller's one timer, whichever project it is on (a timer elsewhere is the "unsaved time" conflict).
  const [parts, sessions, timerResult, remove_blockers, notes] = await Promise.all([
    pagedSelect<Tables["craft_parts"]["Row"]>((from, to) => client.from("craft_parts").select("*").eq("user_id", userId).eq("project_id", id).order("id").range(from, to)),
    pagedSelect<Tables["work_sessions"]["Row"]>((from, to) => client.from("work_sessions").select("*").eq("user_id", userId).eq("project_id", id).order("id").range(from, to)),
    client.from("craft_timers").select("*").eq("user_id", userId).maybeSingle(),
    removeBlockers(client, userId, id),
    pagedSelect<NonNullable<CraftInput["notes"]>[number]>((from, to) => client.from("craft_notes").select("id, part_id, row, text, created_at, session_id")
      .eq("user_id", userId).eq("project_id", id).order("id").range(from, to)),
  ]);
  if (timerResult.error) throw timerResult.error;
  let timer_project: CraftInput["timer_project"] = null;
  if (timerResult.data && timerResult.data.project_id !== id) {
    const other = await client.from("projects").select("id, name").eq("user_id", userId).eq("id", timerResult.data.project_id).maybeSingle();
    if (other.error) throw other.error;
    timer_project = other.data;
  }
  const items: CraftInput["items"] = [], segments: CraftInput["segments"] = [];
  const session_items: CraftInput["session_items"] = [], sitting_details: CraftInput["sitting_details"] = [];
  const frogs: NonNullable<CraftInput["frogs"]> = [];
  for (const ids of chunks(parts.map((part) => part.id))) {
    const [partItems, partSegments, partFrogs] = await Promise.all([
      pagedSelect<Tables["task_checklist_items"]["Row"]>((from, to) => client.from("task_checklist_items").select("*").eq("user_id", userId).in("craft_part_id", ids).order("id").range(from, to)),
      pagedSelect<Tables["craft_segments"]["Row"]>((from, to) => client.from("craft_segments").select("*").eq("user_id", userId).in("part_id", ids).order("id").range(from, to)),
      // S3 (074): the "Ripped back" history.
      pagedSelect<NonNullable<CraftInput["frogs"]>[number]>((from, to) => client.from("craft_frogs").select("id, part_id, from_row, to_row, note, session_ids, created_at")
        .eq("user_id", userId).in("part_id", ids).order("id").range(from, to)),
    ]);
    items.push(...partItems); segments.push(...partSegments); frogs.push(...partFrogs);
  }
  // S2 band close: the tasks of close_check segments and their plain "Count …" items (only bands with a check are read).
  const checkTaskIds = [...new Set(segments.filter((segment) => segment.close_check && segment.task_id).map((segment) => segment.task_id as string))];
  const band_tasks: NonNullable<CraftInput["band_tasks"]> = [], count_items: NonNullable<CraftInput["count_items"]> = [];
  for (const ids of chunks(checkTaskIds)) {
    const [tasks, checkItems] = await Promise.all([
      pagedSelect<NonNullable<CraftInput["band_tasks"]>[number]>((from, to) => client.from("tasks").select("id, status, title").eq("user_id", userId).in("id", ids).order("id").range(from, to)),
      pagedSelect<Tables["task_checklist_items"]["Row"]>((from, to) => client.from("task_checklist_items").select("id, task_id, text, is_done, sort_order, craft_part_id")
        .eq("user_id", userId).in("task_id", ids).order("id").range(from, to)),
    ]);
    band_tasks.push(...tasks);
    count_items.push(...checkItems.filter((item) => item.craft_part_id === null && /^\s*count/i.test(item.text))
      .map(({ id: itemId, task_id, text, is_done, sort_order }) => ({ id: itemId, task_id, text, is_done, sort_order })));
  }
  // S3 FR3: the checks: plain items (no craft row) on the tasks that hold the project's rows, and on a measured section's
  // task even before any of its rounds is saved (the step before it: "Cast on 60").
  const plain_items: NonNullable<CraftInput["plain_items"]> = [];
  const stepTasks = [...items.map((item) => item.task_id), ...segments.filter((segment) => (segment as MeasuredSegment).kind === "measured").map((segment) => segment.task_id)];
  for (const ids of chunks([...new Set(stepTasks.filter((id): id is string => Boolean(id)))])) {
    const plain = await pagedSelect<NonNullable<CraftInput["plain_items"]>[number]>((from, to) => client.from("task_checklist_items")
      .select("id, task_id, text, is_done, sort_order").eq("user_id", userId).in("task_id", ids).is("craft_part_id", null).order("id").range(from, to));
    plain_items.push(...plain);
  }
  for (const ids of chunks(sessions.map((session) => session.id))) {
    const [links, details] = await Promise.all([
      pagedSelect<Tables["work_session_items"]["Row"]>((from, to) => client.from("work_session_items").select("*").eq("user_id", userId).in("session_id", ids).order("session_id").order("checklist_item_id").range(from, to)),
      pagedSelect<Tables["craft_sitting_details"]["Row"]>((from, to) => client.from("craft_sitting_details").select("*").eq("user_id", userId).in("session_id", ids).order("session_id").range(from, to)),
    ]);
    session_items.push(...links); sitting_details.push(...details);
  }
  // 083: the titles of the tasks holding rows (a row in no segment is named by its task) and the stored changes Undo can reach.
  const task_titles: NonNullable<CraftInput["task_titles"]> = [];
  for (const ids of chunks([...new Set(items.map((item) => item.task_id).filter((taskId): taskId is string => Boolean(taskId)))])) {
    task_titles.push(...await pagedSelect<NonNullable<CraftInput["task_titles"]>[number]>((from, to) => client.from("tasks").select("id, title")
      .eq("user_id", userId).in("id", ids).order("id").range(from, to)));
  }
  const finishedLinks = new Set(session_items.filter((link) => !link.in_progress).map((link) => link.checklist_item_id));
  const [counter_changes, recent, corrected_ids, added_back] = await Promise.all([counterChanges(client, userId, id), recentChanges(client, userId, id),
    correctedIds(client, userId, id, new Set(items.filter((item) => item.is_done && !finishedLinks.has(item.id)).map((item) => item.id))), addedBack(client, userId, id)]);
  const section_starts = await sectionStarts(client, userId, id);
  // 084: Switch back is offered while a converted section of the project is still open.
  const conversions_open = segments.filter((segment) => (segment as { kind?: string }).kind === "measured" && !(segment as { reached_at?: string | null }).reached_at).length;
  const moved_notes = await movedNotes(client, userId, id, segments, notes);
  const measure_checks = await recordedChecks(client, userId, segments.filter((segment) => (segment as MeasuredSegment).kind === "measured" || (segment as { measure_amount?: number | null }).measure_amount).map((segment) => segment.id));
  const input = { project: projectResult.data, craft_project: craftResult.data, parts, segments, items,
    sessions, session_items, sitting_details, timer: timerResult.data, server_now: now.toISOString(), remove_blockers,
    timer_project, band_tasks, count_items, notes, frogs, plain_items, task_titles, counter_changes, section_starts, conversions_open, moved_notes, measure_checks, corrected_ids, added_back, ...recent };
  const first = buildCraftView(input);
  if (!first.active_part || first.active_part.finished) return first;
  // 083: the Mark reached cue for the screen's part, from the database's own rule (craft_reach_preview); 084: its sections'
  // facts (the line in the repeat, the side, the next shaping, the stitches now, the measurement) and the server's place
  // (craft_sections). Slice 2: read for a listed section too, whose side, shaping and stitches the counter now shows.
  const [reach, sections] = await Promise.all([reachPlan(client, userId, first.active_part.id),
    sectionFacts(client, userId, first.active_part.id)]);
  return reach || sections ? buildCraftView({ ...input, reach, sections }) : first;
}

/** Each section's measuring step as Convert recorded it, the newest per section (craft_measure_step's rule). Before 084: none. */
export async function recordedChecks(client: SupabaseClient<Database>, userId: string, segmentIds: string[]): Promise<NonNullable<CraftInput["measure_checks"]>> {
  const out: NonNullable<CraftInput["measure_checks"]> = [];
  for (const ids of chunks(segmentIds)) {
    const { data, error } = await client.from("craft_conversions").select("segment_id, check_item, created_at")
      .eq("user_id", userId).in("segment_id", ids).order("created_at", { ascending: false });
    if (error) {
      if (["PGRST205", "42P01", "42703"].includes(error.code ?? "")) return [];
      throw error;
    }
    for (const entry of data ?? []) {
      const check = entry.check_item as { id?: string; text?: string } | null;
      if (check?.id && entry.segment_id && !out.some((seen) => seen.segment_id === entry.segment_id)) out.push({ segment_id: entry.segment_id, item_id: check.id, text: check.text ?? null });
    }
  }
  return out;
}

/**
 * 084 fix round 1 (A8): the notes Convert moved to a section (row cleared), from each open conversion's record, while the
 * note is still where Convert left it. Before 084 (no such table): none.
 */
async function movedNotes(client: SupabaseClient<Database>, userId: string, projectId: string, segments: { id: string; part_id: string; name: string }[],
  notes: { id: string; row: number | null }[]): Promise<NonNullable<CraftInput["moved_notes"]>> {
  if (!notes.some((note) => note.row === null)) return [];
  const { data, error } = await client.from("craft_conversions").select("part_id, segment_id, section_name, moved_notes")
    .eq("user_id", userId).eq("project_id", projectId).is("switched_back_at", null);
  if (error) {
    if (["PGRST205", "42P01", "42703"].includes(error.code ?? "")) return [];
    throw error;
  }
  const loose = new Set(notes.filter((note) => note.row === null).map((note) => note.id));
  return (data ?? []).flatMap((conversion) => (Array.isArray(conversion.moved_notes) ? conversion.moved_notes : []).flatMap((entry) => {
    const moved = entry as { id?: string; n?: number | null } | null;
    if (!moved?.id || !loose.has(moved.id)) return [];
    const section = segments.find((segment) => segment.id === conversion.segment_id)?.name ?? conversion.section_name ?? "";
    return [{ id: moved.id, part_id: conversion.part_id, segment_id: conversion.segment_id, section, n: typeof moved.n === "number" ? moved.n : null }];
  }));
}

/** 084's craft_sections for the screen's part. Before 084 is applied (no such function) the screen loads as 083's. */
async function sectionFacts(client: SupabaseClient<Database>, userId: string, partId: string): Promise<CraftSections | null> {
  const { data, error } = await client.rpc("craft_sections", { p_user_id: userId, p_part_id: partId });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") { console.error("craft_sections is missing; the counter reads as before 084"); return null; }
    throw error;
  }
  return (data as unknown as CraftSections) ?? null;
}

/** 083's craft_reach_preview for the cue. Before 083 is applied (no such function) the screen loads without the cue. */
async function reachPlan(client: SupabaseClient<Database>, userId: string, partId: string): Promise<ReachPlan | null> {
  const { data, error } = await client.rpc("craft_reach_preview", { p_user_id: userId, p_part_id: partId });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") { console.error("craft_reach_preview is missing; Mark reached is hidden"); return null; }
    throw error;
  }
  return (data as unknown as ReachPlan) ?? null;
}

/**
 * 083: the project's stored changes not undone yet, newest first (before 083: none). 084 logs every tap in the same table
 * (one change log), so only the kinds an Undo in the ⋯ menu can reach are read: 083's reached / relabel / numbers and
 * 084's mark_reached, raise and switch_back. Taps and corrections (next, minus, plus, fix) never show as an Undo.
 */
const UNDOABLE_KINDS = ["reached", "relabel", "numbers", "mark_reached", "raise", "switch_back"] as const;
async function counterChanges(client: SupabaseClient<Database>, userId: string, projectId: string): Promise<CraftCounterChange[]> {
  const full = "id, kind, part_id, section_name, section_key, created_at, removed_rows, check_item, relabels, numbers, details";
  const read = (columns: string) => client.from("craft_counter_changes").select(columns)
    .eq("user_id", userId).eq("project_id", projectId).in("kind", [...UNDOABLE_KINDS]).is("undone_at", null)
    .order("created_at", { ascending: false }).order("id").limit(50);
  let { data, error } = await read(full) as unknown as { data: Record<string, unknown>[] | null; error: { code?: string } | null };
  if (error?.code === "42703") ({ data, error } = await read(full.replace(", details", "")) as unknown as { data: Record<string, unknown>[] | null; error: { code?: string } | null });
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return [];
    throw error;
  }
  const length = (value: unknown) => (Array.isArray(value) ? value.length : 0);
  const obj = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);
  // Polish round 2 (Fable P3-D): the numbers of the rounds a Mark reached took out (kept whole in its change), so a note on one
  // can read under its section while the section is reached.
  const removedRows = (list: unknown): number[] => (Array.isArray(list) ? list.flatMap((entry) => {
    const n = Number((entry as { craft_row?: unknown } | null)?.craft_row);
    return Number.isInteger(n) ? [n] : [];
  }) : []);
  return (data ?? []).flatMap((row): CraftCounterChange[] => {
    const kind = UNDOABLE_KINDS.find((entry) => entry === row.kind);
    if (!kind) return [];
    const numbers = obj(row.numbers), details = obj(row.details), check = obj(row.check_item) ?? obj(details?.check);
    const count = kind === "relabel" ? length(row.relabels) : kind === "numbers" ? Number(numbers?.count ?? 0)
      : kind === "mark_reached" ? Number(details?.count ?? 0) : kind === "raise" ? length(details?.added)
      : kind === "switch_back" ? length(details?.inserted) : length(row.removed_rows);
    return [{
      id: String(row.id), kind, part_id: (row.part_id as string | null) ?? null, section_name: (row.section_name as string | null) ?? null,
      section_key: (row.section_key as string | null) ?? null, created_at: String(row.created_at),
      count, check_text: check ? String(check.text ?? "") || null : null,
      ...(kind === "mark_reached" ? { removed_rows: removedRows(details?.removed_rows) } : kind === "reached" ? { removed_rows: removedRows(row.removed_rows) } : {}),
      first_number: kind === "numbers" ? Number(numbers?.start_number ?? 0) || null : null,
      last_number: kind === "numbers" ? Number(numbers?.last_number ?? 0) || null : null,
    }];
  });
}

/**
 * Slice 2: the newest counter changes (undone ones too: a correction's key names the change it took back) for Undo last
 * change…, and when the last Next was tapped. Before 084's change log (no such columns) or 083's table: none.
 */
const RECENT_CHANGES = 60;
async function recentChanges(client: SupabaseClient<Database>, userId: string, projectId: string): Promise<{ recent_changes: LoggedChange[]; last_next_at: string | null }> {
  const none = { recent_changes: [], last_next_at: null };
  const { data, error } = await client.from("craft_counter_changes")
    .select("id, kind, part_id, segment_id, section_name, created_at, undone_at, client_key, ticked_ids, details")
    .eq("user_id", userId).eq("project_id", projectId).in("kind", [...UNDOABLE]).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(RECENT_CHANGES);
  if (error) {
    if (["PGRST205", "42P01", "42703"].includes(error.code ?? "")) return none;
    throw error;
  }
  const recent_changes = (data ?? []) as unknown as LoggedChange[];
  const listed = recent_changes.find((change) => change.kind === "next")?.created_at;
  if (listed || recent_changes.length < RECENT_CHANGES) return { recent_changes, last_next_at: listed ?? null };
  // More corrections than the list holds since the last Next: ask for that one alone.
  const last = await client.from("craft_counter_changes").select("created_at").eq("user_id", userId).eq("project_id", projectId).eq("kind", "next")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (last.error) throw last.error;
  return { recent_changes, last_next_at: last.data?.created_at ?? null };
}

const missingLog = (error: { code?: string }) => ["PGRST205", "42P01", "42703"].includes(error.code ?? "");
/**
 * Slice 2 Part C: craft_tick_is_correction (084) for the ticked rows in no sitting (`open`): the ones whose latest tick in
 * the change log was a correction. Log sitting leaves them out, as the save does. Corrections are few, so they are read
 * first, and later taps only for the rows they ticked. Before 084 (no such columns): none.
 */
async function correctedIds(client: SupabaseClient<Database>, userId: string, projectId: string, open: ReadonlySet<string>): Promise<string[]> {
  type Tick = { created_at: string; id: string; ticked_ids: string[] | null };
  if (!open.size) return [];
  const read = (correction: boolean) => client.from("craft_counter_changes").select("id, created_at, ticked_ids").eq("user_id", userId).eq("project_id", projectId)
    .eq("correction", correction).is("undone_at", null);
  let corrections: Tick[];
  try { corrections = await pagedSelect<Tick>((from, to) => read(true).order("created_at").order("id").range(from, to)); }
  catch (error) { if (missingLog(error as { code?: string })) return []; throw error; }
  const latest = new Map<string, Tick>();
  const later = (a: Tick, b: Tick | undefined) => !b || a.created_at > b.created_at || (a.created_at === b.created_at && a.id > b.id);
  for (const tick of corrections) for (const id of tick.ticked_ids ?? []) if (open.has(id) && later(tick, latest.get(id))) latest.set(id, tick);
  for (const ids of chunks([...latest.keys()])) {
    const taps = await pagedSelect<Tick>((from, to) => read(false).overlaps("ticked_ids", ids).order("created_at").order("id").range(from, to));
    for (const tap of taps) for (const id of tap.ticked_ids ?? []) if (latest.has(id) && later(tap, latest.get(id))) latest.delete(id);
  }
  return [...latest.keys()];
}

/** Slice 2 Part C: the project's Add backs not undone (084). Before 084 (no such columns): none. */
async function addedBack(client: SupabaseClient<Database>, userId: string, projectId: string): Promise<NonNullable<CraftInput["added_back"]>> {
  const { data, error } = await client.from("craft_counter_changes").select("id, details").eq("user_id", userId).eq("project_id", projectId)
    .eq("kind", "add_back").is("undone_at", null).order("created_at", { ascending: false }).order("id").limit(200);
  if (error) { if (missingLog(error)) return []; throw error; }
  return (data ?? []).flatMap((row) => {
    const details = row.details as { session_id?: string; minutes_after?: number } | null;
    return details?.session_id ? [{ change_id: row.id, session_id: details.session_id, minutes_after: typeof details.minutes_after === "number" ? details.minutes_after : null }] : [];
  });
}

/** 083: each section's stored start and numbering (before 083: none, so every section is counted in the section). */
async function sectionStarts(client: SupabaseClient<Database>, userId: string, projectId: string): Promise<NonNullable<CraftInput["section_starts"]>> {
  const rows = await pagedSelect<NonNullable<CraftInput["section_starts"]>[number]>((from, to) => client.from("craft_section_starts")
    .select("part_id, segment_id, task_id, start_number, numbering").eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to))
    .catch((error: { code?: string }) => { if (error?.code === "PGRST205" || error?.code === "42P01") return []; throw error; });
  return rows;
}

/** 072's rule for Remove, asked once per view. Before 072 is applied (no such function) the screen loads without Remove. */
async function removeBlockers(client: SupabaseClient<Database>, userId: string, projectId: string): Promise<string[] | null> {
  const { data, error } = await client.rpc("craft_remove_blockers", { p_user_id: userId, p_project_id: projectId });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") { console.error("craft_remove_blockers is missing; Remove is hidden"); return null; }
    throw error;
  }
  return Array.isArray(data) ? blockersInUse(client, userId, projectId, data.map(String)) : null;
}

/** Slice 2 Part C: what the task panel shows for a task holding a craft section or rows (nothing for any other task). */
export interface TaskCraft {
  resume: { project_id: string; craft: string; line: string } | null;
  /** The measuring steps on this task whose section is still open: marked reached on the counter, never ticked by hand. */
  measure_step_ids: string[];
}
export async function loadTaskCraft(client: SupabaseClient<Database>, userId: string, taskId: string): Promise<TaskCraft> {
  const none: TaskCraft = { resume: null, measure_step_ids: [] };
  const [ownSegment, ownRow] = await Promise.all([
    client.from("craft_segments").select("part_id").eq("user_id", userId).eq("task_id", taskId).order("id").limit(1).maybeSingle(),
    client.from("task_checklist_items").select("craft_part_id").eq("user_id", userId).eq("task_id", taskId).not("craft_part_id", "is", null).order("id").limit(1).maybeSingle(),
  ]);
  if (ownSegment.error) throw ownSegment.error;
  if (ownRow.error) throw ownRow.error;
  const partId = ownSegment.data?.part_id ?? ownRow.data?.craft_part_id ?? null;
  if (!partId) return none;
  const own = await client.from("craft_parts").select("project_id").eq("user_id", userId).eq("id", partId).maybeSingle();
  if (own.error) throw own.error;
  if (!own.data) return none;
  const projectId = own.data.project_id;
  const [project, craft, parts, section_starts, plain] = await Promise.all([
    client.from("projects").select("id, name").eq("user_id", userId).eq("id", projectId).maybeSingle(),
    client.from("craft_projects").select("craft, gear, active_part_id").eq("user_id", userId).eq("project_id", projectId).maybeSingle(),
    pagedSelect<Tables["craft_parts"]["Row"]>((from, to) => client.from("craft_parts").select("*").eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to)),
    sectionStarts(client, userId, projectId),
    pagedSelect<NonNullable<CraftInput["plain_items"]>[number]>((from, to) => client.from("task_checklist_items").select("id, task_id, text, is_done, sort_order")
      .eq("user_id", userId).eq("task_id", taskId).is("craft_part_id", null).order("id").range(from, to)),
  ]);
  if (project.error) throw project.error;
  if (craft.error) throw craft.error;
  if (!project.data || !craft.data) return none;
  const items: CraftInput["items"] = [], segments: CraftInput["segments"] = [];
  for (const ids of chunks(parts.map((part) => part.id))) {
    const [rows, own] = await Promise.all([
      pagedSelect<CraftInput["items"][number]>((from, to) => client.from("task_checklist_items").select("id, craft_part_id, craft_row, text, is_done, completed_at, task_id, sort_order")
        .eq("user_id", userId).in("craft_part_id", ids).order("id").range(from, to)),
      pagedSelect<Tables["craft_segments"]["Row"]>((from, to) => client.from("craft_segments").select("*").eq("user_id", userId).in("part_id", ids).order("id").range(from, to)),
    ]);
    items.push(...rows); segments.push(...own);
  }
  const task_titles: NonNullable<CraftInput["task_titles"]> = [];
  for (const ids of chunks([...new Set(items.map((item) => item.task_id).filter((id): id is string => Boolean(id)))])) {
    task_titles.push(...await pagedSelect<{ id: string; title: string }>((from, to) => client.from("tasks").select("id, title").eq("user_id", userId).in("id", ids).order("id").range(from, to)));
  }
  const onTask = segments.filter((segment) => segment.task_id === taskId) as MeasuredSegment[];
  return {
    resume: craftResumeOf({ project: project.data, craft_project: craft.data, parts, segments, items, task_titles, section_starts }),
    // The same rule as the counter's, so the project page and the counter name the same step as the cue's.
    measure_step_ids: [...openMeasureSteps(items as Parameters<typeof openMeasureSteps>[0], plain, onTask, await recordedChecks(client, userId, onTask.map((segment) => segment.id)))],
  };
}
