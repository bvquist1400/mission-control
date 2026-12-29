/** Pure read model. Checklist ticks are the only source of row progress. */
import { etDateOf } from "@/lib/work-sessions/parse";
import { LONG_RUN_MINUTES, RIP_CHOICES, SITTING_MAX_MINUTES, countFromCheckText, isCountItemText, timerElapsedAt, type OtherPartRows, type RowState, type RowWord } from "@/lib/craft/actions";
import type { Database } from "@/types/supabase.generated";
import type { RavelryState } from "@/lib/ravelry/types";
import { counterWords, saidStep, sectionNumbers, stepWithLength, type ReachPlan, type SectionNo, type SectionStart } from "@/lib/craft/counter";
import { lastChangeOf, type LoggedChange } from "@/lib/craft/last-change";
import { needleChangeIn, needlesNow, type NeedleChange } from "@/lib/craft/needles";
import { matchName, measuredProgressText, measuredPlaces, openPlace, openSectionsOf, type MeasuredPlaces, type RecordedCheck, type CraftPosition, type CraftSections, type MeasuredSegment, type SectionFacts } from "@/lib/craft/measured";

type Row<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];
export type CraftPart = Pick<Row<"craft_parts">, "id" | "name" | "sort_order" | "total_rows" | "row_word" | "quarters" | "quarter" | "quarter_row" | "ridges" | "stitch_count">
  & Partial<Pick<Row<"craft_parts">, "created_at" | "row_numbering">>;
export type CraftSegment = Pick<Row<"craft_segments">, "id" | "part_id" | "task_id" | "name" | "from_row" | "to_row" | "sort_order" | "close_check">
  /** 084: fixed or measured, reached, the estimate and the repeat's rows. Absent (before 084, old fixtures) = fixed. */
  & Partial<Pick<Row<"craft_segments">, "kind" | "reached_at" | "reached_count" | "estimate_repeats" | "repeat_rows" | "measure_text" | "measure_amount" | "measure_unit" | "flat" | "row_word" | "match_segment_id">>;
export type CraftItem = Pick<Row<"task_checklist_items">, "id" | "craft_part_id" | "craft_row" | "text" | "is_done" | "completed_at">
  & Partial<Pick<Row<"task_checklist_items">, "unit_count" | "work_type" | "task_id" | "sort_order" | "created_at">>;
/** S3 FR3: a plain checklist item (no craft row) on a task that holds rows of the project's parts. */
export type CraftPlainItem = Pick<Row<"task_checklist_items">, "id" | "task_id" | "text" | "is_done" | "sort_order">;
export type CraftSession = Pick<Row<"work_sessions">, "id" | "session_date" | "created_at" | "minutes" | "note" | "exclude_from_stats">
  & Partial<Pick<Row<"work_sessions">, "exclude_reason" | "extra_units" | "started_at" | "ended_at" | "updated_at">>;
/** S3 (074): one rip-back, as the history list shows it. */
export type CraftFrog = Pick<Row<"craft_frogs">, "id" | "part_id" | "from_row" | "to_row" | "note" | "session_ids" | "created_at">;
export interface CraftInput {
  /** `target_date`: the due date, so the counter keeps a place for today's line before the estimate is read. */
  project: { id: string; name: string; target_date?: string | null };
  /** `row_gauge` (084): the project's rows per inch, typed in Yarn & tools; null or absent = not set. */
  craft_project: Pick<Row<"craft_projects">, "craft" | "gear" | "active_part_id"> & Partial<Pick<Row<"craft_projects">, "row_gauge" | "break_minutes">>;
  parts: CraftPart[];
  segments: CraftSegment[];
  items: CraftItem[];
  sessions: CraftSession[];
  /** `in_progress` (074): the row was worked on in that sitting but not finished. Absent = finished. */
  session_items: (Pick<Row<"work_session_items">, "session_id" | "checklist_item_id"> & { in_progress?: boolean })[];
  sitting_details: Row<"craft_sitting_details">[];
  timer: Row<"craft_timers"> | null;
  server_now: string;
  /** From 072's craft_remove_blockers: what Remove would lose that Set up can't make again. Absent or null = unknown (no Remove). */
  remove_blockers?: string[] | null;
  /** S2: when the caller's one timer is on another project, that project (for "Save or discard the scarf's 23 min first?"). */
  timer_project?: { id: string; name: string } | null;
  /** S2: the tasks of close_check segments (status for the band close) and their plain "Count …" items. */
  band_tasks?: { id: string; status: string; title: string }[];
  count_items?: { id: string; task_id: string; text: string; is_done: boolean; sort_order: number }[];
  /** S2: notes on a row or the project, newest first. */
  notes?: Pick<Row<"craft_notes">, "id" | "part_id" | "row" | "text" | "created_at" | "session_id">[];
  /** S3: "Ripped back" history of the project's parts. */
  frogs?: CraftFrog[];
  /** S3 FR3: plain items on the tasks that hold the project's rows (the checks). */
  plain_items?: CraftPlainItem[];
  /** 083: the titles of the tasks holding rows (a row in no segment is numbered and named by its task). */
  task_titles?: { id: string; title: string }[];
  /** 083: each section's stored start and numbering (craft_section_starts). Absent = every section counted in the section. */
  section_starts?: SectionStart[];
  /** 083: craft_reach_preview for the screen's part (the Mark reached cue); absent or null = not offered. */
  reach?: ReachPlan | null;
  /** 083: the project's stored changes not undone yet, newest first (⋯ → Undo Mark reached… / Undo label fix…). */
  counter_changes?: CraftCounterChange[];
  /** 084: craft_sections for the screen's part (each section's facts and the server's place); absent or null = before 084. */
  sections?: CraftSections | null;
  /** 084: the project's open measured sections on other pieces too (Switch back to listed rounds… is offered while any is). */
  conversions_open?: number;
  /** 084: each converted section's measuring step as Convert recorded it (craft_conversions), newest per section. */
  measure_checks?: RecordedCheck[];
  /** 084 fix round 1: notes Convert moved off rounds no longer listed (row cleared): each with its section and its round's number. */
  moved_notes?: MovedNote[];
  /** Slice 2: the newest counter changes, undone ones too, newest first (Undo last change…); absent = before 084. */
  recent_changes?: LoggedChange[];
  /** Slice 2: when the last Next was tapped on this project ("Last tap · 3m ago"); null = none logged. */
  last_next_at?: string | null;
  /** Slice 2 Part C: the ticked rows whose latest tick was a correction (084's craft_tick_is_correction); a sitting skips them. */
  corrected_ids?: string[];
  /** Slice 2 Part C: the Add backs still in effect, each with its sitting. */
  added_back?: AddedBack[];
}
/** 084 fix round 1 (A8): a note Convert moved to its section, shown under that section while it is converted. */
export interface MovedNote { id: string; part_id: string; segment_id: string; section: string; n: number | null }

/** Slice 2 Part C: an Add back not undone: its sitting, and the minutes that sitting had right after it. */
export interface AddedBack { change_id: string; session_id: string; minutes_after: number | null }
/**
 * Slice 2 Part C (rule 6): a sitting the timer cut at the break time. `offer` = its cut minutes can be added back;
 * `added` = they are (with the change to undo, null once the sitting was edited since); `too_long` = with them it would
 * be over a day, which a sitting can't be.
 */
export interface SittingCut { state: "offer" | "added" | "too_long"; minutes: number; change_id: string | null }
function sittingCutOf(session: { id: string; minutes: number }, detail: { ended_by?: string | null; cut_minutes?: number | null } | null, added: readonly AddedBack[]): SittingCut | null {
  const minutes = detail?.cut_minutes ?? 0;
  if (detail?.ended_by !== "break" || minutes <= 0) return null;
  const back = added.find((entry) => entry.session_id === session.id);
  if (back) return { state: "added", minutes, change_id: back.minutes_after === session.minutes ? back.change_id : null };
  return { state: session.minutes + minutes > SITTING_MAX_MINUTES ? "too_long" : "offer", minutes, change_id: null };
}

/** 083: a stored change the ⋯ menu can undo. */
export interface CraftCounterChange {
  /** 084 adds mark_reached (Mark reached on a measured section), raise (Change total… adding rows) and switch_back. */
  id: string; kind: "reached" | "relabel" | "numbers" | "mark_reached" | "raise" | "switch_back"; part_id: string | null; section_name: string | null; section_key?: string | null; created_at: string;
  /** reached: how many rows it removed, and the step it ticked. relabel: how many labels it fixed. numbers: the section's row count. */
  count: number; check_text: string | null;
  /** reached / mark_reached: the numbers (craft_row) of the rounds Mark reached took out, while it is not undone. */
  removed_rows?: number[];
  /** numbers: the pattern numbers the section now shows. */
  first_number?: number | null; last_number?: number | null;
}

/** S3: how far back the "Ripped back" sheet offers rows (the rows it lists, newest first). */
export { RIP_CHOICES };

/** S3: a sitting the "Ripped back" sheet may change: all its links (part and row; null for a row of no part). */
export interface RipSitting {
  id: string; date: string; minutes: number; excluded: boolean; exclude_reason: string | null; extra_units: number;
  links: { part_id: string | null; row: number | null; in_progress: boolean }[];
}

/** The craft timer as the screen shows it, at the view's server_now (073: one per user). */
export interface CraftTimerView {
  project_id: string; part_id: string | null; running: boolean; version: number;
  sitting_started_at: string; running_since: string | null; paused_at: string | null;
  banked_seconds: number; adjust_seconds: number; start_row: number; start_quarter: number;
  elapsed_seconds: number;
  /** Over LONG_RUN_MINUTES: "Was it left on?". */
  long_run: boolean;
  /** Over 1,440 minutes: a sitting can't hold it all. */
  over_cap: boolean;
  /** The sitting started on an earlier ET day than server_now. */
  new_day: boolean;
  /** FR1: false when the timer is on another part than the screen's (that part was finished during the sitting). */
  on_active_part: boolean;
  /** S3 FR1 (074): the timer's timed seconds (no + / −) at the sitting's last Row done; null until one (or before 074). */
  last_done_seconds: number | null;
}

type ProgressItem = Pick<CraftItem, "craft_part_id" | "craft_row" | "is_done"> & Partial<Pick<CraftItem, "task_id">>;
type NumberingSegment = Pick<CraftSegment, "id" | "part_id" | "name" | "from_row" | "to_row" | "sort_order"> & Partial<Pick<CraftSegment, "task_id" | "kind" | "reached_at" | "reached_count" | "estimate_repeats" | "repeat_rows" | "row_word">>;
/** 084 fix round 1 (Codex P2-4): a section's own word (a sock in rounds with a heel in rows), else its piece's. */
export const sectionWordOf = (segment: { row_word?: string | null } | null | undefined, partWord: string | null | undefined): RowWord =>
  (segment?.row_word ?? partWord) === "round" ? "round" : "row";

/**
 * One part's progress from its ticks: the lowest unticked row is the current row. Row numbers may have
 * gaps (S1C: an "(est.)" round deleted once a measurement lands early), so counts use the rows that
 * exist (row_count), "next rows" skip missing numbers, and a part is finished when no row is unticked.
 * 084 (rule 8b): craft_current_row's rule for measured sections (`openPlace`): a reached section's rows are never
 * current, and an open one with no unticked row is current at its next free number, so the piece is never finished
 * while a measured section is open. There the place reads "Hand · Repeats completed 15", never "of".
 */
function partProgress<P extends CraftPart>(part: P, items: ProgressItem[], segments: NumberingSegment[] = [], titles: ReadonlyMap<string, string> = new Map(), starts: readonly SectionStart[] = []) {
  const rows = items.filter((item) => item.craft_part_id === part.id && item.craft_row !== null && item.craft_row <= part.total_rows);
  const place = openPlace(part, items, segments as MeasuredSegment[]);
  const current_row = place.current_row;
  const finished = place.finished;
  const ridge = part.ridges && !finished ? Math.ceil(current_row / 2) : null;
  // 084 fix round 1 (Codex P2-4): the counter, Row done, Fix count and the sheets say the current section's own word.
  const part_row_word: RowWord = part.row_word === "round" ? "round" : "row";
  const row_word = finished ? part_row_word : sectionWordOf(place.segment as NumberingSegment | null, part.row_word);
  // 083 (rule 4): the big number is the section's own, never the part-wide count.
  const numbers = sectionNumbers(part, rows, segments, titles, starts);
  const seg = place.segment as NumberingSegment | null;
  let section: SectionNo | null = finished ? null : numbers.get(current_row) ?? null;
  if (!finished && !section && place.virtual && seg) {
    // 084: an open measured section's next free number has no row yet: it is the section's next one.
    const count = [...numbers.values()].filter((no) => no.segment_id === seg.id).reduce((max, no) => Math.max(max, no.count), 0);
    section = { n: count + 1, of: count + 1, key: `s:${seg.id}`, name: seg.name, segment_id: seg.id, task_id: null, numbering: "counted", pos: count + 1, count };
  }
  const measuredNow = !finished && seg?.kind === "measured" && !seg.reached_at ? seg : null;
  const repeatRows = Math.max(1, measuredNow?.repeat_rows ?? 1);
  const doneHere = section ? section.pos - 1 : 0;
  const measure = measuredNow ? {
    segment_id: measuredNow.id, name: measuredNow.name, done: doneHere, repeats: Math.floor(doneHere / repeatRows), row_in_repeat: (doneHere % repeatRows) + 1, repeat_rows: repeatRows,
    estimate: measuredNow.estimate_repeats ?? null, past_estimate: measuredNow.estimate_repeats !== null && measuredNow.estimate_repeats !== undefined && Math.floor(doneHere / repeatRows) >= measuredNow.estimate_repeats,
  } : null;
  const open_sections = openSectionsOf(part, items, segments as MeasuredSegment[]);
  // Polish round 2 (Fable P3-B): measured sections of this piece marked reached (a piece reached at 0 has no saved row at all).
  const reached_sections = segments.filter((segment) => segment.part_id === part.id && segment.kind === "measured" && segment.reached_at).length;
  const place_text = measure
    ? `${measure.name ? `${measure.name} · ` : ""}Repeats completed ${measure.repeats}${measure.repeat_rows > 1 ? ` · ${row_word === "round" ? "Round" : "Row"} ${measure.row_in_repeat} of ${measure.repeat_rows}` : ""}`
    : `${section?.name ? `${section.name} · ` : ""}${row_word === "round" ? "Round" : "Row"} ${section?.n ?? current_row}${section ? ` of ${section.of}` : ""}`;
  return {
    ...part, row_word, part_row_word, current_row, finished, ridge, section,
    row_label: finished ? "Finished" : `${place_text}${ridge === null ? "" : ` · ridge ${ridge}`}`,
    quarter: !finished && part.quarters && part.quarter_row === current_row ? part.quarter : 0,
    done_rows: rows.filter((item) => item.is_done).length,
    row_count: rows.length,
    /** 084: the place is an open measured section's next free number (no row there yet). */
    virtual: place.virtual,
    /** 084: the current section is an open measured one: repeats completed, the row in the repeat, past the estimate. */
    measure,
    /** 084 (rule 8b): the piece's open measured sections, with the rows still counted as left (at least one each). */
    open_sections,
    /** Polish round 2: how many of its measured sections are marked reached (the piece stays on screen, Finished, with its Undo). */
    reached_sections,
    /** 084: the place to send with a counter tap, as craft_position reads it (the section's key and its rows done). */
    place: section ? { section_key: section.key, done: doneHere } : null,
  };
}

function sortedProgress<P extends CraftPart>(parts: P[], items: ProgressItem[], segments: NumberingSegment[] = [], titles: ReadonlyMap<string, string> = new Map(), starts: readonly SectionStart[] = []) {
  return [...parts].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)).map((part) => partProgress(part, items, segments, titles, starts));
}
/** S4 (A, pick 3): a part whose rows were all deleted but that keeps sittings, rip-backs or notes stays in the
 * database, hidden as empty; only Reset clears it. */
// 084 fix round 1 (Codex P2-2, Fable P2-3): a piece with an open measured section stays even with no saved row (a converted
// section with nothing knitted yet): its rounds come from its structure, so it keeps its counter.
// Polish round 2 (Fable P3-B, Astra must-fix): a piece with a reached measured section stays too (Mark reached at 0 on a
// one-section piece leaves no row at all), shown Finished, so its ⋯ Undo Mark reached… is still there.
const withRows = <P extends { row_count: number; open_sections?: unknown[]; reached_sections?: number }>(parts: P[]) =>
  parts.filter((part) => part.row_count > 0 || (part.open_sections?.length ?? 0) > 0 || (part.reached_sections ?? 0) > 0);

/**
 * The stored active part while it is unfinished; once it is finished, the first unfinished part by sort
 * order (FR1, F2: the mittens' cuff done → the hand; the stored value stays until S2 writes it). With
 * every part finished, the stored part (it reads "Finished"), else none.
 */
function pickActivePart<P extends { id: string; finished: boolean }>(parts: P[], activePartId: string | null) {
  const stored = parts.find((part) => part.id === activePartId);
  if (stored && !stored.finished) return stored;
  return parts.find((part) => !part.finished) ?? stored ?? null;
}

/** 072's craft_remove_blockers keys in plain words, in its order. */
export const CRAFT_REMOVE_BLOCKER_WORDS: Record<string, string> = {
  links: "links", instructions: "instructions", notes: "notes", yarn: "yarn", timer: "a timer", gear: "gear notes",
  quarters: "quarter rows", ridges: "ridge counts", close_checks: "count checks",
  sittings: "saved sessions", frogs: "ripped-back history",
};
/** ["links", "notes"] → "links and notes"; unknown keys are named as "other craft details". */
export function removeBlockersText(keys: string[]): string {
  const words = [...new Set(keys.map((key) => CRAFT_REMOVE_BLOCKER_WORDS[key] ?? "other craft details"))];
  if (!words.length) return "craft details";
  return words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** S3 FR3: an unticked check placed in pattern order, before the row it comes ahead of (its anchor). */
export interface CraftCheck {
  id: string; task_id: string; text: string;
  part_id: string; part_name: string; row_word: "row" | "round"; row: number;
  /** The check's own task holds another part's rows (it sits after that part's last row): name the part. */
  other_part: boolean;
  /** FR4: the check's own sort order on its task (checks at one row keep it). */
  sort_order: number;
  /** FR4: the row just before it on its task (null: none, it comes before the task's first row). */
  after_part_id: string | null; after_row: number | null;
  /** FR4: it comes after the project's very last row ("Bind off"): `row` is that last row, shown once it is ticked. */
  after_last: boolean;
  /** 083: `row`'s number in its section (what the screen shows), when known. */
  n?: number;
}

/**
 * Checks in pattern order (FR3). A check is a plain checklist item (no craft row), not ticked, on a task holding rows of
 * the project's parts; a close_check band's "Count …" item is the band close's (S2), not a check. Its place is by the
 * task's sort order: after the task's row just before it, so it comes before the next row in pattern order (parts by
 * sort order, rows by number; the next part's first row when that row was its part's last); with no row before it on
 * its task, before the task's first row after it. FR4: a check after the project's very last row ("Bind off") comes
 * after that row (`after_last`); checks at one place keep their own sort order (id only breaks a tie). A measured section
 * holds its place in pattern order with or without a saved round (`places`, measuredPlaces): a step after a listed section
 * comes before it, one written ahead of it comes before its first round, and one written after it comes after it.
 */
export function placeChecks(parts: { id: string; name: string; row_word: string; sort_order: number; total_rows: number }[], items: CraftItem[],
  plain: CraftPlainItem[], segments: Pick<CraftSegment, "task_id" | "close_check">[], places: MeasuredPlaces | null = null): CraftCheck[] {
  const sortedParts = [...parts].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  const partIndex = new Map(sortedParts.map((part, i) => [part.id, i]));
  const rows = items.filter((item) => item.craft_part_id && partIndex.has(item.craft_part_id) && item.craft_row !== null
    && item.craft_row <= (sortedParts[partIndex.get(item.craft_part_id) as number].total_rows))
    .sort((a, b) => (partIndex.get(a.craft_part_id as string) as number) - (partIndex.get(b.craft_part_id as string) as number) || (a.craft_row as number) - (b.craft_row as number));
  const byKey = (a: { sort_order?: number | null; id: string }, b: { sort_order?: number | null; id: string }) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id.localeCompare(b.id);
  const byTask = new Map<string, CraftItem[]>();
  for (const item of rows) if (item.task_id) byTask.set(item.task_id, [...(byTask.get(item.task_id) ?? []), item]);
  for (const list of byTask.values()) list.sort(byKey);
  // Every place a step can come before, in pattern order: the rows, and a measured section with no round saved at its start.
  const stops: { part: number; row: number; item: CraftItem | null; row_word: string | null }[] = rows.map((item) => ({ part: partIndex.get(item.craft_part_id as string) as number, row: item.craft_row as number, item, row_word: null }));
  for (const section of places?.sections ?? []) {
    const index = partIndex.get(section.part_id);
    if (index !== undefined && !stops.some((stop) => stop.part === index && stop.row === section.from_row)) stops.push({ part: index, row: section.from_row, item: null, row_word: section.row_word });
  }
  stops.sort((a, b) => a.part - b.part || a.row - b.row);
  const order = new Map(stops.flatMap((stop, i) => (stop.item ? [[stop.item.id, i] as const] : [])));
  const bandTasks = new Set(segments.filter((segment) => segment.close_check && segment.task_id).map((segment) => segment.task_id as string));
  const placed: { at: number; check: CraftCheck }[] = [];
  for (const check of plain) {
    if (check.is_done || (bandTasks.has(check.task_id) && isCountItemText(check.text))) continue;
    const start = places?.starts.get(check.id), startPart = start ? partIndex.get(start.part_id) : undefined;
    let at = start && startPart !== undefined ? stops.findIndex((stop) => stop.part === startPart && stop.row === start.row) : -1;
    let before: CraftItem | undefined, afterLast = false;
    if (at < 0) {
      const onTask = byTask.get(check.task_id);
      if (!onTask?.length) continue;
      before = onTask.filter((item) => byKey(item, check) < 0).at(-1);
      if (before) {
        let last = order.get(before.id) as number;
        for (const floor of places?.floors.get(check.id) ?? []) {
          const index = partIndex.get(floor.part_id);
          stops.forEach((stop, i) => { if (stop.part === index && stop.row >= floor.from_row && stop.row <= floor.to_row && i > last) last = i; });
        }
        // FR4 (Astra 2): after the project's very last row there is no row to come before: it comes after that row.
        afterLast = last + 1 >= stops.length;
        at = afterLast ? last : last + 1;
      } else {
        const next = onTask.find((item) => byKey(item, check) > 0);
        if (!next) continue;
        at = order.get(next.id) as number;
      }
    }
    const stop = stops[at], part = sortedParts[stop.part];
    const own = (before ?? stop.item)?.craft_part_id ?? part.id;
    const word = stop.item ? part.row_word : stop.row_word ?? part.row_word;
    placed.push({ at: afterLast ? stops.length : at, check: { id: check.id, task_id: check.task_id, text: check.text, part_id: part.id, part_name: part.name,
      row_word: word === "round" ? "round" : "row", row: stop.row, other_part: own !== part.id, sort_order: check.sort_order ?? 0,
      after_part_id: start ? null : before?.craft_part_id ?? null, after_row: start ? null : before?.craft_row ?? null, after_last: afterLast,
      ...(stop.item ? {} : { n: 1 }) } });
  }
  // FR4 (Astra 1): at one place, a step from the previous part's task first, then by the check's own sort order, id last.
  return placed.sort((a, b) => a.at - b.at || (a.check.other_part === b.check.other_part ? 0 : a.check.other_part ? -1 : 1)
    || a.check.sort_order - b.check.sort_order || a.check.id.localeCompare(b.check.id))
    .map((entry) => entry.check);
}

/**
 * Upcoming rows with the checks that come before them (FR3), so a check is seen a row ahead: each check just before its
 * row; checks before the next part's first row last.
 */
/** 083: a row carries its section number (`n`), its section's name and its words without a second number. */
type UpcomingRow = { id: string; row: number; text: string; n?: number; of?: number; section?: string; words?: string; word?: RowWord };
export type UpcomingEntry = ({ kind: "row" } & UpcomingRow) | { kind: "check"; check: CraftCheck };
export function upcomingWithChecks(rows: UpcomingRow[], checks: CraftCheck[], partId: string, complete = false): UpcomingEntry[] {
  const out: UpcomingEntry[] = [];
  let listed = -Infinity;
  for (const row of rows) {
    // A step before a measured section with no round saved ("Turn the heel") comes before the next row listed after it.
    for (const check of checks) if (check.part_id === partId && check.row <= row.row && check.row > listed && !check.after_last) out.push({ kind: "check", check });
    out.push({ kind: "row", ...row });
    listed = row.row;
  }
  // `complete`: the list holds every row the piece has left, so a step further on has no row to wait for.
  if (complete) for (const check of checks) if (check.part_id === partId && check.row > listed && !check.after_last) out.push({ kind: "check", check });
  // FR4: a step after the part's (and project's) last row comes after its rows.
  for (const check of checks) if (check.part_id === partId && check.after_last) out.push({ kind: "check", check });
  for (const check of checks) if (check.part_id !== partId) out.push({ kind: "check", check });
  return out;
}

/**
 * "Before Round 25:", "Before Round 1 (Thumb gusset):" (FR3); FR4: "After the last round:" for a step after the
 * project's last row ("After the last round (Cuff):" when the screen is on another part).
 */
export const checkBeforeText = (check: Pick<CraftCheck, "row_word" | "row" | "other_part" | "part_name"> & { after_last?: boolean; part_id?: string; n?: number }, screenPartId?: string | null) =>
  check.after_last
    ? `After the last ${check.row_word}${screenPartId !== undefined && screenPartId !== check.part_id ? ` (${check.part_name})` : ""}:`
    : `Before ${check.row_word === "round" ? "Round" : "Row"} ${check.n ?? check.row}${check.other_part ? ` (${check.part_name})` : ""}:`;

/** FR4: "1 earlier step not ticked", "3 earlier steps not ticked". */
export const earlierStepsText = (n: number) => `${n} earlier ${n === 1 ? "step" : "steps"} not done`;

/**
 * FR4 (Fable 5): a part's rows from the view. The screen's part is sent once, as `row_states`; `part_rows` holds the
 * other parts' rows.
 */
export const partRowsOf = (view: { active_part: { id: string } | null; row_states: RowState[]; part_rows: Record<string, RowState[]> }, partId: string): RowState[] =>
  (view.active_part?.id === partId ? view.row_states : view.part_rows[partId]) ?? [];

/**
 * FR4: the unticked steps right after a part's last row on that row's task (Mitten 1's "switch to US 7" check, a
 * scarf's "Bind off"): a raise asks whether the new rows go before or after them.
 */
export function trailingStepsOf(view: { checks: CraftCheck[]; active_part: { id: string } | null; row_states: RowState[]; part_rows: Record<string, RowState[]> }, partId: string) {
  const rows = partRowsOf(view, partId);
  if (!rows.length) return [];
  const last = Math.max(...rows.map((state) => state.row));
  return view.checks.filter((check) => check.after_part_id === partId && check.after_row === last).map((check) => ({ id: check.id, text: check.text }));
}

/**
 * FR5: a Postgres timestamp in microseconds since 1970 ("2026-11-13T08:01:02.123456+00:00"), so two made in one
 * millisecond still compare as the database compares them. NaN-safe: an unreadable one is 0.
 */
export function timestampMicros(text: string): number {
  const m = text.match(/^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(.*)$/);
  const ms = Date.parse(m ? `${m[1]}${m[3] || "Z"}` : text);
  if (Number.isNaN(ms)) return 0;
  return ms * 1000 + (m?.[2] ? Number(m[2].slice(0, 6).padEnd(6, "0")) : 0);
}

/** A row's number as the counter shows it (the view's row_numbers). */
export interface RowNumber { n: number; of: number; section: string; numbering: "counted" | "pattern"; /** Polish round 2 (Fable P3-C): the row's own section's word. */ word?: RowWord }
const rowNumbersOf = (numbers: Map<number, SectionNo>) => Object.fromEntries([...numbers.entries()].map(([row, no]) => [row, { n: no.n, of: no.of, section: no.name, numbering: no.numbering, ...(no.word ? { word: no.word } : {}) }])) as Record<number, RowNumber>;

export function buildCraftView(input: CraftInput) {
  const today = etDateOf(input.server_now);
  const titles = new Map((input.task_titles ?? []).map((task) => [task.id, task.title]));
  const starts = input.section_starts ?? [];
  const allParts = sortedProgress(input.parts, input.items, input.segments, titles, starts);
  // 083: every part's rows numbered in their sections (craft_counter_rows' rule, incl. each section's stored numbering).
  const numbersOf = new Map(allParts.map((part) => [part.id, sectionNumbers({ ...part, row_word: part.part_row_word }, input.items, input.segments, titles, starts)]));
  const noNumbers = new Map<number, SectionNo>();
  // Row or round follows the row's own section (a sock's heel is rows, its foot rounds); a row in no section, its piece.
  const wordAt = (partId: string, row: number): RowWord => numbersOf.get(partId)?.get(row)?.word ?? allParts.find((part) => part.id === partId)?.part_row_word ?? "row";
  const parts = withRows(allParts);
  const hidden_parts = allParts.length - parts.length;
  const active_part = pickActivePart(parts, input.craft_project.active_part_id);
  const segments = active_part ? input.segments.filter((segment) => segment.part_id === active_part.id)
    .sort((a, b) => a.sort_order - b.sort_order || a.from_row - b.from_row || a.id.localeCompare(b.id))
    .map((segment) => {
      // 083: the band's numbers as the counter shows them (its own rows, in its own count).
      const own = [...(numbersOf.get(active_part.id) ?? noNumbers).entries()].filter(([, no]) => no.segment_id === segment.id).map(([, no]) => no.n);
      // 084: a reached measured section is done; an open one is current while the place is in it.
      const reached = segment.kind === "measured" && Boolean(segment.reached_at);
      return {
        ...segment,
        // Slice 2 Part C: the pieces whose section uses this one's count as a guide ("Match on Mitten 2").
        matched_on: input.segments.filter((entry) => entry.match_segment_id === segment.id).flatMap((entry) => parts.find((part) => part.id === entry.part_id)?.name ?? []),
        from_n: own.length ? Math.min(...own) : null, to_n: own.length ? Math.max(...own) : null,
        state: reached || segment.to_row < active_part.current_row ? "done" as const
          : segment.from_row <= active_part.current_row ? "current" as const : "upcoming" as const,
      };
    }) : [];
  const current_segment = segments.find((segment) => segment.state === "current") ?? null;
  const next_segment = segments.find((segment) => segment.state === "upcoming") ?? null;
  // 084: a reached measured section's rows are never next (craft_current_row leaves them out too).
  const reachedRanges = active_part ? input.segments.filter((segment) => segment.part_id === active_part.id && segment.kind === "measured" && segment.reached_at) : [];
  const next_rows = active_part ? input.items.filter((item) => item.craft_part_id === active_part.id && !item.is_done
    && item.craft_row !== null && item.craft_row <= active_part.total_rows
    && !reachedRanges.some((segment) => (item.craft_row as number) >= segment.from_row && (item.craft_row as number) <= segment.to_row))
    .sort((a, b) => (a.craft_row as number) - (b.craft_row as number)).slice(0, 5)
    .map((item) => {
      // 083: each row with its section number and its words without a second number ('straight' pieces).
      // A bare label ("Rnd 50") has no words left: it reads as its section number ("Round 1"), never the old label.
      const no = numbersOf.get(active_part.id)?.get(item.craft_row as number);
      const n = no?.n ?? (item.craft_row as number);
      // 084 fix round 1: each row says its own section's word (the heel's "Row 1" under a sock's rounds).
      const word = sectionWordOf(input.segments.find((segment) => segment.part_id === active_part.id && (item.craft_row as number) >= segment.from_row && (item.craft_row as number) <= segment.to_row), active_part.part_row_word);
      return { id: item.id, row: item.craft_row as number, text: item.text, n, of: no?.of ?? active_part.total_rows,
        section: no?.name ?? "", word, words: counterWords(item.text, active_part.row_numbering) || `${word === "round" ? "Round" : "Row"} ${n}` };
    }) : [];
  const partIds = new Set(parts.map((part) => part.id));
  // 074: "linked" = finished in a sitting; a row in progress somewhere is shown and counted apart.
  const linkedItems = new Set(input.session_items.filter((link) => !link.in_progress).map((link) => link.checklist_item_id));
  const inProgressItems = new Set(input.session_items.filter((link) => link.in_progress).map((link) => link.checklist_item_id));
  // Slice 2: the rows a saved sitting's details name as left partway (Ripped back takes the link, not this).
  const partwayKept = new Set(input.sitting_details.filter((detail) => detail.in_progress_row !== null).map((detail) => `${detail.part_id}:${detail.in_progress_row}`));
  const correctedItems = new Set(input.corrected_ids ?? []);
  const timerRow = input.timer;
  // FR1: "ticked since this project's timer sitting started" (073 compares completed_at with sitting_started_at).
  const sittingStartMs = timerRow && timerRow.project_id === input.project.id ? Date.parse(timerRow.sitting_started_at) : null;
  const sinceTimer = (item: CraftItem) => sittingStartMs !== null && item.is_done && Boolean(item.completed_at) && Date.parse(item.completed_at as string) >= sittingStartMs;
  // FR5: a row a raise added = its item was made after the part (074's craft_set_total take_back uses the same rule).
  const partMade = new Map(input.parts.map((part) => [part.id, part.created_at ? timestampMicros(part.created_at) : null]));
  const raisedItem = (item: CraftItem) => {
    const made = partMade.get(item.craft_part_id as string);
    return made !== null && made !== undefined && Boolean(item.created_at) && timestampMicros(item.created_at as string) > made;
  };
  // S2: the active part's rows (numbers that exist, gaps left out) for the Undo, Fix count, Log sitting and total previews.
  const rowStatesOf = (partId: string): RowState[] => input.items.filter((item) => item.craft_part_id === partId && item.craft_row !== null)
    .map((item) => ({ row: item.craft_row as number, done: item.is_done, linked: linkedItems.has(item.id), in_progress: inProgressItems.has(item.id),
      today: Boolean(item.is_done && item.completed_at && etDateOf(item.completed_at) === today),
      since_timer: sinceTimer(item), done_at: item.is_done ? item.completed_at : null, units: item.unit_count ?? null, type: item.work_type ?? null, text: item.text,
      ...(!inProgressItems.has(item.id) && partwayKept.has(`${partId}:${item.craft_row}`) ? { kept_partway: true } : {}),
      ...(raisedItem(item) ? { raised: true } : {}), ...(item.is_done && correctedItems.has(item.id) ? { corrected: true } : {}) }))
    .sort((a, b) => a.row - b.row);
  const row_states: RowState[] = active_part ? rowStatesOf(active_part.id) : [];
  // S3 FR3: the other parts' rows, for Change total… on any part (the Parts list), finished ones too. FR4 (Fable 5): the
  // screen's part is sent once, as row_states (`partRowsOf` reads either).
  const part_rows: Record<string, RowState[]> = Object.fromEntries(parts.filter((part) => part.id !== active_part?.id).map((part) => [part.id, rowStatesOf(part.id)]));
  const rowsOfPart = (partId: string) => (partId === active_part?.id ? row_states : part_rows[partId] ?? []);
  // 084 (rule 8b): an open measured section's measuring step is its Mark reached cue, never a step to tick by hand.
  const places = measuredPlaces(input.items, input.plain_items ?? [], input.segments as MeasuredSegment[], input.measure_checks ?? []);
  // A measuring step still in the checklist (a section switched back to listed rounds) says the section's saved length.
  const lengthOf = new Map((input.segments as MeasuredSegment[]).flatMap((segment) => {
    const found = input.segments.find((entry) => entry.id === segment.id) as CraftSegment, was = input.measure_checks?.find((entry) => entry.segment_id === segment.id);
    const itemId = places.own.get(segment.id) ?? was?.item_id;
    return itemId && found.measure_amount ? [[itemId, { segment: found, was: was?.text ?? null }] as const] : [];
  }));
  const saidOf = (itemId: string, text: string) => { const entry = lengthOf.get(itemId); return entry ? saidStep(text, entry.was, entry.segment) : null; };
  const said = (itemId: string, text: string) => saidOf(itemId, text)?.text ?? text;
  const saidChange = (change: CraftCounterChange | null) => {
    const segment = change?.check_text ? input.segments.find((entry) => `s:${entry.id}` === change.section_key) : undefined;
    return change && segment ? { ...change, check_text: stepWithLength(change.check_text as string, input.measure_checks?.find((entry) => entry.segment_id === segment.id)?.text, segment) } : change;
  };
  const checks = placeChecks(parts, input.items, (input.plain_items ?? []).filter((item) => !places.hidden.has(item.id)), input.segments, places)
    .map((check) => ({ ...check, text: said(check.id, check.text), n: numbersOf.get(check.part_id)?.get(check.row)?.n ?? check.n ?? check.row }));
  // FR4 (Fable 3): only a check at the current row is a card that Row done asks about; older ones passed unticked (Fix
  // count, "Count … anyway") are the quiet "N earlier steps not ticked" list; a step after the project's last row shows once
  // that row is ticked ("After the last round").
  const onScreen = (check: CraftCheck) => active_part !== null && check.part_id === active_part.id && !check.after_last;
  const due_checks = active_part && !active_part.finished ? checks.filter((check) => onScreen(check) && check.row === active_part.current_row) : [];
  const earlier_checks = active_part ? checks.filter((check) => onScreen(check) && check.row < active_part.current_row) : [];
  // "After the last round" is not yet while the measured section there is still being knitted, whatever rounds are counted
  // in it. One reached with no round saved has no row to tick: its step after it is due once it is reached.
  const measuredAt = (check: CraftCheck) => (input.segments as MeasuredSegment[]).find((segment) => segment.kind === "measured" && segment.part_id === check.part_id
    && check.row >= segment.from_row && check.row <= segment.to_row);
  const after_last_checks = checks.filter((check) => {
    if (!check.after_last) return false;
    const measured = measuredAt(check);
    if (measured && !measured.reached_at) return false;
    return rowsOfPart(check.part_id).some((state) => state.row === check.row && state.done) || measured?.from_row === check.row;
  });
  // Checks coming up: on rows after the current one, and before the next part's first row once this part's last few rows are left.
  const nextPart = active_part ? parts.slice(parts.findIndex((part) => part.id === active_part.id) + 1)
    .find((part) => part.row_count > 0 || places.sections.some((section) => section.part_id === part.id)) : undefined;
  const rowsLeft = active_part ? row_states.filter((state) => !state.done && state.row <= active_part.total_rows).length : 0;
  const upcoming_checks = active_part && !active_part.finished ? checks.filter((check) => (onScreen(check) && check.row > active_part.current_row)
    || (check.after_last && check.part_id === active_part.id && rowsLeft <= 3)
    || (nextPart !== undefined && rowsLeft <= 3 && check.part_id === nextPart.id && !check.after_last
      && check.row === Math.min(...rowsOfPart(nextPart.id).map((state) => state.row), ...places.sections.filter((section) => section.part_id === nextPart.id).map((section) => section.from_row)))) : [];
  const work_types = [...new Set(input.items.filter((item) => item.craft_part_id && partIds.has(item.craft_part_id) && item.work_type).map((item) => item.work_type as string))].sort();
  const nowMs = Date.parse(input.server_now);
  const elapsed = timerRow ? timerElapsedAt(timerRow, nowMs) : 0;
  const timerFacts = timerRow ? {
    project_id: timerRow.project_id, part_id: timerRow.part_id, running: timerRow.running_since !== null, version: timerRow.version,
    sitting_started_at: timerRow.sitting_started_at, running_since: timerRow.running_since,
    paused_at: (timerRow as { paused_at?: string | null }).paused_at ?? null,
    banked_seconds: timerRow.banked_seconds, adjust_seconds: timerRow.adjust_seconds, start_row: timerRow.start_row,
    start_quarter: timerRow.start_quarter, elapsed_seconds: elapsed, long_run: elapsed >= LONG_RUN_MINUTES * 60,
    over_cap: elapsed > SITTING_MAX_MINUTES * 60,
    new_day: Boolean(timerRow.sitting_started_at) && etDateOf(input.server_now) > etDateOf(timerRow.sitting_started_at),
    on_active_part: !timerRow.part_id || !active_part || timerRow.part_id === active_part.id || !parts.some((p) => p.id === timerRow.part_id),
    last_done_seconds: (timerRow as { last_done_seconds?: number | null }).last_done_seconds ?? null,
  } satisfies CraftTimerView : null;
  const timer = timerFacts && timerFacts.project_id === input.project.id ? timerFacts : null;
  // S3: the sitting's last Row done on any of this project's parts (the "Partway through" default).
  const timer_last_done_at = timer ? input.items.filter((item) => item.craft_part_id && partIds.has(item.craft_part_id) && sinceTimer(item))
    .map((item) => item.completed_at as string).reduce<string | null>((latest, at) => (latest === null || Date.parse(at) > Date.parse(latest) ? at : latest), null) : null;
  // FR1: a timed sitting whose timer is on another part also saves that part's rows from its start row
  // (ticked, in no sitting) and, for parts between it and the screen's part, rows ticked since the
  // sitting started (in no sitting): the same rule as 073's craft_log_sitting, for the preview.
  const timer_rows: OtherPartRows[] = [];
  if (timer && !timer.on_active_part && active_part) {
    const from = parts.findIndex((p) => p.id === timer.part_id), to = parts.findIndex((p) => p.id === active_part.id);
    const rowsOf = (partId: string, keep: (item: CraftItem) => boolean) => input.items
      .filter((item) => item.craft_part_id === partId && item.craft_row !== null && item.is_done && !linkedItems.has(item.id) && !correctedItems.has(item.id) && keep(item))
      .map((item) => item.craft_row as number).sort((a, b) => a - b);
    const word = (p: (typeof parts)[number]): RowWord => (p.row_word === "round" ? "round" : "row");
    const tp = parts[from];
    timer_rows.push({ part_id: tp.id, name: tp.name, word: word(tp), rows: rowsOf(tp.id, (item) => (item.craft_row as number) >= timer.start_row) });
    for (let i = from + 1; i < to; i++) timer_rows.push({ part_id: parts[i].id, name: parts[i].name, word: word(parts[i]), rows: rowsOf(parts[i].id, sinceTimer) });
  }
  const other_timer = timerFacts && timerFacts.project_id !== input.project.id ? {
    project_id: timerFacts.project_id, project_name: input.timer_project?.name ?? "another project",
    elapsed_seconds: timerFacts.elapsed_seconds, running: timerFacts.running, version: timerFacts.version,
  } : null;
  // S2 band close (073's craft_band_check): close_check bands whose rows are all ticked and whose task isn't Done.
  const taskById = new Map((input.band_tasks ?? []).map((task) => [task.id, task]));
  // 084 (rule 8b): an open measured section is never closed by Baseline (its task never auto-completes).
  const pending_checks = active_part ? segments.filter((segment) => segment.close_check && segment.task_id && taskById.get(segment.task_id)
    && !(segment.kind === "measured" && !segment.reached_at)
    && taskById.get(segment.task_id)?.status !== "Done").flatMap((segment) => {
    const bandRows = row_states.filter((state) => state.row >= segment.from_row && state.row <= segment.to_row);
    if (!bandRows.length || bandRows.some((state) => !state.done)) return [];
    const check = bandCheckFor(segment.task_id as string, input.count_items ?? [], active_part.stitch_count);
    // A band whose count item is already ticked was confirmed before (the blanket's rows 1–52 at setup).
    if (check.item_id && (input.count_items ?? []).find((item) => item.id === check.item_id)?.is_done) return [];
    return [{ segment_id: segment.id, name: segment.name, from_row: segment.from_row, to_row: segment.to_row, ...check }];
  }) : [];
  const craftItems = input.items.filter((item) => item.craft_part_id && partIds.has(item.craft_part_id));
  const itemById = new Map(craftItems.map((item) => [item.id, item]));
  const linkRows = (sessionId: string, inProgress: boolean) => input.session_items
    .filter((link) => link.session_id === sessionId && Boolean(link.in_progress) === inProgress).flatMap((link) => {
      const item = itemById.get(link.checklist_item_id);
      const part = parts.find((part) => part.id === item?.craft_part_id);
      return item && part && item.craft_row !== null ? [{ part_id: part.id, part_name: part.name, row_word: wordAt(part.id, item.craft_row), row: item.craft_row, text: item.text }] : [];
    }).sort((a, b) => a.part_name.localeCompare(b.part_name) || a.row - b.row);
  const detailOf = (sessionId: string) => input.sitting_details.find((detail) => detail.session_id === sessionId) ?? null;
  const recent_sittings = [...input.sessions].sort((a, b) => b.session_date.localeCompare(a.session_date)
    || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)).slice(0, 10).map((session) => ({
    id: session.id, date: session.session_date, minutes: session.minutes, started_at: session.started_at ?? null, ended_at: session.ended_at ?? null, note: session.note,
    /** The version of it on the screen: Adjust time writes only on this one. */
    updated_at: session.updated_at ?? null,
    excluded_from_stats: session.exclude_from_stats, exclude_reason: session.exclude_reason ?? null,
    rows: linkRows(session.id, false),
    /** S3: rows worked on in this sitting but not finished ("part of row 63"). */
    in_progress_rows: linkRows(session.id, true),
    detail: detailOf(session.id),
    /** Slice 2 Part C: "Ended by the timer · Add back 3 h 40 min", or null for a sitting the timer didn't cut. */
    cut: sittingCutOf(session, detailOf(session.id), input.added_back ?? []),
  }));
  // S3 "Ripped back": the sittings that link the active part's rows the sheet can rip (the last
  // RIP_CHOICES ticked rows below the current row, and the current row), each with all its links, so
  // the sheet can tell all-ripped sittings from partly ripped ones before saving.
  const ripLow = active_part ? (row_states.filter((state) => state.done && state.row < active_part.current_row)
    .map((state) => state.row).sort((a, b) => b - a)[RIP_CHOICES - 1] ?? 1) : 1;
  const ripItems = new Set(active_part ? input.items.filter((item) => item.craft_part_id === active_part.id && item.craft_row !== null
    && item.craft_row >= ripLow && item.craft_row <= active_part.current_row).map((item) => item.id) : []);
  const ripSessionIds = new Set(input.session_items.filter((link) => ripItems.has(link.checklist_item_id)).map((link) => link.session_id));
  const rip_sittings: RipSitting[] = input.sessions.filter((session) => ripSessionIds.has(session.id))
    .sort((a, b) => b.session_date.localeCompare(a.session_date) || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id))
    .map((session) => ({
      id: session.id, date: session.session_date, minutes: session.minutes, excluded: session.exclude_from_stats,
      exclude_reason: session.exclude_reason ?? null, extra_units: Number(session.extra_units ?? 0) || 0,
      links: input.session_items.filter((link) => link.session_id === session.id).flatMap((link): RipSitting["links"] => {
        const item = itemById.get(link.checklist_item_id);
        return item?.craft_part_id && item.craft_row !== null
          ? [{ part_id: item.craft_part_id, row: item.craft_row, in_progress: Boolean(link.in_progress) }]
          : [{ part_id: null, row: null, in_progress: Boolean(link.in_progress) }];
      }),
    }));
  const partById = new Map(parts.map((part) => [part.id, part]));
  const movedById = new Map((input.moved_notes ?? []).map((note) => [note.id, note]));
  // The rounds Mark reached took out (its stored change, not undone yet), numbered as the section numbers its rounds.
  const takenOut = new Map<string, Map<number, SectionNo>>();
  for (const change of input.counter_changes ?? []) {
    if (!change.part_id || !change.removed_rows?.length || takenOut.has(change.part_id)) continue;
    const part = allParts.find((entry) => entry.id === change.part_id);
    if (!part) continue;
    const removed = (input.counter_changes ?? []).filter((entry) => entry.part_id === change.part_id).flatMap((entry) => entry.removed_rows ?? []);
    const stand = removed.filter((row) => !input.items.some((item) => item.craft_part_id === part.id && item.craft_row === row))
      .map((row) => ({ craft_part_id: part.id, craft_row: row, task_id: null as string | null }));
    takenOut.set(part.id, sectionNumbers({ ...part, row_word: part.part_row_word }, [...input.items, ...stand], input.segments, titles, starts));
  }
  const takenOutNote = (partId: string, row: number) => {
    if (input.items.some((item) => item.craft_part_id === partId && item.craft_row === row)) return null;
    const no = takenOut.get(partId)?.get(row);
    return no ? { name: no.name, n: no.n, segment_id: no.segment_id ?? "" } : null;
  };
  const undoFloor = active_part ? input.segments.filter((segment) => segment.part_id === active_part.id && segment.kind === "measured" && segment.reached_at
    && segment.to_row < active_part.current_row).sort((a, b) => b.to_row - a.to_row)[0] ?? null : null;
  const frogs = [...(input.frogs ?? [])].filter((frog) => partById.has(frog.part_id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)).slice(0, 20).map((frog) => ({
      id: frog.id, part_id: frog.part_id, part_name: partById.get(frog.part_id)?.name ?? "",
      row_word: wordAt(frog.part_id, frog.from_row), from_row: frog.from_row, to_row: frog.to_row,
      note: frog.note, created_at: frog.created_at, sittings_left_out: frog.session_ids.length,
    }));
  // Slice 2: the needle changes the pattern's words name (a round's own words, or a plain step before a round, ticked or not).
  const needle_changes: NeedleChange[] = [
    ...input.items.flatMap((item) => {
      const change = item.craft_part_id && item.craft_row !== null ? needleChangeIn(item.text) : null;
      return change ? [{ part_id: item.craft_part_id as string, row: item.craft_row as number, size: change.size }] : [];
    }),
    ...placeChecks(parts, input.items, (input.plain_items ?? []).filter((item) => needleChangeIn(item.text)).map((item) => ({ ...item, is_done: false })), input.segments, places)
      .filter((check) => !check.after_last).map((check) => ({ part_id: check.part_id, row: check.row, size: needleChangeIn(check.text)?.size ?? null })),
  ];
  // The matched section's own repeat length, so its count reads in repeats and rows.
  const facts = input.sections ? { ...input.sections, sections: input.sections.sections.map((entry) => (entry.match
    ? { ...entry, match: { ...entry.match, repeat_rows: input.segments.find((segment) => segment.id === entry.match?.segment_id)?.repeat_rows ?? 1 } } : entry)) } : null;
  const last_change = lastChangeOf(input.recent_changes ?? [], {
    parts: allParts, active_part_id: active_part?.id ?? null, items: input.items, segments: input.segments, sessions: input.sessions,
  });
  return {
    project: input.project, craft: input.craft_project.craft, gear: input.craft_project.gear, row_gauge: input.craft_project.row_gauge ?? null,
    /** Slice 3: the timer's break time as set; null = the craft's own (45 minutes knitting, 60 crochet), 0 = only when paused. */
    break_minutes: input.craft_project.break_minutes ?? null,
    // Slice 2, the counter: what it is knitted with here, what comes after this section, Match, the last tap and what Undo last change… takes back.
    needles: needlesNow(needle_changes, input.craft_project.gear, input.craft_project.craft, active_part && !active_part.finished ? { part_id: active_part.id, row: active_part.current_row } : null),
    up_next: active_part && !active_part.finished ? upNextOf(active_part, parts, segments, input, needle_changes) : null,
    match_offer: matchOfferOf(active_part, parts, input.segments),
    last_next_at: input.last_next_at ?? null, last_change,
    parts, active_part, segments, current_segment, next_segment, next_rows,
    today: {
      date: today,
      rows: craftItems.filter((item) => item.is_done && item.completed_at && etDateOf(item.completed_at) === today).length,
      minutes: input.sessions.filter((session) => session.session_date === today).reduce((sum, session) => sum + session.minutes, 0),
    },
    recent_sittings, server_now: input.server_now,
    timer, other_timer, row_states, pending_checks, timer_rows, timer_last_done_at, rip_sittings, frogs,
    // S3 FR3: checks in pattern order, the ones due on the screen's part, every part's rows, the work types in use.
    checks, due_checks, earlier_checks, after_last_checks, upcoming_checks, part_rows, work_types,
    // 084 fix round 1 (A8): a note Convert moved to its section reads under that section ("Hand · Round 18") while it is converted.
    // Polish round 2 (Fable P3-D): a note on a round that Mark reached took out reads under its section too, while the section is reached.
    notes: [...(input.notes ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)).slice(0, 50)
      .map((note) => {
        const moved = note.row === null ? movedById.get(note.id) : undefined;
        if (moved) return { ...note, section: moved.section, section_n: moved.n, segment_id: moved.segment_id };
        const gone = note.row !== null && note.part_id ? takenOutNote(note.part_id, note.row) : null;
        if (gone) return { ...note, section: gone.name, section_n: gone.n, segment_id: gone.segment_id };
        return note.row !== null && note.part_id ? { ...note, row_word: wordAt(note.part_id, note.row) } : note;
      }),
    /** 084 fix round 1 (Fable P2-2): Undo rows… and Ripped back offer nothing at or below this number (the newest reached
     * measured section below the place; 0 = none), and the section's name for the sheet's line. */
    undo_floor: undoFloor?.to_row ?? 0,
    undo_floor_name: undoFloor?.name ?? null,
    // Remove is offered only when the server said nothing would be lost (072 refuses otherwise too).
    can_remove: Array.isArray(input.remove_blockers) && input.remove_blockers.length === 0,
    remove_blockers: input.remove_blockers ?? null,
    hidden_parts,
    // 083: the active part's numbers by row (the toast, the button, the Mark reached cue), the cue's plan, and what Undo can reach.
    row_numbers: active_part ? rowNumbersOf(numbersOf.get(active_part.id) ?? noNumbers) : {},
    // Fix round 2: the OTHER parts' numbers (the active part's are row_numbers), so a sheet naming another part's rows shows the
    // same numbers as that part's Now card. Empty for a one-part project: the reply carries its rows once.
    row_numbers_by_part: Object.fromEntries(parts.filter((part) => part.id !== active_part?.id).map((part) => [part.id, rowNumbersOf(numbersOf.get(part.id) ?? noNumbers)])) as Record<string, Record<number, RowNumber>>,
    reach: active_part && input.reach && input.reach.part_id === active_part.id && input.reach.offered
      ? { ...input.reach, ...(input.reach.check ? { check: { ...input.reach.check, text: said(input.reach.check.id, input.reach.check.text), said: saidOf(input.reach.check.id, input.reach.check.text) ?? undefined } } : {}) } : null,
    // 084: the screen part's sections as the database reads them (line in the repeat, shaping, stitches, measurement), the
    // facts of the current one, and the place a counter tap sends (the server's own when it was read).
    structure: active_part && facts && facts.part_id === active_part.id ? facts : null,
    current_facts: currentFactsOf(active_part, facts),
    /** F6: a project with nothing measured never talks about measuring. */
    has_measured: input.segments.some((segment) => segment.kind === "measured"),
    place: placeOf(active_part, input.sections ?? null),
    /** 084: Switch back to listed rounds… is offered while any section of the project is open and was converted. */
    conversions_open: input.conversions_open ?? 0,
    counter_undo: {
      reached: saidChange((input.counter_changes ?? []).find((change) => change.kind === "reached") ?? null),
      // 084: the newest Mark reached on a measured section, raise (Change total… adding rows) and Switch back, each undone on its own.
      mark_reached: saidChange((input.counter_changes ?? []).find((change) => change.kind === "mark_reached") ?? null),
      raise: (input.counter_changes ?? []).find((change) => change.kind === "raise") ?? null,
      switch_back: (input.counter_changes ?? []).find((change) => change.kind === "switch_back") ?? null,
      // Per section: each label fix and each kept numbering is undone on its own, newest first.
      relabel: (input.counter_changes ?? []).filter((change) => change.kind === "relabel"),
      numbers: (input.counter_changes ?? []).filter((change) => change.kind === "numbers"),
    },
  };
}
export type CraftView = ReturnType<typeof buildCraftView>;

/**
 * Slice 2: what comes after the current section ("Next · Thumb / Switch to 3.5 mm needles"): the piece's next section, else
 * the next unfinished piece; its needle change when the pattern names one at its first round, and that round's words.
 */
export interface UpNext { kind: "section" | "part"; name: string; needles: string | null; words: string | null }
function upNextOf(part: NonNullable<ActivePart>, parts: NonNullable<ActivePart>[], segments: { id: string; name: string; from_row: number; to_row: number; state: string; kind?: string | null }[], input: CraftInput, changes: NeedleChange[]): UpNext | null {
  const at = (partId: string, first: number, numbering: string | null | undefined) => {
    const item = input.items.filter((entry) => entry.craft_part_id === partId && entry.craft_row !== null && entry.craft_row >= first && !entry.is_done)
      .sort((a, b) => (a.craft_row as number) - (b.craft_row as number))[0];
    const change = item ? changes.find((entry) => entry.part_id === partId && entry.row === item.craft_row && entry.size) : undefined;
    return { needles: change?.size ?? null, words: item ? counterWords(item.text, numbering) || null : null };
  };
  const next = segments.find((segment) => segment.state === "upcoming");
  // A measured section has no listed rounds of its own yet: the words after it belong to a later section.
  if (next) return { kind: "section", name: next.name, ...(next.kind === "measured" ? { needles: null, words: null } : at(part.id, next.from_row, part.row_numbering)) };
  const piece = parts.slice(parts.findIndex((entry) => entry.id === part.id) + 1).find((entry) => !entry.finished) ?? parts.find((entry) => entry.id !== part.id && !entry.finished);
  return piece ? { kind: "part", name: piece.name, ...(piece.measure ? { needles: null, words: null } : at(piece.id, piece.current_row, piece.row_numbering)) } : null;
}

/**
 * Rule 7, Match: another piece's reached count as a guide for the same section here. A reference only: no count changes.
 * "from": the measured section just marked reached, while its piece is at the first round after it ("Hand complete · 20
 * repeats"); `targets` = the other pieces' open section of the same name, `matched` = the ones already using this count.
 * "to" (slice 4, F3): the screen's piece is on its own open measured section; `segment_id` is the reached one on the
 * other piece, `targets` / `matched` hold this section. Sections are the same by name, without the piece's own name (F7).
 * Never a guess: a piece with two sections of that name, or two reached ones to choose from, is offered nothing.
 */
export interface MatchOffer {
  side: "from" | "to"; segment_id: string; name: string; from_name: string; count: number; repeat_rows: number;
  targets: { segment_id: string; part_name: string }[]; matched: { segment_id: string; part_name: string }[];
}
function matchOfferOf(part: ActivePart, parts: NonNullable<ActivePart>[], segments: CraftSegment[]): MatchOffer | null {
  if (!part || part.finished) return null;
  const partById = new Map(parts.map((entry) => [entry.id, entry]));
  const nameOf = (segment: CraftSegment) => matchName(segment.name, partById.get(segment.part_id)?.name ?? "");
  const alone = (segment: CraftSegment) => segments.filter((other) => other.part_id === segment.part_id && nameOf(other) === nameOf(segment)).length === 1;
  const offerOf = (side: "from" | "to", from: CraftSegment, targets: MatchOffer["targets"], matched: MatchOffer["matched"]): MatchOffer => (
    { side, segment_id: from.id, name: from.name, from_name: partById.get(from.part_id)?.name ?? "The other piece",
      count: from.reached_count ?? 0, repeat_rows: Math.max(1, from.repeat_rows ?? 1), targets, matched });
  const current = part.measure ? segments.find((segment) => segment.id === part.measure?.segment_id) : undefined;
  if (current && !current.reached_at) {
    const self = { segment_id: current.id, part_name: part.name };
    const chosen = current.match_segment_id ? segments.find((segment) => segment.id === current.match_segment_id) : undefined;
    if (chosen) return offerOf("to", chosen, [], [self]);
    const sources = segments.filter((segment) => segment.part_id !== part.id && partById.has(segment.part_id) && segment.kind === "measured" && segment.reached_at && nameOf(segment) === nameOf(current));
    if (sources.length === 1 && alone(sources[0]) && alone(current)) return offerOf("to", sources[0], [self], []);
  }
  if (!part.section || part.section.pos !== 1) return null;
  const before = segments.filter((segment) => segment.part_id === part.id && segment.to_row < part.current_row).sort((a, b) => b.to_row - a.to_row)[0];
  if (!before || before.kind !== "measured" || !before.reached_at) return null;
  const others = segments.filter((segment) => segment.part_id !== part.id && partById.has(segment.part_id) && segment.kind === "measured" && !segment.reached_at && nameOf(segment) === nameOf(before))
    .sort((a, b) => (partById.get(a.part_id)?.sort_order ?? 0) - (partById.get(b.part_id)?.sort_order ?? 0));
  const pick = (segment: CraftSegment) => ({ segment_id: segment.id, part_name: partById.get(segment.part_id)?.name ?? "" });
  return offerOf("from", before,
    alone(before) ? others.filter((segment) => !segment.match_segment_id && alone(segment)).map(pick) : [],
    others.filter((segment) => segment.match_segment_id === before.id).map(pick));
}

type ActivePart = ReturnType<typeof partProgress<CraftPart>> | null;
/** 084: the current section's facts from craft_sections (only when they are the screen part's and the place matches). */
function currentFactsOf(part: ActivePart, sections: CraftSections | null): SectionFacts | null {
  if (!part || part.finished || !sections || sections.part_id !== part.id) return null;
  const key = sections.position?.section_key ?? part.place?.section_key;
  return sections.sections.find((facts) => facts.section_key === key) ?? null;
}
/**
 * 084: the place a counter tap sends ({ section_key, done } exactly as the screen shows it): the server's position when
 * craft_sections was read for this part, else the same rule here (craft_counter_rows' section and rows done before it).
 */
function placeOf(part: ActivePart, sections: CraftSections | null): { section_key: string; done: number } | null {
  if (!part || part.finished) return null;
  const pos: CraftPosition | undefined = sections && sections.part_id === part.id ? sections.position : undefined;
  if (pos && !pos.finished && pos.section_key && typeof pos.done === "number" && pos.current_row === part.current_row) return { section_key: pos.section_key, done: pos.done };
  return part.place;
}

/**
 * The count to confirm when a band closes, as 073's craft_band_check reads it: the band task's first plain item
 * starting "Count" (unticked first, then sort order, then id); the number is the first number in its text, else the
 * part's stitch count.
 */
export function bandCheckFor(taskId: string, countItems: NonNullable<CraftInput["count_items"]>, stitchCount: number | null) {
  const item = countItems.filter((entry) => entry.task_id === taskId && isCountItemText(entry.text))
    .sort((a, b) => Number(a.is_done) - Number(b.is_done) || a.sort_order - b.sort_order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0] ?? null;
  const fromText = item ? countFromCheckText(item.text) : null;
  return {
    task_id: taskId, item_id: item?.id ?? null, item_text: item?.text ?? null,
    count: fromText ?? stitchCount, count_source: fromText !== null ? "item" as const : stitchCount !== null ? "part" as const : null,
  };
}

/** One entry per craft project for the title switcher: "row 61", "round 1", "done", or null with no parts. */
export interface CraftProjectOption { id: string; name: string; craft: string; progress: string | null;
  /** Slice 2, the Projects dialog: the section it is in ("Hand") and its place there ("Round 3 of 6", "20 repeats completed", "Finished"). */
  section?: string | null; place?: string | null;
  /** Slice 3: the piece that section is on, when the project has more than one ("Mitten 2"). */
  piece?: string | null;
  /** Why it is under Finished in the Projects dialog: its stage is Cancelled or Done, or every piece is finished. */
  finished?: "Finished" | "Cancelled" }
export interface CraftProjectListInput {
  craft_projects: Pick<Row<"craft_projects">, "project_id" | "craft" | "active_part_id">[];
  projects: { id: string; name: string; stage?: string | null }[];
  parts: (CraftPart & { project_id: string })[];
  /** 083: every craft row (a row's number counts the section's rows, ticked ones too). */
  items: ProgressItem[];
  /** 083: the parts' segments (the sections), for the section's own number. */
  segments?: NumberingSegment[];
}
/** "20 repeats completed" / "37 repeats completed · Row 2 of 2". */
const repeatsPlace = (measure: { repeats: number; repeat_rows: number; row_in_repeat: number }, word: string) =>
  `${measure.repeats} ${measure.repeats === 1 ? "repeat" : "repeats"} completed${measure.repeat_rows > 1 && measure.row_in_repeat > 1 ? ` · ${word === "round" ? "Round" : "Row"} ${measure.row_in_repeat} of ${measure.repeat_rows}` : ""}`;
export function buildCraftProjectList(input: CraftProjectListInput): CraftProjectOption[] {
  const projects = new Map(input.projects.map((project) => [project.id, project]));
  return input.craft_projects.flatMap((craft) => {
    const project = projects.get(craft.project_id);
    if (!project) return [];
    const { name, stage } = project;
    const parts = sortedProgress(input.parts.filter((part) => part.project_id === craft.project_id), input.items, input.segments ?? []);
    const active = pickActivePart(parts, craft.active_part_id);
    // 084 (rule 8b): a piece on an open measured section reads its repeats, never "done" or "of".
    const progress = active ? (active.finished ? "done" : active.measure ? measuredProgressText(active.measure.name, active.measure.repeats)
      : `${active.row_word} ${active.section?.n ?? active.current_row}${active.section ? ` of ${active.section.of}` : ""}`) : parts.length ? "done" : null;
    const at = active && !active.finished ? active : null;
    const place = at?.measure ? repeatsPlace(at.measure, at.row_word) : at?.section ? `${at.row_word === "round" ? "Round" : "Row"} ${at.section.n} of ${at.section.of}`
      : at ? `${at.row_word === "round" ? "Round" : "Row"} ${at.current_row}` : parts.length ? "Finished" : null;
    // Every piece, not just the active one ("done" above); a piece on an open measured section is never finished.
    const finished = stage === "Cancelled" ? "Cancelled" as const : stage === "Done" || (parts.length > 0 && parts.every((part) => part.finished)) ? "Finished" as const : null;
    return [{ id: craft.project_id, name, craft: craft.craft, progress, section: at ? at.section?.name || at.name : null, place, ...(at && parts.length > 1 ? { piece: at.name } : {}), ...(finished ? { finished } : {}) }];
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
/**
 * Slice 2 Part C (rule 9): the task panel's one line, "Winter mittens · Hand · Repeats completed 20": the project's current
 * place, as its counter shows it, whichever of the project's tasks was opened. Null when the project has no piece to show.
 */
export function craftResumeOf(input: Pick<CraftInput, "project" | "craft_project" | "parts" | "segments" | "items" | "task_titles" | "section_starts">): { project_id: string; craft: string; line: string } | null {
  const parts = withRows(sortedProgress(input.parts, input.items, input.segments, new Map((input.task_titles ?? []).map((task) => [task.id, task.title])), input.section_starts ?? []));
  const active = pickActivePart(parts, input.craft_project.active_part_id);
  return active ? { project_id: input.project.id, craft: input.craft_project.craft, line: `${input.project.name} · ${active.row_label}` } : null;
}
/** What the craft screen and GET /api/craft return: the view plus the switcher list. */
/** Ravelry 1/4: `ravelry` is the link and imported yarn (null when it couldn't be read). */
export type CraftScreenView = CraftView & { projects: CraftProjectOption[]; ravelry?: RavelryState | null };
export const craftProjectHref = (projectId: string) => `/craft/${projectId}`;
export const craftProjectOptionLabel = (option: Pick<CraftProjectOption, "name" | "progress">) =>
  option.progress ? `${option.name} · ${option.progress}` : option.name;
