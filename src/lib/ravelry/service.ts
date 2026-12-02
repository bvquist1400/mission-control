/**
 * Ravelry 1/4: link, import and Send progress (plan §1–§4). Server-only. Every Baseline read and write uses the
 * caller's own Supabase client (RLS) with user filters; every Ravelry call goes through `client.ts`. Calls happen only
 * because a person tapped something: no polling, no cron, no queue. His project list and the import reads are cached
 * for 10 minutes per server instance; the send always reads Ravelry fresh.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { loadCraftView } from "@/lib/craft/loader";
import { pagedSelect } from "@/lib/supabase/batch";
import type { RavelryConfig } from "@/lib/ravelry/config";
import { RavelryError, type RavelryClient, type RavelryJson } from "@/lib/ravelry/client";
import { buildImportPlan, importSummary, parseRavelryProjectUrl, storedRavelryLink, type ImportPlan } from "@/lib/ravelry/import";
import { percentFor, ravelryProgress } from "@/lib/ravelry/progress";
import { changedFields, copyNote, copyValueText, readProgress, type ChangedField } from "@/lib/ravelry/send";
import { linkForPart, type RavelryProjectChoice } from "@/lib/ravelry/types";
import { buildRavelryState, ravelryLinkRows, yarnRows } from "@/lib/ravelry/state";
import { RAVELRY_STATUS_NAMES, RAVELRY_WORDS, RAVELRY_YARN_ROLE, type RavelryFailure, type RavelryStatusChoice } from "@/lib/ravelry/words";

type Client = SupabaseClient<Database>;

/** A refusal the route turns into `{ error, reason, ...extra }` with this status. */
export class RavelryRefusal extends Error {
  readonly status: number;
  readonly reason: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, reason: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status; this.reason = reason; this.extra = extra;
  }
}
const refuse = (status: number, reason: RavelryFailure | string, extra: Record<string, unknown> = {}, message?: string) =>
  new RavelryRefusal(status, reason, message ?? RAVELRY_WORDS[reason as RavelryFailure] ?? "Not done.", extra);

/** A Ravelry failure as a route refusal: 401/403 → 502 key, 404 → 404 gone, busy → 503, others 502. */
export function refusalFor(error: RavelryError): RavelryRefusal {
  const status = error.kind === "gone" ? 404 : error.kind === "busy" ? 503 : 502;
  return refuse(status, error.kind);
}

// ── Caches (per server instance; tap-driven reads only) ──────────────────────
export const CACHE_MS = 10 * 60 * 1000;
const listCache = new Map<string, { at: number; projects: RavelryJson[] }>();
const importCache = new Map<string, { at: number; project: RavelryJson; pattern: RavelryJson | null }>();
export function clearRavelryCaches() { listCache.clear(); importCache.clear(); inFlight.clear(); recentSends.clear(); }

async function projectList(config: RavelryConfig, client: RavelryClient, now: number, fresh = false): Promise<RavelryJson[]> {
  const hit = listCache.get(config.username);
  if (!fresh && hit && now - hit.at < CACHE_MS) return hit.projects;
  const projects = await client.listProjects();
  listCache.set(config.username, { at: now, projects });
  return projects;
}

const ravelryDate = (value: unknown) => {
  if (typeof value !== "string") return null;
  const m = value.match(/^(\d{4})\/(\d{2})\/(\d{2})(?: (\d{2}):(\d{2}):(\d{2}) ([+-]\d{2})(\d{2}))?$/);
  if (!m) return null;
  return m[4] ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7]}:${m[8]}` : `${m[1]}-${m[2]}-${m[3]}`;
};

/** His projects, newest first (Ravelry's `created_` sort, then re-sorted here by created time). */
export async function listRavelryProjects(config: RavelryConfig, client: RavelryClient, now = Date.now()): Promise<RavelryProjectChoice[]> {
  const projects = await projectList(config, client, now);
  return projects.flatMap((p): RavelryProjectChoice[] => {
    const id = typeof p.id === "number" ? p.id : NaN, permalink = typeof p.permalink === "string" ? p.permalink : "";
    if (!Number.isInteger(id) || !permalink) return [];
    return [{ id, permalink, name: typeof p.name === "string" && p.name.trim() ? p.name : "Untitled project",
      status_name: typeof p.status_name === "string" ? p.status_name : null, progress: readProgress(p),
      pattern_name: typeof p.pattern_name === "string" ? p.pattern_name : null, created_at: ravelryDate(p.created_at) }];
  }).sort((a, b) => (Date.parse(b.created_at ?? "") || 0) - (Date.parse(a.created_at ?? "") || 0));
}

/** Refuse a project that isn't under his username (Ravelry scopes the path, this is a second check). */
function assertOwnProject(project: RavelryJson, config: RavelryConfig) {
  const user = project.user as { username?: unknown } | undefined;
  if (user && typeof user.username === "string" && user.username.toLowerCase() !== config.username.toLowerCase()) throw refuse(403, "not_yours");
}

async function importReads(config: RavelryConfig, client: RavelryClient, ref: string | number, now: number) {
  const key = `${config.username}:${ref}`;
  const hit = importCache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit;
  const project = await client.getProject(ref);
  assertOwnProject(project, config);
  const patternId = typeof project.pattern_id === "number" ? project.pattern_id : null;
  let pattern: RavelryJson | null = null;
  if (patternId) {
    try { pattern = await client.getPattern(patternId); }
    catch (error) { if (!(error instanceof RavelryError && error.kind === "gone")) throw error; }
  }
  const entry = { at: now, project, pattern };
  importCache.set(key, entry);
  if (typeof project.id === "number") importCache.set(`${config.username}:${project.id}`, entry);
  return entry;
}

// ── Baseline side ────────────────────────────────────────────────────────────
async function craftProjectRow(supabase: Client, userId: string, projectId: string) {
  const { data, error } = await supabase.from("craft_projects").select("project_id, gear").eq("user_id", userId).eq("project_id", projectId).single();
  if (error) throw error;
  return data;
}
async function partsOf(supabase: Client, userId: string, projectId: string) {
  return pagedSelect<{ id: string; name: string }>((from, to) => supabase.from("craft_parts").select("id, name").eq("user_id", userId).eq("project_id", projectId).order("id").range(from, to));
}
/** The part a link body names: null (whole project) or a part of this project. */
async function scopePart(supabase: Client, userId: string, projectId: string, partId: unknown): Promise<string | null> {
  if (partId === null || partId === undefined || partId === "") return null;
  if (typeof partId !== "string") throw refuse(400, "bad_body", {}, "part_id must be a part of this project or null.");
  const parts = await partsOf(supabase, userId, projectId);
  const part = parts.find((p) => p.id === partId.toLowerCase());
  if (!part) throw refuse(400, "bad_body", {}, "That part isn't on this craft screen.");
  return part.id;
}

/** Which Ravelry project a link body or a stored link means: a numeric id, or a pasted link's permalink. */
function ravelryRef(body: Record<string, unknown>, config: RavelryConfig): string | number {
  if (typeof body.ravelry_id === "number" && Number.isInteger(body.ravelry_id) && body.ravelry_id > 0) return body.ravelry_id;
  if (typeof body.url === "string") {
    const parsed = parseRavelryProjectUrl(body.url, config.username);
    if (!parsed.ok) throw refuse(400, parsed.reason);
    return parsed.id ?? parsed.permalink;
  }
  throw refuse(400, "bad_link");
}

const allowed = (body: unknown, keys: string[]) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw refuse(400, "bad_body", {}, "Body must be a JSON object.");
  const extra = Object.keys(body).filter((key) => !keys.includes(key));
  if (extra.length) throw refuse(400, "bad_body", {}, `Unknown field: ${extra.join(", ")}.`);
  return body as Record<string, unknown>;
};

export interface LinkPreview {
  plan: ImportPlan; part_id: string | null; again: boolean; replaces_yarns: number;
  gear_mine: string | null; gear_differs: boolean; summary: string; summary_ravelry_gear: string;
}

export async function previewLink(supabase: Client, userId: string, projectId: string, config: RavelryConfig, client: RavelryClient,
  query: { ravelry_id?: string | null; url?: string | null; part_id?: string | null }, now = Date.now()): Promise<LinkPreview> {
  const body: Record<string, unknown> = { part_id: query.part_id ?? null };
  if (query.ravelry_id) body.ravelry_id = /^[1-9][0-9]{0,15}$/.test(query.ravelry_id) ? Number(query.ravelry_id) : -1;
  if (query.url) body.url = query.url;
  const [craft, partId] = await Promise.all([craftProjectRow(supabase, userId, projectId), scopePart(supabase, userId, projectId, body.part_id)]);
  const ref = ravelryRef(body, config);
  const reads = await importReads(config, client, ref, now);
  const plan = buildImportPlan(reads.project, reads.pattern, config.username);
  const [links, yarns] = await Promise.all([ravelryLinkRows(supabase, userId, projectId), yarnRows(supabase, userId, projectId)]);
  const again = links.some((row) => (row.part_id ?? null) === partId && storedRavelryLink(row.url)?.kind === "project");
  const replaces = yarns.filter((y) => y.role === RAVELRY_YARN_ROLE && (y.part_id ?? null) === partId).length;
  const mine = craft.gear?.trim() || null;
  const differs = Boolean(mine && plan.gear && mine !== plan.gear);
  return {
    plan, part_id: partId, again, replaces_yarns: replaces, gear_mine: mine, gear_differs: differs,
    summary: importSummary(plan, again ? { replacesYarns: replaces } : null, Boolean(plan.gear && !mine)),
    summary_ravelry_gear: importSummary(plan, again ? { replacesYarns: replaces } : null, Boolean(plan.gear && mine !== plan.gear)),
  };
}

/**
 * Link and import (and Import again): writes in this order so a failure part-way leaves something "Import again" can
 * finish, never nothing: new links in, old links of that scope out; new Ravelry yarn in, old Ravelry yarn of that scope
 * out (typed yarn untouched); the needles line only when it is empty or he picked "Use Ravelry's". Not one transaction
 * (no new RPC without a migration): a failure says "Not all saved. Tap Import again."
 */
export async function linkAndImport(supabase: Client, userId: string, projectId: string, config: RavelryConfig, client: RavelryClient, raw: unknown, now = Date.now()) {
  const body = allowed(raw, ["ravelry_id", "url", "part_id", "gear"]);
  if (body.gear !== undefined && body.gear !== "keep" && body.gear !== "ravelry") throw refuse(400, "bad_body", {}, "gear must be \"keep\" or \"ravelry\".");
  const [craft, partId] = await Promise.all([craftProjectRow(supabase, userId, projectId), scopePart(supabase, userId, projectId, body.part_id)]);
  const reads = await importReads(config, client, ravelryRef(body, config), now);
  const plan = buildImportPlan(reads.project, reads.pattern, config.username);
  const [oldLinks, oldYarns] = await Promise.all([ravelryLinkRows(supabase, userId, projectId), yarnRows(supabase, userId, projectId)]);
  const scoped = oldLinks.filter((row) => (row.part_id ?? null) === partId && storedRavelryLink(row.url) !== null);
  const scopedYarn = oldYarns.filter((y) => y.role === RAVELRY_YARN_ROLE && (y.part_id ?? null) === partId);
  try {
    const { error: linkError } = await supabase.from("craft_links").insert(plan.links.map((link, i) => ({
      user_id: userId, project_id: projectId, part_id: partId, kind: "ravelry", title: link.title, url: link.url, sort_order: i,
    })));
    if (linkError) throw linkError;
    if (scoped.length) {
      const { error } = await supabase.from("craft_links").delete().eq("user_id", userId).eq("project_id", projectId).in("id", scoped.map((row) => row.id));
      if (error) throw error;
    }
    if (plan.yarns.length) {
      const { error } = await supabase.from("craft_yarns").insert(plan.yarns.map((yarn) => ({ user_id: userId, project_id: projectId, part_id: partId, ...yarn })));
      if (error) throw error;
    }
    if (scopedYarn.length) {
      const { error } = await supabase.from("craft_yarns").delete().eq("user_id", userId).eq("project_id", projectId).in("id", scopedYarn.map((y) => y.id));
      if (error) throw error;
    }
    const mine = craft.gear?.trim() || null;
    if (plan.gear && (!mine || body.gear === "ravelry") && plan.gear !== mine) {
      const { error } = await supabase.from("craft_projects").update({ gear: plan.gear }).eq("user_id", userId).eq("project_id", projectId);
      if (error) throw error;
    }
  } catch (error) {
    console.error("Ravelry import: a craft write failed", (error as { code?: string })?.code ?? "");
    throw refuse(500, "partial", {}, "Not all saved. Tap Import again to finish.");
  }
  return { view: await loadCraftView(supabase, userId, projectId) };
}

/** Unlink: deletes the links it made for that scope. Imported yarn and the needles line stay (plan §3). */
export async function unlinkRavelry(supabase: Client, userId: string, projectId: string, raw: unknown) {
  const body = allowed(raw, ["part_id"]);
  await craftProjectRow(supabase, userId, projectId);
  const partId = await scopePart(supabase, userId, projectId, body.part_id);
  const rows = (await ravelryLinkRows(supabase, userId, projectId)).filter((row) => (row.part_id ?? null) === partId && storedRavelryLink(row.url) !== null);
  if (rows.length) {
    const { error } = await supabase.from("craft_links").delete().eq("user_id", userId).eq("project_id", projectId).in("id", rows.map((row) => row.id));
    if (error) throw error;
  }
  return { removed: rows.length, view: await loadCraftView(supabase, userId, projectId) };
}

// ── Send progress ────────────────────────────────────────────────────────────
async function linkedRef(supabase: Client, userId: string, projectId: string, partId: string | null, available: boolean) {
  const state = buildRavelryState(available, await ravelryLinkRows(supabase, userId, projectId), []);
  const link = partId === null ? state.links.find((l) => l.part_id === null) ?? null : linkForPart(state, partId);
  if (!link || (partId !== null && link.part_id !== partId && link.part_id !== null)) throw refuse(409, "not_linked", {}, "This project isn't linked to Ravelry yet.");
  return link;
}

/** Ravelry's bar now: the single project's number, else (only when it is null) the list entry's, read fresh. */
async function freshProgress(config: RavelryConfig, client: RavelryClient, project: RavelryJson, now: number): Promise<number | null> {
  const own = readProgress(project);
  if (own !== null) return own;
  const list = await projectList(config, client, now, true);
  return readProgress(null, list.find((entry) => entry.id === project.id) ?? null);
}

/** Baseline's number for a link's scope, from the server's own view of the craft screen. */
async function hereProgress(supabase: Client, userId: string, projectId: string, partId: string | null) {
  const view = await loadCraftView(supabase, userId, projectId);
  return ravelryProgress(view, partId);
}

export async function sendPreview(supabase: Client, userId: string, projectId: string, config: RavelryConfig, client: RavelryClient, query: { part_id?: string | null }, now = Date.now()) {
  await craftProjectRow(supabase, userId, projectId);
  const partId = await scopePart(supabase, userId, projectId, query.part_id ?? null);
  const link = await linkedRef(supabase, userId, projectId, partId, true);
  const here = await hereProgress(supabase, userId, projectId, link.part_id);
  const project = await client.getProject(link.project.ravelry_id ?? link.project.permalink);
  assertOwnProject(project, config);
  return {
    part_id: link.part_id,
    ravelry: { name: typeof project.name === "string" ? project.name : link.project.title, progress: await freshProgress(config, client, project, now),
      status_name: typeof project.status_name === "string" ? project.status_name : null, url: link.project.url },
    here,
  };
}

const inFlight = new Set<string>();
const recentSends = new Map<string, { at: number; reply: SendReply }>();

export type SendReply =
  | { status: "same"; ravelry_progress: number | null; percent: number }
  | { status: "sent" | "mismatch"; percent: number; ravelry_progress: number | null; changed: (ChangedField & { before_text: string; after_text: string; before_full: string })[];
      copy_note_id: string; copy_note_title: string; status_name: string | null };

async function saveCopy(supabase: Client, userId: string, projectId: string, projectName: string, ravelryName: string, project: RavelryJson, at: Date) {
  const note = copyNote(projectName, ravelryName, at, project);
  const { data, error } = await supabase.from("notes").insert({ user_id: userId, title: note.title, body_markdown: note.body, note_type: "working_note", status: "archived", pinned: false })
    .select("id, title").single();
  if (error || !data) throw error ?? new Error("note not saved");
  const { error: linkError } = await supabase.from("note_links").insert({ user_id: userId, note_id: data.id, entity_type: "project", entity_id: projectId, link_role: "reference" });
  if (linkError) throw linkError;
  return data as { id: string; title: string };
}

/**
 * Send progress (plan §4 + the 0/4 rules). Order: the server's own % for the link's scope (409 if the sheet showed
 * another), the status id from Ravelry's own list (only when one was picked), a fresh full read (the copy), the lower /
 * same checks, the copy saved in Baseline, the POST with ONLY { progress[, project_status_id] }, a fresh re-read, the
 * comparison. Success only when Ravelry's re-read shows the new number.
 */
export async function sendProgress(supabase: Client, userId: string, projectId: string, config: RavelryConfig, client: RavelryClient, raw: unknown, now = new Date()): Promise<SendReply> {
  const body = allowed(raw, ["part_id", "expected_percent", "status", "confirm_lower", "key"]);
  const status = (body.status ?? "keep") as RavelryStatusChoice;
  if (!["keep", "in_progress", "finished"].includes(status)) throw refuse(400, "bad_body", {}, "status must be keep, in_progress or finished.");
  if (!Number.isInteger(body.expected_percent) || (body.expected_percent as number) < 0 || (body.expected_percent as number) > 100) throw refuse(400, "bad_body", {}, "expected_percent must be a whole number 0–100.");
  if (body.confirm_lower !== undefined && typeof body.confirm_lower !== "boolean") throw refuse(400, "bad_body", {}, "confirm_lower must be true or false.");
  const key = typeof body.key === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.key) ? body.key : null;
  if (key) {
    const done = recentSends.get(`${userId}:${key}`);
    if (done && now.getTime() - done.at < CACHE_MS) return done.reply;
  }
  // Double-tap guard: one send per person at a time (per server instance; the button is disabled while it runs too).
  if (inFlight.has(userId)) throw refuse(409, "in_flight", {}, "A send is already running. Wait for it to finish.");
  inFlight.add(userId);
  try {
    const projectRow = await supabase.from("projects").select("id, name").eq("user_id", userId).eq("id", projectId).single();
    if (projectRow.error) throw projectRow.error;
    await craftProjectRow(supabase, userId, projectId);
    const partId = await scopePart(supabase, userId, projectId, body.part_id ?? null);
    const link = await linkedRef(supabase, userId, projectId, partId, true);
    const here = await hereProgress(supabase, userId, projectId, link.part_id);
    if (status === "finished" && !here.all_finished) throw refuse(409, "not_finished", {}, "Finished is only offered once every part is finished.");
    const percent = percentFor(here, status);
    if (percent === null) throw refuse(409, "no_rows", {}, "There are no rows to count yet, so there is no % to send.");
    const target: number = percent;
    if (percent !== body.expected_percent) throw refuse(409, "changed", { percent }, `The count changed: Baseline now has ${percent}%. Check it and send again.`);

    let statusId: number | null = null;
    if (status !== "keep") {
      const wanted = RAVELRY_STATUS_NAMES[status].toLowerCase();
      const statuses = await client.projectStatuses();
      statusId = statuses.find((s) => s.name.trim().toLowerCase() === wanted)?.id ?? null;
      if (statusId === null) throw refuse(409, "status_unknown", {}, `Ravelry's status list has no "${RAVELRY_STATUS_NAMES[status]}". Nothing was sent.`);
    }

    const before = await client.getProject(link.project.ravelry_id ?? link.project.permalink);
    assertOwnProject(before, config);
    const ravelryId = typeof before.id === "number" ? before.id : null;
    if (!ravelryId) throw refuse(502, "bad_reply");
    const nowMs = now.getTime();
    const beforeProgress = await freshProgress(config, client, before, nowMs);
    const statusChanges = statusId !== null && statusId !== before.project_status_id;
    if ((beforeProgress ?? 0) === percent && !statusChanges) return { status: "same", ravelry_progress: beforeProgress, percent };
    if ((beforeProgress ?? 0) > percent && body.confirm_lower !== true) {
      throw refuse(409, "lower", { ravelry_progress: beforeProgress, percent }, `Sending lowers Ravelry from ${beforeProgress}% to ${percent}%.`);
    }

    let copy: { id: string; title: string };
    try {
      copy = await saveCopy(supabase, userId, projectId, projectRow.data.name, typeof before.name === "string" ? before.name : link.project.title, before, now);
    } catch (error) {
      console.error("Ravelry send: the copy wasn't saved", (error as { code?: string })?.code ?? "");
      throw refuse(500, "copy_failed", {}, "Baseline couldn't keep a copy of the Ravelry project first, so nothing was sent.");
    }

    const finish = async (after: RavelryJson, reply: RavelryJson | null): Promise<SendReply> => {
      const afterProgress = readProgress(after) ?? readProgress(reply) ?? await freshProgress(config, client, after, nowMs + 1);
      const changed = changedFields(before, after, { status: statusId !== null, finished: status === "finished" }).map((field) => ({
        ...field, before_text: copyValueText(field.before), after_text: copyValueText(field.after), before_full: copyValueText(field.before, 20_000),
      }));
      if (changed.length) {
        // Something else changed: the copy comes out of the archive so it shows on the project's notes.
        const { error } = await supabase.from("notes").update({ status: "active" }).eq("user_id", userId).eq("id", copy.id);
        if (error) console.error("Ravelry send: the copy note wasn't made active", error.code ?? "");
      }
      listCache.delete(config.username);
      importCache.clear();
      const result: SendReply = {
        status: afterProgress === target ? "sent" : "mismatch", percent: target, ravelry_progress: afterProgress, changed,
        copy_note_id: copy.id, copy_note_title: copy.title, status_name: typeof after.status_name === "string" ? after.status_name : null,
      };
      if (key) recentSends.set(`${userId}:${key}`, { at: nowMs, reply: result });
      return result;
    };

    let postReply: RavelryJson | null = null;
    try {
      postReply = await client.updateProgress(ravelryId, { progress: percent, ...(statusId !== null ? { project_status_id: statusId } : {}) });
    } catch (error) {
      if (!(error instanceof RavelryError)) throw error;
      // 429 and 4xx: Ravelry refused it, nothing changed. A timeout or 5xx may have saved anyway: check once.
      if (error.kind !== "busy" || error.status === 429) throw refusalFor(error);
      let check: RavelryJson;
      try { check = await client.getProject(ravelryId); }
      catch { throw refuse(503, "unknown", {}, "Ravelry didn't answer, and Baseline couldn't check it. Look at the project on Ravelry before you try again."); }
      const moved = readProgress(check) !== readProgress(before) || changedFields(before, check, { status: false, finished: false }).length > 0;
      if (!moved) throw refusalFor(error);
      return finish(check, null);
    }
    const after = await client.getProject(ravelryId);
    return finish(after, postReply);

  } finally {
    inFlight.delete(userId);
  }
}
