/**
 * Ravelry 1/4: the only code that talks to api.ravelry.com. Server-only (it holds the personal key, which grants full
 * account access). Every request goes through `request()`, which first checks it against a fixed allow-list of
 * methods and paths, so nothing but these calls can ever leave:
 *   GET  /projects/{username}/list.json              his project list
 *   GET  /projects/{username}/{id or permalink}.json one project (full, with private notes)
 *   GET  /patterns/{id}.json                         one pattern
 *   POST /projects/project_statuses.json             the valid status list (read-only, but Ravelry made it a POST)
 *   POST /projects/{username}/{numeric id}.json      update: ONLY { progress, project_status_id? } (progressUpdateBody)
 * Ravelry 2a adds five READS for the AI assistant's tools (GET only; no write was added):
 *   GET  /patterns/search.json                       pattern search (query + filters, small pages)
 *   GET  /people/{username}/stash/list.json          his stash
 *   GET  /people/{username}/stash/{id or permalink}.json  one stash entry
 *   GET  /people/{username}/needles/list.json        his needle library
 *   GET  /people/{username}/queue/list.json          his queue
 *   GET  /people/{username}/favorites/list.json      his favourites
 * Ravelry 2b Release A adds one read and lets the project update carry six more fields, nothing else:
 *   GET  /needles/sizes.json                         Ravelry's needle and hook sizes
 *   POST /projects/{username}/{numeric id}.json      update: ONLY { needle_sizes?, gauge?, row_gauge?, gauge_divisor?,
 *                                                    gauge_pattern?, private_notes? } (fieldUpdateBody)
 * Failures map to plain kinds (401/403 key, 404 gone, 429/5xx/timeout busy, other 4xx bad_request); no message,
 * log line or error ever carries the key, the Authorization header or a response body.
 */
import type { RavelryConfig } from "@/lib/ravelry/config";
import type { RavelryFailure } from "@/lib/ravelry/words";
import { GAUGE_KEYS, type FieldUpdate } from "@/lib/ravelry/fields";

export const RAVELRY_TIMEOUT_MS = 10_000;
const USER_AGENT = "Baseline-personal/1.0";

export class RavelryError extends Error {
  readonly kind: Exclude<RavelryFailure, "not_set_up" | "not_yours" | "bad_link">;
  readonly status: number | null;
  constructor(kind: Exclude<RavelryFailure, "not_set_up" | "not_yours" | "bad_link">, status: number | null) {
    super(`Ravelry request failed (${kind}${status === null ? "" : `, HTTP ${status}`})`);
    this.name = "RavelryError";
    this.kind = kind;
    this.status = status;
  }
}

export function failureForStatus(status: number): RavelryError["kind"] {
  if (status === 401 || status === 403) return "key";
  if (status === 404) return "gone";
  if (status === 429 || status >= 500) return "busy";
  return "bad_request";
}

/** A Ravelry project or pattern as JSON (only the fields Baseline reads are named; the rest is kept as is). */
export type RavelryJson = Record<string, unknown>;

/** The update body: an allow-list, never anything but the progress bar and (when picked) the status. */
export interface ProgressUpdate { progress: number; project_status_id?: number }
export const PROGRESS_UPDATE_KEYS = ["progress", "project_status_id"] as const;
export function progressUpdateBody(input: { progress: number; project_status_id?: number | null }): ProgressUpdate {
  if (!Number.isInteger(input.progress) || input.progress < 0 || input.progress > 100) throw new RangeError("progress must be a whole number 0-100");
  const body: ProgressUpdate = { progress: input.progress };
  if (input.project_status_id !== undefined && input.project_status_id !== null) {
    if (!Number.isInteger(input.project_status_id) || input.project_status_id <= 0) throw new RangeError("project_status_id must be a positive whole number");
    body.project_status_id = input.project_status_id;
  }
  return body;
}

/**
 * Ravelry 2b: the second update body, an allow-list of the needles, the gauge and the private notes. Only the fields
 * given are sent, each checked; anything else the caller passed is dropped, and an empty update is refused.
 */
export const FIELD_UPDATE_KEYS = ["needle_sizes", ...GAUGE_KEYS, "private_notes"] as const;
export const PRIVATE_NOTES_MAX = 100_000;
export function fieldUpdateBody(input: FieldUpdate): FieldUpdate {
  const body: FieldUpdate = {};
  if (input.needle_sizes !== undefined) {
    if (!Array.isArray(input.needle_sizes) || input.needle_sizes.length > 40 || !input.needle_sizes.every((id) => Number.isInteger(id) && id > 0)) throw new RangeError("needle_sizes must be a list of size ids");
    body.needle_sizes = [...input.needle_sizes];
  }
  for (const key of ["gauge", "row_gauge", "gauge_divisor"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 10_000)) throw new RangeError(`${key} must be a number over 0, or null`);
    body[key] = value;
  }
  if (input.gauge_pattern !== undefined) {
    if (input.gauge_pattern !== null && (typeof input.gauge_pattern !== "string" || input.gauge_pattern.length > 200)) throw new RangeError("gauge_pattern must be text, or null");
    body.gauge_pattern = input.gauge_pattern;
  }
  if (input.private_notes !== undefined) {
    if (typeof input.private_notes !== "string" || input.private_notes.length > PRIVATE_NOTES_MAX) throw new RangeError("private_notes must be text");
    body.private_notes = input.private_notes;
  }
  if (!Object.keys(body).length) throw new RangeError("nothing to update");
  return body;
}

const SEGMENT = /^[A-Za-z0-9_-]{1,120}$/;
const NUMERIC = /^[1-9][0-9]{0,15}$/;

/** The allow-list. Returns true only for the calls above; `username` must be the configured one. */
export function isAllowedRavelryRequest(method: string, path: string, username: string): boolean {
  const parts = path.split("?")[0].split("/").filter(Boolean);
  const u = encodeURIComponent(username);
  if (method === "GET") {
    if (parts.length === 3 && parts[0] === "projects" && parts[1] === u && parts[2] === "list.json") return true;
    if (parts.length === 3 && parts[0] === "projects" && parts[1] === u && parts[2].endsWith(".json") && SEGMENT.test(parts[2].slice(0, -5)) && parts[2] !== "list.json") return true;
    if (parts.length === 2 && parts[0] === "patterns" && parts[1].endsWith(".json") && NUMERIC.test(parts[1].slice(0, -5))) return true;
    if (parts.length === 2 && parts[0] === "needles" && parts[1] === "sizes.json") return true;
    // Ravelry 2a reads (GET only).
    if (parts.length === 2 && parts[0] === "patterns" && parts[1] === "search.json") return true;
    if (parts.length === 4 && parts[0] === "people" && parts[1] === u && ["stash", "needles", "queue", "favorites"].includes(parts[2]) && parts[3] === "list.json") return true;
    if (parts.length === 4 && parts[0] === "people" && parts[1] === u && parts[2] === "stash" && parts[3].endsWith(".json") && parts[3] !== "list.json" && SEGMENT.test(parts[3].slice(0, -5))) return true;
    return false;
  }
  if (method === "POST") {
    if (parts.length === 2 && parts[0] === "projects" && parts[1] === "project_statuses.json") return true;
    if (parts.length === 3 && parts[0] === "projects" && parts[1] === u && parts[2].endsWith(".json") && NUMERIC.test(parts[2].slice(0, -5))) return true;
  }
  return false;
}

export interface RavelryClient {
  listProjects(): Promise<RavelryJson[]>;
  /** FR4: the record must be an object with a positive whole-number id (and, when given, exactly `expectedId`), else bad_reply. */
  getProject(idOrPermalink: string | number, expectedId?: number | null): Promise<RavelryJson>;
  getPattern(id: number): Promise<RavelryJson>;
  projectStatuses(): Promise<{ id: number; name: string }[]>;
  /** Ravelry's own size list ("knitting", "crochet" or both). */
  needleSizes(craft: "knitting" | "crochet" | null): Promise<unknown[]>;
  /** Ravelry 2b: needles, gauge and private notes. The body is rebuilt here from its own allow-list. */
  updateFields(projectId: number, update: FieldUpdate): Promise<void>;
  /** The progress write. The body is rebuilt here from the allow-list, whatever the caller passed. */
  updateProgress(projectId: number, update: { progress: number; project_status_id?: number | null }): Promise<RavelryJson>;
  /** Ravelry 2a reads (GET only): the whole JSON answer; the read service picks the fields it shows. */
  searchPatterns(query: URLSearchParams): Promise<RavelryJson>;
  listStash(query: URLSearchParams): Promise<RavelryJson>;
  getStash(idOrPermalink: string | number): Promise<RavelryJson>;
  listNeedles(): Promise<RavelryJson>;
  listQueue(query: URLSearchParams): Promise<RavelryJson>;
  listFavorites(query: URLSearchParams): Promise<RavelryJson>;
  /** How many requests this client sent (tests and the "about 3 calls per send" check). */
  readonly sent: number;
}

export function createRavelryClient(config: RavelryConfig, fetcher: typeof fetch = fetch, timeoutMs = RAVELRY_TIMEOUT_MS): RavelryClient {
  const auth = `Basic ${Buffer.from(`${config.keyUser}:${config.keyPassword}`).toString("base64")}`;
  let sent = 0;
  async function request(method: "GET" | "POST", path: string, form?: URLSearchParams): Promise<RavelryJson> {
    if (!isAllowedRavelryRequest(method, path, config.username)) throw new Error("Ravelry request not on the allow-list");
    // FR1 (Codex F8): one deadline for the whole exchange, headers AND body. A body that stalls past it is "busy"
    // (for the update, the service then checks Ravelry before saying anything about what changed).
    const controller = new AbortController();
    let expired = false;
    let onExpire: () => void = () => {};
    const deadline = new Promise<never>((_, reject) => { onExpire = () => reject(new RavelryError("busy", null)); });
    deadline.catch(() => {});
    const timer = setTimeout(() => { expired = true; controller.abort(); onExpire(); }, timeoutMs);
    sent++;
    try {
      let res: Response;
      try {
        res = await Promise.race([fetcher(`${config.apiBase}${path}`, {
          method, redirect: "error", cache: "no-store", signal: controller.signal,
          headers: { Authorization: auth, Accept: "application/json", "User-Agent": USER_AGENT, ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
          ...(form ? { body: form.toString() } : {}),
        }), deadline]);
      } catch {
        // Timeout, connection refused, DNS, a redirect: Ravelry didn't answer.
        throw new RavelryError("busy", null);
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new RavelryError(failureForStatus(res.status), res.status);
      }
      let json: unknown;
      try {
        json = await Promise.race([res.json(), deadline]);
      } catch {
        if (expired) { await res.body?.cancel().catch(() => {}); throw new RavelryError("busy", null); }
        throw new RavelryError("bad_reply", res.status);
      }
      if (!json || typeof json !== "object" || Array.isArray(json)) throw new RavelryError("bad_reply", res.status);
      return json as RavelryJson;
    } finally {
      clearTimeout(timer);
    }
  }
  const user = encodeURIComponent(config.username);
  const queryText = (query: URLSearchParams) => { const text = query.toString(); return text ? `?${text}` : ""; };
  const segment = (value: string | number) => {
    const text = String(value);
    if (!SEGMENT.test(text)) throw new RavelryError("bad_request", null);
    return text;
  };
  return {
    get sent() { return sent; },
    async listProjects() {
      const json = await request("GET", `/projects/${user}/list.json?sort=created_`);
      return Array.isArray(json.projects) ? json.projects.filter((p): p is RavelryJson => Boolean(p) && typeof p === "object") : [];
    },
    async getProject(idOrPermalink, expectedId) {
      const json = await request("GET", `/projects/${user}/${segment(idOrPermalink)}.json`);
      const project = json.project as RavelryJson | undefined;
      // FR4 (Codex FR3-F2): {project:[]}, {project:{}}, an id that isn't a positive whole number, or another project's
      // id are unreadable reads, not a project.
      if (!project || typeof project !== "object" || Array.isArray(project)) throw new RavelryError("bad_reply", 200);
      const id = project.id;
      if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) throw new RavelryError("bad_reply", 200);
      if (typeof idOrPermalink === "number" && id !== idOrPermalink) throw new RavelryError("bad_reply", 200);
      if (expectedId !== undefined && expectedId !== null && id !== expectedId) throw new RavelryError("bad_reply", 200);
      return project;
    },
    async getPattern(id) {
      if (!Number.isInteger(id) || id <= 0) throw new RavelryError("bad_request", null);
      const json = await request("GET", `/patterns/${id}.json`);
      // The fixture answers `pattern`; the docs say `patterns`.
      const pattern = json.pattern ?? json.patterns;
      if (!pattern || typeof pattern !== "object" || Array.isArray(pattern)) throw new RavelryError("bad_reply", 200);
      return pattern as RavelryJson;
    },
    async searchPatterns(query) { return request("GET", `/patterns/search.json${queryText(query)}`); },
    async listStash(query) { return request("GET", `/people/${user}/stash/list.json${queryText(query)}`); },
    async getStash(idOrPermalink) {
      const text = segment(idOrPermalink);
      if (text === "list") throw new RavelryError("bad_request", null);
      return request("GET", `/people/${user}/stash/${text}.json`);
    },
    async listNeedles() { return request("GET", `/people/${user}/needles/list.json`); },
    async listQueue(query) { return request("GET", `/people/${user}/queue/list.json${queryText(query)}`); },
    async listFavorites(query) { return request("GET", `/people/${user}/favorites/list.json${queryText(query)}`); },
    async needleSizes(craft) {
      const json = await request("GET", `/needles/sizes.json${craft ? `?craft=${craft}` : ""}`);
      if (!Array.isArray(json.needle_sizes) || !json.needle_sizes.length) throw new RavelryError("bad_reply", 200);
      return json.needle_sizes;
    },
    async updateFields(projectId, update) {
      if (!Number.isInteger(projectId) || projectId <= 0) throw new RavelryError("bad_request", null);
      await request("POST", `/projects/${user}/${projectId}.json`, new URLSearchParams({ data: JSON.stringify(fieldUpdateBody(update)) }));
    },
    async projectStatuses() {
      const json = await request("POST", "/projects/project_statuses.json", new URLSearchParams());
      const list = Array.isArray(json.project_statuses) ? json.project_statuses : [];
      return list.flatMap((entry) => {
        const e = entry as { id?: unknown; name?: unknown };
        return typeof e.id === "number" && typeof e.name === "string" ? [{ id: e.id, name: e.name }] : [];
      });
    },
    async updateProgress(projectId, update) {
      if (!Number.isInteger(projectId) || projectId <= 0) throw new RavelryError("bad_request", null);
      const body = progressUpdateBody(update);
      const form = new URLSearchParams({ data: JSON.stringify(body) });
      const json = await request("POST", `/projects/${user}/${projectId}.json`, form);
      return (json.project && typeof json.project === "object" ? json.project : json) as RavelryJson;
    },
  };
}
