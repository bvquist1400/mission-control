/**
 * Craft estimates (E2): `GET /api/craft/pace` reads every craft project's estimate in one call (`?project_id=`
 * narrows it to one: the craft screen's own estimate). Computed, never stored: the project's forecast input (the
 * same reads as the project page's forecast) plus its craft parts and rows, through the pure `buildCraftEstimate`.
 * One project failing leaves the others (and the screen) working. E4: without `project_id` the reply also carries
 * `shared`, the All projects tab (`buildSharedTime` over those same estimates and each project's stage).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { buildCraftEstimate, type CraftEstimate, type EstimatePart, type EstimateRow } from "@/lib/craft/estimate";
import { buildSharedTime, type SharedTime } from "@/lib/craft/shared";
import { OPEN_ROW_ID_PREFIX, etToday, loadProjectPaceInput } from "@/lib/work-sessions/service";
import { chunks, pagedSelect } from "@/lib/supabase/batch";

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
  const projects: CraftPaceEntry[] = [];
  for (const craft of crafts) {
    try {
      const [{ project, input }, parts] = await Promise.all([
        loadProjectPaceInput(client as unknown as SupabaseClient, userId, craft.project_id, today),
        pagedSelect<EstimatePart>((from, to) => client.from("craft_parts").select("id, name, sort_order, row_word, total_rows, stitch_count")
          .eq("user_id", userId).eq("project_id", craft.project_id).order("id").range(from, to)),
      ]);
      const rows: EstimateRow[] = [];
      for (const ids of chunks(parts.map((part) => part.id))) {
        const items = await pagedSelect<{ id: string; craft_part_id: string | null; craft_row: number | null; is_done: boolean; completed_at: string | null }>((from, to) => client
          .from("task_checklist_items").select("id, craft_part_id, craft_row, is_done, completed_at").eq("user_id", userId).in("craft_part_id", ids).order("id").range(from, to));
        for (const item of items) {
          if (item.craft_part_id && item.craft_row !== null) rows.push({ item_id: item.id, part_id: item.craft_part_id, row: item.craft_row, is_done: item.is_done, completed_at: item.completed_at });
        }
      }
      // 084 (rule 8b): an open measured section's rounds still to come are rows left here too (the same rows the forecast counts).
      const openRows = new Map<string, number>();
      for (const item of input.items) {
        if (!item.id.startsWith(OPEN_ROW_ID_PREFIX) || !item.craft_part_id || typeof item.craft_row !== "number") continue;
        rows.push({ item_id: item.id, part_id: item.craft_part_id, row: item.craft_row, is_done: false, completed_at: null });
        const segmentId = item.id.slice(OPEN_ROW_ID_PREFIX.length).split(":")[0];
        openRows.set(segmentId, (openRows.get(segmentId) ?? 0) + 1);
      }
      const openPartIds = [...new Set(rows.filter((row) => row.item_id.startsWith(OPEN_ROW_ID_PREFIX)).map((row) => row.part_id))];
      const estimate = buildCraftEstimate({ pace: input, parts, rows, active_part_id: craft.active_part_id, open_part_ids: openPartIds });
      projects.push({ project_id: craft.project_id, name: project.name, estimate: openRows.size ? await untilItMeasures(client, userId, estimate, parts, rows, openRows) : estimate, error: null });
    } catch (failure) {
      console.error("Craft estimate failed for one project:", (failure as { code?: string } | null)?.code ?? "error");
      projects.push({ project_id: craft.project_id, name: null, estimate: null, error: "unavailable" });
    }
  }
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

/**
 * 084 (rule 8b): a measured section is open until Mark reached, so the estimate names it: "Hand: about 6 more rounds,
 * until it measures", past its estimate "Hand: at least 1 more round, until it measures", and with no estimate at all
 * "Plus the hand, until it measures". The finish date says it is at least that far off.
 */
async function untilItMeasures(client: SupabaseClient<Database>, userId: string, estimate: CraftEstimate, parts: EstimatePart[], rows: EstimateRow[], openRows: Map<string, number>): Promise<CraftEstimate> {
  const { data, error } = await client.from("craft_segments").select("id, part_id, name, from_row, to_row, estimate_repeats, repeat_rows, row_word").eq("user_id", userId).in("id", [...openRows.keys()]);
  if (error) throw error;
  const partById = new Map(parts.map((part) => [part.id, part]));
  const lines = [...(data ?? [])].sort((a, b) => (partById.get(a.part_id)?.sort_order ?? 0) - (partById.get(b.part_id)?.sort_order ?? 0) || a.from_row - b.from_row).map((segment) => {
    const part = partById.get(segment.part_id);
    // Fix round 1 (Codex P2-4): the section's own word, else its piece's.
    const word = ((segment as { row_word?: string | null }).row_word ?? part?.row_word) === "round" ? "round" : "row";
    const n = openRows.get(segment.id) ?? 1;
    const done = rows.filter((row) => row.part_id === segment.part_id && row.is_done && row.row >= segment.from_row && row.row <= segment.to_row).length;
    const name = segment.name || part?.name || "This section";
    const estimateRows = segment.estimate_repeats ? segment.estimate_repeats * Math.max(1, segment.repeat_rows ?? 1) : null;
    if (estimateRows === null) return `Plus ${name.charAt(0).toLowerCase()}${name.slice(1)}, until it measures`;
    if (done >= estimateRows) return `${name}: at least 1 more ${word}, until it measures`;
    return `${name}: about ${n} more ${n === 1 ? word : `${word}s`}, until it measures`;
  });
  const facts = estimate.sheet.facts.map((fact) => (fact.key === "finish" && fact.strong.startsWith("About ")
    ? { ...fact, strong: `At least ${fact.strong.slice("About ".length)}`, small: `${fact.small} Open until it measures.` } : fact));
  return { ...estimate, until_measures: lines, sheet: { ...estimate.sheet, facts } };
}
