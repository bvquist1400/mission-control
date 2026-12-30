/**
 * Craft slice 2 Part C: what the right pane's Pattern tab says (mock-craft-v3-clay's `right()`), worked out from the view.
 * Pure and browser-safe. The piece on the counter, section by section in pattern order: done ✓, now ●, later ○, each with
 * its own words and numbers. Rows in no section are listed under their task's name, as the counter names them. Also the
 * row gauge's words, and the textile band's picture. Nothing here writes.
 */
import type { CraftView } from "@/lib/craft";
import { rowDescription, runsText, type RowWord } from "@/lib/craft/actions";
import { hasLength, measureRest, measureTarget, measureWords, saidLength } from "@/lib/craft/counter";
import { soFarText } from "@/lib/craft/counter-view";
import { lineInRepeatText, repeatCountText, roundWords, shapingText } from "@/lib/craft/measured";

export interface PatternSection {
  key: string; name: string; state: "done" | "now" | "later";
  /** What to do, in the pattern's own words. */
  text: string[];
  /** The small line under it: "About 26 rounds at your gauge. Go by length.", "20 repeats worked · Match on Mitten 2". */
  small: string[];
  /** The current listed section also shows its next rows. */
  rows: boolean;
}
export interface PatternModel { title: string; place: string | null; sections: PatternSection[] }

/** A listed section's words are given in at most this many runs ("Rounds 2–24 · Knit every stitch"). */
export const PATTERN_RUNS = 6;
const Word = (word: RowWord) => (word === "round" ? "Round" : "Row");
const many = (word: RowWord, n: number) => (n === 1 ? word : `${word}s`);
const count = (n: number) => n.toLocaleString("en-US");
const sentence = (text: string) => (/^[a-z][a-z0-9]/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text);
const wordOf = (word: string | null | undefined, fallback: RowWord): RowWord => (word === "round" ? "round" : word === "row" ? "row" : fallback);

/** The rows' words in runs: one line when they are all the same, else each run with its rounds. */
function runsOf(rows: { n: number; words: string }[], word: RowWord): string[] {
  const runs: { from: number; ns: number[]; words: string }[] = [];
  for (const row of rows) {
    const last = runs.at(-1);
    if (last && last.words === row.words) last.ns.push(row.n); else runs.push({ from: row.n, ns: [row.n], words: row.words });
  }
  if (!runs.some((run) => run.words)) return [];
  if (runs.length === 1) return [sentence(runs[0].words)];
  const lines = runs.slice(0, PATTERN_RUNS).map((run) => `${Word(word)}${run.ns.length === 1 ? "" : "s"} ${runsText(run.ns)}${run.words ? ` · ${sentence(run.words)}` : ""}`);
  const more = runs.slice(PATTERN_RUNS).reduce((sum, run) => sum + run.ns.length, 0);
  return more ? [...lines, `And ${count(more)} more ${many(word, more)}.`] : lines;
}

export function patternModel(view: CraftView): PatternModel | null {
  const part = view.active_part;
  if (!part) return null;
  const partWord = wordOf(part.part_row_word, "row");
  const rowsIn = (from: number, to: number) => view.row_states.filter((state) => state.row >= from && state.row <= to)
    .map((state) => ({ row: state.row, n: view.row_numbers[state.row]?.n ?? state.row, words: rowDescription(state.text) }));
  const listed = (key: string, name: string, state: PatternSection["state"], word: RowWord, rows: ReturnType<typeof rowsIn>): PatternSection => {
    const runs = runsOf(rows, word);
    const total = `${count(rows.length)} ${many(word, rows.length)}`;
    // The current section's rounds are listed below its words, so only words every round shares are said once more.
    return state === "now" ? { key, name, state, text: runs.length === 1 && !roundWords(view.current_facts) ? runs : [], small: [part.section ? `${Word(word)} ${count(part.section.n)} of ${count(part.section.of)}` : total], rows: true }
      : { key, name, state, text: runs, small: [state === "done" ? `${total} worked` : total], rows: false };
  };
  const sections: (PatternSection & { at: number })[] = view.segments.map((segment) => {
    const word = wordOf(segment.row_word, partWord);
    const state = part.finished || segment.state === "done" ? "done" : segment.state === "current" ? "now" : "later";
    if (segment.kind !== "measured") return { ...listed(segment.id, segment.name, state, word, rowsIn(segment.from_row, segment.to_row)), at: segment.from_row };
    const now = state === "now" && view.current_facts?.segment_id === segment.id ? view.current_facts : null;
    const facts = now ?? view.structure?.sections.find((entry) => entry.segment_id === segment.id) ?? null;
    // The section on the counter says what the counter says; the others, their repeat.
    const words = now ? roundWords(now) : facts?.line?.words;
    const said = saidLength(facts?.measure?.text ?? segment.measure_text ?? null, facts?.measure ? facts.measure.amount : segment.measure_amount, facts?.measure ? facts.measure.unit : segment.measure_unit);
    const lines = facts && words ? [[lineInRepeatText(facts, word), sentence(words)].filter(Boolean).join(" · ")] : [];
    const text = said.text;
    if (said.target !== null) {
      lines.push(`Go until it measures ${[said.target, said.rest].filter(Boolean).join(" ")}.`);
      // The pattern's own words, on their own line: their length can't be read as the saved one.
      if (said.written) lines.push(`As written: ${said.written}`);
    }
    else if (text) lines.push(measureTarget(text) === measureWords(text) && !hasLength(text) ? `Go until: ${measureWords(text)}.` : `Go until it measures ${[measureTarget(text), measureRest(text)].filter(Boolean).join(" ")}.`);
    const small: string[] = [];
    if (segment.reached_at) {
      const n = segment.reached_count ?? 0, on = segment.matched_on;
      small.push(`${repeatCountText(n, segment.repeat_rows ?? 1, word)} worked${on.length ? ` · Match on ${on.join(" and ")}` : ""}`);
    } else {
      const rounds = segment.estimate_repeats ? segment.estimate_repeats * Math.max(1, segment.repeat_rows ?? 1) : null;
      small.push(rounds ? `About ${count(rounds)} ${many(word, rounds)} at your gauge. Go by length.` : "Go by length.");
      const far = soFarText(facts);
      if (far) small.push(`${sentence(far)} at your row gauge.`);
      const from = facts?.match;
      if (from && from.reached_count !== null && from.reached_count !== undefined) small.push(`${from.part_name ?? "The other piece"} reached at ${(from.repeat_rows ?? 1) > 1 ? repeatCountText(from.reached_count, from.repeat_rows ?? 1, word) : from.reached_count}.`);
      const shaping = facts ? shapingText(facts, word) : null;
      if (shaping) small.push(shaping);
    }
    return { key: segment.id, name: segment.name, state, text: lines, small, rows: false, at: segment.from_row };
  });
  // Rows in no section: their task names them ("Mitten 1 · Hand"), as on the counter.
  let open: { name: string; from: number; to: number } | null = null;
  const loose: { name: string; from: number; to: number }[] = [];
  for (const { row } of view.row_states) {
    if (view.segments.some((segment) => row >= segment.from_row && row <= segment.to_row)) { open = null; continue; }
    const name = view.row_numbers[row]?.section || part.name;
    if (open && open.name === name) open.to = row; else { open = { name, from: row, to: row }; loose.push(open); }
  }
  for (const group of loose) {
    const now = !part.finished && part.current_row >= group.from && part.current_row <= group.to;
    sections.push({ ...listed(`rows-${group.from}`, group.name, part.finished || group.to < part.current_row ? "done" : now ? "now" : "later", partWord, rowsIn(group.from, group.to)), at: group.from });
  }
  sections.sort((a, b) => a.at - b.at);
  // A measured Hand and the listed rounds before it carry one name: the listed ones say which rounds they are.
  const names = sections.map((section) => section.name);
  const word = partWord;
  for (const group of loose) {
    const twin = sections.find((section) => section.key === `rows-${group.from}`)!;
    if (names.filter((name) => name === twin.name).length < 2) continue;
    const from = view.row_numbers[group.from]?.n ?? group.from, to = view.row_numbers[group.to]?.n ?? group.to;
    twin.name = `${twin.name} · ${Word(word)}${from === to ? ` ${from}` : `s ${from}–${to}`}`;
  }
  const at = sections.findIndex((section) => section.state === "now");
  return { title: part.name, place: part.finished ? "Finished" : at >= 0 ? `Section ${at + 1} of ${sections.length}` : null, sections: sections.map(({ key, name, state, text, small, rows }) => ({ key, name, state, text, small, rows })) };
}

// ── Row gauge ────────────────────────────────────────────────────────────────
/** "7 rows per inch" ("1 row per inch"). */
export const rowGaugeText = (rows: number) => `${rows.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${rows === 1 ? "row" : "rows"} per inch`;
/** The typed row gauge: a number over 0, up to 1,000 (the server's own limits), or why it can't be saved. */
export function parseRowGauge(text: string): { value: number } | { error: string } {
  const clean = text.trim().replace(",", ".");
  if (!/^\d*\.?\d+$|^\d+\.$/.test(clean)) return { error: "Type your rows per inch as a number, like 7 or 7.5." };
  const value = Number(clean);
  return value > 0 && value <= 1000 ? { value } : { error: "Rows per inch has to be more than 0 and at most 1,000." };
}
/** The gauge in the needles line ("US 4 · 24 sts × 28 rows = 4 in stockinette"), which is where a Ravelry import keeps it. */
export function gaugeInGear(gear: string | null | undefined): string | null {
  return gear?.split(" · ").map((piece) => piece.trim()).find((piece) => /\d\s*(?:sts?|stitch(?:es)?|rows?|rnds?|rounds?)\b/i.test(piece) && !/\byd|yards?\b/i.test(piece)) ?? null;
}

// ── The textile band ─────────────────────────────────────────────────────────
export type Textile = "mittens" | "scarf" | "hat" | null;
/** The band's picture by the project's name; anything else is the yarn line and stars alone. */
export function textileFor(name: string): Textile {
  if (/\bmitt(?:en)?s?\b/i.test(name)) return "mittens";
  if (/\bscar(?:f|fs|ves)\b/i.test(name)) return "scarf";
  return /\b(?:hat|beanie)s?\b/i.test(name) ? "hat" : null;
}
