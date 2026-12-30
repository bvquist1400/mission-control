/**
 * Ravelry 2a: the needles line and yarn rows, server side. Read, preview (a token, nothing written) and commit, the
 * craft_setup pattern: the token is sha256 over the state the preview saw (the needles line, every yarn row of the
 * project with each field, and the project's gear revision = its latest craft_gear_commits row id) plus the project id
 * and the exact change, so a commit is refused (409 `changed`) when anything changed since the preview or when it came
 * from another project's preview. Single use (fix round 1): before writing, the commit records itself in
 * craft_gear_commits (migration 078) with its token and the revision it was made from; UNIQUE (user, project,
 * base_rev) and UNIQUE (user, token) make the second of two commits from one preview a 409, also when they arrive
 * together and also when the state later returns to what the preview saw (every commit advances the revision). Then
 * each write is a compare-and-set on what the preview saw (the needles line's old value; the yarn row's `updated_at`),
 * so an edit landing between the check and the write is refused too, never overwritten; a commit whose write fails
 * deletes its own record. Every read and write filters by user and project and runs as the caller (RLS).
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { pagedSelect } from "@/lib/supabase/batch";
import { loadCraftView } from "@/lib/craft/loader";
import {
  GearInputError, editedYarn, gearChangeSummary, gearYarnView, parseGearChange, yarnColorText,
  type GearChange, type GearYarnRow,
} from "@/lib/craft/gear";
import { ravelryAvailableFor, ravelryEditsOn } from "@/lib/ravelry/config";
import { ravelryPartsText } from "@/lib/ravelry/fields";
import { buildRavelryState, ravelryLinkRows } from "@/lib/ravelry/state";

type Client = SupabaseClient<Database>;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const YARN_COLUMNS = "id, part_id, role, name, color, weight, yards_per_skein, skeins_on_hand, yards_needed, yards_needed_min, created_at, updated_at";

export class GearRefusal extends Error {
  readonly status: number; readonly reason: string;
  constructor(status: number, reason: string, message: string) { super(message); this.status = status; this.reason = reason; }
}
export const GEAR_WORDS = {
  changed: "The yarn or tools changed since the preview (or that preview was already used). Preview again.",
  nothing: "That changes nothing.",
  no_yarn: "That yarn row isn't on this project.",
  no_part: "That piece isn't on this craft screen.",
  not_craft: "This project isn't on the craft screen.",
} as const;

interface GearState { project_id: string; project_name: string; craft: string; gear: string | null; rev: number; yarns: GearYarnRow[]; parts: { id: string; name: string }[] }

async function readState(supabase: Client, userId: string, projectId: string): Promise<GearState> {
  const { data: craft, error } = await supabase.from("craft_projects").select("project_id, craft, gear").eq("user_id", userId).eq("project_id", projectId).maybeSingle();
  if (error) throw error;
  if (!craft) throw new GearRefusal(404, "not_craft", GEAR_WORDS.not_craft);
  const [project, rev, yarns, parts] = await Promise.all([
    supabase.from("projects").select("id, name").eq("user_id", userId).eq("id", projectId).maybeSingle(),
    supabase.from("craft_gear_commits").select("id").eq("user_id", userId).eq("project_id", projectId).order("id", { ascending: false }).limit(1).maybeSingle(),
    pagedSelect<GearYarnRow>((from, to) => supabase.from("craft_yarns").select(YARN_COLUMNS).eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to)),
    pagedSelect<{ id: string; name: string }>((from, to) => supabase.from("craft_parts").select("id, name").eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to)),
  ]);
  if (project.error) throw project.error;
  if (rev.error) throw rev.error;
  return { project_id: projectId, project_name: (project.data as { name?: string } | null)?.name ?? "", craft: craft.craft, gear: craft.gear ?? null, rev: Number(rev.data?.id ?? 0), yarns, parts };
}

const field = (value: unknown) => (value === null || value === undefined ? "" : String(value));
/** The state text a token covers: the needles line and every yarn row, sorted by id; texts hashed so no separator can be forged. */
export function gearStateText(state: Pick<GearState, "project_id" | "gear" | "yarns" | "rev">): string {
  const rows = [...state.yarns].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((y) => [
    "y", y.id, field(y.part_id), sha(field(y.role)), sha(y.name), sha(field(y.color)), sha(field(y.weight)),
    field(y.yards_per_skein), field(y.skeins_on_hand), field(y.yards_needed), field(y.yards_needed_min), field(y.updated_at),
  ].join("|"));
  return [`craft-gear-v2|${state.project_id}`, `r|${state.rev}`, `g|${state.gear === null ? "-" : sha(state.gear)}`, ...rows].join("\n");
}
/** The change in one canonical text (keys in a fixed order). */
export function gearChangeText(change: GearChange): string {
  if (change.kind === "needles") return `needles|${change.needles === null ? "-" : sha(change.needles)}`;
  if (change.kind === "yarn_remove") return `yarn_remove|${change.yarn_id}`;
  const y = change.yarn;
  const parts = (["name", "colour", "lot", "weight", "skeins", "yards_per_skein"] as const).map((key) => (key in y ? `${key}=${y[key] === null ? "-" : sha(String(y[key]))}` : `${key}~`));
  return change.kind === "yarn_add" ? `yarn_add|${field(change.part_id)}|${parts.join("|")}` : `yarn_edit|${change.yarn_id}|${parts.join("|")}`;
}
export const gearToken = (state: Pick<GearState, "project_id" | "gear" | "yarns" | "rev">, change: GearChange) => sha(`${sha(gearStateText(state))}|${sha(gearChangeText(change))}`);

function readView(state: GearState) {
  const partName = (id: string | null) => (id ? state.parts.find((p) => p.id === id)?.name ?? null : null);
  // The card's order: oldest first, then id (fix round 1: the sheet listed rows by id).
  const yarns = [...state.yarns].sort((a, b) => field(a.created_at).localeCompare(field(b.created_at)) || a.id.localeCompare(b.id)).map((y) => gearYarnView(y, partName(y.part_id)));
  return { project_id: state.project_id, project: state.project_name, craft: state.craft, needles: state.gear?.trim() || null, yarns };
}

/** GET: the needles line and the yarn rows (typed and From Ravelry), with each row's id for edits. */
export async function readCraftGear(supabase: Client, userId: string, projectId: string) {
  return readView(await readState(supabase, userId, projectId));
}

/**
 * Ravelry 2b: does this project's needles line go to a linked Ravelry project by itself? The same question 088's trigger
 * asks (craft_ravelry_target), answered from the links; a failed read only leaves the sentence out.
 */
async function goesToRavelry(supabase: Client, userId: string, projectId: string): Promise<boolean> {
  if (!ravelryAvailableFor(userId) || !ravelryEditsOn()) return false;
  try {
    const links = buildRavelryState(true, await ravelryLinkRows(supabase, userId, projectId), []).links;
    return links.some((link) => link.part_id === null) || links.length === 1;
  } catch { return false; }
}
const withRavelry = async (summary: string, supabase: Client, userId: string, projectId: string, change: GearChange, before: string | null) => {
  const words = change.kind === "needles" ? ravelryPartsText(before, change.needles) : "";
  return words && await goesToRavelry(supabase, userId, projectId) ? `${summary}${words}` : summary;
};

function checkChange(change: GearChange, state: GearState): string {
  if (change.kind === "yarn_add" && change.part_id && !state.parts.some((p) => p.id === change.part_id)) throw new GearRefusal(400, "no_part", GEAR_WORDS.no_part);
  if ((change.kind === "yarn_edit" || change.kind === "yarn_remove") && !state.yarns.some((y) => y.id === change.yarn_id)) throw new GearRefusal(404, "no_yarn", GEAR_WORDS.no_yarn);
  let summary: string | null;
  // An edit's colour + lot are only checked together against the row (e.g. longer than 60 together): a plain 400.
  try { summary = gearChangeSummary(change, state, state.craft); } catch (error) {
    if (error instanceof GearInputError) throw new GearRefusal(400, "bad_input", error.message);
    throw error;
  }
  if (!summary) throw new GearRefusal(400, "nothing", GEAR_WORDS.nothing);
  return summary;
}
function parse(raw: unknown, keys: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new GearRefusal(400, "bad_body", "Body must be a JSON object.");
  const extra = Object.keys(raw).filter((key) => !keys.includes(key));
  if (extra.length) throw new GearRefusal(400, "bad_body", `Unknown field: ${extra.join(", ")}.`);
  return raw as Record<string, unknown>;
}
function changeOf(body: Record<string, unknown>): GearChange {
  try { return parseGearChange(body.change); } catch (error) {
    if (error instanceof GearInputError) throw new GearRefusal(400, "bad_input", error.message);
    throw error;
  }
}

/** Preview: what the change does and its token. Writes nothing. */
export async function previewCraftGear(supabase: Client, userId: string, projectId: string, raw: unknown) {
  const body = parse(raw, ["change"]);
  const change = changeOf(body);
  const state = await readState(supabase, userId, projectId);
  const summary = await withRavelry(checkChange(change, state), supabase, userId, projectId, change, state.gear);
  return { token: gearToken(state, change), summary, change, before: readView(state) };
}

/** Commit: the preview's change and token. Refused (409 changed) unless the state is exactly what the preview saw. */
export async function commitCraftGear(supabase: Client, userId: string, projectId: string, raw: unknown) {
  const body = parse(raw, ["change", "token"]);
  const change = changeOf(body);
  if (typeof body.token !== "string" || !/^[0-9a-f]{64}$/.test(body.token)) throw new GearRefusal(400, "bad_input", "token is required: preview first and send its token.");
  const state = await readState(supabase, userId, projectId);
  if (gearToken(state, change) !== body.token) throw new GearRefusal(409, "changed", GEAR_WORDS.changed);
  const summary = checkChange(change, state);
  // Single use: record the commit first. A second commit of this preview (in flight now, or a replay after the state
  // came back) hits a unique key and is refused before anything is written.
  const { data: record, error: recordError } = await supabase.from("craft_gear_commits")
    .insert({ user_id: userId, project_id: projectId, base_rev: state.rev, token: body.token }).select("id").single();
  if (recordError) {
    if ((recordError as { code?: string }).code === "23505") throw new GearRefusal(409, "changed", GEAR_WORDS.changed);
    throw recordError;
  }
  try {
    await writeChange(supabase, userId, projectId, change, state);
  } catch (error) {
    // The change didn't happen: take the record back so the revision is what it was (best effort; a leftover record
    // only makes the preview stale, never lets anything through).
    await supabase.from("craft_gear_commits").delete().eq("user_id", userId).eq("project_id", projectId).eq("id", (record as { id: number }).id);
    throw error;
  }
  return { saved: true, summary: await withRavelry(summary, supabase, userId, projectId, change, state.gear), gear: await readCraftGear(supabase, userId, projectId), view: await loadCraftView(supabase, userId, projectId) };
}

async function writeChange(supabase: Client, userId: string, projectId: string, change: GearChange, state: GearState) {
  const lost = () => new GearRefusal(409, "changed", GEAR_WORDS.changed);
  if (change.kind === "needles") {
    let q = supabase.from("craft_projects").update({ gear: change.needles }).eq("user_id", userId).eq("project_id", projectId);
    q = state.gear === null ? q.is("gear", null) : q.eq("gear", state.gear);
    const { data, error } = await q.select("project_id");
    if (error) throw error;
    if (!data?.length) throw lost();
  } else if (change.kind === "yarn_add") {
    const y = change.yarn;
    const { error } = await supabase.from("craft_yarns").insert({
      user_id: userId, project_id: projectId, part_id: change.part_id, role: null, name: y.name, color: yarnColorText(y.colour, y.lot),
      weight: y.weight, skeins_on_hand: y.skeins, yards_per_skein: y.yards_per_skein,
    });
    if (error) throw error;
  } else {
    const row = state.yarns.find((yarn) => yarn.id === change.yarn_id) as GearYarnRow;
    const base = () => supabase.from("craft_yarns");
    const { data, error } = change.kind === "yarn_edit"
      ? await base().update(editedYarn(row, change.yarn)).eq("user_id", userId).eq("project_id", projectId).eq("id", row.id).eq("updated_at", row.updated_at).select("id")
      : await base().delete().eq("user_id", userId).eq("project_id", projectId).eq("id", row.id).eq("updated_at", row.updated_at).select("id");
    if (error) throw error;
    if (!data?.length) throw lost();
  }
}
