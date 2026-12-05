/**
 * Ravelry 2a: the AI assistant's read tools, the pure part. Input checks (query parameters → the Ravelry query) and the
 * compact, plain outputs. Never pattern text, notes HTML, photos, PDFs or download links: names, numbers, his own short
 * notes (cut) and links to Ravelry pages only. Shapes for stash, needles, queue and favourites come from the Ravelry
 * API docs (12/2 PDF); only the project, project list and pattern were recorded (scripts/fixtures/ravelry/).
 */
import { gaugeText, needleText, patternLinkUrl, patternYards, projectLinkUrl } from "@/lib/ravelry/import";
import { patternYardsMin, yardageRangeText } from "@/lib/ravelry/yardage";

type Json = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ") : null);
const num = (value: unknown) => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};
const obj = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : null);
const list = (value: unknown) => (Array.isArray(value) ? value.map(obj).filter((v): v is Json => v !== null) : []);
const cut = (text: string | null, max: number) => (text === null ? null : text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);
const SEGMENT = /^[A-Za-z0-9_-]{1,120}$/;
const day = (value: unknown) => {
  const m = typeof value === "string" ? value.match(/^(\d{4})[/-](\d{2})[/-](\d{2})/) : null;
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const NOTES_MAX = 400;

export const READ_PAGE_SIZE_DEFAULT = 10;
export const READ_PAGE_SIZE_MAX = 20;
export const SEARCH_CRAFTS = ["knitting", "crochet"] as const;
export const SEARCH_WEIGHTS = ["thread", "cobweb", "lace", "light-fingering", "fingering", "sport", "dk", "worsted", "aran", "bulky", "super-bulky", "jumbo"] as const;
export const SEARCH_FITS = ["adult", "child", "teen", "toddler", "baby", "newborn", "preemie", "doll", "pet"] as const;
export const SEARCH_AVAILABILITY = ["free", "ravelry", "online", "inprint", "library"] as const;
export const FAVORITE_TYPES = ["pattern", "project", "yarn", "stash", "designer"] as const;

export class ReadInputError extends Error {}

/** One query value: present once at most, trimmed, within `max`. */
function one(params: URLSearchParams, name: string, max: number): string | null {
  const values = params.getAll(name);
  if (values.length > 1) throw new ReadInputError(`${name} may be given once.`);
  const value = values[0]?.trim() ?? "";
  if (!value) return null;
  if (value.length > max) throw new ReadInputError(`${name} is longer than ${max} characters.`);
  return value;
}
function pick<T extends readonly string[]>(params: URLSearchParams, name: string, allowed: T): T[number] | null {
  const value = one(params, name, 40);
  if (value === null) return null;
  const lower = value.toLowerCase();
  if (!allowed.includes(lower)) throw new ReadInputError(`${name} must be one of: ${allowed.join(", ")}.`);
  return lower as T[number];
}
function whole(params: URLSearchParams, name: string, min: number, max: number, fallback: number): number {
  const value = one(params, name, 6);
  if (value === null) return fallback;
  if (!/^[0-9]+$/.test(value) || Number(value) < min || Number(value) > max) throw new ReadInputError(`${name} must be a whole number from ${min} to ${max}.`);
  return Number(value);
}
function onlyKnown(params: URLSearchParams, known: string[]) {
  const extra = [...new Set([...params.keys()])].filter((key) => !known.includes(key));
  if (extra.length) throw new ReadInputError(`Unknown parameter: ${extra.join(", ")}.`);
}
export function pageInput(params: URLSearchParams, known: string[] = []) {
  onlyKnown(params, ["page", "page_size", ...known]);
  return { page: whole(params, "page", 1, 100, 1), page_size: whole(params, "page_size", 1, READ_PAGE_SIZE_MAX, READ_PAGE_SIZE_DEFAULT) };
}

/** Pattern search: the route's query → Ravelry's (only these names ever leave). */
export function searchQuery(params: URLSearchParams): URLSearchParams {
  const { page, page_size } = pageInput(params, ["query", "craft", "weight", "designer", "fit", "availability"]);
  const query = one(params, "query", 200), designer = one(params, "designer", 80);
  const craft = pick(params, "craft", SEARCH_CRAFTS), weight = pick(params, "weight", SEARCH_WEIGHTS);
  const fit = pick(params, "fit", SEARCH_FITS), availability = pick(params, "availability", SEARCH_AVAILABILITY);
  if (!query && !designer && !craft && !weight && !fit && !availability) throw new ReadInputError("Give a search word or at least one filter.");
  const out = new URLSearchParams();
  if (query) out.set("query", query);
  if (craft) out.set("craft", craft);
  if (weight) out.set("weight", weight);
  // The docs (designers/show notes): search a designer's patterns with "designs-by" = the designer's name.
  if (designer) out.set("designs-by", designer);
  if (fit) out.set("fit", fit);
  if (availability) out.set("availability", availability);
  out.set("page", String(page));
  out.set("page_size", String(page_size));
  return out;
}

export function favoritesQuery(params: URLSearchParams): URLSearchParams {
  const { page, page_size } = pageInput(params, ["type"]);
  const type = pick(params, "type", FAVORITE_TYPES);
  const out = new URLSearchParams();
  out.set("types", type ?? FAVORITE_TYPES.join(" "));
  out.set("page", String(page));
  out.set("page_size", String(page_size));
  return out;
}

/** A Ravelry project, stash or pattern reference: a positive whole number or a permalink. */
export function refInput(raw: string): string {
  const text = raw.trim();
  if (!SEGMENT.test(text) || text === "list" || /^0+$/.test(text)) throw new ReadInputError("Give a Ravelry id (a number) or its permalink.");
  return text;
}

/**
 * Paging as Ravelry told it. `more` is true / false only when it is known; "unknown" when Ravelry sent no paginator
 * and the page came back full (fix round 1: the stash list documents no paginator, so a full page may have more).
 */
export interface Paging { page: number; pages: number | null; total: number | null; more: boolean | "unknown" }
export const MORE_UNKNOWN_NOTE = "Ravelry didn't say how many pages there are; ask for the next page to see if there is more.";
export function pagingOf(json: Json, page: number, shown: number, pageSize: number): Paging & { note?: string } {
  const p = obj(json.paginator);
  const pages = num(p?.page_count), current = num(p?.page) ?? page;
  if (pages !== null) return { page: current, pages, total: num(p?.results), more: current < pages };
  if (shown < pageSize) return { page: current, pages: null, total: null, more: false };
  return { page: current, pages: null, total: null, more: "unknown", note: MORE_UNKNOWN_NOTE };
}
/** A local page of a list Ravelry sent whole (his projects, needles). */
export function localPage<T>(items: T[], page: number, size: number): { items: T[]; paging: Paging } {
  const pages = items.length ? Math.ceil(items.length / size) : 0;
  return { items: items.slice((page - 1) * size, page * size), paging: { page, pages, total: items.length, more: page < pages } };
}

const designerOf = (p: Json) => str(obj(p.designer)?.name) ?? str(obj(p.pattern_author)?.name);
const patternLink = (p: Json) => { const permalink = str(p.permalink); return permalink && SEGMENT.test(permalink) ? patternLinkUrl(permalink) : null; };

export function patternListItem(p: Json) {
  return { id: num(p.id), name: str(p.name) ?? "Untitled pattern", designer: designerOf(p), free: typeof p.free === "boolean" ? p.free : null, link: patternLink(p) };
}

/** Pattern details: yardage (low, top, as Ravelry wrote it), sizes, needles, gauge, weight, suggested yarns, the page link. */
export function patternDetails(p: Json) {
  const max = patternYards(p), min = patternYardsMin(p);
  const needles = [...new Set(list(p.pattern_needle_sizes).map(needleText).filter((t): t is string => Boolean(t)))];
  const yarns = [...new Set(list(p.packs).map((pack) => {
    const yarn = obj(pack.yarn);
    const brand = str(yarn?.yarn_company_name), name = str(yarn?.name) ?? str(pack.yarn_name);
    return name ? (brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name) : null;
  }).filter((t): t is string => Boolean(t)))];
  const personal = obj(p.personal_attributes);
  return {
    id: num(p.id), name: str(p.name) ?? "Untitled pattern", designer: designerOf(p),
    craft: str(obj(p.craft)?.name), free: typeof p.free === "boolean" ? p.free : null,
    yardage: { low: min, top: max, text: yardageRangeText(min, max), as_written: cut(str(p.yardage_description), 120) },
    sizes: cut(str(p.sizes_available), 200),
    yarn_weight: str(obj(p.yarn_weight)?.name) ?? str(p.yarn_weight_description),
    needles, gauge: gaugeText(p), suggested_yarns: yarns.slice(0, 10),
    in_your_notebook: personal ? { favorited: personal.favorited === true, queued: personal.queued === true, in_library: personal.in_library === true } : null,
    link: patternLink(p),
  };
}

export function projectListItem(p: Json, username: string) {
  const id = num(p.id), permalink = str(p.permalink);
  return {
    id, name: str(p.name) ?? "Untitled project", pattern: str(p.pattern_name), status: str(p.status_name),
    progress: num(p.progress), craft: str(p.craft_name), started: day(p.started), finished: day(p.completed),
    link: id !== null && Number.isInteger(id) && permalink && SEGMENT.test(permalink) ? projectLinkUrl(username, permalink, id).replace(/#id=\d+$/, "") : null,
  };
}

function packYarn(pack: Json) {
  const yarn = obj(pack.yarn);
  const brand = str(yarn?.yarn_company_name) ?? str(obj(yarn?.yarn_company)?.name);
  const name = str(yarn?.name) ?? str(pack.yarn_name) ?? str(pack.personal_name);
  return {
    name: name ? (brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name) : null,
    colour: str(pack.colorway), lot: str(pack.dye_lot),
    weight: str(obj(pack.yarn_weight)?.name) ?? str(obj(yarn?.yarn_weight)?.name),
    skeins: num(pack.skeins), yards_per_skein: num(pack.yards_per_skein) ?? num(yarn?.yardage), total_yards: num(pack.total_yards),
  };
}

export function projectDetails(p: Json, username: string) {
  return {
    ...projectListItem(p, username),
    pattern_id: num(p.pattern_id), size: str(p.size), made_for: str(p.made_for),
    needles: [...new Set(list(p.needle_sizes).map(needleText).filter((t): t is string => Boolean(t)))],
    gauge: gaugeText(p), yarn: list(p.packs).map(packYarn),
    notes: cut(str(p.notes), NOTES_MAX), tags: Array.isArray(p.tag_names) ? p.tag_names.filter((t): t is string => typeof t === "string").slice(0, 20) : [],
  };
}

const stashLink = (s: Json, username: string) => { const permalink = str(s.permalink); return permalink && SEGMENT.test(permalink) ? `https://www.ravelry.com/people/${encodeURIComponent(username)}/stash/${encodeURIComponent(permalink)}` : null; };
function stashName(s: Json) {
  const yarn = obj(s.yarn);
  const brand = str(yarn?.yarn_company_name) ?? str(obj(yarn?.yarn_company)?.name), name = str(yarn?.name) ?? str(s.name);
  return name ? (brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name) : "Yarn";
}
export function stashListItem(s: Json, username: string) {
  const pack = obj(s.primary_pack);
  return {
    id: num(s.id), name: stashName(s), colour: str(s.colorway_name) ?? str(pack?.colorway), lot: str(s.dye_lot) ?? str(pack?.dye_lot),
    weight: str(s.yarn_weight_name) ?? str(obj(obj(s.yarn)?.yarn_weight)?.name), skeins: num(pack?.skeins), yards: num(pack?.total_yards),
    location: str(s.location), status: str(obj(s.stash_status)?.name), link: stashLink(s, username),
  };
}
export function stashDetails(s: Json, username: string) {
  const packs = list(s.packs);
  const yarn = obj(s.yarn);
  const sum = (key: string) => { const values = packs.map((p) => num(p[key])).filter((n): n is number => n !== null); return values.length ? values.reduce((a, b) => a + b, 0) : null; };
  return {
    id: num(s.id), name: stashName(s), colour: str(s.colorway_name), lot: str(s.dye_lot), weight: str(s.yarn_weight_name) ?? str(obj(yarn?.yarn_weight)?.name),
    skeins: sum("skeins"), yards: sum("total_yards"), yards_per_skein: num(yarn?.yardage) ?? num(packs[0]?.yards_per_skein), grams_per_skein: num(yarn?.grams),
    location: str(s.location), status: str(obj(s.stash_status)?.name),
    packs: packs.map((p) => ({ colour: str(p.colorway), lot: str(p.dye_lot), skeins: num(p.skeins), yards: num(p.total_yards), yards_per_skein: num(p.yards_per_skein) })),
    notes: cut(str(s.notes), NOTES_MAX), link: stashLink(s, username),
  };
}

export function needleItem(n: Json) {
  const type = obj(n.needle_type);
  return { id: num(n.id), needle: str(type?.description) ?? str(type?.name) ?? "Needle", kind: str(type?.type_name), size: str(type?.metric_name), length: str(type?.length) ?? (num(type?.length) !== null ? `${num(type?.length)}` : null), comment: cut(str(n.comment), 120) };
}

export function queueItem(q: Json) {
  const patternId = num(q.pattern_id);
  return {
    id: num(q.id), position: num(q.position_in_queue), name: str(q.name) ?? str(q.pattern_name) ?? "Queued project",
    pattern: str(q.pattern_name), pattern_id: patternId !== null && Number.isInteger(patternId) ? patternId : null, designer: str(q.pattern_author_name),
    yarn: str(q.yarn_name), skeins: num(q.skeins), notes: cut(str(q.notes), 200),
  };
}

export function favoriteItem(f: Json) {
  const item = obj(f.favorited);
  const type = str(f.type);
  const name = str(item?.name) ?? str(item?.title) ?? str(item?.pattern_name) ?? null;
  const permalink = str(item?.permalink);
  const link = type === "pattern" && permalink && SEGMENT.test(permalink) ? patternLinkUrl(permalink) : null;
  return { id: num(f.id), type, item_id: num(item?.id), name, designer: item ? designerOf(item) : null, comment: cut(str(f.comment), 200), link };
}
