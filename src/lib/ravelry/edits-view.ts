/**
 * Ravelry 2b: how the edits stand, read from Baseline's own table (088) for the craft screen. No Ravelry call. Before 088
 * is applied there is no table: the screen then simply says nothing about edits.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { pagedSelect } from "@/lib/supabase/batch";
import type { EditField, GaugeValue } from "@/lib/ravelry/fields";
import type { RavelryEditView, RavelryEdits } from "@/lib/ravelry/types";

type Client = SupabaseClient<Database>;
type Stored = Database["public"]["Tables"]["craft_ravelry_sync"]["Row"];
export type EditRow = Omit<Stored, "field" | "state"> & { field: EditField; state: RavelryEditView["state"] };
/** Words that couldn't be read, with what did read. */
export interface AskDetail { id: string; words: string; ids?: number[]; gauge?: GaugeValue }
/** The field changed on Ravelry: its value there (kept whole for the answer) and both in words. */
export interface ChangedDetail { id: string; ravelry: unknown; ravelry_words: string; baseline_words: string; lost?: boolean }

export async function editRows(supabase: Client, userId: string, projectId: string): Promise<EditRow[] | null> {
  try {
    return await pagedSelect<Stored>((from, to) => supabase.from("craft_ravelry_sync").select("*").eq("user_id", userId).eq("project_id", projectId).order("ravelry_id").order("field").range(from, to)) as unknown as EditRow[];
  } catch (error) {
    if (["PGRST205", "42P01"].includes((error as { code?: string } | null)?.code ?? "")) return null;
    throw error;
  }
}

/** The Ravelry project an edit belongs to as the links stand now, by the rule the marking itself uses (088). */
export async function ravelryTarget(supabase: Client, userId: string, projectId: string, partId: string | null): Promise<number | null> {
  const { data, error } = await supabase.rpc("craft_ravelry_target", { p_user_id: userId, p_project_id: projectId, p_part_id: partId as string });
  if (error) throw error;
  return data === null ? null : Number(data);
}

const cut = (text: string) => (text.length > 600 ? `${text.slice(0, 599)}…` : text);
export function editsView(rows: EditRow[] | null, on: boolean): RavelryEdits | null {
  if (!rows) return null;
  return { on, items: rows.map((row): RavelryEditView => {
    const detail = row.detail as unknown as (Partial<AskDetail> & Partial<ChangedDetail> & { reason?: string }) | null;
    return {
      ravelry_id: Number(row.ravelry_id), field: row.field, state: row.state, sent: row.seen !== null, edited_at: row.edited_at, next_try_at: row.next_try_at, reason: detail?.reason ?? null,
      ask: row.state === "ask" && detail?.id ? { id: detail.id, words: cut(detail.words ?? ""), ids: detail.ids ?? [], gauge: detail.gauge ?? null } : null,
      changed: row.state === "changed" && detail?.id ? { id: detail.id, ravelry: cut(detail.ravelry_words ?? ""), baseline: cut(detail.baseline_words ?? ""), lost: detail.lost === true } : null,
      warning: row.warning as unknown as RavelryEditView["warning"],
    };
  }) };
}
