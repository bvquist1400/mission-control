import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedRoute } from "@/lib/supabase/route-auth";
import { isPostgrestNotFound } from "@/lib/supabase/errors";
import { withCorsHeaders } from "@/lib/cors";
import { CraftNotFoundError, loadCraftView } from "@/lib/craft/loader";
import { CraftSetupRefusal, createCraftSetup, loadCraftResetPreview, loadCraftSetupPreview, removeCraftProject, resetCraftProject } from "@/lib/craft/setup-service";
import { sendEditsLater } from "@/lib/ravelry/edits-later";
import { GearRefusal, commitCraftGear, previewCraftGear, readCraftGear } from "@/lib/craft/gear-service";
import {
  CraftWriteError, deleteNote, readBreak, writeAddBack, writeBreak, writeCheck, writeConvert, writeFrog, writeMatch, writeNote, writePart, writeQuietTimer, writeRaiseUndo, writeReach, writeReached, writeRelabel,
  writeRowGauge, writeRows, writeSection, writeSitting, writeSittingRows, writeSwitchBack, writeTimer, writeTotal,
} from "@/lib/craft/write-service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const jsonFor = (request: NextRequest) => (body: unknown, status: number) => withCorsHeaders(NextResponse.json(body, {
  status, headers: { "Cache-Control": "no-store" },
}), request);

export async function craftGet(request: NextRequest, projectId?: string) {
  const json = jsonFor(request);
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) return auth.response as Response;
    if (projectId !== undefined && !UUID.test(projectId)) {
      return json({ error: "projectId must be a UUID" }, 400);
    }
    return json(await loadCraftView(auth.context.supabase, auth.context.userId, projectId), 200);
  } catch (error) {
    if (error instanceof CraftNotFoundError || isPostgrestNotFound(error as { code: string } | null)) return json({ error: "Craft project not found" }, 404);
    console.error("Error reading craft project:", error);
    return json({ error: "Internal server error" }, 500);
  }
}

type SetupAction = "preview" | "create" | "remove" | "reset_preview" | "reset";
const NOT_FOUND = { preview: "Project not found", create: "Project not found", remove: "Craft project not found", reset_preview: "Project not found", reset: "Project not found" } as const;

/** GET /api/craft/setup/[id] (preview), POST same (Create), DELETE /api/craft/[id] (Remove), GET/POST /api/craft/[id]/reset (S4 Reset). */
export async function craftSetupRoute(request: NextRequest, action: SetupAction, projectId: string) {
  const json = jsonFor(request);
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) return auth.response as Response;
    if (!UUID.test(projectId)) return json({ error: "projectId must be a UUID" }, 400);
    const { supabase, userId } = auth.context;
    if (action === "preview") return json(await loadCraftSetupPreview(supabase, userId, projectId), 200);
    if (action === "remove") return json(await removeCraftProject(supabase, userId, projectId), 200);
    if (action === "reset_preview") return json(await loadCraftResetPreview(supabase, userId, projectId), 200);
    let body: unknown;
    try { body = await request.json(); } catch { return json({ error: "Body must be JSON" }, 400); }
    if (action === "reset") return json(await resetCraftProject(supabase, userId, projectId, body), 200);
    return json(await createCraftSetup(supabase, userId, projectId, body), 201);
  } catch (error) {
    if (error instanceof CraftSetupRefusal) return json({ error: error.message, reason: error.reason, ...(error.stops ? { stops: error.stops } : {}) }, error.status);
    if (isPostgrestNotFound(error as { code: string } | null)) return json({ error: NOT_FOUND[action] }, 404);
    console.error(`Error in craft setup (${action}):`, error);
    return json({ error: "Internal server error" }, 500);
  }
}

export type CraftWriteKind = "row" | "timer" | "sittings" | "total" | "note" | "note_delete" | "frog" | "check" | "part" | "sitting_rows" | "reach" | "relabel" | "section"
  | "reached" | "convert" | "switch_back" | "raise_undo" | "match" | "add_back" | "break" | "quiet_timer" | "row_gauge";
const WRITERS = { row: writeRows, timer: writeTimer, sittings: writeSitting, total: writeTotal, note: writeNote, note_delete: deleteNote, frog: writeFrog, check: writeCheck, part: writePart, sitting_rows: writeSittingRows, reach: writeReach, relabel: writeRelabel, section: writeSection,
  // 084: Mark reached on a measured section, Convert this project…, Switch back, the raise's Undo, Match, Add back, break time.
  reached: writeReached, convert: writeConvert, switch_back: writeSwitchBack, raise_undo: writeRaiseUndo, match: writeMatch, add_back: writeAddBack, break: writeBreak,
  // 085: the quiet timer (start, pause, settle) and the row gauge.
  quiet_timer: writeQuietTimer, row_gauge: writeRowGauge } as const;

/**
 * S2 writes: POST /api/craft/[id]/row | timer | sittings | total | notes, DELETE /api/craft/[id]/notes; S3: POST /api/craft/[id]/frog; S3 FR3:
 * POST /api/craft/[id]/check (tick checks) and /part (Work on this part); craft estimates E3: POST /api/craft/[id]/sitting-rows
 * (add rows to a sitting already logged); 083: POST /api/craft/[id]/reach (Mark reached) and /relabel (Check round labels…); 084: /reached,
 * /convert, /switch-back, /raise-undo, /match, /add-back and /break; 085: /quiet-timer and /row-gauge. Same auth path as
 * every craft route (the FamCal and Actions keys are refused before any read), user filters inside, PGRST116 → 404 only.
 */
export async function craftWriteRoute(request: NextRequest, kind: CraftWriteKind, projectId: string) {
  const json = jsonFor(request);
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) return auth.response as Response;
    if (!UUID.test(projectId)) return json({ error: "projectId must be a UUID" }, 400);
    let body: unknown;
    try { body = await request.json(); } catch { return json({ error: "Body must be JSON" }, 400); }
    const { supabase, userId } = auth.context;
    const reply = await WRITERS[kind](supabase, userId, projectId.toLowerCase(), body);
    // Ravelry 2b: saved. On a linked project these go to Ravelry by themselves, after the reply and a quiet moment.
    if (kind === "note" || kind === "note_delete" || kind === "row_gauge") sendEditsLater(auth.context, projectId.toLowerCase());
    const created = ((kind === "sittings" || kind === "frog") && !(reply as { duplicate?: boolean }).duplicate) || kind === "note";
    return json(reply, created ? 201 : 200);
  } catch (error) {
    if (error instanceof CraftWriteError) return json({ error: error.message, reason: error.reason, ...error.extra }, error.status);
    if (isPostgrestNotFound(error as { code: string } | null)) return json({ error: "Craft project or part not found" }, 404);
    console.error(`Error in craft write (${kind}):`, error);
    return json({ error: "Internal server error" }, 500);
  }
}

/** Slice 3: GET /api/craft/[id]/break, the break time on the round he is on. */
export async function craftBreakRead(request: NextRequest, projectId: string) {
  const json = jsonFor(request);
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) return auth.response as Response;
    const query = request.nextUrl.searchParams;
    if (!UUID.test(projectId) || !UUID.test(query.get("part_id") ?? "")) return json({ error: "projectId and part_id must be UUIDs" }, 400);
    return json(await readBreak(auth.context.supabase, auth.context.userId, projectId.toLowerCase(), query), 200);
  } catch (error) {
    if (error instanceof CraftWriteError) return json({ error: error.message, reason: error.reason }, error.status);
    if (isPostgrestNotFound(error as { code: string } | null)) return json({ error: "Craft project or part not found" }, 404);
    console.error("Error reading the break time:", (error as { code?: string })?.code ?? "error");
    return json({ error: "Internal server error" }, 500);
  }
}

/**
 * Ravelry 2a: GET /api/craft/[id]/gear (the needles line and yarn rows), POST /api/craft/[id]/gear/preview (what a
 * change does + its token; writes nothing) and POST /api/craft/[id]/gear (commit with that token). Same auth path as
 * every craft route (the screen, the MCP's signed-in path and the legacy key; the FamCal and Actions keys are refused
 * before any read by their allowlists); the Ravelry key is never involved.
 */
export async function craftGearRoute(request: NextRequest, action: "read" | "preview" | "commit", projectId: string) {
  const json = jsonFor(request);
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) return auth.response as Response;
    if (!UUID.test(projectId)) return json({ error: "projectId must be a UUID" }, 400);
    const { supabase, userId } = auth.context;
    const id = projectId.toLowerCase();
    if (action === "read") return json(await readCraftGear(supabase, userId, id), 200);
    let body: unknown;
    try { body = await request.json(); } catch { return json({ error: "Body must be JSON", reason: "bad_body" }, 400); }
    if (action === "preview") return json(await previewCraftGear(supabase, userId, id, body), 200);
    const saved = await commitCraftGear(supabase, userId, id, body);
    if ((body as { change: { kind?: unknown } }).change.kind === "needles") sendEditsLater(auth.context, id);
    return json(saved, 200);
  } catch (error) {
    if (error instanceof GearRefusal) return json({ error: error.message, reason: error.reason }, error.status);
    if (isPostgrestNotFound(error as { code: string } | null)) return json({ error: "Craft project not found" }, 404);
    if ((error as { code?: string })?.code === "23514") return json({ error: "A value is out of range.", reason: "bad_input" }, 400);
    console.error(`Error in craft gear (${action}):`, (error as { code?: string })?.code ?? (error as { name?: string })?.name ?? "error");
    return json({ error: "Internal server error" }, 500);
  }
}
