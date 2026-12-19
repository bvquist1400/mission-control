/**
 * 083 (Craft interim fix): the section's own numbers (rule 4), Mark reached (rules 2 and 3) and Check round labels…
 * (rule 4b) in plain words. The database decides what Mark reached and the label fix change (craft_reach_preview,
 * craft_relabel_preview); this file only numbers rows the way craft_counter_rows does and words the previews.
 */
import { rowDescription, runsText, type RowWord } from "@/lib/craft/actions";

/** A row's place in its section. `n` is the big number; `of` the section's last number. */
export interface SectionNo { n: number; of: number; key: string; name: string; segment_id: string | null; task_id: string | null }

type NumberPart = { id: string; name?: string; total_rows: number; row_numbering?: string | null };
type NumberItem = { craft_part_id: string | null; craft_row: number | null; task_id?: string | null };
type NumberSegment = { id: string; part_id: string; name: string; from_row: number; to_row: number; sort_order: number };

/**
 * craft_counter_rows (083) in TypeScript. A row's section: the first segment of its piece that holds its number
 * (segments by sort order, then from_row, then id), else the rows of its own task in that piece that are in no segment
 * (named by the task's title). Its number: on a 'label' piece its craft_row, "of" the section's last craft_row; on any
 * other piece its position among the section's rows in craft_row order (gaps skipped), "of" the section's row count.
 * Rows above the piece's total are left out, as on the screen.
 */
export function sectionNumbers(part: NumberPart, items: NumberItem[], segments: NumberSegment[], taskTitles: ReadonlyMap<string, string> = new Map()): Map<number, SectionNo> {
  const own = segments.filter((segment) => segment.part_id === part.id)
    .sort((a, b) => a.sort_order - b.sort_order || a.from_row - b.from_row || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rows = items.filter((item) => item.craft_part_id === part.id && item.craft_row !== null && item.craft_row <= part.total_rows)
    .sort((a, b) => (a.craft_row as number) - (b.craft_row as number));
  const label = part.row_numbering === "label";
  const groups = new Map<string, { rows: number[]; name: string; segment_id: string | null; task_id: string | null }>();
  for (const item of rows) {
    const row = item.craft_row as number;
    const segment = own.find((entry) => row >= entry.from_row && row <= entry.to_row) ?? null;
    const key = segment ? `s:${segment.id}` : `t:${item.task_id ?? ""}`;
    const group = groups.get(key) ?? { rows: [], name: segment?.name ?? taskTitles.get(item.task_id ?? "") ?? part.name ?? "", segment_id: segment?.id ?? null, task_id: segment ? null : item.task_id ?? null };
    group.rows.push(row);
    groups.set(key, group);
  }
  const out = new Map<number, SectionNo>();
  for (const [key, group] of groups) {
    const of = label ? Math.max(...group.rows) : group.rows.length;
    group.rows.forEach((row, i) => out.set(row, { n: label ? row : i + 1, of, key, name: group.name, segment_id: group.segment_id, task_id: group.task_id }));
  }
  return out;
}

/**
 * A row's words on the counter (rule 4): on a piece counted in the section ('straight' / no numbering) the leading
 * "Rnd N" is left out, so the words never show a second, different number; "(est.)" right after it stays as a tag;
 * a leading range is kept.
 * A 'label' piece's label is its number, so its words stay as they are.
 */
export function counterWords(text: string, numbering: string | null | undefined): string {
  if (numbering === "label") return text;
  // A leading range ("Rnd 4–6 · knit") says how far the row goes, so it stays as written (as the label check leaves it).
  if (/^(Row|Rnd|Round)[ \t]+[0-9]+[ \t]*[–-][ \t]*[0-9]+/i.test(text)) return text;
  const words = rowDescription(text);
  const est = /^(Row|Rnd|Round)[ \t]+[0-9]+[ \t]+\(est\.\)/i.test(text);
  return `${words}${est ? `${words ? " " : ""}(est.)` : ""}`;
}

const Word = (word: RowWord) => (word === "round" ? "Round" : "Row");
const many = (word: RowWord, n: number) => (n === 1 ? word : `${word}s`);

/** "Round 1 of 6", the counter's place in its section. */
export const placeText = (word: RowWord, no: Pick<SectionNo, "n" | "of">) => `${Word(word)} ${no.n} of ${no.of}`;
/** "Top decreases · Round 1 of 6". */
export const sectionPlaceText = (word: RowWord, no: Pick<SectionNo, "n" | "of" | "name">) => `${no.name ? `${no.name} · ` : ""}${placeText(word, no)}`;

/** The measuring step's words on the cue: "Check: hand 3 in above the thumb gap?" → "hand 3 in above the thumb gap". */
export function measureWords(text: string): string {
  return text.replace(/^[\s]*check:[\s]*/i, "").replace(/[\s?]+$/, "").trim();
}
/** The cue's bold part: the measurement itself ("3 in"), else the whole step. */
export function measureTarget(text: string): string {
  const m = text.match(/[0-9]+(?:[.,/][0-9]+)?[ \t]*(?:inches|inch|in|cm|mm|")(?![A-Za-z])/i);
  return m ? m[0].trim() : measureWords(text);
}
/** The words after the measurement ("above the thumb gap"), or "" when it is the whole step. */
export function measureRest(text: string): string {
  const words = measureWords(text);
  const target = measureTarget(text);
  const at = words.indexOf(target);
  if (at < 0) return "";
  return words.slice(at + target.length).trim();
}

/** craft_reach_preview's answer (083). */
export interface ReachPlan {
  status: "ok"; part_id: string; part_name: string; row_word: RowWord; numbering: string; current_row: number;
  offered: boolean; partway?: boolean; reason: string | null;
  section?: { name: string; first_row: number; last_row: number; count: number; ticked: number; segment_id: string | null; task_id: string | null };
  current?: { id: string; row: number; n: number; of: number; text: string };
  check?: { id: string; text: string; done: boolean };
  stop?: { id: string; row: number; n: number; text: string; reason: "ticked" | "in_sitting" | "words" } | null;
  rows?: { id: string; row: number; n: number; text: string; est: boolean }[];
  notes?: number; fingerprint?: string;
}

/** "Hand reached at 15 rounds." (the ticked rounds of the section; the partway round is kept, not counted). */
export function reachedText(plan: Pick<ReachPlan, "row_word" | "section">): string {
  const ticked = plan.section?.ticked ?? 0;
  return `${plan.section?.name ?? "This section"} reached at ${ticked} ${many(plan.row_word, ticked)}`;
}

/**
 * The Mark reached preview, line by line (Clay's words): what is reached, exactly which rounds go and why nothing
 * after them moves, the step it ticks, the partway round it keeps, notes on removed rounds, and what is unchanged.
 */
export function reachPreviewLines(plan: ReachPlan, nextSection?: string | null): string[] {
  const word = plan.row_word;
  const rows = plan.rows ?? [];
  const nums = rows.map((row) => row.n);
  const est = rows.filter((row) => row.est).length, plain = rows.length - est;
  const section = plan.section?.name ?? "this section";
  const kinds = [plain ? `${plain} plain` : "", est ? `${est} marked est.` : ""].filter(Boolean).join(", ");
  const lines = [`${reachedText(plan)}.`];
  if (plan.partway && plan.current) lines.push(`${Word(word)} ${plan.current.n} is partly knitted, kept: it stays your place.`);
  lines.push(`Removes ${many(word, rows.length)} ${runsText(nums)} of ${section}${kinds ? ` (${kinds})` : ""}. ${rows.length === 1 ? "It was" : "They were"} never knitted. ${rows.length === 1 ? "Its number stays" : "Their numbers stay"} free, so nothing after ${rows.length === 1 ? "it" : "them"} moves.`);
  if (plan.check) lines.push(`Ticks ‘${measureWords(plan.check.text)}’.`);
  if (plan.notes) lines.push(`${plan.notes} ${plan.notes === 1 ? "note is" : "notes are"} on ${rows.length === 1 ? "that" : "those"} ${many(word, 2)}; ${plan.notes === 1 ? "it stays" : "they stay"} under ${section}.`);
  lines.push(nextSection ? `${nextSection} and every other section are unchanged.` : "Every other section is unchanged.");
  return lines;
}

/** Why Mark reached can't go ahead (a stale screen, or the stretch has knitted rounds in it). */
export function reachRefusalText(plan: ReachPlan | null | undefined): string {
  if (!plan) return "Not saved: Mark reached isn't available here any more. The screen now shows the latest.";
  const word = plan.row_word;
  const stop = plan.stop;
  if (plan.reason === "stopped" && stop) {
    const why = stop.reason === "ticked" ? "is ticked" : stop.reason === "in_sitting" ? "is in a saved sitting" : "has different instructions";
    return `Mark reached can't remove ${Word(word).toLowerCase()} ${stop.n} of ${plan.section?.name ?? "this section"}: it ${why}. Nothing was changed.`;
  }
  if (plan.reason === "whole_piece") return `Mark reached would leave this piece with no ${word}s. Nothing was changed.`;
  return "Mark reached isn't available for this step any more. Nothing was changed.";
}

/** craft_reach_undo / craft_relabel_undo refusals in plain words; nothing was changed in every case. */
export function undoRefusalText(reply: { reason?: string; count?: number; section_name?: string; rows?: number[] }, word: RowWord, what: "reached" | "relabel"): string {
  const undo = what === "reached" ? "Mark reached" : "the label fix";
  switch (reply.reason) {
    case "knitted_since": {
      const n = reply.count ?? 0;
      return `You've knitted ${n} ${many(word, n)}${reply.section_name ? ` of ${reply.section_name}` : ""} since. Undo those first.`;
    }
    case "changed_since": return `This piece changed since (${word}s ticked, unticked or saved in a sitting). Undo those first.`;
    case "check_changed": return "The measuring step was changed, unticked or deleted since, so Mark reached can't be undone.";
    case "number_in_use": return `A removed ${word}'s number is in use again, so Mark reached can't be undone.`;
    case "later_change": return `A later change on this piece is still in effect. Undo that first.`;
    case "already_undone": return `${undo === "Mark reached" ? "Mark reached" : "The label fix"} was already undone.`;
    case "text_changed": return `A ${word}'s words changed since the label fix, so it can't be undone.`;
    case "task_gone": case "piece_gone": return `Part of this piece was deleted since, so ${undo} can't be undone.`;
    default: return `${undo === "Mark reached" ? "Mark reached" : "The label fix"} can't be undone. Nothing was changed.`;
  }
}

/** craft_relabel_preview's answer (083). */
export interface RelabelPlan {
  status: "ok"; project_id: string;
  changes: { id: string; part_id: string; part_name: string; section_name: string; row: number; n: number; before: string; after: string; from_label: string; to_label: string }[];
  label_mismatches: { id: string; part_id: string; part_name: string; row: number; label: number }[];
  fingerprint: string;
}

/**
 * "Top decreases: Rnd 50 → Rnd 1, Rnd 51 → Rnd 2 … Rnd 55 → Rnd 6." one line per section (every change listed), then
 * "Nothing else changes."; with nothing to fix, "Every round label already matches its number."
 */
export function relabelPreviewLines(plan: RelabelPlan, word: RowWord, partCount: number): string[] {
  if (!plan.changes.length) {
    const lines = [`Every ${word} label already matches its number. Nothing to fix.`];
    if (plan.label_mismatches.length) lines.push(`${plan.label_mismatches.length} ${many(word, plan.label_mismatches.length)} on a piece numbered by the pattern ${plan.label_mismatches.length === 1 ? "doesn't" : "don't"} match; those labels are left alone.`);
    return lines;
  }
  const groups: { head: string; pairs: string[] }[] = [];
  for (const change of plan.changes) {
    const head = `${partCount > 1 ? `${change.part_name} · ` : ""}${change.section_name}`;
    const last = groups.at(-1);
    const pair = `${change.from_label} → ${change.to_label}`;
    if (last && last.head === head) last.pairs.push(pair); else groups.push({ head, pairs: [pair] });
  }
  return [...groups.map((group) => `${group.head}: ${group.pairs.join(", ")}.`), "Only the number in each label changes. Nothing else changes."];
}
