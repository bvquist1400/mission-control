/**
 * Craft estimates (E2): `GET /api/craft/pace` reads every craft project's estimate in one call (`?project_id=`
 * narrows it to one: the craft screen's own estimate). Computed, never stored: the project's forecast input (the
 * same reads as the project page's forecast) plus its craft parts and rows, through the pure `buildCraftEstimate`.
 * The projects are read side by side, a few at a time, and each one's work once (`workReader`), for its own estimate and
 * the other projects' speeds. One project failing leaves the others (and the screen) working. E4: without `project_id` the
 * reply also carries `shared`, the All projects tab (`buildSharedTime` over those same estimates and each project's stage).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { buildCraftEstimate, openFinish, type CraftEstimate, type EstimatePart, type EstimateRow } from "@/lib/craft/estimate";
import { buildSharedTime, type SharedTime } from "@/lib/craft/shared";
import { OPEN_ROW_ID_PREFIX, PROJECTS_AT_ONCE, etToday, loadProjectPaceInput, workReader } from "@/lib/work-sessions/service";
import { chunks, limiter, pagedSelect } from "@/lib/supabase/batch";

export interface CraftPaceEntry { project_id: string; name: string | null; estimate: CraftEstimate | null; error: string | null }
/** `shared` only when every craft project was asked for (no `project_id`). */
export interface CraftPaceReply { today: string; projects: CraftPaceEntry[]; shared?: SharedTime }

export async function getCraftPace(client: SupabaseClient<Database>, userId: string, projectId: string | null, now = new Date()): Promise<CraftPaceReply> {
  const today = etToday(now);
  let query = client.from("craft_projects").select("project_id, active_part_id").eq("user_id", userId);
  if (projectId) query = query.eq("project_id", projectId);
  const { data, error } = await query.order("project_id");
  if (error) throw error;
  const crafts = data ?? [];
  const read = workReader(client as unknown as SupabaseClient, userId), run = limiter(PROJECTS_AT_ONCE);
  const projects = await Promise.all(crafts.map((craft) => run(async (): Promise<CraftPaceEntry> => {
    try {
      const [{ project, input, openSections }, { pieces, rows, sections }] = await Promise.all([
        loadProjectPaceInput(client as unknown as SupabaseClient, userId, craft.project_id, today, read),
        loadPieces(client, userId, craft.project_id),
      ]);
      // 084 (rule 8b): an open measured section's rounds still to come are rows left here too (the same rows the forecast counts).
      for (const item of input.items) {
        if (!item.id.startsWith(OPEN_ROW_ID_PREFIX) || !item.craft_part_id || typeof item.craft_row !== "number") continue;
        rows.push({ item_id: item.id, part_id: item.craft_part_id, row: item.craft_row, is_done: false, completed_at: null });
      }
      const parts = withSectionWords(pieces, rows, sections);
      // Slice 2 (Pace P3): open sections come from openSectionsOf (left ≥ 1), not from the "open:" rows, which a section
      // whose rows left are all saved but unticked doesn't have ("8 estimated, knit 8, Undo the 8th" is still "At least").
      const openRows = new Map(openSections.map((open) => [open.segment_id, open.left]));
      const openPartIds = [...new Set(openSections.map((open) => open.part_id))];
      const estimate = buildCraftEstimate({ pace: input, parts, rows, active_part_id: craft.active_part_id, open_part_ids: openPartIds });
      return { project_id: craft.project_id, name: project.name, estimate: openRows.size ? await untilItMeasures(client, userId, estimate, parts, rows, openRows) : estimate, error: null };
    } catch (failure) {
      console.error("Craft estimate failed for one project:", (failure as { code?: string } | null)?.code ?? "error");
      return { project_id: craft.project_id, name: null, estimate: null, error: "unavailable" };
    }
  })));
  if (projectId) return { today, projects };
  // E4: each project's stage (Done, Cancelled and On Hold projects aren't shared).
  const stages = new Map<string, string | null>();
  for (const ids of chunks(crafts.map((craft) => craft.project_id))) {
    const { data: rows, error: stageError } = await client.from("projects").select("id, stage").eq("user_id", userId).in("id", ids);
    if (stageError) throw stageError;
    for (const row of rows ?? []) stages.set(row.id, row.stage ?? null);
  }
  const shared = buildSharedTime(projects.map((entry) => ({ ...entry, stage: stages.get(entry.project_id) ?? null })), today);
  return { today, projects, shared };
}

interface SectionWord { part_id: string; from_row: number; to_row: number; row_word: string | null }

/** A project's pieces, with their saved rows and their sections' words. */
async function loadPieces(client: SupabaseClient<Database>, userId: string, projectId: string): Promise<{ pieces: EstimatePart[]; rows: EstimateRow[]; sections: SectionWord[] }> {
  const pieces = await pagedSelect<EstimatePart>((from, to) => client.from("craft_parts").select("id, name, sort_order, row_word, total_rows, stitch_count")
    .eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to));
  const rows: EstimateRow[] = [];
  const sections: SectionWord[] = [];
  for (const ids of chunks(pieces.map((part) => part.id))) {
    const [items, words] = await Promise.all([
      pagedSelect<{ id: string; craft_part_id: string | null; craft_row: number | null; is_done: boolean; completed_at: string | null }>((from, to) => client
        .from("task_checklist_items").select("id, craft_part_id, craft_row, is_done, completed_at").eq("user_id", userId).in("craft_part_id", ids).order("id").range(from, to)),
      pagedSelect<SectionWord>((from, to) => client.from("craft_segments")
        .select("part_id, from_row, to_row, row_word").eq("user_id", userId).in("part_id", ids).order("id").range(from, to)),
    ]);
    for (const item of items) {
      if (item.craft_part_id && item.craft_row !== null) rows.push({ item_id: item.id, part_id: item.craft_part_id, row: item.craft_row, is_done: item.is_done, completed_at: item.completed_at });
    }
    sections.push(...words);
  }
  return { pieces, rows, sections };
}

/**
 * Rule 4: rows or rounds follow the section, so each piece is worded by the section its next row is in (a sock is worked
 * in rounds, its heel flap in rows).
 */
function withSectionWords(parts: EstimatePart[], rows: EstimateRow[], segments: SectionWord[]): EstimatePart[] {
  return parts.map((part) => {
    const own = rows.filter((row) => row.part_id === part.id);
    const unticked = own.filter((row) => !row.is_done).map((row) => row.row);
    const next = unticked.length ? Math.min(...unticked) : own.reduce((last, row) => Math.max(last, row.row), 0) + 1;
    const at = (row: number) => segments.find((segment) => segment.part_id === part.id && segment.from_row <= row && segment.to_row >= row);
    return { ...part, row_word: (at(next) ?? at(next - 1))?.row_word ?? part.row_word };
  });
}

/**
 * 084 (rule 8b): a measured section is open until Mark reached, so the estimate names it: "Hand: about 6 more rounds,
 * until it measures", past its estimate "Hand: at least 1 more round, until it measures", and with no estimate at all
 * "Plus the hand, until it measures". The finish date says it is at least that far off.
 */
async function untilItMeasures(client: SupabaseClient<Database>, userId: string, estimate: CraftEstimate, parts: EstimatePart[], rows: EstimateRow[], openRows: Map<string, number>): Promise<CraftEstimate> {
  const { data, error } = await client.from("craft_segments").select("id, part_id, name, from_row, to_row, estimate_repeats, repeat_rows, row_word").eq("user_id", userId).in("id", [...openRows.keys()]);
  if (error) throw error;
  const partById = new Map(parts.map((part) => [part.id, part]));
  // Two open sections with one name ("Hand" on both mittens): each says whose it is.
  const named = (data ?? []).map((segment) => segment.name);
  const lines = [...(data ?? [])].sort((a, b) => (partById.get(a.part_id)?.sort_order ?? 0) - (partById.get(b.part_id)?.sort_order ?? 0) || a.from_row - b.from_row).map((segment) => {
    const part = partById.get(segment.part_id);
    // Fix round 1 (Codex P2-4): the section's own word, else its piece's.
    const word = ((segment as { row_word?: string | null }).row_word ?? part?.row_word) === "round" ? "round" : "row";
    const n = openRows.get(segment.id) ?? 1;
    const done = rows.filter((row) => row.part_id === segment.part_id && row.is_done && row.row >= segment.from_row && row.row <= segment.to_row).length;
    const twin = Boolean(segment.name && part?.name && named.filter((other) => other === segment.name).length > 1);
    const name = twin ? `${part?.name} · ${segment.name}` : segment.name || part?.name || "This section";
    const estimateRows = segment.estimate_repeats ? segment.estimate_repeats * Math.max(1, segment.repeat_rows ?? 1) : null;
    if (estimateRows === null) return `Plus ${twin ? name : `${name.charAt(0).toLowerCase()}${name.slice(1)}`}, until it measures`;
    if (done >= estimateRows) return `${name}: at least 1 more ${word}, until it measures`;
    return `${name}: about ${n} more ${n === 1 ? word : `${word}s`}, until it measures`;
  });
  return { ...estimate, until_measures: lines, sheet: { ...estimate.sheet, facts: estimate.sheet.facts.map(openFinish) } };
}
