/**
 * Craft slice 4 step B: a section's structure as a knitter edits it, and what the counter will show with it. Pure and
 * browser-safe.
 *
 * The database stays the judge (craft_section_structure); previewFacts is craft_section_facts' arithmetic for a
 * structure not saved yet, and test-craft-kinds-db holds it to the server's own facts after Save.
 */
import type { RowWord } from "@/lib/craft/actions";
import { craftLabelDescription, craftLabelWords } from "@/lib/craft/label";

export interface RepeatLine { words: string; stitch_type: string | null; stitch_change: number }
export interface ShapingStep { every_rows: number; times: number; first_at: number | null; words: string | null; stitch_change: number }
export type Side = "rs" | "ws";
export interface Structure {
  row_word: RowWord; flat: boolean; start_side: Side | null; kind: "fixed" | "measured";
  measure_text: string | null; measure_amount: number | null; measure_unit: "in" | "cm" | null;
  estimate_repeats: number | null; repeat_rows: number; start_stitches: number | null;
  lines: RepeatLine[]; steps: ShapingStep[];
}
export type StructureField = keyof Structure;

export const REPEAT_LINES_MAX = 100;
export const SHAPING_STEPS_MAX = 50;
export const LINE_WORDS_MAX = 500;
export const MEASURE_TEXT_MAX = 300;
export const STITCH_TYPE = /^[a-z0-9][a-z0-9-]{0,39}$/;

const flip = (side: Side): Side => (side === "rs" ? "ws" : "rs");

// ── The repeat a listed stretch makes ────────────────────────────────────────
/** A listed row's words as Convert keeps them (craft_row_words): no label, no "(est.)". */
export const rowWords = (text: string) => craftLabelDescription(text).replace(/\s*\(est\.\)/gi, "").trim();

/** The smallest repeat the list of words is made of: [a, b, a] is 2; [a, a] is 1; all different is the whole list. */
export function periodOf(words: readonly string[]): number {
  const keys = words.map((entry) => craftLabelWords(entry));
  for (let size = 1; size < keys.length; size += 1) if (keys.every((key, i) => i < size || key === keys[i - size])) return size;
  return keys.length;
}

/** A list this short with no repetition in it is the repeat itself ("Row 1 …, Row 2 …, until it measures"). */
const WHOLE_LIST_MAX = 8;

/**
 * Which listed rows to count as the repeat. `rows` are the section's rows in order; `stretch` is the row Convert itself
 * would start at (the last run of same words). A run of two or more keeps it. Else, the longest tail that repeats (two
 * whole turns at least); else a short list is the repeat whole; else just the last row. Shown with its lines, and the
 * knitter changes them: nothing is converted by this alone.
 */
export function suggestRepeat(rows: readonly { row: number; text: string }[], stretch: number): { first_row: number; lines: number } {
  const run = rows.filter((entry) => entry.row >= stretch);
  if (run.length !== 1 || rows.length < 2) return { first_row: stretch, lines: periodOf(run.map((entry) => entry.text)) || 1 };
  const keys = rows.map((entry) => craftLabelWords(entry.text));
  let best: { from: number; size: number } | null = null;
  for (let size = 2; size * 2 <= keys.length && size <= REPEAT_LINES_MAX; size += 1) {
    let from = keys.length - size;
    while (from > 0 && keys[from - 1] === keys[from - 1 + size]) from -= 1;
    if (keys.length - from >= size * 2 && (!best || keys.length - from > keys.length - best.from)) best = { from, size };
  }
  if (best) return { first_row: rows[best.from].row, lines: best.size };
  if (rows.length <= WHOLE_LIST_MAX) return { first_row: rows[0].row, lines: periodOf(rows.map((entry) => entry.text)) };
  return { first_row: stretch, lines: 1 };
}

/** The listed count as repeats (a part of a turn counts as one): the preview's starting estimate, for a list. */
export const listedRepeats = (rows: number, lines: number) => Math.max(1, Math.ceil(rows / Math.max(1, lines)));

/** "Seed stitch" → "seed-stitch" (a row's stitch type as it is stored); "" or nothing usable → null. */
export function stitchSlug(text: string): string | null {
  const slug = text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return STITCH_TYPE.test(slug) ? slug : null;
}
export const stitchName = (slug: string | null) => (slug ? slug.charAt(0).toUpperCase() + slug.slice(1).replace(/-/g, " ") : "");

// ── What the counter shows ───────────────────────────────────────────────────
export interface ShapingRound { round: number; step: number; change: number; words: string | null; n: number }
/** craft_shaping_rounds: each step counts from the end of the step before it. */
export function shapingRounds(steps: readonly ShapingStep[]): ShapingRound[] {
  const out: ShapingRound[] = [];
  let base = 0, n = 0;
  steps.forEach((step, index) => {
    const first = step.first_at ?? step.every_rows;
    for (let i = 0; i < step.times; i += 1) out.push({ round: base + first + step.every_rows * i, step: index + 1, change: step.stitch_change, words: step.words, n: (n += 1) });
    base += first + step.every_rows * (step.times - 1);
  });
  return out;
}

export interface Facts {
  done: number; repeats: number; extra: number; line: number; of: number; words: string | null; side: Side | null; stitches: number | null;
  shaping: { done: number; total: number; next: ShapingRound | null; due: boolean; final: number | null } | null;
  /** What this round says: the shaping when it is due, else a measured section's line. Null: the listed row's own words. */
  instruction: string | null; past_estimate: boolean;
}

/**
 * The section's facts with `done` rows knitted. `carried`: the side its first row has when the section says none;
 * `partStitches`: the piece's own count, used when the section gives no starting one.
 */
export function previewFacts(s: Structure, done: number, { carried, partStitches, reached = false }: { carried: Side | null; partStitches: number | null; reached?: boolean }): Facts {
  const rows = Math.max(1, s.repeat_rows), extra = done % rows, repeats = Math.floor(done / rows);
  const line = s.lines[extra] ?? null;
  const first = s.start_side ?? carried ?? "rs";
  const start = s.start_stitches ?? partStitches;
  const rounds = shapingRounds(s.steps);
  const passed = rounds.filter((entry) => entry.round <= done);
  const next = rounds.filter((entry) => entry.round > done).sort((a, b) => a.round - b.round)[0] ?? null;
  const change = (list: readonly { stitch_change: number }[]) => list.reduce((sum, entry) => sum + entry.stitch_change, 0);
  const stitches = start === null ? null : start + passed.reduce((sum, entry) => sum + entry.change, 0) + repeats * change(s.lines) + change(s.lines.slice(0, extra));
  const shaping = rounds.length === 0 ? null : {
    done: passed.length, total: rounds.length, next, due: next?.round === done + 1,
    final: start === null ? null : start + rounds.reduce((sum, entry) => sum + entry.change, 0),
  };
  return {
    done, repeats, extra, line: extra + 1, of: s.lines.length, words: line?.words ?? null,
    side: s.flat ? (done % 2 === 0 ? first : flip(first)) : null, stitches, shaping,
    instruction: (shaping?.due && next?.words) || (s.kind === "measured" ? line?.words || null : null),
    past_estimate: s.kind === "measured" && !reached && s.estimate_repeats !== null && repeats >= s.estimate_repeats,
  };
}

/** What a section before this one leaves behind, as craft_section_side reads it. */
export interface EarlierSection { flat: boolean; start_side: Side | null; rows: number }
/** The side the next section's first row carries on with (null after a section in the round: it starts on the right side). */
export function carriedSide(earlier: readonly EarlierSection[]): Side {
  let side: Side | null = null;
  for (const section of earlier) {
    if (!section.flat) { side = null; continue; }
    side = section.start_side ?? (side === null ? "rs" : flip(side));
    // Nothing knitted: the next section starts on this side. Else it carries on from the last row's side.
    if (section.rows === 0 || section.rows % 2 === 0) side = flip(side);
  }
  return side === null ? "rs" : flip(side);
}

// ── Changes ──────────────────────────────────────────────────────────────────
export const STRUCTURE_FIELDS: StructureField[] = ["row_word", "flat", "start_side", "kind", "start_stitches", "measure_amount", "measure_unit", "measure_text", "estimate_repeats", "lines", "repeat_rows", "steps"];
const same = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((entry, i) => same(entry, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => same((a as Record<string, unknown>)[key] ?? null, (b as Record<string, unknown>)[key] ?? null));
  }
  return (a ?? null) === (b ?? null);
};
export const sameField = (a: Structure, b: Structure, field: StructureField) => same(a[field], b[field]);

/** The structure as it will be saved: the repeat is as long as its lines. */
export const settled = (s: Structure): Structure => (s.lines.length ? { ...s, repeat_rows: s.lines.length } : s);

/** Only what differs, as craft_section takes it. */
export function changesBetween(before: Structure, after: Structure): Partial<Structure> {
  const changes: Partial<Record<StructureField, unknown>> = {};
  for (const field of STRUCTURE_FIELDS) if (!sameField(before, after, field)) changes[field] = after[field];
  return changes as Partial<Structure>;
}

/**
 * The section changed on another screen while it was being edited. What he didn't touch takes the saved value; what only
 * he changed stays; a field both changed, differently, is his to choose (`mine` keeps his).
 */
export function rebase(before: Structure, saved: Structure, draft: Structure) {
  const changed = STRUCTURE_FIELDS.filter((field) => !sameField(before, saved, field));
  const clashes = changed.filter((field) => !sameField(before, draft, field) && !sameField(saved, draft, field));
  const merged = (mine: boolean): Structure => {
    const out = { ...saved } as unknown as Record<string, unknown>;
    for (const field of STRUCTURE_FIELDS) {
      if (sameField(before, draft, field) || (!mine && clashes.includes(field))) continue;
      out[field] = draft[field];
    }
    return settled(out as unknown as Structure);
  };
  return { changed, clashes, merged };
}

/**
 * A section marked reached while it was being edited keeps its shape: only words still go (where to measure, each row's
 * instructions). The saved structure with his words, and the other fields he had changed, which are left out.
 */
export function keepWordsOnly(before: Structure, draft: Structure, saved: Structure) {
  const kept: Structure = { ...saved, measure_text: draft.measure_text !== before.measure_text ? draft.measure_text : saved.measure_text,
    lines: saved.lines.map((line, i) => (draft.lines[i] && draft.lines[i].words !== before.lines[i]?.words ? { ...line, words: draft.lines[i].words } : line)) };
  const dropped = STRUCTURE_FIELDS.filter((field) => {
    if (field === "measure_text" || sameField(before, draft, field) || sameField(saved, draft, field)) return false;
    if (field !== "lines") return true;
    return draft.lines.length !== before.lines.length || draft.lines.some((line, i) => line.stitch_type !== before.lines[i].stitch_type
      || line.stitch_change !== before.lines[i].stitch_change || (line.words !== before.lines[i].words && !saved.lines[i]));
  });
  return { draft: kept, dropped: dropped.includes("lines") ? dropped.filter((field) => field !== "repeat_rows") : dropped };
}

/** Why a draft can't be previewed yet, in plain words, or null. */
export function draftProblem(s: Structure, word: RowWord): string | null {
  const whole = (value: number, low: number, high: number) => Number.isInteger(value) && value >= low && value <= high;
  if (s.start_stitches !== null && !whole(s.start_stitches, 1, 100_000)) return "Stitches at the start must be a whole number.";
  if (s.lines.length > REPEAT_LINES_MAX) return `A repeat can have up to ${REPEAT_LINES_MAX} ${word}s.`;
  if (s.lines.some((line) => !line.words.trim())) return `Each ${word} of the repeat needs its words.`;
  if (s.lines.some((line) => line.words.length > LINE_WORDS_MAX)) return `A ${word}'s words can be at most ${LINE_WORDS_MAX} characters.`;
  if (s.lines.some((line) => !whole(line.stitch_change, -1000, 1000))) return "Stitches added or taken off must be a whole number.";
  if (s.kind === "measured") {
    if (s.measure_amount !== null && !(s.measure_amount > 0 && s.measure_amount < 100_000)) return "Check the length.";
    if ((s.measure_text ?? "").length > MEASURE_TEXT_MAX) return `Where to measure can be at most ${MEASURE_TEXT_MAX} characters.`;
    if (s.estimate_repeats !== null && !whole(s.estimate_repeats, 0, 2000)) return "About how many repeats: a whole number up to 2,000, or leave it empty.";
  }
  if (s.steps.length > SHAPING_STEPS_MAX) return `Up to ${SHAPING_STEPS_MAX} shaping steps.`;
  if (s.steps.some((step) => !whole(step.every_rows, 1, 500) || !whole(step.times, 1, 500))) return `Each shaping step needs how often and how many times (1 to 500).`;
  if (s.steps.some((step) => step.first_at !== null && !whole(step.first_at, 1, 500))) return `The first shaping ${word} must be 1 to 500, or empty.`;
  if (s.steps.some((step) => !whole(step.stitch_change, -1000, 1000))) return "Stitches added or taken off must be a whole number.";
  return null;
}

/** "2 fewer stitches", "1 more stitch", "Same stitch count". */
export function changeText(change: number): string {
  if (!change) return "Same stitch count";
  const n = Math.abs(change);
  return `${n} ${change > 0 ? "more" : "fewer"} ${n === 1 ? "stitch" : "stitches"}`;
}

// ── Convert's choice (F2) ────────────────────────────────────────────────────
export interface ConvertRepeat { lines: RepeatLine[]; rows: number }
export interface ConvertibleSection {
  key: string; part_id: string; row_word: string; fingerprint: string | null; first_row: number | null; suggested_first_row: number | null; repeat?: ConvertRepeat;
}
/** What he changed in the preview: the lines, and the estimate as typed ("" = none). Absent = as shown. */
export interface ConvertEdit { lines?: RepeatLine[]; estimate?: string }

export const convertLines = (section: ConvertibleSection, edit?: ConvertEdit) => edit?.lines ?? section.repeat?.lines ?? [];
/** The list holds the repeat only once ("Round 1: knit", then "work until 7 in"): its length says nothing about how many. */
export const listedOnce = (section: ConvertibleSection, edit?: ConvertEdit) => (section.repeat?.rows ?? 1) <= convertLines(section, edit).length;
/** "About how many repeats?": what he typed, else the listed count. */
export function convertEstimate(section: ConvertibleSection, edit?: ConvertEdit): number | null {
  if (edit?.estimate === undefined) return listedOnce(section, edit) ? null : listedRepeats(section.repeat?.rows ?? 1, convertLines(section, edit).length);
  return edit.estimate.trim() === "" ? null : Number(edit.estimate);
}

/** Why this section can't be converted yet, or null. */
export function convertProblem(section: ConvertibleSection, edit?: ConvertEdit): string | null {
  if (!section.repeat) return null;
  const word: RowWord = section.row_word === "round" ? "round" : "row";
  const lines = convertLines(section, edit), estimate = convertEstimate(section, edit);
  if (!lines.length) return `The repeat needs at least one ${word}.`;
  return draftProblem({ row_word: word, flat: false, start_side: null, kind: "measured", measure_text: null, measure_amount: null, measure_unit: null,
    estimate_repeats: estimate, repeat_rows: lines.length, start_stitches: null, lines, steps: [] }, word);
}

/**
 * The choice sent for a section. Lines and an estimate go only when the database's own one-line conversion wouldn't say
 * the same: a repeat of 2 or more rows, words he changed, or another number of repeats.
 */
export function convertChoice(section: ConvertibleSection, edit?: ConvertEdit) {
  const base = { part_id: section.part_id, key: section.key, fingerprint: section.fingerprint as string,
    ...(section.first_row !== null && section.first_row !== section.suggested_first_row ? { first_row: section.first_row } : {}) };
  if (!section.repeat) return base;
  const lines = convertLines(section, edit), estimate = convertEstimate(section, edit);
  const changed = edit?.lines !== undefined && !same(edit.lines, section.repeat.lines);
  if (lines.length === 1 && !changed && estimate === section.repeat.rows) return base;
  return { ...base, lines: lines.map((line) => ({ ...line, words: line.words.trim() })), estimate_repeats: estimate };
}
