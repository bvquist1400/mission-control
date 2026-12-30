/**
 * Craft slice 2: what the counter's left pane says (mock-craft-v3-clay's `left()`), worked out from the view. Pure and
 * browser-safe, so every state is tested without a browser: the eyebrow and big number, the "of" line, the instruction,
 * the stitches and needles, the one cue, and what −, Next and + may do. Nothing here writes.
 */
import { checkBeforeText, type CraftView } from "@/lib/craft";
import { UNDO_TOAST_MS, type RowWord } from "@/lib/craft/actions";
import { measureRest, measureTarget, measureWords, saidLength, stepWords, type SaidLength } from "@/lib/craft/counter";
import { roundWords, lineInRepeatText, pastEstimateText, repeatCountText, repeatsLabel, sideText, type SectionFacts } from "@/lib/craft/measured";
import { switchText } from "@/lib/craft/needles";

export type CounterIcon = "ruler" | "check" | "pin" | "needle";
export type CueAction = "reached" | "reach" | "match" | "unmatch" | "check" | "band";
export interface CounterCue { kind: "measure" | "complete" | "check" | "band" | "next" | "finished"; icon: CounterIcon | null; title: string; text: string | null; action: { label: string; does: CueAction } | null;
  /** A second, quieter thing the cue offers: Match on the piece's own open section, beside Mark reached. */
  also?: { label: string; does: CueAction } }
/**
 * While a step is due, Mark reached in a row of its own, apart from the step's card (Done on a step must never read as the
 * way to finish the section): what it ends and at what length ("Foot · 8 in from back of heel"), with Match when offered.
 */
export interface MeasureRow { text: string; written: string | null; action: { label: string; does: CueAction }; also?: { label: string; does: CueAction } }
export interface CounterModel {
  finished: boolean; word: RowWord;
  /** "Round", "Row · Wrong side", "Repeats completed", "Finished". */
  eyebrow: string; number: string; numberLabel: string;
  /** "of 6 rounds", "Row 2 of 2 · Wrong side", the shaping line…; bar = the share of a listed section done (none when measured). */
  of: string | null; bar: number | null;
  instruction: string; long: boolean;
  stitches: string | null; needles: string | null;
  cue: CounterCue;
  /** Only while a step is due before a round of a section that ends at a measurement. */
  measure: MeasureRow | null;
  /** `finish` = the listed section's last round. */
  primary: { label: string; does: "next" | "undo" };
  /** The section's count a tap on − or + sets; null = the button is off. */
  minus: number | null; plus: number | null;
}

/** The mock's `.long`: over 50 characters the instruction drops a size. */
export const LONG_INSTRUCTION = 50;
/** Over three lines at any size: on two panes the number gives it room, so the stitches line stays clear of the cue. */
export const VERY_LONG_INSTRUCTION = 110;

const Word = (word: RowWord) => (word === "round" ? "Round" : "Row");
const many = (word: RowWord, n: number) => (n === 1 ? word : `${word}s`);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** The round's words start like a sentence ("Knit every stitch"); a lone letter ("k", "A") may be a stitch or a yarn, so it stays. */
const sentence = (text: string) => (/^[a-z][a-z0-9]/.test(text) ? capital(text) : text);
const joined = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");
const count = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** "Next decrease on round 32 (in 5) · Decrease 4 of 10" / "Shaping done · 10 of 10"; the stitches are in the line below it. */
export function shapingLine(facts: Pick<SectionFacts, "shaping"> | null, word: RowWord): string | null {
  const s = facts?.shaping;
  if (!s || s.total <= 0) return null;
  if (s.remaining <= 0 || s.next_round === null) return `Shaping done · ${s.total} of ${s.total}`;
  const kind = (s.next_change ?? 0) > 0 ? "increase" : "decrease";
  const nth = s.next_number !== null ? `${capital(kind)} ${s.next_number} of ${s.total}` : null;
  if (s.current || s.next_in === 0) return joined([`${capital(kind)} ${word}`, nth]);
  return joined([`Next ${kind} on ${word} ${s.next_round}${s.next_in !== null ? ` (in ${s.next_in})` : ""}`, nth]);
}

/** "54 → 52 stitches" on a shaping round, "36 stitches" otherwise: the section's own count, else the round's, else the piece's. */
export function stitchesText(facts: Pick<SectionFacts, "shaping" | "stitches"> | null, rowStitches: number | null, pieceStitches: number | null): string | null {
  const now = facts?.stitches ?? rowStitches ?? pieceStitches;
  if (now === null || now === undefined) return null;
  const s = facts?.shaping;
  if (facts?.stitches !== null && facts?.stitches !== undefined && s && s.remaining > 0 && (s.current || s.next_in === 0) && s.next_change) return `${count(now)} → ${count(now + s.next_change)} stitches`;
  return `${count(now)} ${now === 1 ? "stitch" : "stitches"}`;
}

/** "about 16 in so far" (rows done ÷ the project's rows per inch; a cm section is shown in cm), or null with no gauge. */
export function soFarText(facts: Pick<SectionFacts, "measure" | "done"> | null): string | null {
  const m = facts?.measure;
  if (!m || m.so_far === null || m.so_far === undefined || !facts?.done) return null;
  const cm = m.unit === "cm";
  const n = Math.round(Number(m.so_far) * (cm ? 2.54 : 1) * 10) / 10;
  return `about ${count(n)} ${cm ? "cm" : "in"} so far`;
}

/** The measurement and what follows it; a lone "long" stays with its number ("Measure 60 in long"), never on its own. */
function measureParts(said: SaidLength): { target: string; rest: string } {
  const text = said.text ?? "";
  // Words that don't take the saved length stay whole under it.
  if (said.written) return { target: said.target as string, rest: `As written: ${said.written}` };
  const target = said.target ?? measureTarget(text), rest = said.target === null ? measureRest(text) : said.rest;
  return /^(long|tall|high|wide|deep|around|across)$/i.test(rest) ? { target: `${target} ${rest.toLowerCase()}`, rest: "" } : { target, rest };
}

/** The measuring cue's bold words: "Measure 3 in" ("Measure" alone when nothing says how long). Edit section's preview says them too. */
export const measureTitle = (said: SaidLength) => (said.text ? `Measure ${measureParts(said).target}` : "Measure");

/** The section on the counter with its saved length (Edit section) in the step's words. */
function openLength(view: CraftView): SaidLength {
  const facts = view.current_facts;
  const segment = view.segments.find((entry) => entry.id === view.active_part?.measure?.segment_id);
  return saidLength(facts?.measure?.text ?? segment?.measure_text ?? null, facts?.measure ? facts.measure.amount : segment?.measure_amount, facts?.measure ? facts.measure.unit : segment?.measure_unit);
}

/** A measured section's cue: "Measure 3 in" / "Above the thumb gap · Mitten 1 reached at 20". */
function measureCue(view: CraftView): CounterCue {
  const facts = view.current_facts, said = openLength(view);
  const text = said.text;
  const rest = text ? measureParts(said).rest : "";
  const match = facts?.match;
  const rows = match?.repeat_rows ?? 1;
  const guide = match && match.reached_count !== null && match.reached_count !== undefined
    ? `${match.part_name ?? "The other piece"} reached at ${rows > 1 ? repeatCountText(match.reached_count, rows, view.active_part?.row_word === "round" ? "round" : "row") : match.reached_count}` : null;
  const offer = view.match_offer?.side === "to" ? view.match_offer : null;
  const also = offer ? (offer.matched.length ? { label: "Undo match", does: "unmatch" as const } : { label: `Match ${offer.from_name}`, does: "match" as const }) : null;
  return { kind: "measure", icon: "ruler", title: measureTitle(said), text: joined([rest && capital(rest), soFarText(facts), guide]) || (text ? null : "Mark reached when it is long enough."),
    action: { label: "Mark reached", does: "reached" }, ...(also ? { also } : {}) };
}

/** The first step due before this round, with Done. `named`: right after a section, it says which round it is before. */
function stepCue(view: CraftView, word: RowWord, named: boolean): CounterCue {
  const due = view.due_checks;
  const before = named ? checkBeforeText(due[0]).replace(/:$/, "").replace(/(?:Round|Row)(?= \d+$)/, (name) => name.toLowerCase()) : `Before this ${word}`;
  // Another piece's step says whose it is.
  const whose = due[0].other_part ? view.parts.find((entry) => entry.id === due[0].after_part_id)?.name : undefined;
  return { kind: "check", icon: "check", title: due.length > 1 ? `${before} · 1 of ${due.length}` : before, text: `${stepWords(due[0].text)}${whose ? ` (${whose})` : ""}`, action: { label: "Done", does: "check" } };
}

type ReachStep = { text: string; said?: SaidLength };
const reachLength = ({ text, said }: ReachStep): SaidLength => said ?? { text, target: null, rest: "", written: null };
/** A listed section that ends in a measuring step: "Measure 3 in" with Mark reached. */
function reachCue(step: ReachStep): CounterCue {
  const { text } = step;
  const { target, rest } = measureParts(reachLength(step));
  return { kind: "measure", icon: "ruler", title: `Measure ${target}`, text: rest ? capital(rest) : measureTarget(text) === measureWords(text) ? null : capital(measureWords(text)), action: { label: "Mark reached", does: "reach" } };
}

/** "4 more rounds after this one." or, on the last round, "Next · Thumb" / "Switch to 3.5 mm needles.". */
function upNextCue(view: CraftView, word: RowWord, left: number): CounterCue {
  if (left > 0) return { kind: "next", icon: "pin", title: "Up next", text: `${left} more ${many(word, left)} after this one.`, action: null };
  const next = view.up_next;
  if (!next) return { kind: "next", icon: "pin", title: `Last ${word}`, text: "Finish this section when ready.", action: null };
  const words = next.needles ? switchText(next.needles, view.craft) : next.words && !/^(?:round|row|rnd)\s*\d+$/i.test(next.words) ? sentence(next.words) : next.kind === "part" ? "Begin the next piece." : "Begin the next section.";
  return { kind: "next", icon: "pin", title: `Next · ${next.name}`, text: words, action: null };
}

/** "Foot · 8 in from back of heel": the section Mark reached ends, and its length as the cue would say it. */
function measureRow(name: string, said: SaidLength, cue: CounterCue): MeasureRow {
  const { target, rest } = said.text ? measureParts(said) : { target: "until it measures", rest: "" };
  return { text: joined([name, said.written ? target : [target, rest].filter(Boolean).join(" ")]), written: said.written ? rest : null,
    action: cue.action as MeasureRow["action"], ...(cue.also ? { also: cue.also } : {}) };
}

/** The one cue, and beside a due step the measurement's own row. */
function cueOf(view: CraftView, word: RowWord): { cue: CounterCue; measure: MeasureRow | null } {
  const part = view.active_part;
  // 083: a listed section that ends in a measuring step can be marked reached too (its preview names the rounds it takes out).
  const check = view.reach?.check ?? null;
  const measuring = !part || part.finished ? null : part.measure ? measureCue(view) : check ? reachCue(check) : null;
  if (!part || !measuring) return { cue: otherCue(view, word), measure: null };
  if (!view.due_checks.length) return { cue: measuring, measure: null };
  // A step due before this round ("Cast on 60") has the card, with Done alone; Mark reached, and Match, wait in their own row.
  const name = part.section?.name || view.reach?.section?.name || part.name;
  return { cue: stepCue(view, word, false), measure: measureRow(name, part.measure ? openLength(view) : reachLength(check as ReachStep), measuring) };
}

/** The cue where nothing is being measured. */
function otherCue(view: CraftView, word: RowWord): CounterCue {
  const part = view.active_part;
  if (!part || part.finished) {
    const after = view.after_last_checks[0];
    if (after) return { kind: "check", icon: "check", title: checkBeforeText(after, part?.id ?? null).replace(/:$/, ""), text: stepWords(after.text), action: { label: "Done", does: "check" } };
    return { kind: "finished", icon: null, title: part && part.row_count === 0 && part.reached_sections > 0 ? "Marked reached · nothing was knitted." : "All sections complete.", text: null, action: null };
  }
  const section = part.section;
  const left = section ? Math.max(0, section.count - section.pos) : Math.max(0, part.total_rows - part.current_row);
  const done = view.match_offer?.side === "from" ? view.match_offer : null, due = view.due_checks;
  // A step due before this round comes first, even right after "Hand complete": Match waits until the steps are cleared.
  if (due.length) return stepCue(view, word, Boolean(done));
  if (done) {
    const matched = done.matched[0], targets = done.targets;
    const text = matched ? `${done.matched.map((entry) => entry.part_name).join(" and ")} will use this as a guide.`
      : targets.length === 1 ? `Use this count on ${targets[0].part_name}?` : targets.length ? "Use this count on another piece?" : left > 0 ? `${left} more ${many(word, left)} after this one.` : null;
    return { kind: "complete", icon: "check", title: `${done.name} complete · ${repeatCountText(done.count, done.repeat_rows, word)}`, text,
      action: matched ? { label: "Undo match", does: "unmatch" } : targets.length ? { label: targets.length === 1 ? `Match ${targets[0].part_name}` : "Match…", does: "match" } : null };
  }
  const band = view.pending_checks[0];
  if (band) return { kind: "band", icon: "check", title: `${band.name} is finished`, text: band.count ? `Count is ${count(band.count)}? Confirm to close it.` : "Confirm the count to close it.", action: { label: "Confirm", does: "band" } };
  return upNextCue(view, word, left);
}

export function counterModel(view: CraftView): CounterModel {
  const part = view.active_part;
  const word: RowWord = part?.row_word === "round" ? "round" : "row";
  const { cue, measure: reachRow } = cueOf(view, word);
  if (!part || part.finished) {
    return { finished: true, word, eyebrow: "Finished", number: "✓", numberLabel: "Finished", of: null, bar: null, instruction: part ? "Section complete." : view.parts.length ? "All pieces finished." : "This project has no pieces yet.", long: false,
      stitches: null, needles: null, cue, measure: null, primary: { label: "Undo finish", does: "undo" }, minus: null, plus: null };
  }
  const facts = view.current_facts, measure = part.measure, section = part.section;
  const row = view.next_rows[0]?.row === part.current_row ? view.next_rows[0] : null;
  const side = sideText(facts?.side ?? null);
  const quarter = part.quarter > 0 ? `${["", "¼", "½", "¾"][part.quarter]} of this ${word} done` : null;
  const shaping = shapingLine(facts, word);
  const units = view.row_states.find((state) => state.row === part.current_row)?.units ?? null;
  const stitches = stitchesText(facts, units, part.stitch_count);
  const instruction = sentence(roundWords(facts) || row?.words || row?.text || (measure ? "Keep going until it measures." : `${Word(word)} ${section?.n ?? part.current_row}`));
  const done = view.place?.done ?? null;
  const shared = { finished: false, word, instruction, long: instruction.length > LONG_INSTRUCTION, stitches, needles: view.needles, cue, measure: reachRow, minus: done !== null && done > 0 ? done - 1 : null };
  if (measure) {
    const line = facts ? lineInRepeatText(facts, word) : measure.repeat_rows > 1 ? `${Word(word)} ${measure.row_in_repeat} of ${measure.repeat_rows}` : null;
    return { ...shared, eyebrow: repeatsLabel, number: String(measure.repeats), numberLabel: `${repeatsLabel} ${measure.repeats}`,
      of: joined([line, side, measure.past_estimate && pastEstimateText, quarter, shaping]) || null, bar: null,
      primary: { label: `Next ${word}`, does: "next" }, plus: done !== null ? done + 1 : null };
  }
  const n = section?.n ?? part.current_row, of = section?.of ?? part.total_rows;
  const last = section ? section.pos >= section.count : part.current_row >= part.total_rows;
  return { ...shared, eyebrow: joined([Word(word), side]), number: String(n), numberLabel: `${Word(word)} ${n} of ${of}`,
    of: joined([`of ${count(of)} ${many(word, of)}`, part.ridge !== null && `ridge ${part.ridge}`, quarter, shaping]), bar: section ? (section.pos - 1) / Math.max(1, section.count) : (n - 1) / Math.max(1, of),
    primary: { label: last ? `Finish ${word}` : `Next ${word}`, does: "next" }, plus: done !== null && !last ? done + 1 : null };
}

/** The footnote: "Ready when you are", "Just tapped", "Last tap · 12s ago", "Last tap · 3m ago" (the mock's), then hours and days. */
export function lastTapText(at: string | null | undefined, nowMs: number): string {
  if (!at) return "Ready when you are";
  const s = Math.max(0, Math.floor((nowMs - Date.parse(at)) / 1000));
  if (Number.isNaN(s)) return "Ready when you are";
  if (s < 5) return "Just tapped";
  if (s < 60) return `Last tap · ${s}s ago`;
  if (s < 3600) return `Last tap · ${Math.floor(s / 60)}m ago`;
  return s < 86_400 ? `Last tap · ${Math.floor(s / 3600)}h ago` : `Last tap · ${Math.floor(s / 86_400)}d ago`;
}

/** The timer's clock as the mock writes it: "18:38", "1:02:05". */
export function dayClockText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ""}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

/**
 * This project's time today in seconds: its saved sittings today plus the running one. A sitting is saved in whole
 * minutes, so right after a pause the total would jump by up to a minute; `carry` (seconds, from `carryAfter`) keeps the
 * number that was on the clock.
 */
export const dayClockSeconds = (todayMinutes: number, elapsedSeconds: number, carry = 0) => Math.max(0, todayMinutes * 60 + elapsedSeconds + carry);
/** The carry after a pause: what the clock showed less what is saved, only when that is a rounding (under a minute). */
export function carryAfter(shownSeconds: number, todayMinutesAfter: number): number {
  const over = Math.floor(shownSeconds) - todayMinutesAfter * 60;
  return Math.abs(over) < 60 ? over : 0;
}

/** How long a message stays in the footnote: 8.5 s with a button, 2.6 s without (the mock's), longer for a long sentence. */
export const noticeMs = (text: string, hasButton: boolean) => (hasButton ? UNDO_TOAST_MS : Math.min(10_000, Math.max(2600, text.length * 60)));

/**
 * Where a finished section leads, for the toast: "Top decreases · Round 1", "Hand · Start measuring", "Mitten 2 · Cuff · Round 1", "Last section complete".
 * With a step due first, the cue can't say what was finished yet, so the toast does: "Hand complete · Top decreases · Round 1".
 */
export function arrivalText(fresh: Pick<CraftView, "active_part" | "match_offer" | "due_checks">, fromPartId: string | null): string {
  const part = fresh.active_part;
  if (!part || part.finished) return "Last section complete";
  const at = part.measure ? (part.measure.done ? `${part.measure.repeats} repeats completed` : "Start measuring") : `${Word(part.row_word === "round" ? "round" : "row")} ${part.section?.n ?? part.current_row}`;
  return joined([fresh.match_offer?.side === "from" && fresh.due_checks.length > 0 && `${fresh.match_offer.name} complete`, fromPartId !== null && fromPartId !== part.id && part.name, part.section?.name && part.section.name !== part.name ? part.section.name : null, at]);
}
