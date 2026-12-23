/**
 * 083 (Craft interim fix): the section's own numbers (rule 4), Mark reached (rules 2 and 3) and Check round labels…
 * (rule 4b) in plain words. The database decides what Mark reached and the label fix change (craft_reach_preview,
 * craft_relabel_preview); this file only numbers rows the way craft_counter_rows does and words the previews.
 */
import { rowDescription, runsListText, withPiece, type RowWord } from "@/lib/craft/actions";
import { readCraftLabel, stepWords } from "@/lib/craft/label";

export { stepWords };
export { namedRowText, namedRowsText, type RowNames } from "@/lib/craft/actions";

/**
 * A row's place in its section. `n` is the big number; `of` the section's last number. `numbering` says how the section
 * is numbered (fix round 2): 'counted' = 1–N in the section, 'pattern' = the pattern's own numbers (a 'label' piece, or a
 * section stored as such); `pos` / `count` are always the counted position and row count.
 */
export interface SectionNo { n: number; of: number; key: string; name: string; segment_id: string | null; task_id: string | null; numbering: "counted" | "pattern"; pos: number; count: number;
  /** Polish round 2 (Fable P3-C): the section's own Row/Round word (its own, else its piece's), so a list can name each row by its own word. */
  word?: RowWord }

/** A stored section start (craft_section_starts, 083): the pattern start number and how the section is numbered. */
export interface SectionStart { part_id: string; segment_id: string | null; task_id: string | null; start_number: number; numbering: "counted" | "pattern" }

type NumberPart = { id: string; name?: string; total_rows: number; row_numbering?: string | null; row_word?: string | null };
type NumberItem = { craft_part_id: string | null; craft_row: number | null; task_id?: string | null };
type NumberSegment = { id: string; part_id: string; name: string; from_row: number; to_row: number; sort_order: number; row_word?: string | null };

/**
 * craft_counter_rows (083) in TypeScript. A row's section: the first segment of its piece that holds its number
 * (segments by sort order, then from_row, then id), else the rows of its own task in that piece that are in no segment
 * (named by the task's title). Its number: on a 'label' piece its craft_row, "of" the section's last craft_row; in a
 * section stored as the pattern's numbers (craft_section_starts.numbering) the stored start + its position − 1, "of"
 * start + count − 1; on any other piece its position among the section's rows in craft_row order (gaps skipped), "of" the
 * section's row count. Rows above the piece's total are left out, as on the screen.
 */
export function sectionNumbers(part: NumberPart, items: NumberItem[], segments: NumberSegment[], taskTitles: ReadonlyMap<string, string> = new Map(), starts: readonly SectionStart[] = []): Map<number, SectionNo> {
  const own = segments.filter((segment) => segment.part_id === part.id)
    .sort((a, b) => a.sort_order - b.sort_order || a.from_row - b.from_row || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rows = items.filter((item) => item.craft_part_id === part.id && item.craft_row !== null && item.craft_row <= part.total_rows)
    .sort((a, b) => (a.craft_row as number) - (b.craft_row as number));
  const label = part.row_numbering === "label";
  const groups = new Map<string, { rows: number[]; name: string; segment_id: string | null; task_id: string | null; word: RowWord | undefined }>();
  for (const item of rows) {
    const row = item.craft_row as number;
    const segment = own.find((entry) => row >= entry.from_row && row <= entry.to_row) ?? null;
    const key = segment ? `s:${segment.id}` : `t:${item.task_id ?? ""}`;
    const wordOf = (segment?.row_word ?? part.row_word) === "round" ? "round" as const : (segment?.row_word ?? part.row_word) === "row" ? "row" as const : undefined;
    const group = groups.get(key) ?? { rows: [], name: segment?.name ?? taskTitles.get(item.task_id ?? "") ?? part.name ?? "", segment_id: segment?.id ?? null, task_id: segment ? null : item.task_id ?? null, word: wordOf };
    group.rows.push(row);
    groups.set(key, group);
  }
  const out = new Map<number, SectionNo>();
  for (const [key, group] of groups) {
    // The stored choice, never the words: a section stored as the pattern's numbers shows start + position.
    const stored = label ? null : starts.find((entry) => entry.part_id === part.id && entry.numbering === "pattern"
      && (group.segment_id ? entry.segment_id === group.segment_id : entry.segment_id === null && entry.task_id === group.task_id)) ?? null;
    const pattern = label || stored !== null;
    const count = group.rows.length;
    const of = label ? Math.max(...group.rows) : stored ? stored.start_number + count - 1 : count;
    group.rows.forEach((row, i) => out.set(row, {
      n: label ? row : stored ? stored.start_number + i : i + 1, of, key, name: group.name, segment_id: group.segment_id, task_id: group.task_id,
      numbering: pattern ? "pattern" : "counted", pos: i + 1, count, word: group.word,
    }));
  }
  return out;
}

/**
 * A row's words on the counter (rule 4): on a piece counted in the section ('straight' / no numbering) the leading
 * "Rnd N" is left out, so the words never show a second, different number; a leading range is kept. "(est.)" is not
 * a word the counter shows (rule 11).
 * A 'label' piece's label is its number, so its words stay as they are.
 */
export function counterWords(text: string, numbering: string | null | undefined): string {
  const plain = (words: string) => words.replace(/[ \t]*\(est\.\)/gi, "").trim();
  if (numbering === "label") return plain(text);
  // A leading range ("Rnd 4–6 · knit") says how far the row goes, so it stays as written (as the label check leaves it).
  return plain(readCraftLabel(text)?.ranged ? text : rowDescription(text));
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
/** The cue's bold part: the measurement itself ("3 in", "2½ in", 3”), else the whole step. */
export function measureTarget(text: string): string {
  const m = text.match(/[0-9½¼¾⅓⅔⅛⅜⅝⅞](?:[.,/0-9½¼¾⅓⅔⅛⅜⅝⅞]|[ \t]+[0-9]+\/[0-9]+)*[ \t]*(?:inches|inch|cm|mm|["”″]|in(?![A-Za-z]))/i);
  return m ? m[0].trim() : measureWords(text);
}
const LENGTH = /(?:[0-9]+(?:\.[0-9]+)?[ \t]*(?:-|–|to)[ \t]*)?[0-9½¼¾⅓⅔⅛⅜⅝⅞](?:[.,/0-9½¼¾⅓⅔⅛⅜⅝⅞]|[ \t]+[0-9]+\/[0-9]+)*[ \t]*(?:inches|inch|cm|mm|["”″]|in(?![A-Za-z]))/i;
/** Whether the words name a length ("8 in"). */
export const hasLength = (text: string) => LENGTH.test(text);
const FRACTIONS: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875 };
const unitName = (unit: string) => (/^cm$/i.test(unit) ? "cm" : /^mm$/i.test(unit) ? "mm" : "in");
/** The number a matched length says: "2 1/2", "2½" and "2.5" are 2.5; a range is its upper end. */
function lengthValue(found: string): number {
  const number = found.replace(/[ \t]*(?:inches|inch|cm|mm|in|["”″])$/i, "").split(/[ \t]*(?:-|–|to)[ \t]*/i).at(-1) ?? "";
  return (number.match(/[0-9]+\/[0-9]+|[0-9]+(?:[.,][0-9]+)?|[½¼¾⅓⅔⅛⅜⅝⅞]/g) ?? []).reduce((sum, part) => {
    const [over, under] = part.split("/");
    return sum + (FRACTIONS[part] ?? (under ? Number(over) / Number(under) : Number(part.replace(",", "."))));
  }, 0);
}
/**
 * A measuring step's words with the section's SAVED length in place of the one written in them ("hand 8 in" → "hand 10 in");
 * the rest of the words stay. Kept as written when there is no saved length, when they already say it, and when the saved
 * one is only what Convert read from them ("2 1/2 in" was saved as 2).
 */
export function lengthWords(text: string | null, amount: number | null | undefined, unit: string | null | undefined): string | null {
  if (amount === null || amount === undefined || !unit) return text;
  const says = `${Number(amount)} ${unit}`, words = text ? measureWords(text) : "";
  if (!text || !words) return says;
  const found = LENGTH.exec(text);
  if (!found) return `${says} ${words.replace(/^[A-Z](?=[a-z ])/, (first) => first.toLowerCase())}`;
  // 084's Convert reads the number right before a unit.
  const read = /([0-9]+(?:\.[0-9]+)?)[ \t]*(inches|inch|in|"|”|″|cm)(?![A-Za-z])/i.exec(text);
  const same = (value: number, written: string) => value === Number(amount) && unitName(written) === unit;
  if (same(lengthValue(found[0]), found[0].match(/(?:inches|inch|cm|mm|in|["”″])$/i)?.[0] ?? "in") || (read && same(Number(read[1]), read[2]))) return text;
  return `${text.slice(0, found.index)}${says}${text.slice(found.index + found[0].length)}`;
}
/**
 * The same for a listed checklist line (a section switched back to listed rounds): only while the line still reads as it
 * did when Convert took it (`was`); a line edited on the project page since says its own number.
 */
export function stepWithLength(line: string, was: string | null | undefined, section: { measure_text?: string | null; measure_amount?: number | null; measure_unit?: string | null }): string {
  const key = (text: string) => measureWords(text).replace(/\s+/g, " ").toLowerCase();
  const before = was ?? section.measure_text;
  return before && key(before) === key(line) ? lengthWords(line, section.measure_amount, section.measure_unit) ?? line : line;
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
 * The Mark reached preview, line by line (Clay's words): what is recorded and what would go, in real numbers ("15 rounds
 * recorded. Remove rounds 16–21?"), the partway round it keeps, which rounds go and why nothing after them moves, the step
 * it ticks, notes on removed rounds, and what is unchanged. The success words ("Hand reached at 15 rounds") belong to the
 * toast after it is saved, never to this question.
 */
export function reachPreviewLines(plan: ReachPlan, nextSection?: string | null): string[] {
  const word = plan.row_word;
  const rows = plan.rows ?? [];
  const nums = rows.map((row) => row.n);
  const est = rows.filter((row) => row.est).length, plain = rows.length - est;
  const section = plan.section?.name ?? "this section";
  const kinds = [plain ? `${plain} plain` : "", est ? `${est} estimated` : ""].filter(Boolean).join(", ");
  const ticked = plan.section?.ticked ?? 0;
  const lines = [`${ticked} ${many(word, ticked)} recorded. ${plan.partway && plan.current ? `Keep ${Word(word)} ${plan.current.n} in progress and remove` : "Remove"} ${runsListText(word, nums)}?`];
  if (plan.partway && plan.current) lines.push(`${Word(word)} ${plan.current.n} is partly knitted, kept: it stays your place.`);
  lines.push(`${section}: ${rows.length === 1 ? "it was" : "they were"} never knitted${kinds ? ` (${kinds})` : ""}. ${rows.length === 1 ? "Its number stays" : "Their numbers stay"} free, so nothing after ${rows.length === 1 ? "it" : "them"} moves.`);
  if (plan.check) lines.push(`Marks ‘${measureWords(plan.check.text)}’ done.`);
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
    const why = stop.reason === "ticked" ? "is done" : stop.reason === "in_sitting" ? "is in a saved session" : "has different instructions";
    return `Mark reached can't remove ${Word(word).toLowerCase()} ${stop.n} of ${plan.section?.name ?? "this section"}: it ${why}. Nothing was changed.`;
  }
  if (plan.reason === "whole_piece") return `Mark reached would leave this piece with no ${word}s. Nothing was changed.`;
  return "Mark reached isn't available for this step any more. Nothing was changed.";
}

/** craft_reach_undo / craft_relabel_undo refusals in plain words; nothing was changed in every case. */
export function undoRefusalText(reply: { reason?: string; count?: number; section_name?: string; rows?: number[]; total?: number; was?: number }, word: RowWord, what: "reached" | "relabel" | "numbers"): string {
  const undo = what === "reached" ? "Mark reached" : what === "relabel" ? "The label fix" : "Keeping the pattern's numbers";
  switch (reply.reason) {
    case "knitted_since": {
      const n = reply.count ?? 0;
      return `You've knitted ${n} ${many(word, n)}${reply.section_name ? ` of ${reply.section_name}` : ""} since. Undo those first.`;
    }
    case "total_changed": return `The total changed since${reply.total !== undefined ? ` (now ${reply.total} ${word}s${reply.was !== undefined ? `, was ${reply.was}` : ""})` : ""}, so Mark reached can't be undone. Nothing was changed.`;
    case "changed_since": return "This piece changed since Mark reached, so the removed rounds can't be put back safely. Nothing was changed.".replace("rounds", `${word}s`);
    case "check_changed": return "The measuring step was changed, reopened or deleted since, so Mark reached can't be undone.";
    case "number_in_use": return `A removed ${word}'s number is in use again, so Mark reached can't be undone.`;
    case "later_change": return reply.section_name && what !== "reached" ? `A later change to ${reply.section_name} is still in effect. Undo that first.` : "A later change on this piece is still in effect. Undo that first.";
    case "already_undone": return `${undo} was already undone.`;
    case "text_changed": return `A ${word}'s words changed since the label fix${reply.section_name ? ` in ${reply.section_name}` : ""}, so it can't be undone.`;
    case "numbers_changed": return `${reply.section_name ?? "This section"}'s numbering changed since, so it can't be undone.`;
    case "task_gone": case "piece_gone": return `Part of this piece was deleted since, so ${undo} can't be undone.`;
    default: return `${undo} can't be undone. Nothing was changed.`;
  }
}

/** One label the fix would rewrite. */
export interface RelabelChange { id: string; row: number; n: number; before: string; after: string; from_label: string; to_label: string }
/** One section Check round labels… lists (craft_relabel_preview, 083, per section). */
export interface RelabelSection {
  key: string; part_id: string; part_name: string; section_name: string; segment_id: string | null; task_id: string | null; first_row: number;
  count: number; numbering: "counted" | "pattern"; start_number: number | null; state: "offer" | "kept"; has_range: boolean;
  first_label: number | null; last_label: number | null;
  fix: { available: boolean; reason: string | null; changes: RelabelChange[] };
  keep: { available: boolean; reason: string | null; start: number | null; last: number | null };
  fingerprint: string;
}
/** craft_relabel_preview's answer (083). */
export interface RelabelPlan {
  status: "ok"; project_id: string;
  sections: RelabelSection[];
  label_mismatches: { id: string; part_id: string; part_name: string; row: number; label: number }[];
  fingerprint: string;
}
/** The two opt-in choices of a section (nothing is preselected). */
export type RelabelAction = "fix" | "keep";
export interface RelabelChoice { part_id: string; key: string; action: RelabelAction; fingerprint: string }

const sectionHead = (section: RelabelSection, partCount: number) => (partCount > 1 ? withPiece(section.part_name, section.section_name) : section.section_name);

/** "Top decreases: Rnd 50 → Rnd 1, Rnd 51 → Rnd 2, … Rnd 55 → Rnd 6." Every label the fix would rewrite, one by one. */
export function relabelFixLine(section: RelabelSection, partCount: number): string {
  return `${sectionHead(section, partCount)}: ${relabelFixPairs(section)}.`;
}
/** "Rnd 50 → Rnd 1, Rnd 51 → Rnd 2, …" (every label the fix would rewrite). */
export const relabelFixPairs = (section: RelabelSection) => section.fix.changes.map((change) => `${change.from_label} → ${change.to_label}`).join(", ");
/** What Keep the pattern's numbers does, in plain words. */
export function relabelKeepLine(section: RelabelSection, word: RowWord): string {
  const first = section.keep.start, last = section.keep.last;
  return `Keeps ${first}–${last} as this section's ${word} numbers (${Word(word)} ${first} to ${Word(word)} ${last}). No words change.`;
}
/** One line saying why neither choice, or only one, is offered. */
export function relabelWhyNot(reason: string | null, word: RowWord): string | null {
  switch (reason) {
    case "range": return `Not offered: it has a range row (like “Rnd 2–3”), so its ${word}s can't be recounted from their labels. Nothing changes here.`;
    case "not_all_labelled": return `Can't keep the pattern's numbers: some ${word}s have no number in their words.`;
    case "not_in_order": return `Can't keep the pattern's numbers: its labels don't run on one after another.`;
    case "start_differs": return `Can't keep the pattern's numbers: its labels don't begin at this section's stored start.`;
    case "out_of_range": return `Can't keep the pattern's numbers: they are too large.`;
    default: return null;
  }
}
/**
 * What the label sheet does with a commit's reply (fix round 3). `saved`: applied, or a duplicate (the server answers
 * duplicate only when every chosen section was already applied exactly as asked, so nothing is skipped behind "Saved").
 * `stale`: refused whole, nothing changed (a section changed, or another screen applied one of them first); the sheet
 * stays open with the server's notice and its fresh preview, nothing picked. `error`: anything else.
 */
export function relabelCommitOutcome(reply: { ok: boolean; body: Record<string, unknown> | null; error: string | null }):
  { kind: "saved" } | { kind: "stale"; plan: RelabelPlan; notice: string } | { kind: "error"; error: string } {
  if (reply.ok) return { kind: "saved" };
  const result = reply.body?.result as { status?: string; plan?: RelabelPlan } | undefined;
  if (reply.body?.reason === "stale" && result?.status === "stale" && result.plan && Array.isArray(result.plan.sections)) {
    return { kind: "stale", plan: result.plan, notice: reply.error ?? "Not saved: a label or a section changed on another screen. Nothing was changed; check the new preview." };
  }
  return { kind: "error", error: reply.error ?? "Not saved. Try again." };
}
/** The flat list a preview prints: every section's fix lines, then "Nothing else changes."; nothing to fix says so. */
export function relabelPreviewLines(plan: RelabelPlan, word: RowWord, partCount: number): string[] {
  const offered = plan.sections.filter((section) => section.state === "offer");
  if (!offered.length) {
    const lines = [`Every ${word} label already matches its number. Nothing to fix.`];
    if (plan.label_mismatches.length) lines.push(`${plan.label_mismatches.length} ${many(word, plan.label_mismatches.length)} on a piece numbered by the pattern ${plan.label_mismatches.length === 1 ? "doesn't" : "don't"} match; those labels are left alone.`);
    return lines;
  }
  return [...offered.filter((section) => section.fix.available).map((section) => relabelFixLine(section, partCount)), "Only the number in each label changes. Nothing else changes."];
}
