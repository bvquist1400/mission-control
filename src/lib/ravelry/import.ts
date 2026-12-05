/**
 * Ravelry 1/4: link URLs and the import mapping (plan §3). Pure and browser-safe.
 *
 * Ravelry → existing craft tables (no new table, no migration):
 * - project page → craft_links kind "ravelry", title = project name, url = project page + "#id=<numeric id>" (the update
 *   needs the number; a fragment never reaches Ravelry's server, so "View on Ravelry" opens the normal page)
 * - pattern page → a second craft_links row, kind "ravelry", title "Pattern: <name> · <designer>"
 * - the PROJECT's yarn packs → craft_yarns (role "From Ravelry"): name (brand + yarn), color "colorway · lot X"
 *   (071 has no lot column), weight, skeins, yards per skein; the pattern's yardage (range top) → the first yarn's
 *   yards_needed, and (Ravelry 2a, migration 078) its low end → yards_needed_min when it is a real range. Yarn packs are coded from the docs only: the 12/2 fixture project had none (unproven).
 * - needles (the project's own, else the pattern's) and gauge (the project's, else the pattern's) → craft_projects.gear,
 *   "US 8 / 5 mm · 20 sts = 4 in stockinette"; with no yarn row to hold it, the pattern's yardage joins that line.
 * Never pattern text, PDFs or photos: links and these facts only.
 */
import { RAVELRY_YARN_ROLE, type RavelryFailure } from "@/lib/ravelry/words";
import { patternYardsMin } from "@/lib/ravelry/yardage";
import { yarnColorText } from "@/lib/craft/gear";

type Json = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ") : null);
const num = (value: unknown) => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};
const obj = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : null);
const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

const SEGMENT = /^[A-Za-z0-9_-]{1,120}$/;
export type ParsedProjectLink = { ok: true; permalink: string; id: number | null } | { ok: false; reason: Extract<RavelryFailure, "bad_link" | "not_yours"> };

/** A pasted ravelry.com/projects/<user>/<project> link (scheme optional, www optional, extra path/query ignored). */
export function parseRavelryProjectUrl(input: string, username: string): ParsedProjectLink {
  const text = input.trim();
  if (!text || text.length > 2000) return { ok: false, reason: "bad_link" };
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch { return { ok: false, reason: "bad_link" }; }
  if (!["ravelry.com", "www.ravelry.com"].includes(url.hostname.toLowerCase())) return { ok: false, reason: "bad_link" };
  let parts: string[];
  // FR1 (Codex F9): a broken % escape is a plain "not a project link", never a 500.
  try { parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part)); } catch { return { ok: false, reason: "bad_link" }; }
  if (parts.length < 3 || parts[0] !== "projects" || !SEGMENT.test(parts[1]) || !SEGMENT.test(parts[2])) return { ok: false, reason: "bad_link" };
  if (parts[1].toLowerCase() !== username.toLowerCase()) return { ok: false, reason: "not_yours" };
  const id = url.hash.match(/^#id=([1-9][0-9]{0,15})$/)?.[1];
  return { ok: true, permalink: parts[2], id: id ? Number(id) : null };
}

export const projectLinkUrl = (username: string, permalink: string, id: number) =>
  `https://www.ravelry.com/projects/${encodeURIComponent(username)}/${encodeURIComponent(permalink)}#id=${id}`;
export const patternLinkUrl = (permalink: string) => `https://www.ravelry.com/patterns/library/${encodeURIComponent(permalink)}`;

/** What a stored craft_links row of kind "ravelry" is. */
export function storedRavelryLink(url: string): { kind: "project"; permalink: string; id: number | null } | { kind: "pattern"; permalink: string } | null {
  try {
    const parsed = new URL(url);
    if (!["ravelry.com", "www.ravelry.com"].includes(parsed.hostname)) return null;
    const parts = parsed.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    if (parts[0] === "projects" && parts.length >= 3 && SEGMENT.test(parts[2])) {
      const id = parsed.hash.match(/^#id=([1-9][0-9]{0,15})$/)?.[1];
      return { kind: "project", permalink: parts[2], id: id ? Number(id) : null };
    }
    if (parts[0] === "patterns" && parts[1] === "library" && parts[2] && SEGMENT.test(parts[2])) return { kind: "pattern", permalink: parts[2] };
  } catch { /* not a link */ }
  return null;
}

/** "US 8 / 5 mm", "H / 5 mm" (a hook), else Ravelry's own name. */
export function needleText(needle: Json): string | null {
  const us = str(needle.us), metric = num(needle.metric), pretty = str(needle.pretty_metric) ?? (metric !== null ? String(metric) : null);
  const hook = str(needle.hook);
  if (needle.crochet === true && needle.knitting !== true && hook) return pretty ? `${hook} / ${pretty} mm` : hook;
  if (us && pretty) return `US ${us} / ${pretty} mm`;
  if (pretty) return `${pretty} mm`;
  return str(needle.name);
}

const plural = (n: number, word: string) => `${Number.isInteger(n) ? n : Number(n.toFixed(2))} ${word}${n === 1 ? "" : "s"}`;
/** "20 sts × 28 rows = 4 in stockinette" from gauge / row_gauge / gauge_divisor (inches) / gauge_pattern. */
export function gaugeText(source: Json): string | null {
  const sts = num(source.gauge), rows = num(source.row_gauge), divisor = num(source.gauge_divisor), pattern = str(source.gauge_pattern);
  if (sts === null && rows === null) return str(source.gauge_description);
  const counts = [sts !== null ? `${sts} sts` : null, rows !== null ? plural(rows, "row") : null].filter(Boolean).join(" × ");
  return [counts, divisor ? `= ${divisor} in` : null, pattern].filter(Boolean).join(" ");
}

export interface ImportYarn {
  role: string; name: string; color: string | null; weight: string | null;
  yards_per_skein: number | null; skeins_on_hand: number | null; yards_needed: number | null;
  /** Ravelry 2a (078): the pattern's low yardage, only when it gives a real range; null otherwise. */
  yards_needed_min: number | null;
}
export interface ImportPlan {
  ravelry: { id: number; permalink: string; name: string; status_name: string | null; progress: number | null; url: string };
  pattern: { name: string; designer: string | null; url: string | null; free: boolean | null } | null;
  links: { role: "project" | "pattern"; title: string; url: string }[];
  yarns: ImportYarn[];
  needles: string | null; gauge: string | null; yardage: string | null;
  /** The pattern's own suggested yarn, shown only ("Pattern calls for …"), never saved as his yarn. */
  pattern_yarn: string | null;
  gear: string | null;
}

/** The yards a pattern needs: its largest size (range top), else its only number. */
export function patternYards(pattern: Json | null): number | null {
  if (!pattern) return null;
  const max = num(pattern.yardage_max), min = num(pattern.yardage);
  if (max !== null || min !== null) return max ?? min;
  // Only the text ("200 – 300 yards"): its largest number, when it is in yards.
  const text = str(pattern.yardage_description);
  if (!text || !/\byards?\b|\byds?\b/i.test(text)) return null;
  const numbers = (text.replace(/(\d),(\d{3})/g, "$1$2").match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n) => n > 0 && n < 100_000);
  return numbers.length ? Math.max(...numbers) : null;
}

export function buildImportPlan(project: Json, pattern: Json | null, username: string): ImportPlan {
  const id = num(project.id), permalink = str(project.permalink);
  if (id === null || !Number.isInteger(id) || id <= 0 || !permalink || !SEGMENT.test(permalink)) throw new TypeError("Ravelry project without id or permalink");
  const name = cut(str(project.name) ?? "Ravelry project", 120);
  const url = projectLinkUrl(username, permalink, id);
  const patternName = str(pattern?.name) ?? str(project.pattern_name);
  const designer = str(obj(pattern?.pattern_author)?.name);
  const patternPermalink = str(pattern?.permalink);
  const patternUrl = patternPermalink && SEGMENT.test(patternPermalink) ? patternLinkUrl(patternPermalink) : null;
  const links: ImportPlan["links"] = [{ role: "project", title: name, url }];
  if (patternName && patternUrl) links.push({ role: "pattern", title: cut(`Pattern: ${patternName}${designer ? ` · ${designer}` : ""}`, 120), url: patternUrl });

  const projectNeedles = Array.isArray(project.needle_sizes) ? project.needle_sizes : [];
  const patternNeedles = Array.isArray(pattern?.pattern_needle_sizes) ? pattern.pattern_needle_sizes as unknown[] : [];
  const needleList = (projectNeedles.length ? projectNeedles : patternNeedles).map((n) => obj(n)).filter((n): n is Json => n !== null).map(needleText).filter((t): t is string => Boolean(t));
  const needles = needleList.length ? [...new Set(needleList)].join(", ") : null;
  const gauge = gaugeText(project) ?? (pattern ? gaugeText(pattern) : null);
  const yards = patternYards(pattern), yardsMin = patternYardsMin(pattern);
  const yardage = str(pattern?.yardage_description) ?? (yards !== null ? `${yards} yards` : null);

  const packs = (Array.isArray(project.packs) ? project.packs : []).map((p) => obj(p)).filter((p): p is Json => p !== null);
  const yarns: ImportYarn[] = packs.map((pack, i) => {
    const yarn = obj(pack.yarn);
    const brand = str(yarn?.yarn_company_name) ?? str(obj(yarn?.yarn_company)?.name);
    const yarnName = str(yarn?.name) ?? str(pack.yarn_name) ?? str(pack.personal_name) ?? "Yarn";
    const colorway = str(pack.colorway), lot = str(pack.dye_lot);
    const color = yarnColorText(colorway, lot);
    const weight = str(obj(pack.yarn_weight)?.name) ?? str(obj(yarn?.yarn_weight)?.name) ?? str(pack.yarn_weight);
    const skeins = num(pack.skeins), perSkein = num(pack.yards_per_skein) ?? num(yarn?.yardage);
    return {
      role: RAVELRY_YARN_ROLE,
      name: cut(brand && !yarnName.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${yarnName}` : yarnName, 120),
      color: color ? cut(color, 60) : null,
      weight: weight ? cut(weight, 30) : null,
      yards_per_skein: perSkein !== null && perSkein >= 0 ? perSkein : null,
      skeins_on_hand: skeins !== null && skeins >= 0 ? skeins : null,
      yards_needed: i === 0 && yards !== null && yards >= 0 ? yards : null,
      yards_needed_min: i === 0 && yards !== null && yardsMin !== null && yardsMin < yards ? yardsMin : null,
    };
  });
  const suggested = (Array.isArray(pattern?.packs) ? pattern.packs as unknown[] : []).map((p) => obj(p)).filter((p): p is Json => p !== null)
    .map((pack) => str(obj(pack.yarn)?.name) ?? str(pack.yarn_name)).filter((t): t is string => Boolean(t));
  const gearParts = [needles, gauge, !yarns.length && yardage ? `pattern needs ${yardage}` : null].filter((t): t is string => Boolean(t));
  return {
    ravelry: { id, permalink, name, status_name: str(project.status_name), progress: num(project.progress), url },
    pattern: patternName ? { name: patternName, designer, url: patternUrl, free: typeof pattern?.free === "boolean" ? pattern.free : null } : null,
    links, yarns, needles, gauge, yardage,
    pattern_yarn: suggested.length ? cut([...new Set(suggested)].join(", "), 200) : null,
    gear: gearParts.length ? cut(gearParts.join(" · "), 500) : null,
  };
}

/** "Adds 1 yarn and 2 links. Your parts, rows and notes stay." (Import again: "Replaces …"). */
export function importSummary(plan: Pick<ImportPlan, "links" | "yarns">, again: { replacesYarns: number } | null, gearChange: boolean): string {
  const yarn = (n: number) => `${n} ${n === 1 ? "yarn" : "yarns"}`;
  const links = `${plan.links.length} ${plan.links.length === 1 ? "link" : "links"}`;
  const head = again
    ? `${again.replacesYarns ? `Replaces ${yarn(again.replacesYarns)} from Ravelry with ${yarn(plan.yarns.length)}` : `Adds ${yarn(plan.yarns.length)}`} and updates ${links}`
    : `Adds ${yarn(plan.yarns.length)} and ${links}`;
  return `${head}${gearChange ? ", and sets the needles line" : ""}. Your parts, rows, notes and typed yarn stay.`;
}
