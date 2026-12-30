/**
 * Ravelry 1/4: the craft screen's Ravelry facts, read from the existing craft tables only (craft_links kind "ravelry",
 * craft_yarns). No Ravelry call: the screen never polls Ravelry. Kept apart from service.ts so the craft loader can use
 * it without a cycle.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { pagedSelect } from "@/lib/supabase/batch";
import { ravelryAvailableFor, ravelryEditsOn } from "@/lib/ravelry/config";
import { editRows, editsView } from "@/lib/ravelry/edits-view";
import { storedRavelryLink } from "@/lib/ravelry/import";
import type { RavelryLinkView, RavelryState, RavelryYarnView } from "@/lib/ravelry/types";
import { RAVELRY_YARN_ROLE, patternTitleParts } from "@/lib/ravelry/words";

type Client = SupabaseClient<Database>;
export type LinkRow = Database["public"]["Tables"]["craft_links"]["Row"];
export type YarnRow = Database["public"]["Tables"]["craft_yarns"]["Row"];

export async function ravelryLinkRows(supabase: Client, userId: string, projectId: string) {
  return pagedSelect<LinkRow>((from, to) => supabase.from("craft_links").select("*").eq("user_id", userId).eq("project_id", projectId).eq("kind", "ravelry").order("id").range(from, to));
}
export async function yarnRows(supabase: Client, userId: string, projectId: string) {
  return pagedSelect<YarnRow>((from, to) => supabase.from("craft_yarns").select("*").eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to));
}

/** The screen's Ravelry facts from the craft tables only (no Ravelry call). */
export function buildRavelryState(available: boolean, links: LinkRow[], yarns: YarnRow[]): RavelryState {
  const byScope = new Map<string, { project?: LinkRow; pattern?: LinkRow }>();
  const newest = (a: LinkRow | undefined, b: LinkRow) => (!a || b.created_at > a.created_at || (b.created_at === a.created_at && b.id > a.id) ? b : a);
  for (const row of links) {
    const kind = storedRavelryLink(row.url)?.kind;
    if (!kind) continue;
    const scope = row.part_id ?? "";
    const entry = byScope.get(scope) ?? {};
    entry[kind] = newest(entry[kind], row);
    byScope.set(scope, entry);
  }
  const out: RavelryLinkView[] = [];
  for (const [scope, entry] of byScope) {
    if (!entry.project) continue;
    const info = storedRavelryLink(entry.project.url) as { kind: "project"; permalink: string; id: number | null };
    const pattern = entry.pattern ? { link_id: entry.pattern.id, title: entry.pattern.title, url: entry.pattern.url, ...patternTitleParts(entry.pattern.title) } : null;
    out.push({ part_id: scope || null, project: { link_id: entry.project.id, title: entry.project.title, url: entry.project.url, ravelry_id: info.id, permalink: info.permalink }, pattern });
  }
  out.sort((a, b) => (a.part_id === null ? -1 : b.part_id === null ? 1 : a.part_id.localeCompare(b.part_id)));
  const yarnViews: RavelryYarnView[] = [...yarns].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)).map((y) => ({
    id: y.id, part_id: y.part_id, name: y.name, color: y.color, weight: y.weight,
    yards_per_skein: y.yards_per_skein === null ? null : Number(y.yards_per_skein), skeins_on_hand: y.skeins_on_hand === null ? null : Number(y.skeins_on_hand),
    yards_needed: y.yards_needed === null ? null : Number(y.yards_needed),
    yards_needed_min: y.yards_needed_min === null || y.yards_needed_min === undefined ? null : Number(y.yards_needed_min), from_ravelry: y.role === RAVELRY_YARN_ROLE,
  }));
  return { available, links: out, yarns: yarnViews };
}

export async function loadRavelryState(supabase: Client, userId: string, projectId: string, env: Record<string, string | undefined> = process.env): Promise<RavelryState> {
  const [links, yarns, edits] = await Promise.all([ravelryLinkRows(supabase, userId, projectId), yarnRows(supabase, userId, projectId), editRows(supabase, userId, projectId)]);
  return { ...buildRavelryState(ravelryAvailableFor(userId, env), links, yarns), edits: editsView(edits, ravelryEditsOn(env)) };
}

