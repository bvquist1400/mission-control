/**
 * Ravelry 1/4: the Send progress rules that don't need the network (pure, browser-safe).
 *
 * Partial update is NOT proven by Ravelry's docs (0/4, Q3). So the send route keeps a full copy of the project taken
 * right before the POST, re-reads it after, and `changedFields` compares every watched field; anything other than the
 * progress bar (and the status, when one was picked) that changed is named in a loud warning with the copy's value.
 *
 * Progress reading (0/4, Q5): the bar is a number in the projects LIST but came back null on the single-project GET in
 * the 12/2 fixtures. The fixture's null was on a project whose list entry was null too (never set), so null most likely
 * means "not set". `readProgress` takes the single GET's number when it has one, else the list entry's, else null
 * (shown as "not set", compared as 0); the send route only reads the list when the single GET gave null.
 */
type Json = Record<string, unknown>;

export function readProgress(project: Json | null | undefined, listEntry?: Json | null): number | null {
  for (const value of [project?.progress, listEntry?.progress]) {
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
    if (Number.isFinite(n)) return Math.round(n);
  }
  return null;
}

/** "45%", "not set" (null). */
export const ravelryPercentText = (value: number | null) => (value === null ? "not set" : `${value}%`);

/** The fields compared before/after a send, in the words the warning uses. */
export const WATCHED_FIELDS: readonly { key: string; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "notes", label: "Notes" },
  { key: "private_notes", label: "Private notes" },
  { key: "needle_sizes", label: "Needles" },
  { key: "pattern_id", label: "Pattern" },
  { key: "pattern_name", label: "Pattern name" },
  { key: "personal_source_name", label: "Pattern source" },
  { key: "started", label: "Start date" },
  { key: "started_day_set", label: "Start date" },
  { key: "completed", label: "Finish date" },
  { key: "completed_day_set", label: "Finish date" },
  { key: "finish_by", label: "Finish by" },
  { key: "project_status_id", label: "Status" },
  { key: "tag_names", label: "Tags" },
  { key: "made_for", label: "Made for" },
  { key: "made_for_user_id", label: "Made for" },
  { key: "size", label: "Size" },
  { key: "rating", label: "Rating" },
  { key: "craft_id", label: "Craft" },
  { key: "gauge", label: "Gauge" },
  { key: "row_gauge", label: "Gauge" },
  { key: "gauge_divisor", label: "Gauge" },
  { key: "gauge_pattern", label: "Gauge" },
  { key: "gauge_repeats", label: "Gauge" },
  { key: "packs", label: "Yarn" },
  { key: "photos_count", label: "Photos" },
];

/**
 * FR1 (Codex F6) / FR2 (Codex R3): the parts of a yarn pack or a needle that count; compared as a set of these, never
 * by id alone. Packs: every attribute of Ravelry's Pack (full_for_owner); a nested yarn or yarn weight by its id and name.
 */
const ENTRY_FIELDS: Record<string, readonly string[]> = {
  packs: ["id", "color_family_id", "colorway", "dye_lot", "grams_per_skein", "meters_per_skein", "ounces_per_skein", "personal_name", "prefer_metric_length",
    "prefer_metric_weight", "primary_pack_id", "project_id", "purchased_date", "quantity_description", "shop_id", "shop_name", "skeins", "stash_id", "thread_size",
    "total_grams", "total_paid", "total_paid_currency", "total_meters", "total_ounces", "total_yards", "yards_per_skein", "yarn", "yarn_id", "yarn_name", "yarn_weight"],
  needle_sizes: ["id", "us", "metric", "us_steel", "hook", "crochet", "knitting"],
};
const canonicalValue = (v: unknown): unknown => {
  if (v === undefined || v === "") return null;
  if (typeof v === "string") return v.trim();
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Json;
    const company = o.yarn_company_name ?? (o.yarn_company as Json | undefined)?.name ?? null;
    return [o.id ?? null, o.name ?? null, company];
  }
  return v;
};
const canonicalEntry = (key: string, entry: unknown) => {
  if (!entry || typeof entry !== "object") return String(entry);
  const e = entry as Json;
  return JSON.stringify(ENTRY_FIELDS[key].map((field) => canonicalValue(e[field])));
};

/** Empty is empty: null, "", [] and {} are the same; text line ends and edges don't count; lists are order-free. */
export function normalizeField(key: string, value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") { const text = value.replace(/\r\n/g, "\n").trim(); return text === "" ? null : text; }
  if (Array.isArray(value)) {
    if (!value.length) return null;
    if (key in ENTRY_FIELDS) return value.map((entry) => canonicalEntry(key, entry)).sort().join("\u0000");
    return value.map((entry) => (typeof entry === "string" ? entry.trim() : JSON.stringify(entry))).sort().join("\u0000");
  }
  if (typeof value === "object") { const json = JSON.stringify(value); return json === "{}" ? null : json; }
  return value;
}

export interface ChangedField { key: string; label: string; before: unknown; after: unknown }
/** What the send asked for: the status id (null = Leave as is) and whether it was Finished. */
export interface Picked { status_id: number | null; finished: boolean }

const isEmpty = (key: string, value: unknown) => normalizeField(key, value) === null;

/**
 * Watched fields that differ between the copy and the re-read (FR1, Fable P2-2 / Codex F6). Only what was asked for is
 * let through: the status when it became exactly the picked one, and, with Finished, a finish date that was EMPTY and
 * is now set (Ravelry may fill it). A finish date changed or erased is always named, and so is a status other than
 * the picked one.
 */
export function changedFields(before: Json, after: Json, picked: Picked): ChangedField[] {
  const expected = (key: string) => {
    if (key === "project_status_id") return picked.status_id !== null && after.project_status_id === picked.status_id;
    if (key === "completed" || key === "completed_day_set") return picked.finished && isEmpty("completed", before.completed) && !isEmpty("completed", after.completed);
    return false;
  };
  return WATCHED_FIELDS
    .filter((field) => JSON.stringify(normalizeField(field.key, before[field.key])) !== JSON.stringify(normalizeField(field.key, after[field.key])))
    .filter((field) => !expected(field.key))
    .map((field) => ({ key: field.key, label: field.label, before: before[field.key] ?? null, after: after[field.key] ?? null }));
}

/** A picked status that the re-read doesn't show (null = fine or nothing picked). */
export function statusNotApplied(after: Json, picked: Picked): string | null {
  if (picked.status_id === null || after.project_status_id === picked.status_id) return null;
  return typeof after.status_name === "string" ? after.status_name : "unchanged";
}

/** "Notes, Needles and Start date" (labels once each). */
export function changedLabelsText(changed: ChangedField[]): string {
  const labels = [...new Set(changed.map((field) => field.label))];
  return labels.length <= 1 ? labels[0] ?? "" : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/** A value from the copy as plain text for the warning ("(empty)", needle names, at most `max` characters). */
export function copyValueText(value: unknown, max = 400): string {
  let text: string;
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) text = "(empty)";
  else if (Array.isArray(value)) text = value.map((entry) => {
    const e = entry as Json | string | number;
    return e && typeof e === "object" ? String(e.name ?? e.yarn_name ?? e.id ?? "") : String(e);
  }).join(", ");
  else if (typeof value === "object") text = JSON.stringify(value);
  else text = String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The saved copy as a Baseline note, linked to the project. FR1: until a re-read has checked the send, the title ends
 * with COPY_UNCHECKED, so a later send (on any server) checks against this copy first instead of trusting "already
 * shows". The first lines say what was sent, so that check knows what to expect.
 */
export const COPY_TITLE_PREFIX = "Ravelry copy before send · ";
export const COPY_UNCHECKED = " · not checked yet";
export function copyNote(projectName: string, ravelryName: string, at: Date, project: Json, sending: { percent: number; status_id: number | null; status_name: string | null; finished: boolean }): { title: string; body: string } {
  const when = at.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
  return {
    title: `${`${COPY_TITLE_PREFIX}${projectName} · ${when}`.slice(0, 180)}${COPY_UNCHECKED}`,
    body: [
      `The Ravelry project "${ravelryName}" exactly as Ravelry returned it right before Baseline sent progress (${at.toISOString()}).`,
      "Baseline keeps it so anything Ravelry changed by mistake can be put back by hand on ravelry.com.",
      `Sending: ${JSON.stringify({ progress: sending.percent, project_status_id: sending.status_id, status_name: sending.status_name, finished: sending.finished })}`,
      "",
      "```json",
      JSON.stringify(project, null, 2).replace(/```/g, "`\u200b``"),
      "```",
    ].join("\n"),
  };
}

/** The copy and what was being sent, read back from a copy note (null when the body isn't one Baseline wrote). */
export function readCopyNote(body: string): { project: Json; sending: { progress: number; project_status_id: number | null; status_name: string | null; finished: boolean } } | null {
  try {
    const sendingLine = body.match(/^Sending: (\{.*\})$/m)?.[1];
    const start = body.indexOf("```json\n"), end = body.lastIndexOf("\n```");
    if (!sendingLine || start < 0 || end <= start) return null;
    const project = JSON.parse(body.slice(start + 8, end).replace(/`\u200b``/g, "```")) as Json;
    const sending = JSON.parse(sendingLine) as { progress: number; project_status_id: number | null; status_name: string | null; finished: boolean };
    if (!project || typeof project !== "object" || !Number.isInteger(sending.progress)) return null;
    return { project, sending };
  } catch {
    return null;
  }
}
