/**
 * Ravelry 2a: the AI assistant's read tools, the server part. Behind `ravelryReadGate` (MCP sign-in, the owner only)
 * and the client's allow-list (GET only). Each answer is cached briefly per server instance (READ_CACHE_MS); nothing
 * polls, retries on its own or queues. A 429 is said plainly and never retried.
 */
import type { RavelryConfig } from "@/lib/ravelry/config";
import { RavelryError, type RavelryClient, type RavelryJson } from "@/lib/ravelry/client";
import { RavelryRefusal, refusalFor } from "@/lib/ravelry/service";
import {
  ReadInputError, favoriteItem, favoritesQuery, localPage, needleItem, pageInput, pagingOf, patternDetails, patternListItem,
  projectDetails, projectListItem, queueItem, refInput, searchQuery, stashDetails, stashListItem,
} from "@/lib/ravelry/read-format";

export const READ_CACHE_MS = 5 * 60 * 1000;
const READ_CACHE_MAX = 200;
export const RATE_LIMITED_WORDS = "Ravelry says too many requests right now. Wait a minute and ask again; nothing was retried.";

export const GONE_WORDS = "Ravelry has nothing at that id (or it is private).";

const cache = new Map<string, { at: number; json: RavelryJson }>();
export function clearRavelryReadCache() { cache.clear(); }

async function cached(config: RavelryConfig, key: string, now: number, read: () => Promise<RavelryJson>): Promise<RavelryJson> {
  const full = `${config.username}|${key}`;
  const hit = cache.get(full);
  if (hit && now - hit.at < READ_CACHE_MS) return hit.json;
  const json = await read();
  cache.delete(full);
  cache.set(full, { at: now, json });
  while (cache.size > READ_CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return json;
}

const items = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is RavelryJson => Boolean(v) && typeof v === "object" && !Array.isArray(v)) : []);
const object = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as RavelryJson : null);

/** What the read routes answer to: `/api/ravelry/<what>[/<ref>]` with the query string. */
export type ReadWhat = "patterns" | "projects" | "stash" | "needles" | "queue" | "favorites";
export const READ_WHATS: ReadWhat[] = ["patterns", "projects", "stash", "needles", "queue", "favorites"];

export async function ravelryRead(config: RavelryConfig, client: RavelryClient, path: string[], params: URLSearchParams, now = Date.now()): Promise<unknown> {
  try {
    const [what, ref, ...rest] = path;
    if (rest.length || !READ_WHATS.includes(what as ReadWhat)) throw new RavelryRefusal(404, "not_found", "Not found");
    const user = config.username;
    if (ref !== undefined && !["patterns", "projects", "stash"].includes(what)) throw new RavelryRefusal(404, "not_found", "Not found");
    if (what === "patterns" && ref === undefined) {
      const query = searchQuery(params);
      const json = await cached(config, `search?${query}`, now, () => client.searchPatterns(query));
      const patterns = items(json.patterns).map(patternListItem);
      return { patterns, ...pagingOf(json, Number(query.get("page")), patterns.length, Number(query.get("page_size"))) };
    }
    if (what === "patterns") {
      pageInput(params);
      const id = refInput(ref);
      if (!/^[1-9][0-9]{0,15}$/.test(id)) throw new ReadInputError("A pattern id is a number.");
      const pattern = await cached(config, `pattern/${id}`, now, async () => ({ pattern: await client.getPattern(Number(id)) }));
      return { pattern: patternDetails(object(pattern.pattern) ?? {}) };
    }
    if (what === "projects" && ref === undefined) {
      const { page, page_size } = pageInput(params);
      const json = await cached(config, "projects", now, async () => ({ projects: await client.listProjects() }));
      const all = items(json.projects).map((p) => projectListItem(p, user));
      const { items: projects, paging } = localPage(all, page, page_size);
      return { projects, ...paging };
    }
    if (what === "projects") {
      pageInput(params);
      const id = refInput(ref);
      const json = await cached(config, `project/${id}`, now, async () => ({ project: await client.getProject(/^[1-9][0-9]{0,15}$/.test(id) ? Number(id) : id) }));
      const project = object(json.project) ?? {};
      const owner = object(project.user)?.username;
      if (typeof owner === "string" && owner.toLowerCase() !== user.toLowerCase()) throw new RavelryRefusal(403, "not_yours", "That's not one of your projects.");
      return { project: projectDetails(project, user) };
    }
    if (what === "stash" && ref === undefined) {
      const { page, page_size } = pageInput(params);
      const query = new URLSearchParams({ page: String(page), page_size: String(page_size), sort: "recent" });
      const json = await cached(config, `stash?${query}`, now, () => client.listStash(query));
      const stash = items(json.stash).map((s) => stashListItem(s, user));
      return { stash, ...pagingOf(json, page, stash.length, page_size) };
    }
    if (what === "stash") {
      pageInput(params);
      const id = refInput(ref);
      const json = await cached(config, `stash/${id}`, now, () => client.getStash(id));
      const stash = object(json.stash);
      if (!stash) throw new RavelryError("bad_reply", 200);
      return { stash: stashDetails(stash, user) };
    }
    if (what === "needles") {
      const { page, page_size } = pageInput(params);
      const json = await cached(config, "needles", now, () => client.listNeedles());
      const { items: needles, paging } = localPage(items(json.needle_records).map(needleItem), page, page_size);
      return { needles, ...paging };
    }
    if (what === "queue") {
      const { page, page_size } = pageInput(params);
      const query = new URLSearchParams({ page: String(page), page_size: String(page_size) });
      const json = await cached(config, `queue?${query}`, now, () => client.listQueue(query));
      const queue = items(json.queued_projects).map(queueItem);
      return { queue, ...pagingOf(json, page, queue.length, page_size) };
    }
    const query = favoritesQuery(params);
    const json = await cached(config, `favorites?${query}`, now, () => client.listFavorites(query));
    const favorites = items(json.favorites).map(favoriteItem);
    return { favorites, ...pagingOf(json, Number(query.get("page")), favorites.length, Number(query.get("page_size"))) };
  } catch (error) {
    if (error instanceof ReadInputError) throw new RavelryRefusal(400, "bad_input", error.message);
    if (error instanceof RavelryError && error.status === 429) throw new RavelryRefusal(503, "rate_limited", RATE_LIMITED_WORDS);
    if (error instanceof RavelryError && error.kind === "gone") throw new RavelryRefusal(404, "gone", GONE_WORDS);
    if (error instanceof RavelryError) throw refusalFor(error);
    throw error;
  }
}
