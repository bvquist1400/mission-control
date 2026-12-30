"use client";
/**
 * Craft slice 4 step B: Edit section (mock-craft-v4-editor, Astra's drawing). The right pane on two columns, the whole
 * screen on a phone. It changes a section a piece already has: how it's worked, the stitches it starts with, how long it
 * goes, its repeat line by line and its shaping. Nothing is written before Preview, then Save; the database refuses a Save
 * over a section changed since, and then every field that differs is shown (Before, Saved now, Your draft). Listed rows'
 * words, and adding, removing, renaming or moving sections, stay where they are.
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, Words } from "@/components/craft/CraftChrome";
import { LineFace, LineForm, Stepper, lineSmall } from "@/components/craft/CraftRepeat";
import type { Send } from "@/components/craft/CraftSheets";
import type { RowWord } from "@/lib/craft/actions";
import { measureTitle } from "@/lib/craft/counter-view";
import { lengthWords, saidLength, wordsToSave, writtenWords } from "@/lib/craft/measure-words";
import { stepWords } from "@/lib/craft/label";
import { ownName, repeatCountText, sideText } from "@/lib/craft/measured";
import {
  REPEAT_LINES_MAX, SHAPING_STEPS_MAX, MEASURE_TEXT_MAX, changeText, changesBetween, draftProblem, keepWordsOnly, previewFacts, rebase, sameField, settled, shapingRounds, stitchName,
  type RepeatLine, type ShapingStep, type Side, type Structure, type StructureField,
} from "@/lib/craft/section-edit";
import "./craft-edit.css";

/** craft_section's `read`, with what the route adds (the piece's stitch count and the side carried in). */
export interface SectionRead {
  segment_id: string; part_id: string; part_name: string; name: string; structure: Structure; fingerprint: string;
  facts: { done: number; rows: number; reached_at: string | null; reached_count: number | null };
  part_stitches: number | null; carried_side: Side | null;
}
/** What Undo needs, for as long as the screen is open: the structure before, and where the section stood after Save. */
export interface SavedSection { segmentId: string; before: Structure; fingerprint: string; done: number }

type View =
  | { name: "edit" } | { name: "basics" } | { name: "measure" } | { name: "line"; index: number } | { name: "step"; index: number }
  | { name: "preview" } | { name: "changed"; base: SectionRead; saved: SectionRead } | { name: "gone" };

const Word = (word: RowWord) => (word === "round" ? "Round" : "Row");
const many = (word: RowWord, n: number) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const howText = (s: Structure) => `${Word(s.row_word)}s · ${s.flat ? "Flat" : "In the round"}${s.flat ? ` · ${sideText(s.start_side) ?? "Carry on"}` : ""}`;
const stitchesText = (n: number | null) => (n === null ? "Stitches at the start not given" : `${n.toLocaleString("en-US")} stitches at the start`);
const lengthText = (s: Structure) => (s.measure_amount !== null ? `${s.measure_amount} ${s.measure_unit ?? "in"}` : "No length given");
const estimateText = (s: Structure) => (s.estimate_repeats ? `About ${repeatCountText(s.estimate_repeats, 1, s.row_word)}` : "No estimate");
const stepTitle = (step: ShapingStep, word: RowWord) => `Every ${step.every_rows === 1 ? word : `${step.every_rows} ${word}s`} · ${step.times} ${step.times === 1 ? "time" : "times"}`;
const lineDesc = (line: RepeatLine | undefined) => (line ? [stitchName(line.stitch_type), line.words, changeText(line.stitch_change)].filter(Boolean).join(" · ") : "");
const stepDesc = (step: ShapingStep | undefined, word: RowWord) => (step ? [stepTitle(step, word), step.first_at !== null ? `first on ${word} ${step.first_at}` : "", step.words ?? "", changeText(step.stitch_change)].filter(Boolean).join(" · ") : "");

/** Where to measure as the knitter wrote it, without the mark a set length can leave on it; typed back to the same, it is unchanged. */
const whereText = (s: Structure) => writtenWords(s.measure_text ?? "").words;
const withWhere = (s: Structure, typed: string, saved: Structure): Structure => ({ ...s, measure_text: typed === whereText(saved) ? saved.measure_text : typed || null });
/** The words as they will read once this draft is saved. */
function draftLength(s: Structure, saved: Structure): string | null {
  const unit = s.measure_unit ?? "in";
  return lengthWords(wordsToSave(saved, { ...s, measure_unit: unit }), s.measure_amount, unit);
}

/** The counter's measuring words for a section as saved ("Measure 8 in"), and for this draft once it is. Undo's words go back as they were. */
const cueWords = (s: Structure) => measureTitle(saidLength(s.measure_text, s.measure_amount, s.measure_unit));
const draftCue = (s: Structure, saved: Structure, undo: boolean) => {
  const measure_unit = s.measure_unit ?? (s.measure_amount === null ? null : "in");
  return cueWords({ ...s, measure_unit, measure_text: undo ? s.measure_text : wordsToSave(saved, { ...s, measure_unit }) });
};

/** A field's value as Before / Saved now / Your draft and Pattern changes say it. */
function fieldText(s: Structure, field: StructureField): string {
  switch (field) {
    case "row_word": return `${Word(s.row_word)}s`;
    case "flat": return s.flat ? "Flat" : "In the round";
    case "start_side": return sideText(s.start_side) ?? "Carry on";
    case "start_stitches": return s.start_stitches === null ? "Not given" : String(s.start_stitches);
    // A length is never said without its unit: 10 in and 25 cm are different lengths, not "10 → 25".
    case "measure_amount": return s.measure_amount === null ? "Not given" : [s.measure_amount, s.measure_unit].filter((part) => part !== null).join(" ");
    case "measure_unit": return s.measure_unit ?? "Not given";
    case "measure_text": return whereText(s) || "Not given";
    case "estimate_repeats": return estimateText(s);
    case "repeat_rows": return many(s.row_word, s.repeat_rows);
    case "kind": return s.kind === "measured" ? "Until it measures" : "Listed";
    case "lines": return s.lines.map((line, i) => `${i + 1}. ${lineDesc(line)}`).join("  ") || "None";
    case "steps": return s.steps.map((step, i) => `${i + 1}. ${stepDesc(step, s.row_word)}`).join("  ") || "None";
  }
}
/** The unit is part of the length: a changed unit is a changed Length, said once ("10 in → 10 cm"). Alone only where no length is given. */
const asLengths = (fields: StructureField[], ...sides: Structure[]) => (sides.every((s) => s.measure_amount === null) ? fields
  : [...new Set(fields.map((field) => (field === "measure_unit" ? "measure_amount" : field)))]);
const FIELD_NAMES: Record<StructureField, string> = {
  row_word: "Count by", flat: "How you work", start_side: "First row", start_stitches: "Stitches at the start", measure_amount: "Length", measure_unit: "Unit",
  measure_text: "Where to measure", estimate_repeats: "About how many repeats", repeat_rows: "Repeat length", kind: "Kind", lines: "The repeat", steps: "Shaping",
};

export interface EditSectionProps {
  segmentId: string; projectId: string; projectName: string; partCount: number; send: Send;
  onClose: () => void; onSaved: (saved: SavedSection | null) => void;
  /** Convert this project…, for a section that lists its rows. */
  onConvert?: () => void; canSwitchBack?: boolean;
  /** The message's Undo: the same screen, showing the way back. */
  undo?: SavedSection;
  /** For server rendering in tests and screenshots. */
  initial?: { read: SectionRead; draft?: Structure; view?: View; canConvert?: boolean };
}

export function EditSection({ segmentId, projectId, projectName, partCount, send, onClose, onSaved, onConvert, canSwitchBack, undo, initial }: EditSectionProps) {
  const [read, setRead] = useState<SectionRead | null>(initial?.read ?? null);
  const [draft, setDraft] = useState<Structure | null>(initial?.draft ?? initial?.read.structure ?? null);
  const [view, setView] = useState<View>(initial?.view ?? { name: "edit" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fold, setFold] = useState(false);
  // Whether Convert can take this listed section (it needs a measuring step after its rows).
  const [canConvert, setCanConvert] = useState(initial?.canConvert ?? false);
  // The one row, step or field group open: a copy, taken into the draft by Done.
  const [item, setItem] = useState<Structure | null>(initial?.draft ?? initial?.read.structure ?? null);
  const body = useRef<HTMLDivElement>(null);
  const screen = `${view.name}${"index" in view ? view.index : ""}`;
  useEffect(() => { body.current?.focus({ preventScroll: true }); if (body.current) body.current.scrollTop = 0; }, [screen]);

  const fetchRead = useCallback(async (): Promise<SectionRead | null> => {
    const reply = await send("section", { action: "read", segment_id: segmentId });
    if (!reply.ok) { setError(reply.error ?? "Not loaded. Try again."); return null; }
    return reply.body?.result as SectionRead;
  }, [send, segmentId]);

  async function preview(next: Structure, base: SectionRead) {
    setError(null);
    const after = settled(next);
    if (refusedShape(after, base)) return;
    const problem = draftProblem(after, after.row_word);
    if (problem) { setError(problem); return; }
    const changes = changesBetween(base.structure, after);
    setDraft(after);
    if (!Object.keys(changes).length) { setView({ name: "preview" }); return; }
    setBusy(true);
    const reply = await send("section", { action: "preview", segment_id: segmentId, changes, ...(undo ? { undo: true } : {}) });
    setBusy(false);
    if (!reply.ok) { setError(reply.error ?? "Not loaded. Try again."); return; }
    if ((reply.body?.result as { fingerprint?: string } | undefined)?.fingerprint !== base.fingerprint) { await changedSince(after, base); return; }
    setView({ name: "preview" });
  }

  /** A reached section takes words only. */
  function wordsOnly(mine: Structure, base: Structure) {
    const kept = keepWordsOnly(base, mine, base);
    const left = kept.dropped.map((field) => FIELD_NAMES[field].toLowerCase()).join(", ");
    return { draft: kept.draft, left: left ? ` Not kept: ${left}.` : "" };
  }
  /** Checked again before Preview and Save: anything but words in a reached section's draft is taken out, and said. */
  function refusedShape(mine: Structure, base: SectionRead): boolean {
    if (!base.facts.reached_at) return false;
    const kept = wordsOnly(mine, base.structure);
    if (!kept.left) return false;
    setDraft(kept.draft); setItem(kept.draft); setView({ name: "edit" });
    setError(`This section is marked reached, so only its words can change.${kept.left}`);
    return true;
  }

  /** The section is not as it was read. What differs is shown; what only the counter changed is taken silently. */
  async function changedSince(mine: Structure, base: SectionRead) {
    setBusy(true);
    const saved = await fetchRead();
    setBusy(false);
    if (!saved) return;
    if (undo) { setView({ name: "gone" }); return; }
    // Marked reached meanwhile: his words go on from what he started with; the rest of his draft is left out.
    const kept = saved.facts.reached_at && !base.facts.reached_at ? wordsOnly(mine, base.structure) : null;
    const next = kept?.draft ?? mine;
    const said = kept ? `This section was marked reached on another screen, so only its words can change now.${kept.left}` : null;
    if (kept) { setDraft(next); setItem(next); }
    const { changed } = rebase(base.structure, saved.structure, next);
    setRead(saved);
    if (!changed.length) { setError(said ?? "Your count changed on another screen. Preview again."); setView({ name: "edit" }); return; }
    setError(said);
    setView({ name: "changed", base, saved });
  }

  const loaded = useRef(Boolean(initial));
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void (async () => {
      const fresh = await fetchRead();
      if (!fresh) return;
      setRead(fresh); setDraft(fresh.structure); setItem(fresh.structure);
      if (!undo) return;
      if (fresh.fingerprint !== undo.fingerprint || fresh.facts.done !== undo.done) { setView({ name: "gone" }); return; }
      await preview(undo.before, fresh);
    })();
  });

  const convertible = Boolean(onConvert && read && !read.facts.reached_at && read.structure.kind !== "measured" && read.facts.rows > read.facts.done);
  const asked = useRef(Boolean(initial));
  useEffect(() => {
    if (!convertible || asked.current) return;
    asked.current = true;
    void send("convert", { action: "preview" }).then((reply) => {
      const sections = (reply.body?.result as { sections?: { segment_id?: string | null; offered?: boolean }[] } | undefined)?.sections;
      setCanConvert(Boolean(reply.ok && sections?.some((entry) => entry.segment_id === segmentId && entry.offered)));
    });
  }, [convertible, segmentId, send]);

  async function save() {
    if (!read || !draft || refusedShape(draft, read)) return;
    const changes = changesBetween(read.structure, draft);
    setBusy(true); setError(null);
    const reply = await send("section", { action: "commit", segment_id: segmentId, changes, fingerprint: read.fingerprint, done: read.facts.done, ...(undo ? { undo: true } : {}) });
    if (reply.status === 409 && reply.body?.reason === "stale") { setBusy(false); await changedSince(draft, read); return; }
    if (!reply.ok) { setBusy(false); setError(reply.error ?? "Not saved. Try again."); return; }
    if (undo) { onSaved(null); return; }
    // Where the section stands now, so Undo can tell whether anything changed since. Undo is offered only while that is
    // still exactly what this Save wrote: another screen's edit in between is not taken for ours.
    const wrote = reply.body?.result as { after?: Structure; facts?: { done: number } } | undefined;
    const after = await fetchRead();
    const ours = Boolean(after && wrote?.after && wrote.facts && !Object.keys(changesBetween(wrote.after, after.structure)).length && after.facts.done === wrote.facts.done);
    onSaved(after && ours ? { segmentId, before: read.structure, fingerprint: after.fingerprint, done: after.facts.done } : null);
  }

  const title = view.name === "preview" ? "Preview changes" : view.name === "changed" ? "Review changes" : view.name === "basics" ? "How it’s worked"
    : view.name === "measure" ? "Measurement" : view.name === "line" ? "Edit repeat" : view.name === "step" ? "Edit shaping" : "Edit section";
  const back = () => { setError(null); if (view.name === "edit" || view.name === "gone" || (undo && view.name === "preview")) onClose(); else setView({ name: "edit" }); };
  const open = (next: View, from: Structure = draft as Structure) => { setError(null); setItem(from); setView(next); };

  let content: ReactNode = null, foot: ReactNode = null;
  const action = (label: ReactNode, onClick: () => void, disabled?: boolean) => <button type="button" className="ce-primary" onClick={onClick} disabled={busy || disabled} aria-busy={busy || undefined}>{label}</button>;
  const quiet = (label: string, onClick: () => void) => <button type="button" className="ce-text" onClick={onClick} disabled={busy}>{label}</button>;

  if (!read || !draft || !item) {
    content = <p className="ce-sub" role="status">{error ? "" : "Loading…"}</p>;
    foot = <>{quiet("Cancel", onClose)}{error ? action("Try again", () => { setError(null); void fetchRead().then((fresh) => { if (fresh) { setRead(fresh); setDraft(fresh.structure); setItem(fresh.structure); } }); }) : <span />}</>;
  } else if (view.name === "gone") {
    content = <><Hero eyebrow={projectName} title={ownName(read.name, read.part_name)} /><div className="ce-feature" role="status"><h3>Not undone</h3><p>This section or your count changed after you saved. Nothing was changed.</p></div></>;
    foot = <>{quiet("Close", onClose)}<span /></>;
  } else {
    const word: RowWord = draft.row_word;
    const reached = Boolean(read.facts.reached_at);
    const name = ownName(read.name, read.part_name);
    const eyebrow = partCount > 1 ? `${projectName} · ${read.part_name}` : projectName;
    const measured = draft.kind === "measured";
    const hero = <Hero eyebrow={eyebrow} title={name} />;

    if (view.name === "edit") {
      const basics = (
        <button type="button" className="ce-line ce-basics" onClick={() => open({ name: "basics" })}>
          <span className="ce-line-words">{howText(draft)}<small>{stitchesText(draft.start_stitches ?? read.part_stitches)}</small></span><Icon name="pen" />
        </button>
      );
      const addStep = draft.steps.length < SHAPING_STEPS_MAX && (
        <button type="button" className="ce-text ce-add" onClick={() => open({ name: "step", index: draft.steps.length }, { ...draft, steps: [...draft.steps, { every_rows: 8, times: 1, first_at: null, words: "", stitch_change: -2 }] })}>
          <Icon name="plus" />Add step
        </button>
      );
      const shaping = (
        <section className="ce-group" aria-label="Shaping">
          <h3>Shaping</h3>
          <ol className="ce-lines">
            {draft.steps.map((step, i) => (
              <li key={i}><button type="button" className="ce-line" onClick={() => open({ name: "step", index: i })}>
                <LineFace number={i + 1} title={stepTitle(step, word)} small={changeText(step.stitch_change)} />
              </button></li>
            ))}
          </ol>
          {addStep}
        </section>
      );
      const measure = (
        <section className="ce-group" aria-label="Until it measures">
          <h3>Until it measures</h3>
          <button type="button" className="ce-line" onClick={() => open({ name: "measure" })}>
            <span className="ce-line-words">{draft.measure_amount !== null ? lengthText(draft) : draft.measure_text ? stepWords(whereText(draft)) : "No length given"}
              <small><Words text={[draft.measure_amount !== null && draft.measure_text ? stepWords(draftLength(draft, read.structure)!) : null, estimateText(draft)].filter(Boolean).join(" · ")} /></small></span>
            <Icon name="pen" />
          </button>
        </section>
      );
      const repeat = (
        <section className="ce-group" aria-label="The repeat">
          <div className="ce-head"><h3>The repeat</h3><small>{many(word, draft.lines.length)}</small></div>
          <ol className="ce-lines">
            {draft.lines.map((line, i) => (
              <li key={i}><button type="button" className="ce-line" onClick={() => open({ name: "line", index: i })}>
                <LineFace number={i + 1} title={line.words} small={lineSmall(line)} />
              </button></li>
            ))}
          </ol>
          {draft.lines.length < REPEAT_LINES_MAX && (
            <button type="button" className="ce-text ce-add" onClick={() => open({ name: "line", index: draft.lines.length }, { ...draft, lines: [...draft.lines, { words: "", stitch_type: draft.lines[draft.lines.length - 1]?.stitch_type ?? null, stitch_change: 0 }] })}>
              <Icon name="plus" />Add {word}
            </button>
          )}
        </section>
      );
      content = reached ? (
        <>
          {hero}
          <div className="ce-feature"><h3><Icon name="check" />Reached at {repeatCountText(read.facts.reached_count ?? read.facts.done, draft.repeat_rows, word)}</h3>
            <p>You can correct the words. Your count and the shape of this section stay as they are.</p></div>
          <label className="ce-field">Where to measure<input value={whereText(draft)} maxLength={MEASURE_TEXT_MAX} onChange={(event) => setDraft(withWhere(draft, event.target.value, read.structure))} /></label>
          {draft.lines.map((line, i) => (
            <label key={i} className="ce-field">{draft.lines.length > 1 ? `${Word(word)} ${i + 1} instructions` : `${Word(word)} instructions`}
              <textarea rows={3} value={line.words} onChange={(event) => setDraft({ ...draft, lines: draft.lines.map((entry, at) => (at === i ? { ...entry, words: event.target.value } : entry)) })} />
            </label>
          ))}
        </>
      ) : measured ? (
        <>
          {hero}{basics}
          {draft.steps.length > 0 ? <>{shaping}{measure}{repeat}</> : (
            <>
              {measure}{repeat}
              <div className="ce-group">
                <button type="button" className="ce-plain" aria-expanded={fold} onClick={() => setFold(!fold)}>Shaping<Icon name={fold ? "down" : "right"} /></button>
                {fold && addStep}
              </div>
            </>
          )}
          {canSwitchBack && <p className="ce-sub ce-group">To list every {word} again, use Switch back in the ⋯ menu.</p>}
        </>
      ) : (
        <>
          {hero}{basics}
          {draft.steps.length > 0 && shaping}
          <section className="ce-group" aria-label="Listed length">
            <h3>Fixed length</h3>
            <p className="ce-pair"><span>{name}</span><b>{many(word, read.facts.rows)}</b></p>
            <p className="ce-sub">Edit individual {word}s on the project page.</p>
            <Link className="ce-text ce-add" href={`/projects/${projectId}`}><Icon name="book" />View listed {word}s</Link>
            {convertible && canConvert && <button type="button" className="ce-text ce-add" onClick={onConvert}><Icon name="ruler" />Count repeats instead (Convert)</button>}
          </section>
        </>
      );
      foot = <>{quiet("Cancel", onClose)}{action(<>Preview<Icon name="next" /></>, () => { void preview(draft, read); })}</>;
    } else if (view.name === "basics" || view.name === "measure" || view.name === "line" || view.name === "step") {
      const done = () => {
        const problem = view.name === "line" && !item.lines[view.index]?.words.trim() ? `Enter the ${word}'s words.` : draftProblem({ ...item, lines: item.lines.filter((line) => line.words.trim()) }, item.row_word);
        if (problem) { setError(problem); return; }
        setError(null); setDraft(settled(item)); setView({ name: "edit" });
      };
      if (view.name === "basics") {
        content = (
          <>
            {hero}
            <Seg label="Count by" options={[["row", "Row"], ["round", "Round"]]} value={item.row_word} onPick={(value) => setItem({ ...item, row_word: value as RowWord })} />
            <Seg label="How you work" options={[["flat", "Flat"], ["round", "In the round"]]} value={item.flat ? "flat" : "round"} onPick={(value) => setItem({ ...item, flat: value === "flat" })} />
            {item.flat && (
              <>
                <Seg label={`First ${item.row_word}`} options={[["rs", "Right side"], ["ws", "Wrong side"], ["", "Carry on"]]} value={item.start_side ?? ""} onPick={(value) => setItem({ ...item, start_side: (value || null) as Side | null })} />
                <p className="ce-sub">Carry on follows the last flat row of the section before.</p>
              </>
            )}
            <Stepper label="Stitches at the start" min={1} max={100000} value={item.start_stitches ?? read.part_stitches ?? Number.NaN} onChange={(value) => setItem({ ...item, start_stitches: value })} />
          </>
        );
      } else if (view.name === "measure") {
        content = (
          <>
            {hero}
            <NumberField label="Until it measures" decimal value={item.measure_amount} onChange={(value) => setItem({ ...item, measure_amount: value, measure_unit: value === null ? item.measure_unit : item.measure_unit ?? "in" })} />
            <Seg label="Unit" options={[["in", "in"], ["cm", "cm"]]} value={item.measure_unit ?? "in"} onPick={(value) => setItem({ ...item, measure_unit: value as "in" | "cm" })} />
            <label className="ce-field">Where to measure<input value={whereText(item)} maxLength={MEASURE_TEXT_MAX} onChange={(event) => setItem(withWhere(item, event.target.value, read.structure))} /></label>
            <NumberField label="About how many repeats (optional)" value={item.estimate_repeats} onChange={(value) => setItem({ ...item, estimate_repeats: value })} />
            <p className="ce-sub">The estimate helps Pace. You decide when to mark this section reached.</p>
          </>
        );
      } else if (view.name === "line") {
        const i = view.index, line = item.lines[i];
        content = line ? (
          <>
            <Hero eyebrow={`${name} · Repeat`} title={`${Word(word)} ${i + 1}`} note={i < draft.lines.length ? `of ${draft.lines.length}` : null} />
            <LineForm key={i} word={word} line={line} onChange={(next) => setItem({ ...item, lines: item.lines.map((entry, at) => (at === i ? next : entry)) })} />
            {i < draft.lines.length && draft.lines.length > 1 && <button type="button" className="ce-text ce-wide" onClick={() => { setDraft(settled({ ...draft, lines: draft.lines.filter((_, at) => at !== i) })); setView({ name: "edit" }); }}>Remove this {word}</button>}
          </>
        ) : null;
      } else {
        const i = view.index, step = item.steps[i];
        const set = (next: ShapingStep) => setItem({ ...item, steps: item.steps.map((entry, at) => (at === i ? next : entry)) });
        const rounds = step && Number.isInteger(step.every_rows) && Number.isInteger(step.times) && step.every_rows > 0 && step.times > 0
          ? shapingRounds(item.steps.slice(0, i + 1)).filter((entry) => entry.step === i + 1).map((entry) => entry.round) : [];
        const kind = (step?.stitch_change ?? 0) > 0 ? "increase" : (step?.stitch_change ?? 0) < 0 ? "decrease" : "shaping";
        content = step ? (
          <>
            <Hero eyebrow={`${name} · Shaping`} title={`Step ${i + 1}`} note={i < draft.steps.length ? `of ${draft.steps.length}` : null} />
            <NumberField label={`Every (${word}s)`} value={step.every_rows} onChange={(value) => set({ ...step, every_rows: value ?? Number.NaN })} />
            <NumberField label="How many times" value={step.times} onChange={(value) => set({ ...step, times: value ?? Number.NaN })} />
            <NumberField label={`First ${kind} on ${word} (optional)`} value={step.first_at} onChange={(value) => set({ ...step, first_at: value })} />
            <p className="ce-sub" role="status">{rounds.length ? `${Word(word)}${rounds.length === 1 ? "" : "s"} ${rounds.slice(0, 8).join(", ")}${rounds.length > 8 ? "…" : ""} of this section.` : ""}{step.first_at === null ? "" : ` The first is counted from ${i ? "the end of the step before" : "the section's start"}.`}</p>
            <label className="ce-field">What to do<textarea rows={3} maxLength={500} value={step.words ?? ""} onChange={(event) => set({ ...step, words: event.target.value || null })} /></label>
            <Stepper label="Stitches added or taken off" value={step.stitch_change} onChange={(value) => set({ ...step, stitch_change: value })} />
            {Number.isFinite(step.stitch_change) && <p className="ce-sub">{changeText(step.stitch_change)} on each of these {word}s.</p>}
            {i < draft.steps.length && <button type="button" className="ce-text ce-wide" onClick={() => { setDraft({ ...draft, steps: draft.steps.filter((_, at) => at !== i) }); setView({ name: "edit" }); }}>Remove this step</button>}
          </>
        ) : null;
      }
      foot = <>{quiet("Cancel", () => { setError(null); setView({ name: "edit" }); })}{action("Done", done)}</>;
    } else if (view.name === "preview") {
      const before = read.structure, after = settled(draft);
      const context = { carried: read.carried_side, partStitches: read.part_stitches, reached };
      const a = previewFacts(before, read.facts.done, context), b = previewFacts(after, read.facts.done, context);
      const diff = (x: string, y: string) => (x === y ? y : `${x} → ${y}`);
      const moved = after.kind === "measured" && !reached && a.repeats !== b.repeats;
      const changes = Object.keys(changesBetween(before, after)).length;
      const nextShaping = (facts: typeof a, s: Structure) => !facts.shaping ? "None" : !facts.shaping.next ? "All done"
        : `${facts.shaping.next.change > 0 ? "Increase" : facts.shaping.next.change < 0 ? "Decrease" : "Shaping"} on ${s.row_word} ${facts.shaping.next.round} · ${facts.shaping.done} of ${facts.shaping.total} done`;
      const changed: [string, string, string][] = [];
      const differ = (["row_word", "flat", "start_side", "start_stitches", "measure_amount", "measure_unit", "measure_text", "estimate_repeats"] as const).filter((field) => !sameField(before, after, field));
      for (const field of asLengths(differ, before, after)) {
        if (field === "measure_text" && fieldText(before, field) === fieldText(after, field)) continue;
        if (field !== "start_side" || after.flat) changed.push([FIELD_NAMES[field], fieldText(before, field), fieldText(after, field)]);
      }
      for (let i = 0; i < Math.max(before.lines.length, after.lines.length); i += 1) {
        const x = lineDesc(before.lines[i]), y = lineDesc(after.lines[i]);
        if (x !== y) changed.push([`${Word(after.row_word)} ${i + 1}`, x || "None", y || "Removed"]);
      }
      for (let i = 0; i < Math.max(before.steps.length, after.steps.length); i += 1) {
        const x = stepDesc(before.steps[i], before.row_word), y = stepDesc(after.steps[i], after.row_word);
        if (x !== y) changed.push([`Step ${i + 1}`, x || "None", y || "Removed"]);
      }
      content = (
        <>
          {hero}
          {undo && <p className="ce-sub" role="status">This puts the section back as it was before you saved.</p>}
          {moved && (
            <div className="ce-feature"><b>Repeats completed</b>
              <p className="ce-big">{a.repeats}<Icon name="next" /><span className="ce-sr"> becomes </span>{b.repeats}</p>
              {a.of !== b.of && <p>The repeat is now {many(after.row_word, after.repeat_rows)} long.</p>}
            </div>
          )}
          {read.facts.done > 0 && <p className="ce-good"><Icon name="check" />{read.facts.done === 1 ? `The 1 ${after.row_word} you finished stays counted.` : `All ${many(after.row_word, read.facts.done)} you finished stay counted.`}</p>}
          <section className="ce-group" aria-label="On the counter">
            <h3>On the counter</h3>
            {after.kind === "measured" && !reached && !moved && <Pair label="Repeats" value={String(b.repeats)} />}
            {after.kind === "measured" && !reached && (a.of > 1 || b.of > 1 || b.extra > 0) && <Pair label="Next" value={diff(`${Word(before.row_word)} ${a.line} of ${Math.max(a.of, 1)}`, `${Word(after.row_word)} ${b.line} of ${Math.max(b.of, 1)}`)} />}
            {(a.side || b.side) && !reached && <Pair label="Side" value={diff(sideText(a.side) ?? "In the round", sideText(b.side) ?? "In the round")} />}
            {(a.stitches !== null || b.stitches !== null) && <Pair label="Stitches" value={diff(a.stitches === null ? "Not given" : String(a.stitches), b.stitches === null ? "Not given" : String(b.stitches))} />}
            {!reached && <Pair label="Instruction" value={b.instruction ?? "The listed words"} />}
            {(a.shaping || b.shaping) && !reached && <Pair label="Shaping" value={diff(nextShaping(a, before), nextShaping(b, after))} />}
            {after.kind === "measured" && !reached && <Pair label="Length" value={cueWords(before)} next={draftCue(after, before, Boolean(undo))} />}
          </section>
          {changed.length > 0 && (
            <section className="ce-group" aria-label="Pattern changes">
              <h3>Pattern changes</h3>
              {changed.map(([label, x, y]) => <Pair key={label} label={label} value={diff(x, y)} />)}
            </section>
          )}
          <p className="ce-sub">{changes ? (undo ? "Nothing changes until you tap Undo changes." : "Nothing changes until you save.") : "You haven’t changed anything."}</p>
        </>
      );
      foot = <>{quiet(undo ? "Keep the change" : "Back to edit", undo ? onClose : () => { setError(null); setView({ name: "edit" }); })}{action(busy ? "Saving…" : undo ? "Undo changes" : "Save", () => { void save(); }, !changes)}</>;
    } else {
      const { base, saved } = view;
      const { changed, clashes, merged } = rebase(base.structure, saved.structure, draft);
      const fields = asLengths(changed, base.structure, saved.structure, draft).filter((field) => (field !== "repeat_rows" || !changed.includes("lines")) && (field !== "measure_text" || fieldText(base.structure, field) !== fieldText(saved.structure, field)));
      const take = (mine: boolean) => { const next = merged(mine); setDraft(next); setItem(next); void preview(next, saved); };
      content = (
        <>
          {hero}
          <div className="ce-feature" role="status"><h3>This section changed</h3><p>It was changed on another screen. Your draft is still here.</p></div>
          {fields.map((field) => (
            <section key={field} className="ce-group" aria-label={FIELD_NAMES[field]}>
              <h3>{FIELD_NAMES[field]}</h3>
              <Pair label="Before" value={fieldText(base.structure, field)} />
              <Pair label="Saved now" value={fieldText(saved.structure, field)} />
              <Pair label="Your draft" value={fieldText(draft, field)} />
            </section>
          ))}
          <p className="ce-sub">{clashes.length ? "Choose which to keep for your next preview. Everything else stays as you typed it." : "Your changes are kept beside the saved ones."}</p>
        </>
      );
      foot = clashes.length
        ? <>{quiet("Use saved", () => take(false))}{action("Preview mine", () => take(true))}</>
        : <>{quiet("Back to edit", () => { setDraft(merged(true)); setView({ name: "edit" }); })}{action("Preview", () => take(true))}</>;
    }
  }

  return (
    <section className="ce" aria-label={title}>
      <div className="ce-top">
        <button type="button" className="ce-ico" onClick={back} aria-label="Back" disabled={busy}><Icon name="back" /></button>
        <h2>{title}</h2>
      </div>
      <div className="ce-body" ref={body} tabIndex={-1}>
        {content}
        {error && <p className="ce-error" role="alert">{error}</p>}
      </div>
      <div className="ce-foot">{foot}</div>
    </section>
  );
}

function Hero({ eyebrow, title, note }: { eyebrow: string; title: string; note?: string | null }) {
  return (
    <div className="ce-hero">
      <div><p className="ce-eyebrow">{eyebrow}</p><p className="ce-title">{title}</p></div>
      {note && <span className="ce-sub">{note}</span>}
    </div>
  );
}
/** `next`: what the value becomes, each side kept whole on its line where it fits ("Measure 8 in → Measure 10 in"). */
const Pair = ({ label, value, next = value }: { label: string; value: string; next?: string }) => (
  <p className="ce-pair"><span>{label}</span><b>{next === value ? <Words text={value} /> : <><i className="ce-side">{value}</i> → <i className="ce-side">{next}</i></>}</b></p>
);

function Seg({ label, options, value, onPick }: { label: string; options: [string, string][]; value: string; onPick: (value: string) => void }) {
  return (
    <div className="ce-field">
      <span className="ce-legend">{label}</span>
      <div role="group" aria-label={label} className="ce-seg">
        {options.map(([key, text]) => <button key={key} type="button" aria-pressed={value === key} onClick={() => onPick(key)}>{text}</button>)}
      </div>
    </div>
  );
}

/** A number that may be left empty; what is typed stays as typed (NaN reads as "not a number yet"). */
function NumberField({ label, value, onChange, decimal }: { label: string; value: number | null; onChange: (value: number | null) => void; decimal?: boolean }) {
  const [typed, setTyped] = useState(value === null || !Number.isFinite(value) ? "" : String(value));
  return (
    <label className="ce-field">{label}
      <input inputMode={decimal ? "decimal" : "numeric"} value={typed} onChange={(event) => {
        const text = event.target.value;
        setTyped(text);
        const clean = text.trim().replace(",", ".");
        onChange(clean === "" ? null : (decimal ? /^\d*\.?\d+$|^\d+\.$/ : /^\d+$/).test(clean) ? Number(clean) : Number.NaN);
      }} />
    </label>
  );
}
