/**
 * Ravelry 2a: the craft screen's needles line (craft_projects.gear) and yarn rows (craft_yarns), edited by hand (the
 * Edit sheets) and by the AI assistant (MCP get_craft_gear / craft_gear_edit). Pure and browser-safe: the change
 * shapes and their checks, the colour + lot text, the plain summaries. The token (a fingerprint of the state the
 * preview saw plus the change) is server-only, in gear-service.ts.
 *
 * Rules:
 * - One change per preview/commit: set the needles line, add a yarn row, edit one, or remove one.
 * - A row added here is typed (role null), so the Ravelry import's "Import again" never replaces it. Editing or
 *   removing a "From Ravelry" row is allowed and keeps its role: Import again still replaces it (the summary says so).
 * - Ravelry 2b: on a project linked to Ravelry a needles change also goes to that Ravelry project by itself (needle sizes
 *   and gauge); the summary of its preview says so (ravelryPartsText). Yarn rows don't go.
 * - craft_yarns has no lot column (071): the lot rides in `color` as "<colour> · lot <lot>", the import's own format.
 */
import { RAVELRY_YARN_ROLE } from "@/lib/ravelry/words";
import { toolWord } from "@/lib/craft/needles";
import { patternNeedsText } from "@/lib/ravelry/yardage";

export const GEAR_MAX = 500;
export const YARN_NAME_MAX = 120;
export const YARN_COLOR_MAX = 60;
export const YARN_WEIGHT_MAX = 30;
export const YARN_AMOUNT_MAX = 100_000;

export class GearInputError extends Error {}

export interface YarnFields {
  name: string; colour: string | null; lot: string | null; weight: string | null;
  skeins: number | null; yards_per_skein: number | null;
}
export type GearChange =
  | { kind: "needles"; needles: string | null }
  | { kind: "yarn_add"; part_id: string | null; yarn: YarnFields }
  | { kind: "yarn_edit"; yarn_id: string; yarn: Partial<YarnFields> }
  | { kind: "yarn_remove"; yarn_id: string };

/** A yarn row as stored (the columns the gear tools read). */
export interface GearYarnRow {
  id: string; part_id: string | null; role: string | null; name: string; color: string | null; weight: string | null;
  yards_per_skein: number | null; skeins_on_hand: number | null; yards_needed: number | null; yards_needed_min?: number | null;
  created_at?: string; updated_at: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOT = /^(.*?)(?:^| · )lot (.+)$/;

/** "1350 Plum · lot 7H7749" (the import's format); either part may be missing. */
export function yarnColorText(colour: string | null, lot: string | null): string | null {
  return [colour, lot ? `lot ${lot}` : null].filter(Boolean).join(" · ") || null;
}
/** The stored `color` back into colour and lot. */
export function splitYarnColor(color: string | null): { colour: string | null; lot: string | null } {
  if (!color) return { colour: null, lot: null };
  const m = color.match(LOT);
  if (!m) return { colour: color, lot: null };
  return { colour: m[1].trim() || null, lot: m[2].trim() || null };
}

const clean = (value: string) => value.replace(/\s+/g, " ").trim();
function text(value: unknown, field: string, max: number, required = false): string | null {
  if (value === null || value === undefined || value === "") {
    if (required) throw new GearInputError(`${field} is required.`);
    return null;
  }
  if (typeof value !== "string") throw new GearInputError(`${field} must be text.`);
  const out = clean(value);
  if (!out) { if (required) throw new GearInputError(`${field} is required.`); return null; }
  if (out.length > max) throw new GearInputError(`${field} is longer than ${max} characters.`);
  return out;
}
function amount(value: unknown, field: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : typeof value === "string" && /^\s*[0-9]+(\.[0-9]+)?\s*$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > YARN_AMOUNT_MAX) throw new GearInputError(`${field} must be a number from 0 to ${YARN_AMOUNT_MAX}.`);
  return Math.round(n * 100) / 100;
}
function only(body: Record<string, unknown>, keys: string[], where: string) {
  const extra = Object.keys(body).filter((key) => !keys.includes(key));
  if (extra.length) throw new GearInputError(`Unknown field in ${where}: ${extra.join(", ")}.`);
}
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const YARN_KEYS = ["name", "colour", "lot", "weight", "skeins", "yards_per_skein"];

function yarnFields(raw: unknown, partial: boolean): Partial<YarnFields> {
  if (!isObject(raw)) throw new GearInputError("yarn must be an object.");
  only(raw, YARN_KEYS, "yarn");
  const out: Partial<YarnFields> = {};
  if (!partial || "name" in raw) out.name = text(raw.name, "name", YARN_NAME_MAX, true) as string;
  if (!partial || "colour" in raw) {
    out.colour = text(raw.colour, "colour", YARN_COLOR_MAX);
    if (out.colour && /^lot\s/i.test(out.colour)) throw new GearInputError("A colour can't start with \"lot \" (that's where the dye lot goes). Put the lot in lot.");
  }
  if (!partial || "lot" in raw) out.lot = text(raw.lot, "lot", YARN_COLOR_MAX);
  if (!partial || "weight" in raw) out.weight = text(raw.weight, "weight", YARN_WEIGHT_MAX);
  if (!partial || "skeins" in raw) out.skeins = amount(raw.skeins, "skeins");
  if (!partial || "yards_per_skein" in raw) out.yards_per_skein = amount(raw.yards_per_skein, "yards_per_skein");
  if (partial && !Object.keys(out).length) throw new GearInputError("Say which yarn fields change.");
  return out;
}

/** The one change a preview or commit carries. Anything else is a plain 400. */
export function parseGearChange(raw: unknown): GearChange {
  if (!isObject(raw)) throw new GearInputError("change must be an object.");
  const kind = raw.kind;
  if (kind === "needles") {
    only(raw, ["kind", "needles"], "change");
    if (!("needles" in raw)) throw new GearInputError("needles is required (null or \"\" clears the line).");
    return { kind, needles: text(raw.needles, "needles", GEAR_MAX) };
  }
  if (kind === "yarn_add") {
    only(raw, ["kind", "part_id", "yarn"], "change");
    const part = raw.part_id ?? null;
    if (part !== null && (typeof part !== "string" || !UUID.test(part))) throw new GearInputError("part_id must be a part of this project or null.");
    const yarn = yarnFields(raw.yarn, false) as YarnFields;
    colorFits(yarn.colour, yarn.lot);
    return { kind, part_id: part ? part.toLowerCase() : null, yarn };
  }
  if (kind === "yarn_edit" || kind === "yarn_remove") {
    only(raw, kind === "yarn_edit" ? ["kind", "yarn_id", "yarn"] : ["kind", "yarn_id"], "change");
    if (typeof raw.yarn_id !== "string" || !UUID.test(raw.yarn_id)) throw new GearInputError("yarn_id must be one of this project's yarn rows.");
    const yarnId = raw.yarn_id.toLowerCase();
    return kind === "yarn_edit" ? { kind, yarn_id: yarnId, yarn: yarnFields(raw.yarn, true) } : { kind, yarn_id: yarnId };
  }
  throw new GearInputError("change.kind must be needles, yarn_add, yarn_edit or yarn_remove.");
}

function colorFits(colour: string | null | undefined, lot: string | null | undefined) {
  // Fix round 1: "lot …" at the start of the stored text is where the dye lot lives, so a colour may not start with it
  // (it would read back as a lot).
  if (colour && /^lot\s/i.test(colour)) throw new GearInputError("A colour can't start with \"lot \" (that's where the dye lot goes). Put the lot in lot.");
  const color = yarnColorText(colour ?? null, lot ?? null);
  if (color && color.length > YARN_COLOR_MAX) throw new GearInputError(`colour and lot together are longer than ${YARN_COLOR_MAX} characters.`);
  return color;
}

/** The row an edit leaves (only the fields it names change; colour and lot are kept apart). */
export function editedYarn(row: GearYarnRow, yarn: Partial<YarnFields>) {
  const now = splitYarnColor(row.color);
  const colour = "colour" in yarn ? yarn.colour ?? null : now.colour;
  const lot = "lot" in yarn ? yarn.lot ?? null : now.lot;
  return {
    name: yarn.name ?? row.name,
    color: "colour" in yarn || "lot" in yarn ? colorFits(colour, lot) : row.color,
    weight: "weight" in yarn ? yarn.weight ?? null : row.weight,
    skeins_on_hand: "skeins" in yarn ? yarn.skeins ?? null : row.skeins_on_hand,
    yards_per_skein: "yards_per_skein" in yarn ? yarn.yards_per_skein ?? null : row.yards_per_skein,
  };
}

const n = (value: number | null) => (value === null ? null : Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 }));
/** "1350 Plum · lot 7H7749 · worsted · 2 skeins · 182 yd each". */
export function yarnFactsText(row: { color: string | null; weight: string | null; skeins_on_hand: number | null; yards_per_skein: number | null }): string {
  return [row.color, row.weight, row.skeins_on_hand !== null ? `${n(row.skeins_on_hand)} ${Number(row.skeins_on_hand) === 1 ? "skein" : "skeins"}` : null,
    row.yards_per_skein !== null ? `${n(row.yards_per_skein)} yd each` : null].filter(Boolean).join(" · ");
}

const FIELD_WORDS: [keyof ReturnType<typeof editedYarn>, string][] = [["name", "name"], ["color", "colour and lot"], ["weight", "weight"], ["skeins_on_hand", "skeins"], ["yards_per_skein", "yards per skein"]];
const shown = (value: string | number | null) => (value === null || value === "" ? "none" : typeof value === "number" ? n(value) : `“${value}”`);

/** What a change does, in plain words, or null when it changes nothing (refused as "nothing to change"). */
export function gearChangeSummary(change: GearChange, before: { gear: string | null; yarns: GearYarnRow[] }, craft?: string | null): string | null {
  if (change.kind === "needles") {
    const was = before.gear?.trim() || null;
    if ((change.needles ?? null) === was) return null;
    const line = `${toolWord(craft)} line`;
    return change.needles ? `Sets the ${line} to “${change.needles}”${was ? ` (was “${was}”)` : ""}.` : `Clears the ${line} (was “${was}”).`;
  }
  if (change.kind === "yarn_add") {
    const facts = yarnFactsText({ color: yarnColorText(change.yarn.colour, change.yarn.lot), weight: change.yarn.weight, skeins_on_hand: change.yarn.skeins, yards_per_skein: change.yarn.yards_per_skein });
    return `Adds yarn “${change.yarn.name}”${facts ? ` (${facts})` : ""}. Typed yarn stays when you Import again.`;
  }
  const row = before.yarns.find((y) => y.id === change.yarn_id);
  if (!row) return null;
  const ravelry = row.role === RAVELRY_YARN_ROLE;
  if (change.kind === "yarn_remove") return `Removes yarn “${row.name}”${ravelry ? ". It came from Ravelry, so Import again would bring it back" : ""}.`;
  const after = editedYarn(row, change.yarn);
  const parts = FIELD_WORDS.filter(([key]) => String(after[key] ?? "") !== String(row[key] ?? "")).map(([key, word]) => `${word} ${shown(row[key])} → ${shown(after[key])}`);
  if (!parts.length) return null;
  return `Changes yarn “${row.name}”: ${parts.join(", ")}.${ravelry ? " This row came from Ravelry: Import again will replace it." : ""}`;
}

/** One yarn row as the gear read shows it (MCP and the sheet). */
export function gearYarnView(row: GearYarnRow, partName: string | null) {
  const { colour, lot } = splitYarnColor(row.color);
  const num = (value: number | null | undefined) => (value === null || value === undefined ? null : Number(value));
  return {
    id: row.id, part_id: row.part_id, part: partName, name: row.name, colour, lot, weight: row.weight,
    skeins: num(row.skeins_on_hand), yards_per_skein: num(row.yards_per_skein),
    yards_needed: num(row.yards_needed), yards_needed_min: num(row.yards_needed_min),
    pattern_needs: patternNeedsText(num(row.yards_needed_min), num(row.yards_needed)),
    from_ravelry: row.role === RAVELRY_YARN_ROLE,
  };
}
export type GearYarnView = ReturnType<typeof gearYarnView>;
