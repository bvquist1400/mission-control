"use client";
/**
 * The craft screen's sheets (S2): Log sitting, Undo rows, Fix count, band close, Change total, a note, the timer's
 * fixes, the timer conflict and the new-day question. Each shows what it will change before saving, saves through
 * the screen's `send` (one 073 call; the reply carries the fresh view), and Enter saves (a form submit).
 * Craft estimates E3: Add rows, for a sitting saved with time but no rows.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Input, Select } from "@/components/ui/Field";
import type { CraftCounterChange, CraftView } from "@/lib/craft";
import type { CraftEstimate } from "@/lib/craft/estimate";
import { RIP_CHOICES, checkBeforeText, earlierStepsText, partRowsOf, trailingStepsOf } from "@/lib/craft";
import {
  CRAFT_MAX_ROWS, SITTING_MAX_MINUTES, clockText, fixCountPlan, frogBody, frogPlan, keepsText, logSittingBody, logSittingDefaults, minutesText,
  newIdempotencyKey, partwayDefault, partwayRow, quarterText, retakeLogForm, setTotalPlan, setTotalRefusalText, sheetChangeText,
  sheetFactsOf, sittingCountText, sittingPlan, sittingSummary, timerMinutes, undoChoices, wordTitle, type LogForm, type RowWord, type SheetFacts,
  addRowsBody, addRowsDefaultPart, addRowsDefaults, addRowsPlan, addRowsRefusal, addRowsSummary, addRowsTarget, sittingChoiceText, type SittingChoice,
  raiseDefaults, raiseSummary, rowLabelOf, namedPlaceText, namedPlaceShort, namedRowText, namedRowsText, namedRowsShort, isLongSection, stripSection, type OtherPartRows, type RowNames,
} from "@/lib/craft/actions";
import {
  measureWords, reachPreviewLines, relabelCommitOutcome, relabelFixPairs, relabelKeepLine, relabelWhyNot, undoRefusalText,
  type ReachPlan, type RelabelAction, type RelabelChoice, type RelabelPlan, type RelabelSection,
} from "@/lib/craft/counter";
import { counterRefusalText, fixCountSectionText } from "@/lib/craft/measured";

export type Send = (kind: "row" | "timer" | "sittings" | "total" | "notes" | "frog" | "check" | "part" | "sitting-rows" | "reach" | "relabel"
  | "reached" | "convert" | "switch-back" | "raise-undo", body: Record<string, unknown>, method?: "POST" | "DELETE") => Promise<SendReply>;
export interface SendReply { ok: boolean; status: number | null; body: Record<string, unknown> | null; error: string | null }
type Part = NonNullable<CraftView["active_part"]>;

function Sheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  return <Modal open={open} onClose={onClose} title={title}><div className="craft-sheet">{children}</div></Modal>;
}
function Actions({ busy, onCancel, saveLabel, disabled }: { busy: boolean; onCancel: () => void; saveLabel: string; disabled?: boolean }) {
  return (
    <div className="craft-sheet-actions">
      <Button type="button" variant="secondary" size="lg" onClick={onCancel} disabled={busy}>Cancel</Button>
      <Button type="submit" variant="primary" size="lg" disabled={busy || disabled} aria-busy={busy || undefined}>{busy ? "Saving…" : saveLabel}</Button>
    </div>
  );
}
function ErrorLine({ text }: { text: string | null }) {
  return text ? <p className="craft-sheet-error" role="alert">{text}</p> : null;
}
/**
 * The sheet's foot, sticky at the bottom of the sheet (FR1, Fable: at 360 px the "Saves…" line sat
 * out of view above Save): the changed-underneath line, what Save will do, a failure, then the buttons.
 */
function Foot({ changed, hint, summary, summaryWarn, error, ...actions }: { changed: string | null; hint?: string | null; summary: ReactNode; summaryWarn?: boolean; error: string | null;
  busy: boolean; onCancel: () => void; saveLabel: string; disabled?: boolean }) {
  return (
    <div className="craft-sheet-foot">
      {changed && <p className="craft-sheet-warn craft-sheet-changed" role="status">{changed}</p>}
      {hint && <p className="craft-sheet-hint craft-rip-after">{hint}</p>}
      {summary !== null && summary !== undefined && <p className={summaryWarn ? "craft-sheet-warn" : "craft-sheet-preview"}>{summary}</p>}
      <ErrorLine text={error} />
      <Actions {...actions} />
    </div>
  );
}

/**
 * FR1 (Astra 1): a sheet sends what it showed when it opened (part, expected row, total, timer
 * version), never what a later refresh brought. When those changed underneath, the sheet says so and
 * its button only takes the new count; a second tap saves. 073's guards refuse a stale body anyway.
 */
function useSheetSnapshot(view: CraftView, part: Part, use: { timer?: boolean; total?: boolean } = {}) {
  const [snap, setSnap] = useState(() => ({ view, part }));
  const [notice, setNotice] = useState<string | null>(null);
  const before = sheetFactsOf(snap.view) as SheetFacts;
  const changed = sheetChangeText(before, sheetFactsOf(view), use);
  return {
    snap, changed, notice: changed ?? notice,
    /** Takes the live count; true when the sheet had to (the tap must not save). */
    retake(): boolean {
      if (!changed) { setNotice(null); return false; }
      setSnap({ view, part });
      setNotice(changed);
      return true;
    },
  };
}
const CHANGED_LABEL = "Use the new count";
/** A number box with − and + beside it (big targets on the Duo, typing on a desk). */
function Stepper({ id, label, hint, value, onChange, min, max, step = 1 }: {
  id: string; label: string; hint?: ReactNode; value: number | null; onChange: (value: number | null) => void; min: number; max: number; step?: number;
}) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return (
    <div className="craft-field">
      <label htmlFor={id}>{label}{hint && <span>{hint}</span>}</label>
      <div className="craft-stepper">
        {/* Fix round 2 (Astra 4): at the minimum "−" can do nothing, so it is disabled (and dimmed), not just clamped. */}
        <button type="button" aria-label={`${label}: ${step} less`} disabled={value !== null && value <= min} onClick={() => onChange(clamp((value ?? min) - step))}>−{step > 1 ? step : ""}</button>
        <input id={id} type="number" inputMode="numeric" min={min} max={max} value={value ?? ""} onChange={(e) => {
          const raw = e.target.value.trim();
          onChange(raw === "" ? null : clamp(Math.trunc(Number(raw))));
        }} />
        <button type="button" aria-label={`${label}: ${step} more`} onClick={() => onChange(clamp((value ?? min - step) + step))}>+{step > 1 ? step : ""}</button>
      </div>
    </div>
  );
}

/**
 * A row picked by name (fix round 2): "Hand · Round 15", the same name and number the Now card shows, never the part-wide
 * count. Options are the rows that exist (grouped by section); − and + move to the previous or next one. `special` names a
 * value that is not a row ("Not started" for 0, "All done" after the last).
 */
function RowPicker({ id, label, hint, value, onChange, options, word, names, special = {} }: {
  id: string; label: string; hint?: ReactNode; value: number | null; onChange: (value: number | null) => void; options: number[];
  word: RowWord; names: RowNames; special?: Record<number, string>;
}) {
  const list = value !== null && !options.includes(value) ? [...options, value].sort((a, b) => a - b) : options;
  const at = value === null ? -1 : list.indexOf(value);
  const prev = at > 0 ? list[at - 1] : null, next = at >= 0 && at < list.length - 1 ? list[at + 1] : null;
  const text = (row: number) => special[row] ?? namedPlaceShort(word, row, names);
  const groups: { section: string | null; rows: number[] }[] = [];
  for (const row of list) {
    const section = special[row] !== undefined ? null : names[row]?.section ?? null;
    const last = groups.at(-1);
    if (last && last.section === section && section !== null) last.rows.push(row); else groups.push({ section, rows: [row] });
  }
  return (
    <div className="craft-field craft-rowpick">
      <label htmlFor={id}>{label}{hint && <span>{hint}</span>}</label>
      <div className="craft-stepper">
        <button type="button" aria-label={`${label}: previous`} disabled={prev === null} onClick={() => prev !== null && onChange(prev)}>−</button>
        <select id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>
          {value === null && <option value="" disabled>Pick a {word}</option>}
          {groups.map((group, i) => group.section
            ? <optgroup key={`${group.section}-${i}`} label={group.section}>{group.rows.map((row) => <option key={row} value={row}>{text(row)}</option>)}</optgroup>
            : group.rows.map((row) => <option key={row} value={row}>{text(row)}</option>))}
        </select>
        <button type="button" aria-label={`${label}: next`} disabled={next === null} onClick={() => next !== null && onChange(next)}>+</button>
      </div>
    </div>
  );
}
/** The names without the one long section these rows are all in (a heading or an earlier sentence already said it). */
const withoutLongSection = (names: RowNames, rows: readonly number[]): RowNames => {
  const sections = new Set(rows.map((row) => names[row]?.section));
  const only = sections.size === 1 ? [...sections][0] : undefined;
  return only && isLongSection(only) ? stripSection(names, only) : names;
};
/** "Hand · Round 16 next." (the section and number Now will show), or that every row is ticked. */
const nextSentence = (word: RowWord, next: number, total: number, names: RowNames) => (next > total ? `Every ${word} is ticked.` : `${namedPlaceText(word, next, names)} next.`);
/** The rows that exist in [from, to], by craft_row (gaps skipped). */
const rowsBetween = (view: CraftView, from: number, to: number) => view.row_states.map((state) => state.row).filter((row) => row >= from && row <= to).sort((a, b) => a - b);

// ── Log sitting ─────────────────────────────────────────────────────────────
function logForm(view: CraftView, part: Part): LogForm {
  const d = logSittingDefaults(view.row_states, part.total_rows, view.timer);
  const partway = partwayDefault(view.row_states, part.total_rows, d, view.timer, view.server_now, view.timer_last_done_at);
  return { minutes: d.minutes, minutesTouched: false, from: d.from, to: d.to, quarter: 0, note: "", key: newIdempotencyKey(), partway, partwayTouched: false };
}
export function LogSittingSheet({ open, onClose, view: live, part: livePart, send, thenStart, onSaved }: {
  open: boolean; onClose: () => void; view: CraftView; part: Part; send: Send; thenStart?: boolean; onSaved: (reply: SendReply) => void;
}) {
  const { snap, changed, notice, retake } = useSheetSnapshot(live, livePart, { timer: true });
  const { view, part } = snap;
  const word = part.row_word as RowWord;
  const timer = view.timer;
  const [form, setForm] = useState(() => logForm(view, part));
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const plan = sittingPlan(view.row_states, part.total_rows, form.from, form.to);
  // The clock keeps moving while the sheet is open: show the live timer while it is the one captured.
  const shownTimer = timer && live.timer && live.timer.version === timer.version ? live.timer : timer;
  const timerMin = shownTimer ? Math.min(SITTING_MAX_MINUTES, timerMinutes(shownTimer.elapsed_seconds)) : null;
  const shownMinutes = form.minutesTouched || !timer ? form.minutes : timerMin;
  const nextRow = form.to + 1;
  const names: RowNames = view.row_numbers;
  const other: OtherPartRows[] = timer && !timer.on_active_part ? view.timer_rows.map((o) => ({ ...o, names: view.row_numbers_by_part[o.part_id] ?? null })) : [];
  // S3: the row this sitting is partway through (the next row after "last full row"); a quarter is always partway.
  const partRow = partwayRow(view.row_states, part.total_rows, form.to);
  // Until it is tapped, the toggle follows the default for the rows now chosen.
  const partwayOn = form.partwayTouched ? form.partway
    : partwayDefault(view.row_states, part.total_rows, form, view.timer, view.server_now, view.timer_last_done_at);
  const partway = partRow !== null && (partwayOn || form.quarter > 0);
  async function submit(event: FormEvent) {
    event.preventDefault();
    // F6: the new count's rows, but the typed note and minutes stay.
    if (retake()) { setForm((f) => retakeLogForm(f, logForm(live, livePart))); setState({ busy: false, error: null }); return; }
    if (shownMinutes === null || shownMinutes < 1) { setState({ busy: false, error: "Type the minutes (at least 1)." }); return; }
    setState({ busy: true, error: null });
    // The captured part, expected row and timer version (never the refreshed ones).
    const reply = await send("sittings", logSittingBody(part, timer, { ...form, partway }, shownMinutes));
    if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
    setState({ busy: false, error: null });
    onSaved(reply);
  }
  return (
    <Sheet open={open} onClose={onClose} title="Log sitting">
      <form onSubmit={submit}>
        <p className="craft-sheet-sub">{view.project.name} · {part.name}{thenStart ? " · then a new timer for today" : ""}</p>
        <Stepper id="craft-log-minutes" label="Minutes" step={5} min={1} max={SITTING_MAX_MINUTES} value={shownMinutes}
          hint={shownTimer ? `from the timer (${clockText(shownTimer.elapsed_seconds)})` : "no timer: type them"}
          onChange={(value) => setForm((f) => ({ ...f, minutes: value, minutesTouched: true }))} />
        {timer?.over_cap && <p className="craft-sheet-warn">The timer shows {minutesText(timer.elapsed_seconds / 60)}. A sitting can be at most 24 hours (1,440 min): type the minutes you worked.</p>}
        {!timer && <RowPicker id="craft-log-from" label={`Last full ${word} before this sitting`} word={word} names={names} value={form.from}
          options={[0, ...rowsBetween(view, 1, form.to)]} special={{ 0: `Not started (before the first ${word})` }}
          hint={form.from === 0 ? "started at the beginning" : undefined} onChange={(value) => setForm((f) => ({ ...f, from: value ?? 0 }))} />}
        <RowPicker id="craft-log-to" label={`Last full ${word} finished`} word={word} names={names} value={form.to}
          options={[...(form.from === 0 ? [0] : []), ...rowsBetween(view, Math.max(form.from, 1), part.total_rows)]} special={{ 0: `Not started (before the first ${word})` }}
          hint={sittingCountText(word, form.from, form.to, other)} onChange={(value) => setForm((f) => ({ ...f, to: value ?? f.from, quarter: 0 }))} />
        {part.ridges && <p className="craft-sheet-hint">{word === "row" ? `${namedPlaceText(word, form.to, names)} = ridge ${Math.ceil(form.to / 2)}` : null}</p>}
        {part.quarters && nextRow <= part.total_rows && (
          <fieldset className="craft-quarters">
            <legend>Part of {namedRowText(word, nextRow, names)}</legend>
            {[0, 1, 2, 3].map((q) => (
              <label key={q} data-on={form.quarter === q ? "true" : undefined}>
                <input type="radio" name="craft-quarter" value={q} checked={form.quarter === q} onChange={() => setForm((f) => ({ ...f, quarter: q }))} />
                <span>{quarterText(q)}</span>
                {part.stitch_count ? <small>{Math.round((q * part.stitch_count) / 4)} sts</small> : null}
              </label>
            ))}
          </fieldset>
        )}
        {partRow !== null ? (
          <label className="craft-partway" data-on={partway ? "true" : undefined}>
            <input type="checkbox" checked={partway} disabled={form.quarter > 0}
              onChange={(e) => setForm((f) => ({ ...f, partway: e.target.checked, partwayTouched: true }))} />
            <span>Partway through {namedRowText(word, partRow, names)}</span>
            <small>{form.quarter > 0 ? `A part of ${namedRowText(word, nextRow, names)} is partway.` : partway ? `Its minutes count with ${namedRowText(word, partRow, names)}; it is ticked when you finish it.` : `Off: the minutes go with the ${word}s finished.`}</small>
          </label>
        ) : null}
        <div className="craft-field">
          <label htmlFor="craft-log-note">Note<span>optional</span></label>
          <textarea id="craft-log-note" rows={2} maxLength={2000} value={form.note} placeholder="e.g. tension felt tight" onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
        </div>
        <Foot changed={notice} summary={sittingSummary(word, part.name, plan, other, shownMinutes, partway ? partRow : null, names)} error={state.error}
          busy={state.busy} onCancel={onClose} saveLabel={changed ? CHANGED_LABEL : "Save sitting"} />
      </form>
    </Sheet>
  );
}

// ── Undo rows… and Ripped back ───────────────────────────────────────────────
/**
 * Two different fixes in one sheet (S3): "Wrong count" unticks rows that weren't done (a counting
 * slip: sittings and speed untouched, like Fix count); "Ripped back" is for rows pulled out (074's
 * craft_frog: rows unticked, their links removed from their sittings, sittings left out of speed).
 */
export function UndoRowsSheet({ open, onClose, view: live, part: livePart, send, initialTo, initialMode = "undo", onRipped }: {
  open: boolean; onClose: () => void; view: CraftView; part: Part; send: Send; initialTo?: number; initialMode?: "undo" | "rip"; onRipped?: (reply: SendReply) => void;
}) {
  const { snap, changed, notice, retake } = useSheetSnapshot(live, livePart);
  const { view, part } = snap;
  const word = part.row_word as RowWord;
  const [mode, setMode] = useState<"undo" | "rip">(initialMode);
  const choices = undoChoices(view.row_states, part.total_rows, undefined, view.undo_floor ?? 0);
  const [to, setTo] = useState<number | null>(initialTo !== undefined && choices.includes(initialTo) ? initialTo : choices[0] ?? null);
  const ripChoices = undoChoices(view.row_states, part.total_rows, RIP_CHOICES, view.undo_floor ?? 0);
  const [ripFrom, setRipFrom] = useState<number | null>(initialTo !== undefined && ripChoices.includes(initialTo) ? initialTo : ripChoices[0] ?? null);
  const [exclude, setExclude] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [key, setKey] = useState(newIdempotencyKey);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const names: RowNames = view.row_numbers;
  const plan = to === null ? null : fixCountPlan(view.row_states, part.total_rows, to);
  const ripMin = ripChoices.length ? Math.min(...ripChoices) : null;
  const ripMax = ripChoices.length ? Math.max(...ripChoices) : null;
  const frog = ripFrom === null ? null : frogPlan(view.row_states, part.total_rows, part.id, view.rip_sittings, ripFrom);
  const leftOut = frog ? frog.all.length + frog.partly.filter((s) => exclude.includes(s.id)).length : 0;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (retake()) {
      const next = undoChoices(live.row_states, livePart.total_rows, undefined, live.undo_floor ?? 0);
      setTo(to !== null && next.includes(to) ? to : next[0] ?? null);
      const nextRip = undoChoices(live.row_states, livePart.total_rows, RIP_CHOICES, live.undo_floor ?? 0);
      setRipFrom(ripFrom !== null && nextRip.includes(ripFrom) ? ripFrom : nextRip[0] ?? null);
      setExclude([]); setKey(newIdempotencyKey());
      setState({ busy: false, error: null });
      return;
    }
    if (mode === "rip") {
      if (!frog || !frog.ripped.length) return;
      setState({ busy: true, error: null });
      const reply = await send("frog", frogBody(part, frog, { note, key, exclude }));
      if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
      onRipped?.(reply);
      onClose();
      return;
    }
    if (to === null) return;
    setState({ busy: true, error: null });
    const reply = await send("row", { part_id: part.id, mode: "undo", expected_row: part.current_row, to_row: to });
    if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
    onClose();
  }
  const sittingLine = (s: { date: string; minutes: number }) => `${shortDate(s.date)} · ${minutesText(s.minutes)}`;
  // 084 fix round 1: a reached measured section's rounds aren't offered here; say where its Undo is.
  const reachedLine = view.undo_floor_name
    ? <p className="craft-sheet-hint">{view.undo_floor_name} was marked reached, so its {word}s aren&apos;t offered here. To change them, use Undo Mark reached… in the ⋯ menu first.</p>
    : null;
  // A long section name is said once in the summary: the rows after it ("row 16", "Round 14 next") drop it when they are in that same section.
  const later: RowNames = frog ? withoutLongSection(names, frog.ripped) : names;
  const ripSummary = !frog || !frog.ripped.length ? null
    : `Unticks ${namedRowsText(word, frog.ripped, names)}${frog.partway !== null ? ` and takes the part of ${namedRowText(word, frog.partway, later)} out of its sitting` : ""}. `
      + `${leftOut ? `${leftOut} ${leftOut === 1 ? "sitting" : "sittings"} left out of speed. ` : "Speed: no sitting left out. "}${nextSentence(word, frog.from, part.total_rows, later)}`;
  return (
    <Sheet open={open} onClose={onClose} title={mode === "rip" ? "Ripped back" : `Undo ${word}s`}>
      <form onSubmit={submit}>
        <div className="craft-toggle craft-undo-kind" role="group" aria-label="What happened">
          <Button type="button" variant="toggle" size="sm" active={mode === "undo"} onClick={() => { setMode("undo"); setState({ busy: false, error: null }); }}>Wrong count</Button>
          <Button type="button" variant="toggle" size="sm" active={mode === "rip"} onClick={() => { setMode("rip"); setState({ busy: false, error: null }); }}>Ripped back</Button>
        </div>
        {mode === "undo" ? (
          <>
            <p className="craft-sheet-sub">Ticked by mistake? This unticks them. Sittings and speed stay as they are (like Fix count).</p>
            {choices.length ? (
              <fieldset className="craft-choices">
                <legend>Go back to</legend>
                {choices.map((row, i) => {
                  // A long section name is said once, as a heading over its rows; each choice is then "Round 7".
                  const section = names[row]?.section, head = isLongSection(section) && (i === 0 || names[choices[i - 1]]?.section !== section);
                  return (
                    <Fragment key={row}>
                      {head && <p className="craft-choices-sec">{section}</p>}
                      <label data-on={to === row ? "true" : undefined}>
                        <input type="radio" name="craft-undo" value={row} checked={to === row} onChange={() => setTo(row)} />
                        <span>{namedPlaceShort(word, row, names)}</span>
                        <small>unticks {namedRowsShort(word, fixCountPlan(view.row_states, part.total_rows, row).untick, names)}</small>
                      </label>
                    </Fragment>
                  );
                })}
              </fieldset>
            ) : <p className="craft-sheet-hint">No ticked {word}s to undo.</p>}
            {reachedLine}
            {plan && plan.linked.length > 0 && <p className="craft-sheet-hint">{namedRowsShort(word, plan.linked, names)} {plan.linked.length === 1 ? "is" : "are"} in a saved sitting; the sitting stays as it is.</p>}
          </>
        ) : (
          <>
            <p className="craft-sheet-sub">Pulled these {word}s out? They are unticked and their time is left out of speed. The minutes stay in your daily time.</p>
            {ripMin !== null && ripMax !== null && ripFrom !== null ? (
              <RowPicker id="craft-rip-from" label={`First ${word} pulled out`} word={word} names={names} value={ripFrom} options={[...ripChoices].sort((a, b) => a - b)}
                hint={frog && frog.ripped.length ? `rips ${namedRowsShort(word, frog.ripped, names)}` : undefined}
                onChange={(value) => { setRipFrom(value === null ? ripMax : value); setExclude([]); }} />
            ) : <p className="craft-sheet-hint">No ticked {word}s to rip back.</p>}
            {reachedLine}
            {frog && frog.ripped.length > 0 && (
              <div className="craft-rip">
                {frog.all.length > 0 && (
                  <section aria-label="Left out of speed">
                    <h3>Left out of speed (every {word} in them ripped)</h3>
                    <ul>{frog.all.map((s) => <li key={s.id}>{sittingLine(s)}</li>)}</ul>
                  </section>
                )}
                {frog.partly.length > 0 && (
                  <fieldset className="craft-rip-partly">
                    <legend>Partly ripped: tick to leave out of speed too</legend>
                    {frog.partly.map((s) => (
                      <label key={s.id} data-on={exclude.includes(s.id) ? "true" : undefined}>
                        <input type="checkbox" checked={exclude.includes(s.id)}
                          onChange={(e) => setExclude((ids) => (e.target.checked ? [...ids, s.id] : ids.filter((id) => id !== s.id)))} />
                        <span>{sittingLine(s)}</span>
                        <small>{keepsText(word, part.id, s.keeps, later)}</small>
                      </label>
                    ))}
                  </fieldset>
                )}
                {frog.already.length > 0 && (
                  <section aria-label="Already left out">
                    <h3>Already left out of speed</h3>
                    <ul>{frog.already.map((s) => <li key={s.id}>{sittingLine(s)}{s.exclude_reason ? ` · ${s.exclude_reason}` : ""}</li>)}</ul>
                  </section>
                )}
                {!frog.all.length && !frog.partly.length && !frog.already.length && <p className="craft-sheet-hint">No saved sitting has these {word}s, so speed doesn&apos;t change.</p>}
              </div>
            )}
            <div className="craft-field">
              <label htmlFor="craft-rip-note">Note<span>optional</span></label>
              <textarea id="craft-rip-note" rows={2} maxLength={1000} value={note} placeholder="e.g. dropped a stitch at row 58" onChange={(e) => setNote(e.target.value)} />
            </div>
          </>
        )}
        <Foot changed={notice} error={state.error}
          hint={mode === "rip" ? `Fix count puts the ${word}s back; the sittings stay left out of speed.` : null}
          summary={mode === "rip" ? ripSummary : plan && plan.untick.length ? `Unticks ${namedRowsShort(word, plan.untick, names)}. ${nextSentence(word, plan.next, part.total_rows, withoutLongSection(names, plan.untick))}` : null}
          busy={state.busy} onCancel={onClose} saveLabel={changed ? CHANGED_LABEL : mode === "rip" ? "Rip back" : "Undo"}
          disabled={!changed && (mode === "rip" ? !frog || !frog.ripped.length : !plan || !plan.untick.length)} />
      </form>
    </Sheet>
  );
}
/** "Nov 12" from YYYY-MM-DD (an ET date, no clock). */
function shortDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

// ── Fix count ───────────────────────────────────────────────────────────────
/**
 * 084 (rule 4): Fix count changes only the section on the screen: its count goes up or down ("Hand: 20 → 35 repeats.
 * Other sections keep their numbering."). Down unticks the section's last rows; up ticks its next ones (a measured
 * section saves new rows as needed, a fixed one stops at its end). Sent as a correction with the tap's one-time key and
 * the place the sheet showed, so a sitting never takes those rows and a stale screen is refused.
 */
export function FixCountSheet({ open, onClose, view: live, part: livePart, send }: { open: boolean; onClose: () => void; view: CraftView; part: Part; send: Send }) {
  const { snap, changed, notice, retake } = useSheetSnapshot(live, livePart);
  const { view, part } = snap;
  const word = part.row_word as RowWord;
  const place = view.place;
  const facts = view.current_facts;
  const section = part.section;
  const measured = Boolean(part.measure);
  const repeatRows = part.measure?.repeat_rows ?? 1;
  const from = place?.done ?? 0;
  // A fixed section stops at its end; a measured one keeps going.
  const max = measured ? 2000 : Math.max(section?.count ?? facts?.rows ?? from, from);
  const [value, setValue] = useState<number | null>(from);
  const [key, setKey] = useState(() => newIdempotencyKey());
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const names: RowNames = view.row_numbers;
  const name = section?.name || facts?.name || part.name;
  const here = measured ? part.row_label : namedPlaceText(word, part.current_row, names);
  const unitLabel = measured && repeatRows <= 1 ? "Repeats completed" : `${word === "round" ? "Rounds" : "Rows"} done`;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (retake()) { setValue(livePart.place?.done ?? 0); setKey(newIdempotencyKey()); setState({ busy: false, error: null }); return; }
    if (!place || value === null || value === from) return;
    setState({ busy: true, error: null });
    const reply = await send("row", { part_id: part.id, mode: "correct", client_key: key, position: place, to_row: value });
    if (!reply.ok) { setState({ busy: false, error: reply.error }); setKey(newIdempotencyKey()); return; }
    onClose();
  }
  return (
    <Sheet open={open} onClose={onClose} title="Fix count">
      <form onSubmit={submit} className="craft-fix-section">
        <p className="craft-sheet-sub">A counting fix: nothing was ripped out, so speed is untouched. Now on {here}.</p>
        <p className="craft-clay-note">Only <strong>{name}</strong> changes. Other sections keep their numbering.</p>
        <Stepper id="craft-fix-row" label={`${unitLabel} in ${name}`} min={0} max={max} value={value} onChange={setValue}
          hint={measured ? undefined : `${max} ${max === 1 ? word : `${word}s`} in this section`} />
        <Foot changed={notice} error={state.error}
          summary={!place ? `This ${word} can't be fixed here.` : value === null ? "Type a number." : fixCountSectionText(name, measured ? "measured" : "fixed", word, from, value, repeatRows)}
          busy={state.busy} onCancel={onClose} saveLabel={changed ? CHANGED_LABEL : "Save count"} disabled={!changed && (!place || value === null || value === from)} />
      </form>
    </Sheet>
  );
}

// ── Band close: "Count is 195?" ─────────────────────────────────────────────
export interface BandCheck { segment_id: string; name: string; count: number | null; count_source: "item" | "part" | null; item_text: string | null }
export function BandCloseSheet({ check, onClose, part, send }: { check: BandCheck | null; onClose: () => void; part: Part; send: Send }) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  if (!check) return null;
  async function confirm(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    const reply = await send("row", { part_id: part.id, mode: "close", segment_id: check!.segment_id });
    if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
    setState({ busy: false, error: null });
    onClose();
  }
  const count = check.count === null ? null : check.count.toLocaleString("en-US");
  return (
    <Sheet open title={`${check.name} is finished`} onClose={onClose}>
      <form onSubmit={confirm}>
        <p className="craft-check-q">{count ? `Count is ${count}?` : "Count the last row?"}</p>
        <p className="craft-sheet-hint">{check.count_source === "item" ? `From the band's step “${check.item_text}”.` : check.count_source === "part" ? `The part's stitch count (the band has no count step).` : "Neither the band nor the part has a stitch count."}</p>
        <p className="craft-sheet-sub">Confirm ticks the count step and marks {check.name} Done. Not now leaves the {part.row_word} ticked and the band open; the check stays on the screen.</p>
        <ErrorLine text={state.error} />
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={state.busy}>Not now</Button>
          <Button type="submit" variant="primary" size="lg" disabled={state.busy} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : count ? `${count} confirmed` : "Confirmed"}</Button>
        </div>
      </form>
    </Sheet>
  );
}

// ── Change total ───────────────────────────────────────────────────────────
/**
 * Change total rows/rounds for any part, finished ones too (FR3: from the Parts list as well as the menu). 083 (rule 5):
 * raise only. The field starts and stops at the part's own total; lowering moved to Mark reached, which removes the
 * stretch it previews and can be undone. Raising never prefills: the text starts empty and Save waits for text or a
 * deliberate "Same as round N"; the work type starts on the last non-(est.) row's; with a step right after the last row
 * it asks whether the new rows go before or after it.
 */
export function ChangeTotalSheet({ open, onClose, view: live, part: livePart, send, initial, onSaved }: { open: boolean; onClose: () => void; view: CraftView; part: CraftView["parts"][number]; send: Send;
  /** 084 (follow-up 2): the saved raise, for its Undo toast (the sheet closes either way). */
  onSaved?: (reply: SendReply) => void;
  /** A starting state (screenshots and tests): total, text, work type, where raised rows go. */
  initial?: { total?: number; text?: string; type?: string; place?: "after_row" | "after_steps" } }) {
  const [snap, setSnap] = useState(() => ({ view: live, part: livePart }));
  const { view, part } = snap;
  const word = part.row_word as RowWord;
  const nowPart = live.parts.find((entry) => entry.id === part.id) ?? null;
  const changed = !nowPart ? "This part changed on another screen. Close this and check the count."
    : nowPart.total_rows !== part.total_rows ? `Your total changed on another screen (now ${nowPart.total_rows} ${word}s). Check and save again.` : null;
  const rows = useMemo(() => partRowsOf(view, part.id), [view, part.id]);
  const label = rowLabelOf(rows, word);
  const last = rows.length ? rows[rows.length - 1] : null;
  const defaults = raiseDefaults(rows);
  const steps = useMemo(() => trailingStepsOf(view, part.id), [view, part.id]);
  const [value, setValue] = useState<number | null>(initial?.total !== undefined ? Math.max(initial.total, part.total_rows) : part.total_rows);
  const [text, setText] = useState<{ value: string; same: boolean }>({ value: initial?.text ?? "", same: false });
  const [type, setType] = useState(initial?.type ?? defaults.type ?? "");
  const [place, setPlace] = useState<"after_row" | "after_steps" | null>(initial?.place ?? null);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const plan = value === null ? null : setTotalPlan(rows, part.total_rows, value);
  const types = [...new Set([...(view.work_types ?? []), ...(defaults.type ? [defaults.type] : [])])].sort();
  const onScreen = view.active_part?.id === part.id;
  const typed = text.value.trim();
  const textOk = typed !== "" || text.same;
  const placeOk = !steps.length || place !== null;
  async function save() {
    if (changed) {
      if (!nowPart) { onClose(); return; }
      setSnap({ view: live, part: nowPart }); setValue(nowPart.total_rows); setState({ busy: false, error: null }); return;
    }
    if (!plan || plan.kind !== "add" || !textOk || !placeOk) return;
    setState({ busy: true, error: null });
    const reply = await send("total", { part_id: part.id, total: value, expected_total: part.total_rows,
      text: typed || null, work_type: type || null, ...(steps.length && place ? { how: place } : {}) });
    if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
    if (onSaved) onSaved(reply); else onClose();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void save();
  }
  // 074: added rows get the part's stitch count, else the last row's units.
  const units = part.stitch_count ?? last?.units ?? null;
  const addLine = plan?.kind !== "add" ? null
    : !textOk ? `Type the pattern text for the new ${word}s${defaults.same ? `, or pick “Same as ${word} ${defaults.same.row}”` : ""}.`
    : !placeOk ? `Pick where the new ${word}s go: before or after ${steps.length === 1 ? "the step" : "the steps"} after ${label} ${last?.row}.`
    : raiseSummary({ label, add: plan.add, lastRow: last?.row ?? null, text: typed, type, units, onScreen, steps, place });
  const canSave = Boolean(plan && plan.kind === "add" && textOk && placeOk);
  return (
    <Sheet open={open} onClose={onClose} title={`Change total ${word}s`}>
      <form onSubmit={submit} className="craft-total-form">
        <p className="craft-sheet-sub">{part.name}: {part.total_rows} {word}s now{part.finished ? ", all ticked" : ""}. Change total adds {word}s at the end.</p>
        <p className="craft-clay-note">Finished a stretch early? Use <strong>Mark reached</strong> on its measuring step. It removes only the {word}s you never knitted, and you can undo it.</p>
        <Stepper id="craft-total" label={`Total ${word}s`} min={part.total_rows} max={CRAFT_MAX_ROWS} value={value} onChange={setValue} />
        {plan?.kind === "add" && (
          <>
            {/* FR5 (Opus 3-4, Sol 3): where the new rows go comes first, right under the total, so it is in view above the sticky foot at 360 px. */}
            {steps.length > 0 && (
              <div className="craft-field craft-total-place">
                <p className="craft-total-step">After {label} {last?.row} comes {steps.length === 1 ? "the step" : "the steps"} {steps.map((step) => `“${step.text}”`).join(" and ")}.</p>
                <div className="craft-toggle" role="group" aria-label={`Where the new ${word}s go`}>
                  <Button type="button" variant="toggle" size="sm" active={place === "after_row"} onClick={() => setPlace("after_row")}>New {word}s before it</Button>
                  <Button type="button" variant="toggle" size="sm" active={place === "after_steps"} onClick={() => setPlace("after_steps")}>New {word}s after it</Button>
                </div>
              </div>
            )}
            <div className="craft-field">
              <label htmlFor="craft-total-text">Pattern text for the new {word}s</label>
              <Input id="craft-total-text" value={text.value} maxLength={200} placeholder="e.g. knit (US 7)" onChange={(e) => setText({ value: e.target.value, same: false })} />
              {defaults.same && (
                <div className="craft-toggle craft-total-same">
                  <Button type="button" variant="toggle" size="sm" active={text.same}
                    onClick={() => setText({ value: defaults.same?.text ?? "", same: true })}>Same as {word} {defaults.same.row}: {defaults.same.text || "just the label"}</Button>
                </div>
              )}
            </div>
            <div className="craft-field">
              <label htmlFor="craft-total-type">Work type</label>
              <Select id="craft-total-type" value={type} onChange={(e) => setType(e.target.value)}>
                {!types.includes(type) && <option value={type}>{type || "none"}</option>}
                {types.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
              </Select>
            </div>
          </>
        )}
        <Foot changed={changed} error={state.error} summaryWarn={plan?.kind === "refused"}
          summary={!plan ? "Type a number." : plan.kind === "same" ? `Same as now. Raise the total to add ${word}s.` : plan.kind === "add" ? addLine : setTotalRefusalText(word, plan)}
          busy={state.busy} onCancel={onClose} saveLabel={changed ? CHANGED_LABEL : "Save total"} disabled={!changed && !canSave} />
      </form>
    </Sheet>
  );
}

// ── Mark reached (083, rules 2 and 3) ──────────────────────────────────────
/**
 * The exact preview of Mark reached (Clay's words): what is reached, exactly which rounds go, the step it ticks, the
 * partway round it keeps, notes on removed rounds, and what is unchanged. "Mark reached" sends the preview's
 * fingerprint; the server refuses the whole change when anything differs (a stale screen), naming why.
 */
export function MarkReachedSheet({ plan: initialPlan, nextSection, send, onClose, onReached }: {
  plan: ReachPlan; nextSection: string | null; send: Send; onClose: () => void; onReached: (reply: SendReply, plan: ReachPlan) => void;
}) {
  const [plan] = useState(initialPlan);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!plan.fingerprint) return;
    setState({ busy: true, error: null });
    const reply = await send("reach", { action: "commit", part_id: plan.part_id, fingerprint: plan.fingerprint });
    if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
    onReached(reply, plan);
  }
  const lines = reachPreviewLines(plan, nextSection);
  return (
    <Sheet open title="Mark reached" onClose={onClose}>
      <form onSubmit={submit} className="craft-reach-sheet">
        <p className="craft-reach-head">{lines[0]}</p>
        <ul className="craft-reach-lines">{lines.slice(1).map((line) => <li key={line}>{line}</li>)}</ul>
        <ErrorLine text={state.error} />
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={state.busy}>Cancel</Button>
          <button type="submit" className="craft-clay-primary" disabled={state.busy || Boolean(state.error)} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : "Mark reached"}</button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * ⋯ → "Undo Mark reached…" / "Undo label fix…" / "Undo kept numbers…" after a reload: reads only the stored changes. Each
 * change is one section's (fix round 2) and is undone on its own: a label fix or a kept numbering never takes another
 * section with it. A refusal ("You've knitted 2 rounds of Top decreases since. Undo those first.") is shown under that
 * change and nothing changes.
 */
export function CounterUndoSheet({ kind, changes, word, send, onClose, onDone, initialError }: {
  kind: CraftCounterChange["kind"]; changes: CraftCounterChange[]; word: RowWord; send: Send; onClose: () => void; onDone: (reply: SendReply, change: CraftCounterChange) => void;
  /** A starting refusal on the first change (screenshots and tests). */
  initialError?: string;
}) {
  const [state, setState] = useState<{ busy: string | null; errors: Record<string, string> }>({ busy: null, errors: initialError && changes[0] ? { [changes[0].id]: initialError } : {} });
  const title = kind === "reached" || kind === "mark_reached" ? "Undo Mark reached" : kind === "relabel" ? "Undo label fix" : kind === "switch_back" ? "Undo Switch back" : "Undo kept numbers";
  async function undo(change: CraftCounterChange) {
    setState({ busy: change.id, errors: {} });
    // 084: Mark reached on a measured section and Switch back have their own routes.
    const route = change.kind === "mark_reached" ? "reached" : change.kind === "switch_back" ? "switch-back" : change.kind === "reached" ? "reach" : "relabel";
    const reply = await send(route, { action: "undo", change_id: change.id });
    if (!reply.ok) {
      const body = reply.body as { reason?: string; result?: Parameters<typeof undoRefusalText>[0] } | null;
      const refusal = change.kind === "mark_reached" || change.kind === "switch_back"
        ? counterRefusalText(body?.result as never, word, change.kind === "mark_reached" ? "reached" : "switch_back")
        : body?.result ? undoRefusalText(body.result, word, change.kind === "reached" ? "reached" : change.kind === "relabel" ? "relabel" : "numbers") : "Can't be undone. Nothing was changed.";
      setState({ busy: null, errors: { [change.id]: reply.error ?? refusal } });
      return;
    }
    onDone(reply, change);
  }
  const what = (change: CraftCounterChange) => change.kind === "mark_reached"
    ? `Opens ${change.section_name ?? "the section"} again at the same count${change.check_text ? ` and unticks ‘${measureWords(change.check_text)}’` : ""}. Nothing you knitted changes.`
    : change.kind === "switch_back"
      ? `Takes the ${change.count} listed ${change.count === 1 ? word : `${word}s`} out again, while none of them is ticked, edited or in a sitting.`
    : kind === "reached"
    ? `Puts back the ${change.count} ${change.count === 1 ? word : `${word}s`} Mark reached removed${change.check_text ? ` and unticks ‘${measureWords(change.check_text)}’` : ""}.`
    : kind === "relabel"
      ? `Puts back the old words of the ${change.count} ${change.count === 1 ? "label" : "labels"} the label fix changed.`
      : `Goes back to counting ${change.count === 1 ? `its ${word}` : `its ${change.count} ${word}s`} 1–${change.count} in the section${change.first_number ? ` (now ${change.first_number}–${change.last_number} as the pattern numbers it)` : ""}. No words change.`;
  return (
    <Sheet open title={title} onClose={onClose}>
      <ul className="craft-undo-list" aria-label={title}>
        {changes.map((change) => (
          <li key={change.id}>
            <div>
              <strong>{change.section_name ?? "This piece"}</strong>
              <p>{what(change)} Nothing else changes.</p>
              {state.errors[change.id] && <p className="craft-clay-refusal" role="alert">{state.errors[change.id]}</p>}
            </div>
            <button type="button" className="craft-clay-primary" onClick={() => { void undo(change); }} disabled={state.busy !== null || Boolean(state.errors[change.id])}
              aria-busy={state.busy === change.id || undefined} aria-label={`${title}: ${change.section_name ?? "this piece"}`}>{state.busy === change.id ? "Saving…" : "Undo"}</button>
          </li>
        ))}
      </ul>
      <div className="craft-sheet-actions craft-sheet-actions-one"><Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={state.busy !== null}>Close</Button></div>
    </Sheet>
  );
}

// ── Check round labels… (083, rules 4 and 4b), per section ─────────────────
/**
 * Each section whose labels differ from its counted number gets two opt-in choices, nothing preselected: Fix labels
 * (the digits become 1–N; every change listed one by one) and Keep the pattern's numbers (no words change; offered only
 * when the labels run on from the stored start). A section with a range row is shown as not offered, with the reason.
 * Sections already kept are listed read-only. "Apply" sends only the chosen sections, each with its own fingerprint; a
 * section edited since is refused whole.
 */
export function RelabelSheet({ projectId, word, partCount, send, onClose, onFixed, initialPlan, initialChoices, initialNotice }: {
  projectId: string; word: RowWord; partCount: number; send: Send; onClose: () => void; onFixed: (reply: SendReply) => void;
  /** A starting preview, picks and stale notice (screenshots and tests). */
  initialPlan?: RelabelPlan; initialChoices?: Record<string, RelabelAction | null>; initialNotice?: string | null;
}) {
  const [plan, setPlan] = useState<RelabelPlan | null>(initialPlan ?? null);
  const [picks, setPicks] = useState<Record<string, RelabelAction | null>>(initialChoices ?? {});
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: !initialPlan, error: null });
  // Fix round 3: a commit refused as stale (a section changed, or another screen applied one of them first) keeps the
  // sheet open on the fresh preview with this notice; nothing is picked again for the person.
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);
  useEffect(() => {
    if (initialPlan) return;
    let live = true;
    void send("relabel", { action: "preview" }).then((reply) => {
      if (!live) return;
      if (reply.ok && reply.body?.result) { setPlan(reply.body.result as unknown as RelabelPlan); setState({ busy: false, error: null }); }
      else setState({ busy: false, error: reply.error ?? "The labels couldn't be checked. Try again." });
    });
    return () => { live = false; };
  }, [projectId, send, initialPlan]);
  const idOf = (section: RelabelSection) => `${section.part_id}|${section.key}`;
  const chosen: RelabelChoice[] = (plan?.sections ?? []).flatMap((section) => {
    const action = picks[idOf(section)];
    return action ? [{ part_id: section.part_id, key: section.key, action, fingerprint: section.fingerprint }] : [];
  });
  const offered = (plan?.sections ?? []).filter((section) => section.state === "offer");
  const kept = (plan?.sections ?? []).filter((section) => section.state === "kept");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!chosen.length) return;
    setState({ busy: true, error: null });
    setNotice(null);
    const reply = await send("relabel", { action: "commit", choices: chosen });
    const outcome = relabelCommitOutcome(reply);
    if (outcome.kind === "stale") { setPlan(outcome.plan); setPicks({}); setNotice(outcome.notice); setState({ busy: false, error: null }); return; }
    if (outcome.kind === "error") { setState({ busy: false, error: outcome.error }); return; }
    onFixed(reply);
  }
  const toggle = (section: RelabelSection, action: RelabelAction) => setPicks((current) => ({ ...current, [idOf(section)]: current[idOf(section)] === action ? null : action }));
  const mismatches = plan?.label_mismatches.length ?? 0;
  return (
    <Sheet open title={`Check ${word} labels`} onClose={onClose}>
      <form onSubmit={submit} className="craft-relabel-sheet">
        {!plan && state.busy && <p className="craft-sheet-sub">Checking…</p>}
        {notice && <p className="craft-sheet-warn craft-sheet-changed" role="status">{notice}</p>}
        {plan && offered.length > 0 && <p className="craft-sheet-sub">Pick what to do for each section, or nothing. Only the sections you pick change. Ticks, sittings, notes and counts stay as they are.</p>}
        {plan && !offered.length && !kept.length && <p className="craft-sheet-sub">{`Every ${word} label already matches its number. Nothing to fix.`}</p>}
        {offered.map((section) => {
          const pick = picks[idOf(section)] ?? null;
          const head = `${partCount > 1 ? `${section.part_name} · ` : ""}${section.section_name}`;
          const range = section.has_range;
          return (
            <fieldset key={idOf(section)} className="craft-relabel-sec" data-pick={pick ?? undefined}>
              <legend>{head}</legend>
              {range ? <p className="craft-relabel-why">{relabelWhyNot("range", word)}</p> : (
                <>
                  <label data-on={pick === "fix" ? "true" : undefined} data-available={section.fix.available ? "true" : "false"}>
                    <input type="checkbox" checked={pick === "fix"} disabled={!section.fix.available} onChange={() => toggle(section, "fix")} />
                    <span>Fix labels <small>(rewrite to 1–{section.count})</small></span>
                    <small className="craft-relabel-detail">{section.fix.available ? `${relabelFixPairs(section)}.` : relabelWhyNot(section.fix.reason, word)}</small>
                  </label>
                  <label data-on={pick === "keep" ? "true" : undefined} data-available={section.keep.available ? "true" : "false"}>
                    <input type="checkbox" checked={pick === "keep"} disabled={!section.keep.available} onChange={() => toggle(section, "keep")} />
                    <span>Keep the pattern&apos;s numbers</span>
                    {section.keep.available
                      ? <small className="craft-relabel-detail">{relabelKeepLine(section, word)}</small>
                      : <small className="craft-relabel-why">{relabelWhyNot(section.keep.reason, word)}</small>}
                  </label>
                </>
              )}
            </fieldset>
          );
        })}
        {kept.map((section) => (
          <p key={idOf(section)} className="craft-relabel-kept">{partCount > 1 ? `${section.part_name} · ` : ""}{section.section_name}: keeping the pattern&apos;s numbers{section.start_number !== null ? ` (${section.start_number}–${section.start_number + section.count - 1})` : ""}. Undo kept numbers… in the ⋯ menu puts it back to counting.</p>
        ))}
        {mismatches > 0 && <p className="craft-sheet-hint">{mismatches} {mismatches === 1 ? word : `${word}s`} on a piece numbered by the pattern {mismatches === 1 ? "doesn't" : "don't"} match; those labels are left alone.</p>}
        <ErrorLine text={state.error} />
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={state.busy && Boolean(plan)}>{offered.length ? "Cancel" : "Close"}</Button>
          {offered.length > 0 && <button type="submit" className="craft-clay-primary" disabled={state.busy || chosen.length === 0 || Boolean(state.error)} aria-busy={state.busy || undefined}>
            {state.busy ? "Saving…" : chosen.length ? `Apply ${chosen.length === 1 ? "this choice" : `${chosen.length} choices`}` : "Pick a choice"}</button>}
        </div>
      </form>
    </Sheet>
  );
}

// ── Parts (FR3): work on another part, change any part's total ──────────────
export function PartsSheet({ open, onClose, view, send, onChangeTotal, estimate }: { open: boolean; onClose: () => void; view: CraftView; send: Send; onChangeTotal: (partId: string) => void; estimate?: CraftEstimate | null }) {
  const [state, setState] = useState<{ busy: string | null; error: string | null }>({ busy: null, error: null });
  async function pick(partId: string) {
    setState({ busy: partId, error: null });
    const reply = await send("part", { part_id: partId, expected_part_id: view.active_part?.id ?? null });
    if (!reply.ok) { setState({ busy: null, error: reply.error }); return; }
    setState({ busy: null, error: null });
    onClose();
  }
  return (
    <Sheet open={open} onClose={onClose} title="Parts">
      <PartsList view={view} busy={state.busy} onPick={pick} onChangeTotal={onChangeTotal} estimate={estimate} />
      <ErrorLine text={state.error} />
      <div className="craft-sheet-actions craft-sheet-actions-one"><Button type="button" variant="secondary" size="lg" onClick={onClose}>Close</Button></div>
    </Sheet>
  );
}
/**
 * The parts with "Work on this part" and "Change total…" (the Parts sheet and the inside screen's Parts list).
 * Craft estimates E2: with the estimate, each part's rows left and, for two or more parts, a "finish by" date.
 */
export function PartsList({ view, busy, onPick, onChangeTotal, estimate }: { view: CraftView; busy: string | null; onPick: (partId: string) => void; onChangeTotal: (partId: string) => void; estimate?: CraftEstimate | null }) {
  return (
    <ul className="craft-parts craft-parts-act">{view.parts.map((entry) => {
      const here = entry.id === view.active_part?.id;
      const line = estimate?.parts.find((part) => part.part_id === entry.id)?.text ?? null;
      return (
        <li key={entry.id} aria-current={here ? "true" : undefined}><strong>{entry.name}</strong><span>{entry.row_label}{here ? " · on the screen" : ""}</span>
          {line && <span className="cp-partline">{line}</span>}
          <div className="craft-part-buttons">
            {!here && !entry.finished && <Button type="button" variant="secondary" size="sm" disabled={busy !== null} aria-busy={busy === entry.id || undefined}
              aria-label={`Work on this part: ${entry.name}`} onClick={() => onPick(entry.id)}>{busy === entry.id ? "Saving…" : "Work on this part"}</Button>}
            <Button type="button" variant="ghost" size="sm" disabled={busy !== null} aria-label={`Change total: ${entry.name}`} onClick={() => onChangeTotal(entry.id)}>Change total…</Button>
          </div>
        </li>
      );
    })}</ul>
  );
}

// ── Row done with a check showing (FR3) ─────────────────────────────────────
/**
 * Row done while a check at the current row shows (FR3, FR4): Yes ticks the check(s), then the row; Not yet ticks
 * only the row (Brent can carry on) and the check stays, listed under "earlier steps not ticked"; × closes with
 * nothing saved.
 */
export function CheckFirstSheet({ checks, onClose, onYes, onNotYet }: { checks: CraftView["due_checks"]; onClose: () => void; onYes: () => Promise<string | null>; onNotYet: () => void }) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  if (!checks.length) return null;
  async function yes(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    const error = await onYes();
    setState({ busy: false, error });
  }
  const rowWord = checks[0].row_word, row = checks[0].row;
  return (
    <Sheet open title="Not done yet" onClose={onClose}>
      <form onSubmit={yes}>
        <ul className="craft-check-list">{checks.map((check) => <li key={check.id}><small>{checkBeforeText(check)}</small><p>{check.text}</p></li>)}</ul>
        <p className="craft-check-q">Done {checks.length === 1 ? "it" : "them"}?</p>
        <p className="craft-sheet-sub">Yes ticks {checks.length === 1 ? "the step" : "the steps"}, then {rowWord} {row}. Not yet ticks {rowWord} {row} only; {checks.length === 1 ? "the step stays" : "the steps stay"} on the list of earlier steps not ticked.</p>
        <ErrorLine text={state.error} />
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={onNotYet} disabled={state.busy}>Not yet</Button>
          <Button type="submit" variant="primary" size="lg" disabled={state.busy} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : `Yes, done`}</Button>
        </div>
      </form>
    </Sheet>
  );
}

// ── Earlier steps not ticked (FR4) ──────────────────────────────────────────
/**
 * FR4 (Fable 3): steps (checks) passed unticked, on rows before the current one, as one quiet line ("2 earlier steps
 * not ticked") that opens their list, each with Done, and "Mark all done". They never hold up Row done.
 */
export function EarlierSteps({ checks, busy, onDone, defaultOpen = false }: { checks: CraftView["earlier_checks"]; busy: string | null; onDone: (label: string, ids: string[]) => void; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const box = useRef<HTMLDivElement | null>(null);
  // FR5: opening the list brings it into view above the sticky timer and Row done bar (craft.css: scroll-margin-bottom).
  useEffect(() => { if (open && !defaultOpen) box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [open, defaultOpen]);
  if (!checks.length) return null;
  return (
    <div className="craft-earlier" ref={box}>
      <button type="button" className="craft-earlier-line" aria-expanded={open} aria-controls="craft-earlier-list" onClick={() => setOpen(!open)}>
        <span>{earlierStepsText(checks.length)}</span><span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div id="craft-earlier-list">
          <ul className="craft-earlier-list">{checks.map((check) => (
            <li key={check.id}>
              <div><small>{checkBeforeText(check)}</small><p>{check.text}</p></div>
              <Button variant="secondary" size="sm" disabled={busy !== null} aria-busy={busy === `check-${check.id}` || undefined} aria-label={`Done: ${check.text}`}
                onClick={() => onDone(`check-${check.id}`, [check.id])}>Done</Button>
            </li>
          ))}</ul>
          {checks.length > 1 && <Button variant="ghost" size="sm" disabled={busy !== null} aria-busy={busy === "check-earlier" || undefined}
            onClick={() => onDone("check-earlier", checks.map((check) => check.id))}>Mark all done</Button>}
        </div>
      )}
    </div>
  );
}

// ── A note ──────────────────────────────────────────────────────────────────
export function NoteSheet({ open, onClose, part, send }: { open: boolean; onClose: () => void; part: Part | null; send: Send }) {
  const [text, setText] = useState("");
  const [onRow, setOnRow] = useState(Boolean(part && !part.finished));
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const rowLabel = part ? `${part.row_word === "round" ? "Round" : "Row"} ${part.current_row}` : null;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) { setState({ busy: false, error: "Type the note first." }); return; }
    setState({ busy: true, error: null });
    const reply = await send("notes", { text: text.trim(), ...(part ? { part_id: part.id } : {}), ...(part && onRow ? { row: part.current_row } : {}) });
    if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
    onClose();
  }
  return (
    <Sheet open={open} onClose={onClose} title="Add a note">
      <form onSubmit={submit}>
        {part && rowLabel && !part.finished && (
          <div className="craft-toggle" role="group" aria-label="Note on">
            <Button type="button" variant="toggle" size="sm" active={onRow} onClick={() => setOnRow(true)}>{rowLabel}</Button>
            <Button type="button" variant="toggle" size="sm" active={!onRow} onClick={() => setOnRow(false)}>{part.name}</Button>
          </div>
        )}
        <div className="craft-field">
          <label htmlFor="craft-note-text">Note<span>{text.length}/1000</span></label>
          <textarea id="craft-note-text" rows={3} maxLength={1000} value={text} placeholder="e.g. extra dc in the turning chain"
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(e as unknown as FormEvent); } }} />
        </div>
        <ErrorLine text={state.error} />
        <Actions busy={state.busy} onCancel={onClose} saveLabel="Save note" />
      </form>
    </Sheet>
  );
}

// ── The timer's fixes: ± minutes, stopped X min ago, discard ─────────────────
export function TimerFixSheet({ open, onClose, view, send }: { open: boolean; onClose: () => void; view: CraftView; send: Send }) {
  const timer = view.timer;
  const [ago, setAgo] = useState<number | null>(5);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  if (!timer) return null;
  const run = async (body: Record<string, unknown>, close = false) => {
    setState({ busy: true, error: null });
    const reply = await send("timer", { ...body, expected_version: timer.version });
    setState({ busy: false, error: reply.ok ? null : reply.error });
    if (reply.ok && close) onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title="Fix the time">
      <form onSubmit={(event) => { event.preventDefault(); if (timer.running && ago) void run({ action: "stopped_ago", minutes: ago }, true); }}>
        <p className="craft-sheet-sub">The timer shows {clockText(timer.elapsed_seconds)}{timer.adjust_seconds ? ` (${timer.adjust_seconds > 0 ? "+" : "−"}${Math.abs(timer.adjust_seconds / 60)} min added by hand)` : ""}.</p>
        <div className="craft-adjust" role="group" aria-label="Add or take off minutes">
          {[-5, -1, 1, 5].map((m) => <Button key={m} type="button" variant="secondary" size="lg" disabled={state.busy} aria-label={m > 0 ? `Add ${m} min` : `Take off ${-m} min`} onClick={() => run({ action: "adjust", minutes: m })}>{m > 0 ? `+${m}` : `−${-m}`}</Button>)}
        </div>
        {timer.running ? (
          <>
            <Stepper id="craft-stopped-ago" label="Stopped how long ago?" hint="minutes" min={1} max={SITTING_MAX_MINUTES} value={ago} onChange={setAgo} />
            <div className="craft-sheet-actions craft-sheet-actions-one">
              <Button type="submit" variant="primary" size="lg" disabled={state.busy || !ago}>{`Stopped ${ago ?? "…"} min ago`}</Button>
            </div>
          </>
        ) : <p className="craft-sheet-hint">Paused{timer.paused_at ? ` at ${new Date(timer.paused_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })}` : ""}. Use − to take off time you weren&apos;t crafting.</p>}
        <div className="craft-discard">
          {confirmDiscard ? (
            <>
              <p>Discard {clockText(timer.elapsed_seconds)}? It won&apos;t be saved anywhere.</p>
              <Button type="button" variant="secondary" size="md" onClick={() => setConfirmDiscard(false)} disabled={state.busy}>Keep it</Button>
              <Button type="button" variant="danger" size="md" onClick={() => run({ action: "discard" }, true)} disabled={state.busy}>Discard</Button>
            </>
          ) : <Button type="button" variant="ghost" size="md" onClick={() => setConfirmDiscard(true)}>Discard this timer…</Button>}
        </div>
        <ErrorLine text={state.error} />
      </form>
    </Sheet>
  );
}

// ── Another project's unsaved time ──────────────────────────────────────────
export interface OtherTimer { project_id: string; project_name: string; elapsed_seconds: number; version: number }
export function TimerConflictSheet({ other, onClose, onDiscardAndStart }: { other: OtherTimer | null; onClose: () => void; onDiscardAndStart: () => Promise<string | null> }) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  if (!other) return null;
  return (
    <Sheet open title="Another timer has time" onClose={onClose}>
      <p className="craft-check-q">{other.project_name}: {minutesText(other.elapsed_seconds / 60)} not saved</p>
      <p className="craft-sheet-sub">Save or discard it before starting here. One timer runs at a time.</p>
      <ErrorLine text={state.error} />
      <div className="craft-sheet-actions craft-sheet-actions-wrap">
        <Link href={`/craft/${other.project_id}`} className="craft-link-button">Open {other.project_name} to save it</Link>
        <Button type="button" variant="danger" size="lg" disabled={state.busy} onClick={async () => {
          setState({ busy: true, error: null });
          const error = await onDiscardAndStart();
          setState({ busy: false, error });
        }}>{state.busy ? "Working…" : `Discard its ${minutesText(other.elapsed_seconds / 60)} and start here`}</Button>
      </div>
    </Sheet>
  );
}

// ── Resuming on a later ET day ─────────────────────────────────────────────
export function NewDaySheet({ open, onClose, view, onSaveFirst, onKeepGoing }: {
  open: boolean; onClose: () => void; view: CraftView; onSaveFirst: () => void; onKeepGoing: () => Promise<string | null>;
}) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const timer = view.timer;
  if (!timer) return null;
  const day = new Date(timer.sitting_started_at).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "America/New_York" });
  return (
    <Sheet open={open} onClose={onClose} title="New day">
      <p className="craft-check-q">This sitting started {day}.</p>
      <p className="craft-sheet-sub">Save its {minutesText(timer.elapsed_seconds / 60)} as that day&apos;s sitting and start a new timer for today, so each day has its own time.</p>
      <ErrorLine text={state.error} />
      <div className="craft-sheet-actions craft-sheet-actions-wrap">
        <Button type="button" variant="secondary" size="lg" disabled={state.busy} onClick={async () => {
          setState({ busy: true, error: null });
          const error = await onKeepGoing();
          setState({ busy: false, error });
        }}>Keep it as one sitting</Button>
        <Button type="button" variant="primary" size="lg" disabled={state.busy} onClick={onSaveFirst}>Save it, then start today</Button>
      </div>
    </Sheet>
  );
}

// ── Craft estimates E3: Add rows to a sitting already logged ────────────────
/**
 * For a sitting saved with time but no rows (the Pace sheet's list): pick the sitting, the part (FR1, Codex P2: any part,
 * finished ones too, apart from the screen's working part; it starts on the part of the sitting's task, else the
 * screen's part) and the rows it finished. Save is one call (migration 076): it ticks any of them not ticked yet and
 * adds them to the sitting; its minutes stay. The rows count on that sitting's day and give a speed from its minutes.
 */
export function AddRowsSheet({ open, onClose, ...props }: { open: boolean; onClose: () => void } & AddRowsFormProps) {
  return <Sheet open={open} onClose={onClose} title="Add rows to a sitting"><AddRowsForm onClose={onClose} {...props} /></Sheet>;
}
export interface AddRowsFormProps {
  view: CraftView; part: Part; send: Send; sittings: SittingChoice[]; sittingParts?: Record<string, string>;
  onSaved: (reply: SendReply, target: { name: string; word: RowWord; parts: number }) => void; onClose?: () => void;
}
export function AddRowsForm({ view: live, part: livePart, send, sittings, sittingParts, onSaved, onClose = () => {} }: AddRowsFormProps) {
  const { snap, changed, notice, retake } = useSheetSnapshot(live, livePart);
  const { view } = snap;
  const firstSitting = sittings[0]?.id ?? null;
  const [sessionId, setSessionId] = useState<string | null>(firstSitting);
  const [partId, setPartId] = useState<string | null>(() => addRowsDefaultPart(sittingParts, firstSitting, view.parts, livePart.id));
  const target = partId ? addRowsTarget(view, partId) : null;
  const [range, setRange] = useState<{ from: number | null; to: number | null }>(() => (target ? addRowsDefaults(target.rows, target.total) : { from: null, to: null }));
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const many = view.parts.length > 1;
  const word: RowWord = target?.word ?? "row";
  const Word = wordTitle(word);
  const sitting = sittings.find((entry) => entry.id === sessionId) ?? null;
  // The chosen sitting's own rows on this part (shown as "in it already", never as another sitting's).
  const own = view.recent_sittings.find((entry) => entry.id === sessionId)?.rows.filter((row) => row.part_id === partId).map((row) => row.row) ?? [];
  const { from, to } = range;
  const valid = target !== null && from !== null && to !== null && to >= from;
  const plan = valid ? addRowsPlan(target.rows, target.total, from as number, to as number, own) : null;
  const refusal = plan ? addRowsRefusal(word, plan, from as number, to as number) : null;
  const pickPart = (id: string, source = view) => {
    setPartId(id);
    const next = addRowsTarget(source, id);
    setRange(next ? addRowsDefaults(next.rows, next.total) : { from: null, to: null });
  };
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (retake()) { if (partId) pickPart(partId, live); setState({ busy: false, error: null }); return; }
    if (!plan || refusal || !sitting || !target || !plan.add.length) return;
    setState({ busy: true, error: null });
    const reply = await send("sitting-rows", addRowsBody(target, sitting.id, from as number, to as number));
    if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
    onSaved(reply, { name: target.name, word, parts: view.parts.length });
  }
  return (
    <form onSubmit={submit}>
      <p className="craft-sheet-sub">Which {word}s did you finish in it? They count on that day, and its minutes give your speed.</p>
      {sittings.length > 1 ? (
        <fieldset className="craft-field">
          <legend>Sitting</legend>
          <ul className="craft-addrows-list">{sittings.map((entry) => (
            <li key={entry.id}><label><input type="radio" name="craft-addrows-sitting" value={entry.id} checked={entry.id === sessionId}
              onChange={() => { setSessionId(entry.id); const id = addRowsDefaultPart(sittingParts, entry.id, view.parts, livePart.id); if (id) pickPart(id); }} />
              {sittingChoiceText(entry).split(",")[0]}<span>{entry.minutes} min</span></label></li>
          ))}</ul>
        </fieldset>
      ) : sitting ? <p className="craft-sheet-sub"><strong>{sittingChoiceText(sitting)}</strong></p> : null}
      {many && (
        <fieldset className="craft-field">
          <legend>Part</legend>
          <ul className="craft-addrows-list">{view.parts.map((entry) => {
            const t = addRowsTarget(view, entry.id);
            return (
              <li key={entry.id}><label><input type="radio" name="craft-addrows-part" value={entry.id} checked={entry.id === partId} onChange={() => pickPart(entry.id)} />
                {entry.name}<span>{t?.finished ? "finished" : entry.id === livePart.id ? "on the screen" : `${t?.word ?? "row"} ${t?.expected_row ?? ""}`}</span></label></li>
            );
          })}</ul>
        </fieldset>
      )}
      <Stepper id="craft-addrows-from" label={`From ${word}`} min={1} max={target?.total ?? 1} value={from}
        onChange={(value) => setRange((r) => ({ from: value, to: value !== null && (r.to === null || r.to < value) ? value : r.to }))} />
      <Stepper id="craft-addrows-to" label={`To ${word}`} min={1} max={target?.total ?? 1} value={to} onChange={(value) => setRange((r) => ({ ...r, to: value }))} />
      <p className="craft-sheet-hint">{Word}s you haven&apos;t ticked yet are ticked too, in the same save.</p>
      <Foot changed={notice} error={state.error}
        summary={!sitting ? "No sitting to add rows to." : !plan ? `Pick ${word}s from 1 to ${target?.total ?? 1}.` : refusal ?? addRowsSummary(word, plan, sitting, many ? target?.name ?? null : null)}
        summaryWarn={Boolean(refusal)}
        busy={state.busy} onCancel={onClose} saveLabel={changed ? CHANGED_LABEL : `Add ${word}s`}
        disabled={!changed && (!sitting || !plan || Boolean(refusal) || !plan.add.length)} />
    </form>
  );
}

// ── 084: Mark reached with shaping left ─────────────────────────────────────
/**
 * Mark reached on a measured section with shaping still to come asks first, in the server's words ("One decrease
 * remaining. Your sleeve has 42 stitches. The pattern finishes with 40."). Continue knitting closes it and changes
 * nothing (no second call); Finish anyway marks it reached.
 */
export function ReachConfirmSheet({ message, sectionName, onContinue, onFinish }: {
  message: string; sectionName: string; onContinue: () => void; onFinish: () => Promise<string | null>;
}) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  async function finish(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true, error: null });
    const error = await onFinish();
    if (error) setState({ busy: false, error });
  }
  return (
    <Sheet open title="Mark reached?" onClose={onContinue}>
      <form onSubmit={finish} className="craft-reach-sheet craft-reach-confirm">
        <p className="craft-reach-head">{sectionName}</p>
        <p className="craft-reach-ask">{message}</p>
        <ErrorLine text={state.error} />
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={onContinue} disabled={state.busy}>Continue knitting</Button>
          <button type="submit" className="craft-clay-primary" disabled={state.busy} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : "Finish anyway"}</button>
        </div>
      </form>
    </Sheet>
  );
}

// ── 084: Convert this project… (rule 2) ─────────────────────────────────────
export interface ConvertSection {
  key: string; part_id: string; part_name: string; segment_id: string | null; name: string; row_word: string; offered: boolean; reason: string | null;
  first_row: number | null; last_row: number | null; section_first_row: number | null; suggested_first_row: number | null; knitted: number; estimate: number | null;
  removed: { n: number; row: number; text: string; est: boolean }[]; rows?: { n: number; row: number; done: boolean }[]; summary: string | null; fingerprint: string | null;
  stop?: { n?: number; text?: string; reason?: string } | null; check?: { text: string } | null;
}
export interface ConvertPlan { offered: boolean; sections: ConvertSection[] }
const convertWhyNot = (section: ConvertSection) => {
  const word = section.row_word === "round" ? "round" : "row";
  switch (section.reason) {
    case "no_stretch": case "no_check": return `No measuring step after its ${word}s, so there's nothing to measure to.`;
    case "words": return `${section.stop?.n ? `${word === "round" ? "Round" : "Row"} ${section.stop.n}` : `A ${word}`} has different words, so the stretch stops there.`;
    case "in_sitting": return `${section.stop?.n ? `${word === "round" ? "Round" : "Row"} ${section.stop.n}` : `A ${word}`} is in a saved sitting, so it stays listed.`;
    case "measured": case "already_measured": return "Already measured.";
    case "no_rows": return `No ${word}s left to convert.`;
    default: return "Can't be converted.";
  }
};
/**
 * Convert this project…: each section whose last stretch of same-worded rounds runs up to a measuring step can become a
 * measured repeat. The preview lists exactly what happens per section (knitted rounds become repeats completed, which
 * listed rounds are no longer listed, the step that becomes the measurement); nothing is preselected. "Start a round
 * earlier / later" moves the stretch's first round and re-reads the preview. Convert sends only the chosen sections, each
 * with its fingerprint; a section changed since is refused whole.
 */
export function ConvertSheet({ send, onClose, onConverted, initialPlan }: {
  send: Send; onClose: () => void; onConverted: (reply: SendReply) => void; initialPlan?: ConvertPlan;
}) {
  const [plan, setPlan] = useState<ConvertPlan | null>(initialPlan ?? null);
  const [first, setFirst] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [state, setState] = useState<{ busy: boolean; error: string | null; notice: string | null }>({ busy: !initialPlan, error: null, notice: null });
  const preview = (nextFirst: Record<string, number>) => send("convert", { action: "preview", ...(Object.keys(nextFirst).length ? { first: nextFirst } : {}) });
  const took = (reply: SendReply, nextFirst: Record<string, number>, notice: string | null) => {
    const fresh = reply.body?.result as ConvertPlan | undefined;
    if (!reply.ok || !fresh) { setState({ busy: false, error: reply.error ?? "Not loaded. Try again.", notice }); return; }
    setPlan(fresh); setFirst(nextFirst); setState({ busy: false, error: null, notice });
  };
  const load = async (nextFirst: Record<string, number>, notice: string | null = null) => {
    setState({ busy: true, error: null, notice });
    took(await preview(nextFirst), nextFirst, notice);
  };
  const loaded = useRef(Boolean(initialPlan));
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void (async () => { const reply = await preview({}); took(reply, {}, null); })();
  });
  const sections = plan?.sections ?? [];
  const offered = sections.filter((section) => section.offered);
  const chosen = offered.filter((section) => picked[section.key]);
  const parts = new Set(sections.map((section) => section.part_id)).size;
  async function commit(event: FormEvent) {
    event.preventDefault();
    if (!chosen.length) return;
    setState({ busy: true, error: null, notice: null });
    const reply = await send("convert", { action: "commit", choices: chosen.map((section) => ({ part_id: section.part_id, key: section.key, fingerprint: section.fingerprint,
      ...(first[section.key] !== undefined ? { first_row: first[section.key] } : {}) })) });
    if (reply.ok) { onConverted(reply); return; }
    const fresh = (reply.body?.result as { plan?: ConvertPlan } | undefined)?.plan;
    if (fresh) { setPlan(fresh); setPicked({}); }
    setState({ busy: false, error: reply.error, notice: null });
  }
  const move = (section: ConvertSection, by: number) => {
    if (section.first_row === null) return;
    void load({ ...first, [section.key]: section.first_row + by }, null);
  };
  return (
    <Sheet open title="Convert this project" onClose={onClose}>
      <form onSubmit={commit} className="craft-convert">
        <p className="craft-sheet-sub">A stretch of the same round up to a measuring step can become “knit until it measures”: the counter shows repeats completed, and you tap Mark reached when it measures. Nothing you knitted changes.</p>
        {state.notice && <p className="craft-clay-refusal" role="status">{state.notice}</p>}
        {plan && !offered.length && <p className="craft-clay-note">Nothing here can be converted: no stretch runs up to a measuring step.</p>}
        {sections.map((section) => {
          const word = section.row_word === "round" ? "round" : "row";
          const on = Boolean(picked[section.key]);
          const canEarlier = section.offered && section.first_row !== null && section.section_first_row !== null && section.first_row > section.section_first_row;
          const canLater = section.offered && section.first_row !== null && section.last_row !== null && section.first_row < section.last_row;
          return (
            <fieldset key={section.key} className="craft-relabel-sec craft-convert-sec">
              <legend>{parts > 1 ? `${section.part_name} · ` : ""}{section.name}</legend>
              {section.offered ? (
                <>
                  <label data-on={on || undefined}>
                    <input type="checkbox" checked={on} onChange={(e) => setPicked({ ...picked, [section.key]: e.target.checked })} disabled={state.busy} />
                    <span>Convert {section.name}</span>
                    <small>{section.summary}</small>
                  </label>
                  {section.removed.length > 0 && <p className="craft-convert-rows">No longer listed: {section.removed.map((row) => `${word === "round" ? "Rnd" : "Row"} ${row.n}${row.est ? " (est.)" : ""}`).join(", ")}</p>}
                  {(canEarlier || canLater) && (
                    <div className="craft-convert-move" role="group" aria-label={`Where ${section.name}'s stretch starts`}>
                      <button type="button" disabled={state.busy || !canEarlier} onClick={() => move(section, -1)}>Start a {word} earlier</button>
                      <button type="button" disabled={state.busy || !canLater} onClick={() => move(section, 1)}>Start a {word} later</button>
                    </div>
                  )}
                </>
              ) : <p className="craft-relabel-why">{convertWhyNot(section)}</p>}
            </fieldset>
          );
        })}
        <ErrorLine text={state.error} />
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={state.busy && Boolean(plan)}>Cancel</Button>
          <button type="submit" className="craft-clay-primary" disabled={state.busy || !chosen.length} aria-busy={state.busy || undefined}>
            {state.busy && plan ? "Saving…" : chosen.length > 1 ? `Convert ${chosen.length} sections` : "Convert"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

// ── 084: Switch back to listed rounds… ──────────────────────────────────────
export interface SwitchBackPlan {
  offered: boolean; reason: string | null; fingerprint: string | null;
  sections: { conversion_id: string; part_id: string; part_name: string; segment_id: string; name: string; knitted: number; old_estimate: number | null; add: { n: number; text: string }[]; summary: string }[];
  completed: { name: string; part_name: string; reached_count: number | null }[];
}
/**
 * Switch back: each open converted section is listed again as rounds after the last knitted one (up to its old estimate,
 * marked est.), with its measuring step after them. Every knitted round, tick and sitting stays. A section already
 * reached is completed and stays as it is. Refused whole when anything changed since the preview.
 */
export function SwitchBackSheet({ send, onClose, onSwitched, initialPlan }: { send: Send; onClose: () => void; onSwitched: (reply: SendReply) => void; initialPlan?: SwitchBackPlan }) {
  const [plan, setPlan] = useState<SwitchBackPlan | null>(initialPlan ?? null);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: !initialPlan, error: null });
  const loaded = useRef(Boolean(initialPlan));
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void (async () => {
      const reply = await send("switch-back", { action: "preview" });
      const fresh = reply.body?.result as SwitchBackPlan | undefined;
      if (!reply.ok || !fresh) { setState({ busy: false, error: reply.error ?? "Not loaded. Try again." }); return; }
      setPlan(fresh); setState({ busy: false, error: null });
    })();
  });
  async function commit(event: FormEvent) {
    event.preventDefault();
    if (!plan?.offered || !plan.fingerprint) return;
    setState({ busy: true, error: null });
    const reply = await send("switch-back", { action: "commit", fingerprint: plan.fingerprint });
    if (reply.ok) { onSwitched(reply); return; }
    const fresh = (reply.body?.result as { plan?: SwitchBackPlan } | undefined)?.plan;
    if (fresh) setPlan(fresh);
    setState({ busy: false, error: reply.error });
  }
  const why = !plan ? null : plan.reason === "all_completed" ? "Every converted section is completed (Mark reached), so there's nothing to switch back. They stay as they are."
    : plan.reason === "nothing_converted" ? "Nothing in this project was converted." : null;
  return (
    <Sheet open title="Switch back to listed rounds" onClose={onClose}>
      <form onSubmit={commit} className="craft-reach-sheet craft-switch">
        {plan?.offered && <p className="craft-reach-head">Every round you knitted stays, with its ticks and sittings.</p>}
        {plan?.offered && <ul className="craft-reach-lines">{plan.sections.map((section) => <li key={section.conversion_id}>{section.summary}</li>)}</ul>}
        {plan && plan.completed.length > 0 && plan.offered && <p className="craft-clay-note">{plan.completed.map((entry) => `${entry.name}${entry.reached_count !== null ? ` (reached at ${entry.reached_count})` : ""}`).join(", ")} {plan.completed.length === 1 ? "is" : "are"} completed and {plan.completed.length === 1 ? "stays" : "stay"} as {plan.completed.length === 1 ? "it is" : "they are"}.</p>}
        {why && <p className="craft-clay-note">{why}</p>}
        <ErrorLine text={state.error} />
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={state.busy && Boolean(plan)}>{plan?.offered ? "Cancel" : "Close"}</Button>
          {plan?.offered && <button type="submit" className="craft-clay-primary" disabled={state.busy} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : "Switch back"}</button>}
        </div>
      </form>
    </Sheet>
  );
}

// ── 084 (follow-up 2): Undo of the most recent raise ────────────────────────
export interface RaiseUndoPlan { offered: boolean; reason: string | null; rows: { id: string; row: number; text: string }[]; total: number; previous_total: number; fingerprint: string }
/**
 * The raise's Undo, with its preview: exactly the rows that raise added go (named by their words), and the total goes back,
 * only while none of them is ticked, sat or edited. Refused, naming why, otherwise; a second screen's old preview is stale.
 */
export function RaiseUndoSheet({ changeId, partName, word, send, onClose, onDone, initialPlan }: {
  changeId: string; partName: string; word: RowWord; send: Send; onClose: () => void; onDone: (reply: SendReply, plan: RaiseUndoPlan) => void; initialPlan?: RaiseUndoPlan;
}) {
  const [plan, setPlan] = useState<RaiseUndoPlan | null>(initialPlan ?? null);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: !initialPlan, error: null });
  const took = (reply: SendReply) => {
    const fresh = reply.body?.result as RaiseUndoPlan | undefined;
    if (!reply.ok || !fresh) { setState({ busy: false, error: reply.error ?? "Not loaded. Try again." }); return; }
    setPlan(fresh); setState({ busy: false, error: null });
  };
  const load = async () => took(await send("raise-undo", { action: "preview", change_id: changeId }));
  const loaded = useRef(Boolean(initialPlan));
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void (async () => { const reply = await send("raise-undo", { action: "preview", change_id: changeId }); took(reply); })();
  });
  async function commit(event: FormEvent) {
    event.preventDefault();
    if (!plan?.offered) return;
    setState({ busy: true, error: null });
    const reply = await send("raise-undo", { action: "commit", change_id: changeId, fingerprint: plan.fingerprint });
    if (reply.ok) { onDone(reply, plan); return; }
    setState({ busy: false, error: reply.error });
    void load();
  }
  const n = plan?.rows.length ?? 0;
  const many = (count: number) => (count === 1 ? word : `${word}s`);
  return (
    <Sheet open title={`Undo added ${word}s`} onClose={onClose}>
      <form onSubmit={commit} className="craft-reach-sheet craft-raise-undo">
        {plan && <p className="craft-reach-head">Remove the {n} {many(n)} just added to {partName}?</p>}
        {plan && <ul className="craft-reach-lines">
          {plan.rows.map((row) => <li key={row.id}>{row.text}</li>)}
          <li>The total goes back to {plan.previous_total} {many(plan.previous_total)}. Nothing else changes.</li>
        </ul>}
        {plan && !plan.offered && <p className="craft-clay-refusal" role="alert">{counterRefusalText({ reason: plan.reason ?? undefined }, word, "raise")}</p>}
        <ErrorLine text={state.error} />
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={state.busy && Boolean(plan)}>{plan?.offered ? "Cancel" : "Close"}</Button>
          {plan?.offered && <button type="submit" className="craft-clay-primary" disabled={state.busy} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : `Remove ${n} ${many(n)}`}</button>}
        </div>
      </form>
    </Sheet>
  );
}
