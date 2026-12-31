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
import { COPY_TITLE_PREFIX, COPY_UNCHECKED, changedFields, copyNote, copyValueText, readCopyNote, readProgress, statusNotApplied, type ChangedField, type Picked } from "@/lib/ravelry/send";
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
/** Ravelry 2b: after an automatic send, the cached project and list are no longer what Ravelry shows. */
export function forgetRavelryReads(config: RavelryConfig) { listCache.delete(config.username); importCache.clear(); }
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
export function assertOwnProject(project: RavelryJson, config: RavelryConfig) {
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
      // Ravelry 2b: Ravelry's own words, not an edit: 088's function saves them without queueing them back to Ravelry.
      const { error } = await supabase.rpc("craft_set_gear_from_ravelry", { p_user_id: userId, p_project_id: projectId, p_gear: plan.gear });
      if (error?.code === "PGRST202") {
        const plain = await supabase.from("craft_projects").update({ gear: plan.gear }).eq("user_id", userId).eq("project_id", projectId);
        if (plain.error) throw plain.error;
      } else if (error) throw error;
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
  return (await progressRead(config, client, project, now)).value;
}

/**
 * FR3 (Opus FR2 regression): the bar WITH certainty. Known = the single project has a number, or the FRESH list has the
 * project's entry (its null is Ravelry's "not set": a real value that can be compared and shown). Unknown only when
 * the list has no entry for it; then nothing may be proven from it.
 */
async function progressRead(config: RavelryConfig, client: RavelryClient, project: RavelryJson, now: number): Promise<{ value: number | null; known: boolean }> {
  const own = readProgress(project);
  if (own !== null) return { value: own, known: true };
  const list = await projectList(config, client, now, true);
  const entry = list.find((e) => e.id === project.id) ?? null;
  // FR4 (Codex FR3-F1): only an explicit null ("not set") or a finite number is a known value. A string, {}, false, an
  // array, NaN or a missing key is unreadable: unknown, so it can never prove anything.
  if (!entry || !Object.prototype.hasOwnProperty.call(entry, "progress")) return { value: null, known: false };
  const raw = entry.progress;
  if (raw === null) return { value: null, known: true };
  if (typeof raw === "number" && Number.isFinite(raw)) return { value: Math.round(raw), known: true };
  return { value: null, known: false };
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
  // FR2 (Codex R2): an earlier send that was never checked is part of what the sheet shows, so a reopened sheet
  // still offers Check again; while it is pending a failed read is never "nothing changed".
  const pendingFor = async (id: number | null) => {
    const copy = id === null ? null : await uncheckedCopy(supabase, userId, projectId, id);
    return copy ? { copy_note_id: copy.id, copy_note_title: copy.title, sent_percent: copy.sending.progress } : null;
  };
  // FR3 (Codex FR2-F2): with a send pending, a read Ravelry didn't answer or answered with something unreadable
  // (timeout, 5xx, a dropped connection, HTML, garbled JSON) keeps the pending state: the sheet still gets a preview
  // with `pending` and offers Check again. Never "nothing changed", never a write, the copy stays "not checked yet".
  const unreadable = (error: unknown) => error instanceof RavelryError && (error.kind === "busy" || error.kind === "bad_reply");
  const pendingPreview = (ravelryId: number, pending: NonNullable<Awaited<ReturnType<typeof pendingFor>>>, project: RavelryJson | null) => ({
    pending, part_id: link.part_id, link_id: link.project.link_id, ravelry_id: ravelryId,
    ravelry: { name: typeof project?.name === "string" ? project.name : link.project.title, progress: null, status_name: typeof project?.status_name === "string" ? project.status_name : null,
      url: link.project.url, unreadable: true },
    here,
  });
  let project: RavelryJson;
  try {
    project = await client.getProject(link.project.ravelry_id ?? link.project.permalink, link.project.ravelry_id);
  } catch (error) {
    const pending = unreadable(error) ? await pendingFor(link.project.ravelry_id) : null;
    if (pending && link.project.ravelry_id !== null) return pendingPreview(link.project.ravelry_id, pending, null);
    throw error;
  }
  assertOwnProject(project, config);
  // FR4: the pending identity comes from the stored link when it has one, never only from the reply.
  const ravelryId = link.project.ravelry_id ?? (typeof project.id === "number" ? project.id : null);
  const pending = await pendingFor(ravelryId);
  let progress: number | null;
  try { progress = await freshProgress(config, client, project, now); }
  catch (error) {
    if (pending && ravelryId !== null && unreadable(error)) return pendingPreview(ravelryId, pending, project);
    throw error;
  }
  return {
    pending,
    // FR1 (Fable P2-3 / Codex F2): what the sheet shows is what the send is bound to.
    part_id: link.part_id, link_id: link.project.link_id, ravelry_id: ravelryId,
    ravelry: { name: typeof project.name === "string" ? project.name : link.project.title, progress,
      status_name: typeof project.status_name === "string" ? project.status_name : null, url: link.project.url },
    here,
  };
}

const inFlight = new Set<string>();
/** Ravelry 2b: a Send is running for this person on this server; an automatic send waits for it. */
export const sendRunning = (userId: string) => inFlight.has(userId);
const recentSends = new Map<string, { at: number; reply: SendReply }>();
/** FR1: how long to wait before the second try of a check after the write (tests set 0). */
let checkRetryMs = 400;
export const checkWaitMs = () => checkRetryMs;
export function setCheckRetryMsForTests(ms: number) { checkRetryMs = ms; }

type Changed = ChangedField & { before_text: string; after_text: string; before_full: string };
export type SendReply =
  | { status: "same"; ravelry_progress: number | null; percent: number }
  /** sent: the re-read shows the number (and the picked status); mismatch: it doesn't. Both compared with the copy. */
  | { status: "sent" | "mismatch"; percent: number; ravelry_progress: number | null; changed: Changed[];
      copy_note_id: string; copy_note_title: string; status_name: string | null; status_not_applied: string | null }
  /** FR1: the update may have reached Ravelry, but no re-read could confirm it. Never "nothing changed". */
  | { status: "unconfirmed"; percent: number; copy_note_id: string; copy_note_title: string; changed?: Changed[] }
  /** FR1: an earlier send was never checked; this tap checked it against its copy instead of sending. */
  | { status: "checked"; percent: number; sent_percent: number; ravelry_progress: number | null; changed: Changed[];
      copy_note_id: string; copy_note_title: string; status_name: string | null; status_not_applied: string | null };


const withTexts = (changed: ChangedField[]): Changed[] => changed.map((field) => ({
  ...field, before_text: copyValueText(field.before), after_text: copyValueText(field.after), before_full: copyValueText(field.before, 20_000),
}));

export async function saveCopy(supabase: Client, userId: string, projectId: string, note: { title: string; body: string }) {
  const { data, error } = await supabase.from("notes").insert({ user_id: userId, title: note.title, body_markdown: note.body, note_type: "working_note", status: "archived", pinned: false })
    .select("id, title").single();
  if (error || !data) throw error ?? new Error("note not saved");
  const { error: linkError } = await supabase.from("note_links").insert({ user_id: userId, note_id: data.id, entity_type: "project", entity_id: projectId, link_role: "reference" });
  if (linkError) throw linkError;
  return data as { id: string; title: string };
}

/** Mark a copy checked: the "not checked yet" ending comes off; it stays active (on the project's notes) only when needed. */
export async function settleCopy(supabase: Client, userId: string, copy: { id: string; title: string }, active: boolean) {
  const title = copy.title.endsWith(COPY_UNCHECKED) ? copy.title.slice(0, -COPY_UNCHECKED.length) : copy.title;
  const { error } = await supabase.from("notes").update({ title, status: active ? "active" : "archived" }).eq("user_id", userId).eq("id", copy.id);
  if (error) console.error("Ravelry send: the copy note wasn't updated", error.code ?? "");
  return title;
}

/** The newest copy of THIS Ravelry project whose send was never checked (any server, any earlier tap). */
export async function uncheckedCopy(supabase: Client, userId: string, projectId: string, ravelryId: number) {
  const { data: links, error } = await supabase.from("note_links").select("note_id").eq("user_id", userId).eq("entity_type", "project").eq("entity_id", projectId);
  if (error) throw error;
  const ids = [...new Set((links ?? []).map((row) => row.note_id as string))];
  if (!ids.length) return null;
  const { data: notes, error: notesError } = await supabase.from("notes").select("id, title, body_markdown, created_at").eq("user_id", userId).in("id", ids)
    .like("title", `${COPY_TITLE_PREFIX}%${COPY_UNCHECKED}`).order("created_at", { ascending: false });
  if (notesError) throw notesError;
  for (const note of (notes ?? []) as { id: string; title: string; body_markdown: string }[]) {
    const copy = readCopyNote(note.body_markdown);
    if (copy && copy.project.id === ravelryId) return { id: note.id, title: note.title, ...copy };
  }
  return null;
}

/**
 * FR1: Ravelry as it is now, for checking a write. The single project, and its bar from the list whenever the single
 * read has none (the 12/2 fixture shape), never from the update's own reply. One more try after a short wait; null
 * when it still can't be read (then nothing may be claimed).
 */
async function checkRead(config: RavelryConfig, client: RavelryClient, ravelryId: number, now: number): Promise<{ project: RavelryJson; progress: number | null; known: boolean } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, checkRetryMs));
    try {
      const project = await client.getProject(ravelryId);
      if (project.id !== ravelryId) return null;
      const read = await progressRead(config, client, project, now + attempt + 1);
      return { project, progress: read.value, known: read.known };
    } catch (error) {
      if (!(error instanceof RavelryError) || error.kind === "key" || error.kind === "gone") return null;
    }
  }
  return null;
}

/**
 * Send progress (plan §4 + the 0/4 rules + fix round 1). Order: the link the sheet showed (link id, scope and Ravelry
 * id must still match: else 409 before any Ravelry call), the server's own % for that scope (409 if the sheet showed
 * another), the status id from Ravelry's own list (only when one was picked), a fresh full read, an earlier unchecked
 * send (checked against its own copy, nothing sent), the lower / same checks, the copy saved in Baseline, the POST
 * with ONLY { progress[, project_status_id] }, then a CHECK read. Once the POST has left, only a check read decides:
 * success when it shows the number (and the picked status), "Nothing changed" only when it proves that, and
 * "unconfirmed" (copy on the project's notes, checked on the next tap) when it can't be read.
 */
export async function sendProgress(supabase: Client, userId: string, projectId: string, config: RavelryConfig, client: RavelryClient, raw: unknown, now = new Date()): Promise<SendReply> {
  const body = allowed(raw, ["part_id", "link_id", "ravelry_id", "expected_percent", "status", "confirm_lower", "key"]);
  const status = (body.status ?? "keep") as RavelryStatusChoice;
  if (!["keep", "in_progress", "finished"].includes(status)) throw refuse(400, "bad_body", {}, "status must be keep, in_progress or finished.");
  if (!Number.isInteger(body.expected_percent) || (body.expected_percent as number) < 0 || (body.expected_percent as number) > 100) throw refuse(400, "bad_body", {}, "expected_percent must be a whole number 0–100.");
  if (body.confirm_lower !== undefined && typeof body.confirm_lower !== "boolean") throw refuse(400, "bad_body", {}, "confirm_lower must be true or false.");
  if (typeof body.link_id !== "string" || !body.link_id) throw refuse(400, "bad_body", {}, "link_id is required: open the Send sheet again.");
  if (!Number.isInteger(body.ravelry_id) || (body.ravelry_id as number) <= 0) throw refuse(400, "bad_body", {}, "ravelry_id is required: open the Send sheet again.");
  const wantedId = body.ravelry_id as number;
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
    // The exact link row the sheet showed, same scope, same Ravelry project: else nothing is sent.
    const state = buildRavelryState(true, await ravelryLinkRows(supabase, userId, projectId), []);
    const link = state.links.find((l) => l.project.link_id === body.link_id);
    const changedLink = () => refuse(409, "link_changed", {}, "The Ravelry link changed since this sheet opened. Nothing was sent. Open Send again.");
    if (!link || link.part_id !== partId || (link.project.ravelry_id !== null && link.project.ravelry_id !== wantedId)) throw changedLink();
    const here = await hereProgress(supabase, userId, projectId, link.part_id);

    // FR2 (Codex R1): an earlier send that was never checked is looked up BEFORE any Ravelry read, and this tap only
    // checks it: a verified read compares it with its copy ("checked"); any read that fails, or a bar Ravelry doesn't
    // give, keeps it "unconfirmed". Never "Nothing changed", never a second update.
    const earlier = await uncheckedCopy(supabase, userId, projectId, wantedId);
    if (earlier) {
      const unconfirmed = (changed: ChangedField[] = []): SendReply => ({ status: "unconfirmed", percent: percentFor(here, status) ?? earlier.sending.progress,
        copy_note_id: earlier.id, copy_note_title: earlier.title, ...(changed.length ? { changed: withTexts(changed) } : {}) });
      const check = await checkRead(config, client, wantedId, now.getTime());
      if (!check) return unconfirmed();
      const earlierPicked: Picked = { status_id: earlier.sending.project_status_id, finished: earlier.sending.finished };
      const changed = changedFields(earlier.project, check.project, earlierPicked);
      if (!check.known) return unconfirmed(changed);
      const title = await settleCopy(supabase, userId, earlier, changed.length > 0);
      listCache.delete(config.username);
      return { status: "checked", percent: percentFor(here, status) ?? earlier.sending.progress, sent_percent: earlier.sending.progress, ravelry_progress: check.progress,
        changed: withTexts(changed), copy_note_id: earlier.id, copy_note_title: title,
        status_name: typeof check.project.status_name === "string" ? check.project.status_name : null, status_not_applied: statusNotApplied(check.project, earlierPicked) };
    }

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
    const picked: Picked = { status_id: statusId, finished: status === "finished" };

    const before = await client.getProject(wantedId);
    assertOwnProject(before, config);
    if (before.id !== wantedId) throw changedLink();
    const nowMs = now.getTime();
    const beforeRead = await progressRead(config, client, before, nowMs);
    const beforeProgress = beforeRead.value;

    const statusChanges = statusId !== null && statusId !== before.project_status_id;
    // FR2 (Opus P3): a missing bar proves nothing, so "already shows" needs a real number.
    if (beforeProgress !== null && beforeProgress === percent && !statusChanges) return { status: "same", ravelry_progress: beforeProgress, percent };
    if ((beforeProgress ?? 0) > percent && body.confirm_lower !== true) {
      throw refuse(409, "lower", { ravelry_progress: beforeProgress, percent }, `Sending lowers Ravelry from ${beforeProgress}% to ${percent}%.`);
    }

    let copy: { id: string; title: string };
    try {
      copy = await saveCopy(supabase, userId, projectId, copyNote(projectRow.data.name, typeof before.name === "string" ? before.name : link.project.title, now, before,
        { percent: target, status_id: statusId, status_name: status === "keep" ? null : RAVELRY_STATUS_NAMES[status], finished: picked.finished }));
    } catch (error) {
      console.error("Ravelry send: the copy wasn't saved", (error as { code?: string })?.code ?? "");
      throw refuse(500, "copy_failed", {}, "Baseline couldn't keep a copy of the Ravelry project first, so nothing was sent.");
    }

    let postFailure: RavelryError | null = null;
    try {
      await client.updateProgress(wantedId, { progress: target, ...(statusId !== null ? { project_status_id: statusId } : {}) });
    } catch (error) {
      if (!(error instanceof RavelryError)) throw error;
      // Ravelry refused it (4xx, 429): the write didn't happen. The copy is checked and put away.
      if (error.kind === "key" || error.kind === "gone" || error.kind === "bad_request" || error.status === 429) {
        await settleCopy(supabase, userId, copy, false);
        throw refusalFor(error);
      }
      // A timeout, a 5xx or a reply Baseline can't read: it may have saved. Only the check read decides.
      postFailure = error;
    }
    listCache.delete(config.username);
    importCache.clear();

    const check = await checkRead(config, client, wantedId, nowMs);
    if (!check) {
      // The write may have happened and nothing could confirm it: never "nothing changed". The copy goes on the
      // project's notes and stays "not checked yet", so the next tap checks it before anything else.
      const { error } = await supabase.from("notes").update({ status: "active" }).eq("user_id", userId).eq("id", copy.id);
      if (error) console.error("Ravelry send: the copy note wasn't made active", error.code ?? "");
      return { status: "unconfirmed", percent: target, copy_note_id: copy.id, copy_note_title: copy.title };
    }
    const changed = changedFields(before, check.project, picked);
    const notApplied = statusNotApplied(check.project, picked);
    if (!check.known) {
      // FR2 (Opus P3) / FR3: a bar Ravelry doesn't give at all (no list entry) proves nothing: unconfirmed, the copy stays
      // "not checked yet". A listed "not set" (null) is a known value: compared below, never success on its own.
      const { error } = await supabase.from("notes").update({ status: "active" }).eq("user_id", userId).eq("id", copy.id);
      if (error) console.error("Ravelry send: the copy note wasn't made active", error.code ?? "");
      return { status: "unconfirmed", percent: target, copy_note_id: copy.id, copy_note_title: copy.title, ...(changed.length ? { changed: withTexts(changed) } : {}) };
    }
    if (postFailure && beforeRead.known && check.progress === beforeProgress && !changed.length && (picked.status_id === null || check.project.project_status_id === before.project_status_id)) {
      // Proven by the check read: the bar and every watched field are as before.
      await settleCopy(supabase, userId, copy, false);
      throw refusalFor(postFailure.kind === "bad_reply" ? new RavelryError("busy", null) : postFailure);
    }
    const title = await settleCopy(supabase, userId, copy, changed.length > 0);
    const result: SendReply = {
      status: check.progress === target && notApplied === null ? "sent" : "mismatch", percent: target, ravelry_progress: check.progress, changed: withTexts(changed),
      copy_note_id: copy.id, copy_note_title: title, status_name: typeof check.project.status_name === "string" ? check.project.status_name : null,
      status_not_applied: notApplied,
    };
    if (key) recentSends.set(`${userId}:${key}`, { at: nowMs, reply: result });
    return result;
  } finally {
    inFlight.delete(userId);
  }
}
