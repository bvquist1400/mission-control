/**
 * Craft slice 1 (084): measured sections on the screen, in plain words. Pure and browser-safe.
 *
 * - The database decides the place (craft_position / craft_sections); `openPlace` is its current-row rule in TypeScript
 *   for every reader that has only rows and sections (the project list, Parts, Pace, Ravelry): a row of a REACHED measured
 *   section is never current, and an OPEN measured section with no unticked row is current at its next free number (no
 *   row there yet), so a piece with an open measured section is never finished (rule 8b).
 * - The words are Clay's (rule 11): "Repeats completed", "Row 2 of 2", "Next decrease on round 32 (in 5)", "Mark reached".
 */
import { RIP_CHOICES, runsText, type RowWord } from "@/lib/craft/actions";
import { writtenWords } from "@/lib/craft/measure-words";

/** craft_position (084): the piece's place. `virtual` = an open measured section's next free number (no row yet). */
export interface CraftPosition {
  part_id: string; current_row: number; finished: boolean;
  virtual?: boolean; item_id?: string | null; section_key?: string; segment_id?: string | null; kind?: "fixed" | "measured";
  done?: number; repeat_rows?: number; repeats?: number; row_in_repeat?: number;
}
export interface SectionLine { line: number; of: number; words: string | null; stitch_type: string | null; stitch_change: number }
export interface SectionShaping {
  done: number; total: number; remaining: number; current: boolean; next_round: number | null; next_in: number | null; next_number: number | null;
  next_words: string | null; next_change: number | null; final_stitches: number | null;
}
/** One section as craft_sections (084) reads it. */
export interface SectionFacts {
  section_key: string; segment_id: string | null; task_id: string | null; name: string; kind: "fixed" | "measured"; row_word: string | null;
  flat: boolean; side: "rs" | "ws" | null; rows: number; done: number; repeats: number; repeat_rows: number; row_in_repeat: number;
  line: SectionLine | null; stitches: number | null; start_stitches: number | null; shaping: SectionShaping | null;
  measure: { text: string | null; amount: number | null; unit: string | null; estimate: number | null; so_far: number | null } | null;
  reached_at: string | null; reached_count: number | null; open: boolean; past_estimate: boolean;
  /** repeat_rows: the matched section's own (added by buildCraftView; 084's facts don't carry it). */
  match: { segment_id?: string; name?: string; part_name?: string; reached_count?: number | null; repeat_rows?: number } | null;
  current: boolean; sort_order: number; from_row: number; to_row: number; numbering: string;
}
export interface CraftSections { part_id: string; position: CraftPosition; open: boolean; sections: SectionFacts[] }

/** The section fields 084 adds; absent (an old fixture, a database before 084) = a fixed section. */
export interface MeasuredSegment {
  id: string; part_id: string; from_row: number; to_row: number;
  kind?: string | null; reached_at?: string | null; reached_count?: number | null; estimate_repeats?: number | null; repeat_rows?: number | null;
  name?: string; task_id?: string | null;
}
type PlaceItem = { craft_part_id: string | null; craft_row: number | null; is_done: boolean };

const isMeasured = (segment: MeasuredSegment) => segment.kind === "measured";
const isOpen = (segment: MeasuredSegment) => isMeasured(segment) && !segment.reached_at;

/**
 * craft_current_row (084) in TypeScript: the lowest unticked row up to the total, leaving out rows of a reached measured
 * section; an open measured section with no unticked row is current at its next free number (its last row + 1, or its
 * first number when it has none); else total + 1. `virtual` = no row holds that number yet.
 */
export function openPlace(part: { id: string; total_rows: number }, items: PlaceItem[], segments: MeasuredSegment[]) {
  const own = segments.filter((segment) => segment.part_id === part.id);
  const reached = own.filter((segment) => isMeasured(segment) && segment.reached_at);
  const rows = items.filter((item) => item.craft_part_id === part.id && item.craft_row !== null);
  const inRange = (row: number, segment: MeasuredSegment) => row >= segment.from_row && row <= segment.to_row;
  let current = part.total_rows + 1;
  for (const item of rows) {
    const row = item.craft_row as number;
    if (!item.is_done && row <= part.total_rows && !reached.some((segment) => inRange(row, segment)) && row < current) current = row;
  }
  for (const segment of own.filter(isOpen)) {
    const mine = rows.filter((item) => inRange(item.craft_row as number, segment));
    if (mine.some((item) => !item.is_done)) continue;
    const next = (mine.length ? Math.max(...mine.map((item) => item.craft_row as number)) : segment.from_row - 1) + 1;
    if (next < current) current = next;
  }
  const finished = current > part.total_rows;
  const virtual = !finished && !rows.some((item) => item.craft_row === current);
  const segment = finished ? null : own.filter((entry) => inRange(current, entry))[0] ?? null;
  return { current_row: current, finished, virtual, segment };
}

/**
 * The open measured sections of a piece (rule 8b): rows saved, rows done, and the rows still counted as left. Past the
 * estimate (or with none) at least one more is always counted ("until it measures"); a reached section counts none.
 */
export function openSectionsOf(part: { id: string; total_rows: number }, items: PlaceItem[], segments: MeasuredSegment[]) {
  return segments.filter((segment) => segment.part_id === part.id && isOpen(segment)).map((segment) => {
    const mine = items.filter((item) => item.craft_part_id === part.id && item.craft_row !== null && item.craft_row >= segment.from_row && item.craft_row <= segment.to_row);
    const done = mine.filter((item) => item.is_done).length;
    const repeatRows = Math.max(1, segment.repeat_rows ?? 1);
    const estimate = segment.estimate_repeats ? segment.estimate_repeats * repeatRows : null;
    // Rows saved but not ticked yet are left too (they are counted as rows by every reader already).
    const open = mine.length - done;
    const left = Math.max((estimate ?? 0) - done, open, 1);
    return { segment_id: segment.id, name: segment.name ?? "", task_id: segment.task_id ?? null, from_row: segment.from_row, to_row: segment.to_row, done, rows: mine.length, estimate, past_estimate: estimate !== null && done >= estimate,
      /** Rows still counted, not saved as rows yet (what Pace, the forecast and Ravelry add). */
      unsaved: Math.max(left - open, 0), left };
  });
}

const many = (word: RowWord, n: number) => (n === 1 ? word : `${word}s`);
const Word = (word: RowWord) => (word === "round" ? "Round" : "Row");

/** "Row 2 of 2" (a repeat of more than one row), else null: the line in the repeat shows only when it has one. */
export function lineInRepeatText(facts: Pick<SectionFacts, "row_word" | "repeat_rows"> & { line: SectionLine | null }, word: RowWord): string | null {
  if (!facts.line || facts.repeat_rows <= 1) return null;
  return `${Word(word)} ${facts.line.line} of ${facts.line.of}`;
}
/** "Right side" / "Wrong side" for a flat section's row, else null. */
export const sideText = (side: string | null | undefined) => (side === "rs" ? "Right side" : side === "ws" ? "Wrong side" : null);

/**
 * The next-shaping line, only when the section has shaping: "Next decrease on round 32 (in 5) · Decrease 4 of 10 ·
 * 54 stitches"; on the shaping round itself "Round 32 · Decrease round · Decrease 4 of 10 · 54 → 52 stitches" (polish
 * round 2, Astra: the current count and what it becomes, shown once); once the schedule is done "Shaping done · 10 of 10 ·
 * 40 stitches".
 */
export function shapingText(facts: Pick<SectionFacts, "shaping" | "stitches">, word: RowWord): string | null {
  const s = facts.shaping;
  if (!s || s.total <= 0) return null;
  const has = facts.stitches !== null && facts.stitches !== undefined;
  const sts = has ? ` · ${facts.stitches} stitches` : "";
  if (s.remaining <= 0 || s.next_round === null) return `Shaping done · ${s.total} of ${s.total}${sts}`;
  const kind = (s.next_change ?? 0) > 0 ? "increase" : "decrease";
  const Kind = kind === "increase" ? "Increase" : "Decrease";
  const count = s.next_number !== null ? ` · ${Kind} ${s.next_number} of ${s.total}` : "";
  if (s.current || s.next_in === 0) {
    const becomes = has && s.next_change !== null && s.next_change !== undefined ? ` · ${facts.stitches} → ${(facts.stitches as number) + s.next_change} stitches` : sts;
    return `${word === "round" ? "Round" : "Row"} ${s.next_round} · ${Kind} ${word}${count}${becomes}`;
  }
  return `Next ${kind} on ${word} ${s.next_round}${s.next_in !== null ? ` (in ${s.next_in})` : ""}${count}${sts}`;
}

/** The scheduled instruction when a shaping round is due now (its words, e.g. "k1, k2tog, knit to last 3, ssk, k1"), else null. */
export const dueShapingWords = (facts: Pick<SectionFacts, "shaping"> | null | undefined): string | null =>
  facts?.shaping && (facts.shaping.current || facts.shaping.next_in === 0) && facts.shaping.remaining > 0 && facts.shaping.next_words ? facts.shaping.next_words : null;
/**
 * What this round says, for the counter and the Pattern pane alike (one source, so they can't differ): the shaping when it
 * is due now, else a measured section's own line in the repeat. Null: the listed round's own words.
 */
export const roundWords = (facts: Pick<SectionFacts, "shaping" | "kind" | "line"> | null | undefined): string | null =>
  dueShapingWords(facts) ?? (facts?.kind === "measured" ? facts.line?.words || null : null);

/** "Repeats completed" eyebrow + number on the Now card; "past the estimate" when it is (never "finished"). */
export const repeatsLabel = "Repeats completed";
export const pastEstimateText = "past the estimate";

/** The project list's progress for a piece on an open measured section: "Hand · repeats completed 15". */
export const measuredProgressText = (name: string, repeats: number) => `${name ? `${name} · ` : ""}repeats completed ${repeats}`;

/**
 * Fix count, section only (rule 4): "Hand: 20 → 35 repeats. Other sections keep their numbering." A fixed section counts
 * rounds and stops at its end ("Cuff: 3 → 5 rounds").
 */
export function fixCountSectionText(name: string, kind: "fixed" | "measured", word: RowWord, from: number, to: number, repeatRows = 1): string {
  const unit = kind === "measured" && repeatRows <= 1 ? (to === 1 ? "repeat" : "repeats") : many(word, to);
  if (from === to) return `${name || "This section"} stays at ${to} ${unit}. Nothing to change.`;
  return `${name || "This section"}: ${from} → ${to} ${unit}. Other sections keep their numbering.`;
}

/** Mark reached's success words ("Hand reached at 20 repeats"), from the server, else built the same way. */
export const reachedRepeatsText = (name: string, rows: number, repeatRows: number, word: RowWord) => `${name || "This section"} reached at ${repeatCountText(rows, repeatRows, word)}`;

/** A section's knitted rows as its counter counts them: "20 repeats"; "37 repeats and 1 row" when a repeat is partly knitted. */
export function repeatCountText(rows: number, repeatRows: number, word: RowWord): string {
  const size = Math.max(1, repeatRows || 1);
  return repeatsAndOverText(Math.floor(rows / size), rows % size, word);
}
/** The same from whole repeats and the rows over, as 084's stored change keeps them. */
export function repeatsAndOverText(repeats: number, extra: number, word: RowWord): string {
  const text = `${repeats.toLocaleString("en-US")} ${repeats === 1 ? "repeat" : "repeats"}`;
  return extra ? `${text} and ${extra} ${many(word, extra)}` : text;
}

/**
 * A section's name for matching it across pieces: without its own piece's name in front ("Mitten 1 · Hand: …" is
 * "hand: …"), no case. The same rule as craft_match (086).
 */
export function matchName(section: string, piece: string): string {
  const name = section.trim().toLowerCase(), own = piece.trim().toLowerCase();
  const rest = own && name.startsWith(own) ? name.slice(own.length).match(/^\s*[·:|–—-]\s*([\s\S]+)$/) : null;
  return rest ? rest[1] : name;
}

/** craft_unreach / craft_switch_back_undo / craft_raise_undo refusals in plain words; nothing was changed in every case. */
export function counterRefusalText(reply: { reason?: string; message?: string; count?: number; section_name?: string } | null | undefined, word: RowWord, what: "reached" | "switch_back" | "raise" | "convert"): string {
  const name = what === "reached" ? "Mark reached" : what === "switch_back" ? "Switch back" : what === "raise" ? "Adding those rows" : "Convert";
  const undo = what === "convert" ? "Convert" : `${name} can't be undone`;
  switch (reply?.reason) {
    case "knitted_since": return reply.message ?? `You've knitted ${reply.count ?? 0} ${many(word, reply.count ?? 0)}${reply.section_name ? ` of ${reply.section_name}` : ""} since. Undo those first.`;
    case "later_change": return `A later change on this piece is still in effect. Undo that first. Nothing was changed.`;
    case "already_undone": return `${name} was already undone.`;
    case "check_changed": return "The measuring step was changed, reopened or deleted since, so Mark reached can't be undone. Nothing was changed.";
    case "rows_touched": return `A ${word} listed by Switch back was done, edited or saved in a session since, so it can't be undone. Nothing was changed.`;
    case "rows_gone": return `A ${word} it added was deleted since, so it can't be undone. Nothing was changed.`;
    case "ticked": return `A ${word} it added is done now, so it can't be undone. Undo it first. Nothing was changed.`;
    case "sat": return `A ${word} it added is in a saved session, so it can't be undone. Nothing was changed.`;
    case "edited": return `A ${word} it added was edited since, so it can't be undone. Nothing was changed.`;
    case "changed_since": return `This piece changed since, so ${undo.charAt(0).toLowerCase()}${undo.slice(1)}. Nothing was changed.`;
    case "piece_gone": return `This piece was deleted since, so ${undo.charAt(0).toLowerCase()}${undo.slice(1)}.`;
    case "already_reached": return "This section was already marked reached. Nothing was changed.";
    case "not_measured": return "This section isn't measured, so it has no Mark reached. Nothing was changed.";
    // Fix round 1: Mark reached takes out the section's unticked rows and its Undo puts them back.
    case "in_sitting": return reply.message ?? `A ${word} of this section isn't done but is in a saved session. Use Fix count to count it again, or Ripped back to take it out of that session, then Mark reached. Nothing was changed.`;
    case "task_gone": return `The checklist that held a ${word} of this section was deleted since, so ${undo.charAt(0).toLowerCase()}${undo.slice(1)}. Nothing was changed.`;
    case "number_in_use": return `A ${word} was added where this section's ${word}s were, so ${undo.charAt(0).toLowerCase()}${undo.slice(1)}. Nothing was changed.`;
    case "reached": return reply.message ?? `This section was marked reached. Use Undo Mark reached… in the ⋯ menu first. Nothing was changed.`;
    default: return reply?.message ?? `${undo}. Nothing was changed.`;
  }
}

/** What the refusal below reads: the view that came back with it. */
type RefusedView = {
  active_part: { id: string; current_row: number } | null; row_numbers: Record<number, { n: number }>;
  row_states: { row: number; done: boolean; linked: boolean; in_progress?: boolean; kept_partway?: boolean }[]; segments: { id: string; from_row: number; to_row: number }[];
};
/**
 * Mark reached refused with `in_sitting` (084: a round of the section isn't ticked but is in a saved sitting), in words
 * that work from this screen. Each way out was run on the real database:
 *  - Next until those rounds are counted, then Mark reached: always.
 *  - Ripped back only when every round in the way was counted and none was also left partway in Log sitting (074 keeps
 *    that place in the sitting's details, even after the link is gone). It takes out the rounds before the current one and
 *    the current one's link, so with several taken off the count goes back to just before the last one first, and the
 *    sheet must then still offer the first (its newest RIP_CHOICES). With several, nothing from the current round to the
 *    section's end may be ticked or left partway already: it would be unticked too, or shift the taps. With none counted
 *    there is no round here to rip.
 */
export function inSittingText(view: RefusedView, reply: { part_id?: string; segment_id?: string; message?: string }, word: RowWord): string {
  const same = view.active_part?.id === reply.part_id, segment = same ? view.segments.find((entry) => entry.id === reply.segment_id) : undefined;
  const held = segment ? view.row_states.filter((state) => state.row >= segment.from_row && state.row <= segment.to_row && !state.done && (state.linked || state.in_progress || state.kept_partway)).sort((a, b) => a.row - b.row) : [];
  const n = (row: number) => view.row_numbers[row]?.n;
  if (!segment || !held.length || held.some((state) => n(state.row) === undefined)) {
    const said = /(?:Round|Row) (\d+) isn't ticked/.exec(reply.message ?? "")?.[1];
    return `Not marked: ${said ? `${word} ${said}` : `a ${word}`} isn't done but is in a saved session. Tap Next until it is counted, then Mark reached. Nothing was changed.`;
  }
  const from = view.active_part!.current_row, last = held[held.length - 1].row, taken = last - from + 1, many = held.length > 1;
  const which = many ? `${word}s ${runsText(held.map((state) => n(state.row)))}` : `${word} ${n(last)}`;
  const ahead = view.row_states.filter((state) => state.row >= from && state.row <= segment.to_row);
  // Next goes to the next unticked round, so one ticked on its own in the checklist needs no tap.
  const taps = ahead.filter((state) => !state.done && state.row <= last).length;
  const next = taps > 1 ? `tap Next ${taps} times` : "tap Next";
  if (!held.every((state) => state.linked)) {
    return `Not marked: ${which} ${many ? "aren't" : "isn't"} finished but ${many ? "are" : "is"} in a saved session. When you've knitted ${many ? "them" : "it"}, ${next}, then Mark reached. Nothing was changed.`;
  }
  const back = held.some((state) => state.in_progress || state.kept_partway) || taken - 1 > RIP_CHOICES
    || (taken > 1 && ahead.some((state) => state.done || state.in_progress || state.kept_partway)) ? null
    : taken > 1 ? `tap + ${taken === 2 ? "once" : `${taken - 1} times`}, then Ripped back in the ⋯ menu from ${word} ${n(from)}, Rip back, then Mark reached.`
    : from > segment.from_row ? "Ripped back in the ⋯ menu, Rip back, tap + once, then Mark reached." : null;
  return `Not marked: ${which} ${many ? "were" : "was"} counted in a saved session, then taken off. If you knitted ${taken > 1 ? "that far" : "it"}, ${next}, then Mark reached.${back ? ` If not: ${back}` : ""} Nothing was changed.`;
}

/** 083's craft_reach_measure in TypeScript: is this step a measuring step ("Check: hand 3 in above the thumb gap?")? */
export function isMeasureStepText(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = text;
  const has = (re: RegExp) => re.test(t);
  return has(/[0-9½¼¾⅓⅔⅛⅜⅝⅞]([.,/0-9½¼¾⅓⅔⅛⅜⅝⅞]|[ \t]+[0-9]+\/[0-9]+)*[ \t]*(inches|inch|cm|mm|["”″]|in(?=[ \t]*($|[.,;:!?)]|[ \t](from|above|below|long|tall|high|past|beyond|less|shorter|longer|then|and|or|before|after|down|more|total|with|at)($|[^A-Za-z0-9_]))))(?![A-Za-z])/i)
    && (has(/(^|[^A-Za-z0-9_])(measures?|until|long|above|from|length)($|[^A-Za-z0-9_])/i) || has(/^\s*check:/i))
    && !has(/(^|[^A-Za-z0-9_])(needles?|hooks?|circulars?|cables?|dpns?|markers?)($|[^A-Za-z0-9_])/i)
    && !has(/(^|[^A-Za-z0-9_])double[- ]?pointed/i)
    && !has(/(^|[^A-Za-z0-9_])(us|size)[ \t]*[0-9]/i)
    && !has(/(^|[^A-Za-z0-9_])(yarn|colou?r)[ \t]+change($|[^A-Za-z0-9_])/i)
    && !has(/(^|[^A-Za-z0-9_])(change|switch|join)[a-z]*[ \t]+(to[ \t]+)?(a[ \t]+|the[ \t]+)?(new[ \t]+)?(yarn|colou?r)/i)
    && !has(/(^|[^A-Za-z0-9_])(gauge|swatch|tension)($|[^A-Za-z0-9_])/i)
    && !has(/(^|[^A-Za-z0-9_])in[ \t]+pattern($|[^A-Za-z0-9_])/i)
    && !has(/[0-9][ \t]*(sts?|stitch(es)?|loops?|rnds?|rounds?|rows?|repeats?)($|[^A-Za-z0-9_])/i)
    && !has(/(^|[^A-Za-z0-9_])block(s|ed|ing)?($|[^A-Za-z0-9_])/i)
    && !has(/((^|[^0-9])\/|(^|[^A-Za-z0-9_])per)[ \t]*[0-9]*[ \t]*(inches|inch|in|cm|mm)(?![A-Za-z])/i)
    && !has(/(^|[^A-Za-z0-9_])from[ \t]+(here|this[ \t]+point|now|this[ \t]+row|this[ \t]+round)($|[^A-Za-z0-9_])/i);
}

type StepRow = { id: string; task_id?: string | null; craft_part_id: string | null; craft_row: number | null; sort_order?: number | null };
type StepItem = { id: string; task_id: string; text: string; sort_order?: number | null; is_done?: boolean | null };
type PlaceSegment = MeasuredSegment & { measure_text?: string | null; row_word?: string | null };
/** A section's measuring step as Convert recorded it (craft_conversions.check_item), the newest per section. */
export interface RecordedCheck { segment_id: string; item_id: string; text: string | null }
/** Where a step written ahead of a measured section comes: before that section's first round. */
export interface MeasuredStart { part_id: string; row: number }
/** A measured section's rows, saved or only reserved. */
export interface MeasuredRange { part_id: string; from_row: number; to_row: number; row_word: string | null }
export interface MeasuredPlaces {
  /** Each measured section's own measuring step, by section id. */
  own: Map<string, string>;
  /** The open sections' measuring steps: the Mark reached cue, never a step to tick by hand. */
  hidden: Set<string>;
  /** Steps written ahead of a section's measuring step, by item id. */
  starts: Map<string, MeasuredStart>;
  /** Steps written after a section's measuring step on its task, by item id: they never come before that section. */
  floors: Map<string, MeasuredRange[]>;
  sections: MeasuredRange[];
}

/** A step's words without "Check:", spaces and case, to know a section's own step by what it says. */
const stepKey = (text: string | null | undefined) => writtenWords(text ?? "").words.replace(/^\s*check:\s*/i, "").replace(/\s+/g, " ").trim().slice(0, 300).toLowerCase();

/**
 * Where each measured section's steps are (rule 8b). A section's OWN measuring step is the one its conversion recorded,
 * else the one that says its measurement, else the first measuring step after its last row on its task (craft_measure_step's
 * order), never one another section has. Convert takes the section's rows away, and a counted round is saved in front of
 * the task's plain steps, so neither rows nor order alone can place the steps around it: a step before the own measuring
 * step (with no listed row of another section between) comes before the section's first round, and a step after it never
 * comes before the section.
 */
export function measuredPlaces(rows: StepRow[], plain: StepItem[], segments: PlaceSegment[], recorded: RecordedCheck[] = []): MeasuredPlaces {
  const key = (a: { sort_order?: number | null; id: string }, b: { sort_order?: number | null; id: string }) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id.localeCompare(b.id);
  const measured = segments.filter(isMeasured).sort((a, b) => a.from_row - b.from_row) as PlaceSegment[];
  const stepsOf = new Map<string, StepItem[]>();
  for (const item of plain) stepsOf.set(item.task_id, [...(stepsOf.get(item.task_id) ?? []), item]);
  for (const list of stepsOf.values()) list.sort(key);
  const listed = rows.filter((row) => row.craft_row !== null);
  const mine = (segment: PlaceSegment, row: StepRow) => row.task_id === segment.task_id && row.craft_part_id === segment.part_id
    && (row.craft_row as number) >= segment.from_row && (row.craft_row as number) <= segment.to_row;

  const ownStep = new Map<string, StepItem>(), claimed = new Set<string>();
  const claim = (segment: PlaceSegment, step: StepItem | undefined) => { if (step) { ownStep.set(segment.id, step); claimed.add(step.id); } };
  const waiting = () => measured.filter((segment) => segment.task_id && !ownStep.has(segment.id));
  for (const segment of waiting()) {
    const id = recorded.find((entry) => entry.segment_id === segment.id)?.item_id;
    claim(segment, stepsOf.get(segment.task_id as string)?.find((step) => step.id === id && !claimed.has(step.id)));
  }
  for (const segment of waiting()) {
    const said = stepKey(segment.measure_text);
    if (said) claim(segment, stepsOf.get(segment.task_id as string)?.find((step) => !claimed.has(step.id) && stepKey(step.text) === said));
  }
  for (const segment of waiting()) {
    // The row the step must follow: the section's last, else the last one listed ahead of it.
    const last = listed.filter((row) => row.task_id === segment.task_id && row.craft_part_id === segment.part_id && (row.craft_row as number) <= segment.to_row)
      .sort((a, b) => (b.craft_row as number) - (a.craft_row as number))[0];
    const earlier = measured.filter((other) => other.task_id === segment.task_id && other.from_row < segment.from_row)
      .flatMap((other) => ownStep.get(other.id) ?? []).sort(key).at(-1);
    const after = (stepsOf.get(segment.task_id as string) ?? []).filter((step) => !claimed.has(step.id) && (!last || key(step, last) > 0)
      && (!earlier || key(step, earlier) > 0) && isMeasureStepText(step.text));
    // An open section's step is still to do; a ticked one above it is a listed section's ("Check: cuff 2 in long?").
    claim(segment, (isOpen(segment) ? after.find((step) => !step.is_done) : undefined) ?? after[0]);
  }

  const starts = new Map<string, MeasuredStart>(), floors = new Map<string, MeasuredRange[]>();
  const range = (segment: PlaceSegment): MeasuredRange => ({ part_id: segment.part_id, from_row: segment.from_row, to_row: segment.to_row, row_word: segment.row_word ?? null });
  for (const segment of measured) {
    const end = ownStep.get(segment.id);
    if (!end) continue;
    const onTask = stepsOf.get(segment.task_id as string) ?? [];
    const others = measured.filter((other) => other.id !== segment.id && other.task_id === segment.task_id).flatMap((other) => ownStep.get(other.id) ?? []);
    const from = others.filter((step) => key(step, end) < 0).sort(key).at(-1);
    for (const step of onTask) {
      if (claimed.has(step.id)) continue;
      if (key(step, end) > 0) { floors.set(step.id, [...(floors.get(step.id) ?? []), range(segment)]); continue; }
      if (from && key(step, from) <= 0) continue;
      if (listed.some((row) => row.task_id === segment.task_id && !mine(segment, row) && key(step, row) < 0 && key(row, end) < 0)) continue;
      starts.set(step.id, { part_id: segment.part_id, row: segment.from_row });
    }
  }
  return {
    own: new Map([...ownStep].map(([id, step]) => [id, step.id])),
    hidden: new Set(measured.filter(isOpen).flatMap((segment) => ownStep.get(segment.id)?.id ?? [])),
    starts, floors, sections: measured.map(range),
  };
}

/** 084 (rule 8b): the measuring step of each OPEN measured section (measuredPlaces). */
export const openMeasureSteps = (rows: StepRow[], plain: StepItem[], segments: PlaceSegment[], recorded: RecordedCheck[] = []) =>
  measuredPlaces(rows, plain, segments, recorded).hidden;
/** The steps written ahead of a measured section ("Cast on 60"), by item id (measuredPlaces). */
export const stepsBeforeMeasured = (rows: StepRow[], plain: StepItem[], segments: PlaceSegment[], recorded: RecordedCheck[] = []) =>
  measuredPlaces(rows, plain, segments, recorded).starts;

/** A section's name without its own piece's name in front, as written ("Mitten 1 · Hand: …" → "Hand: …"). */
export function ownName(section: string, piece: string): string {
  const bare = matchName(section, piece);
  return bare === section.trim().toLowerCase() ? section : section.trim().slice(-bare.length);
}
/**
 * 084's Convert and Switch back sentences for a section, without the "piece · section:" in front (the screen has said it)
 * and in the counter's words: no "Check:", no "est.", no "0 rounds knitted".
 */
export function planSentence(summary: string, piece: string, name: string): string {
  const head = `${piece} · ${name}: `;
  return (summary.startsWith(head) ? summary.slice(head.length) : summary)
    // With nothing knitted, both previews say that instead of counting to zero.
    .replace(/^0 (?:rounds|rows) knitted (?:become 0 repeats completed|stay as they are)\./, "Nothing knitted yet.")
    .replace(/'\s*check:\s*([^']*?)[\s?]*'/gi, "“$1”")
    .replace(/(\d+) marked est\./g, "$1 estimated")
    .replace(/listed again, marked est\./g, "listed again as estimates.");
}
