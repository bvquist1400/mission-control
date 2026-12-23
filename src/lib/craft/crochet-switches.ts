/**
 * Server-only: the two switches a crochet project gets from Set up, the half row (craft_parts.quarters) and
 * "Count is 195?" where a section ends (craft_segments.close_check, on sections whose checklist has a "Count …" step).
 *
 * Remove and Reset refuse while either is on (072/075), because they were once set by hand for work Set up couldn't
 * make again. Set up can now, so when only switches nothing was recorded with stop either one, they are turned
 * off and it is asked again; refused again, they go back on. One half row or one confirmed count and it stays, and so does the refusal.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { chunks, pagedSelect } from "@/lib/supabase/batch";
import { isCountItemText } from "@/lib/craft/actions";

type Client = SupabaseClient<Database>;

/** The keys craft_remove_blockers and craft_reset_blockers use for the two switches. */
export const SWITCH_BLOCKERS = ["quarters", "close_checks"];

export interface SwitchState {
  craft: string;
  parts: { id: string; quarters: boolean; quarter: number; quarter_row: number | null }[];
  segments: { id: string; task_id: string | null; close_check: boolean }[];
  /** The plain "Count …" steps of those sections' tasks. */
  countSteps: { task_id: string; is_done: boolean | null }[];
}

const counts = (state: SwitchState, taskId: string | null) => state.countSteps.filter((step) => step.task_id === taskId);

/** True when the switches are Set up's own and nothing was recorded with them. */
export function switchesUnused(state: SwitchState): boolean {
  return state.craft === "crochet"
    && state.parts.every((part) => part.quarter === 0 && part.quarter_row === null)
    && state.segments.every((segment) => !segment.close_check || counts(state, segment.task_id).every((step) => !step.is_done));
}

export async function readSwitches(client: Client, userId: string, projectId: string): Promise<SwitchState> {
  const [craft, parts] = await Promise.all([
    client.from("craft_projects").select("craft").eq("user_id", userId).eq("project_id", projectId).maybeSingle(),
    pagedSelect<SwitchState["parts"][number]>((from, to) => client.from("craft_parts").select("id, quarters, quarter, quarter_row")
      .eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to)),
  ]);
  if (craft.error) throw craft.error;
  const segments = (await Promise.all(chunks(parts.map((part) => part.id)).map((ids) => pagedSelect<SwitchState["segments"][number]>((from, to) => client
    .from("craft_segments").select("id, task_id, close_check").eq("user_id", userId).in("part_id", ids).order("id").range(from, to))))).flat();
  const taskIds = [...new Set(segments.map((segment) => segment.task_id).filter((id): id is string => Boolean(id)))];
  const steps = (await Promise.all(chunks(taskIds).map((ids) => pagedSelect<{ task_id: string; text: string; is_done: boolean | null }>((from, to) => client
    .from("task_checklist_items").select("task_id, text, is_done").eq("user_id", userId).in("task_id", ids).is("craft_part_id", null).order("id").range(from, to))))).flat();
  return { craft: craft.data?.craft ?? "other", parts, segments, countSteps: steps.filter((step) => isCountItemText(step.text)) };
}

/** Which rows a change of switches touched, so it can be put back. */
export interface Switches { parts: string[]; segments: string[] }

async function write(client: Client, userId: string, rows: Switches, on: boolean) {
  for (const ids of chunks(rows.parts)) {
    const { error } = await client.from("craft_parts").update({ quarters: on }).eq("user_id", userId).in("id", ids);
    if (error) throw error;
  }
  for (const ids of chunks(rows.segments)) {
    const { error } = await client.from("craft_segments").update({ close_check: on }).eq("user_id", userId).in("id", ids);
    if (error) throw error;
  }
}

/**
 * After Set up or Reset. Nothing for other crafts. A section whose count step is already done gets no question.
 * A failure is logged, not thrown: the project is set up either way, and works without the two extras.
 */
export async function turnOnSwitches(client: Client, userId: string, projectId: string): Promise<void> {
  try {
    const state = await readSwitches(client, userId, projectId);
    if (state.craft !== "crochet") return;
    await write(client, userId, {
      parts: state.parts.map((part) => part.id),
      segments: state.segments.filter((segment) => {
        const steps = counts(state, segment.task_id);
        return steps.length > 0 && steps.every((step) => !step.is_done);
      }).map((segment) => segment.id),
    }, true);
  } catch (error) {
    console.error("The crochet half row and count question weren't turned on:", error);
  }
}

/** Turns unused switches off and returns what to put back, or null when there was nothing to do. */
async function turnOffSwitches(client: Client, userId: string, projectId: string): Promise<Switches | null> {
  const state = await readSwitches(client, userId, projectId);
  const on: Switches = {
    parts: state.parts.filter((part) => part.quarters).map((part) => part.id),
    segments: state.segments.filter((segment) => segment.close_check).map((segment) => segment.id),
  };
  if (!switchesUnused(state) || !(on.parts.length || on.segments.length)) return null;
  await write(client, userId, on, false);
  return on;
}

async function putBackSwitches(client: Client, userId: string, saved: Switches | null): Promise<void> {
  if (!saved) return;
  try {
    await write(client, userId, saved, true);
  } catch (error) {
    console.error("The crochet half row and count question weren't put back:", error);
  }
}

type Refusable = { error: { code?: string; details?: string | null } | null };

/**
 * Remove's and Reset's call, and once more with the unused switches off when they are all that refuses it (`code`);
 * refused again, they go back on. Nothing is read or written for a project they don't stop.
 */
export async function pastSwitches<T extends Refusable>(client: Client, userId: string, projectId: string, code: string, call: (switched: boolean) => PromiseLike<T>): Promise<T> {
  const first = await call(false);
  const keys = String(first.error?.details ?? "").split(",").filter(Boolean);
  if (first.error?.code !== code || !keys.length || !keys.every((key) => SWITCH_BLOCKERS.includes(key))) return first;
  const off = await turnOffSwitches(client, userId, projectId);
  if (!off) return first;
  try {
    const again = await call(true);
    if (again.error) await putBackSwitches(client, userId, off);
    return again;
  } catch (error) {
    await putBackSwitches(client, userId, off);
    throw error;
  }
}

/** Remove's and Reset's blockers as they really stand: unused switches aren't work that would be lost. */
export async function blockersInUse(client: Client, userId: string, projectId: string, blockers: string[]): Promise<string[]> {
  if (!blockers.some((key) => SWITCH_BLOCKERS.includes(key))) return blockers;
  return switchesUnused(await readSwitches(client, userId, projectId)) ? blockers.filter((key) => !SWITCH_BLOCKERS.includes(key)) : blockers;
}
