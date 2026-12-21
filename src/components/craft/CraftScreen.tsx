"use client";
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { checkBeforeText, sectionWordOf, upcomingWithChecks, type CraftProjectOption, type CraftView, type UpcomingEntry } from "@/lib/craft";
import { Button, buttonClasses } from "@/components/ui/Button";
import { CraftProjectSwitcher } from "@/components/craft/CraftProjectSwitcher";
import { CraftScreenMenu, hiddenPartsText } from "@/components/craft/CraftScreenMenu";
import {
  AddRowsSheet, BandCloseSheet, ChangeTotalSheet, CheckFirstSheet, ConvertSheet, CounterUndoSheet, EarlierSteps, FixCountSheet, LogSittingSheet, MarkReachedSheet, NewDaySheet, NoteSheet, PartsList, PartsSheet,
  RaiseUndoSheet, ReachConfirmSheet, RelabelSheet, SwitchBackSheet, TimerConflictSheet, TimerFixSheet, UndoRowsSheet,
  type BandCheck, type OtherTimer, type Send, type SendReply,
} from "@/components/craft/CraftSheets";
import { useWakeLock } from "@/components/craft/useWakeLock";
import { CraftPaceSection, CraftPaceSheet, CraftTodayBox, useCraftPace } from "@/components/craft/CraftPace";
import {
  UNDO_TOAST_MS, VIEW_REFRESH_MS, checkBatches, namedRowsText, sittingRowsAddedText, clockOffsetMs, clockText, frogReason, minutesText, newIdempotencyKey, nextExistingRow, savedSittingText, timerElapsedAt, toastUndo,
  writeFailureText,
} from "@/lib/craft/actions";
import { RavelryCard, RavelryCardSheet, RavelryLine, RavelryLinkSheet, RavelrySendSheet, hereFor, ravelryCall, sendResultText, type LastSend, type SendResult } from "@/components/craft/CraftRavelry";
import { linkForPart, type RavelryState } from "@/lib/ravelry/types";
import { GearSheet, type GearFocus } from "@/components/craft/CraftGear";
import { percentFor } from "@/lib/ravelry/progress";
import { watchFootWhenTwoColumn, watchTwoColumn } from "@/lib/craft/layout";
import { measureRest, measureTarget, measureWords, reachRefusalText, reachedText, type ReachPlan } from "@/lib/craft/counter";
import { dueShapingWords, lineInRepeatText, pastEstimateText, reachedRepeatsText, repeatsLabel, shapingText, sideText, type CraftPosition } from "@/lib/craft/measured";
import "./craft.css";
import "./craft-clay.css";

type Screen = CraftView & { projects?: CraftProjectOption[]; ravelry?: RavelryState | null };
type SheetName = "log" | "log-then-start" | "undo" | "fix" | "total" | "note" | "timer" | "new-day" | "parts" | "check-first" | "pace" | "add-rows" | "reach" | "undo-reached" | "undo-relabel" | "undo-numbers" | "relabel"
  | "convert" | "switch-back" | "undo-switch" | "undo-raise";
interface Failure { text: string; retry: (() => void) | null }
type Act = (label: string, kind: Parameters<Send>[0], body: Record<string, unknown>, onOk?: (reply: SendReply) => void, onNotOk?: (reply: SendReply) => boolean, method?: "POST" | "DELETE") => Promise<SendReply>;

/**
 * The craft screen. Pattern first (Brent 11/11): the current row's instructions lead; the compact timer and the big
 * Row done sit under them. S2 (073): every button is one server write guarded by the count or timer version the
 * screen showed, and each reply carries the fresh view, so the count on screen is always the server's. A failed
 * write says "Not saved" with Retry; nothing is counted on the screen alone. Elapsed time is computed from the
 * server's timestamps plus a clock offset, re-read when the page shows again and every 30 s while visible, so the
 * timer survives a fold, a closed tab and a locked phone.
 */
/** Fix round 1 (A8): a note with no row reads "Project", or, when Convert moved it off a round, its section and that round's number. */
function movedNoteLabel(note: CraftView["notes"][number], view: Pick<CraftView, "parts" | "segments">): string {
  if (!("section" in note) || !note.section) return "Project";
  const word = sectionWordOf(view.segments.find((segment) => segment.id === note.segment_id), view.parts.find((p) => p.id === note.part_id)?.part_row_word) === "row" ? "Row" : "Round";
  return note.section_n !== null && note.section_n !== undefined ? `${note.section} · ${word} ${note.section_n}` : note.section;
}

export function CraftScreen({ view: initial }: { view: Screen }) {
  const [view, setView] = useState<Screen>(initial);
  const [offset, setOffset] = useState(0);
  const [tick, setTick] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [toast, setToast] = useState<{ row: number; n: number; partId: string; word: string; undo: ToastUndo; id: number } | null>(null);
  // 083: Mark reached's toast ("Hand reached at 15 rounds" · Undo) and the preview it showed. 084: the same toast for Mark
  // reached on a measured section ("Hand reached at 20 repeats" · Undo), a raise ("2 rounds added" · Undo…) and Switch back.
  const [reachToast, setReachToast] = useState<{ text: string; changeId: string; id: number; kind?: "reach" | "reached" | "raise" | "switch-back"; partName?: string; more?: string[] } | null>(null);
  // 084: Mark reached with shaping left asks first ("One decrease remaining. …").
  const [reachAsk, setReachAsk] = useState<{ partId: string; segmentId: string; name: string; message: string } | null>(null);
  // 084: the raise whose Undo sheet is open (from its toast or the ⋯ menu).
  const [raiseUndo, setRaiseUndo] = useState<{ changeId: string; partName: string } | null>(null);
  const [reachPlan, setReachPlan] = useState<ReachPlan | null>(null);
  const [undoTo, setUndoTo] = useState<number | undefined>(undefined);
  const [undoMode, setUndoMode] = useState<"undo" | "rip">("undo");
  // S3 F3: what the server actually saved (or ripped back), shown once the sheet closes.
  const [saved, setSaved] = useState<{ text: string; id: number; action?: { label: string; onClick: () => void }; href?: string } | null>(null);
  // Ravelry 1/4: the link / Import again / Send / Pattern & yarn sheets, and the last send this visit (for the line).
  const [ravelrySheet, setRavelrySheet] = useState<"link" | "again" | "send" | "card" | null>(null);
  const [lastSend, setLastSend] = useState<LastSend | null>(null);
  const [ravelryBusy, setRavelryBusy] = useState(false);
  // Ravelry 2a: the Needles & yarn sheet (Edit on the needles line, a yarn row, or the ⋯ menu).
  const [gearFocus, setGearFocus] = useState<GearFocus | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [check, setCheck] = useState<BandCheck | null>(null);
  const [conflict, setConflict] = useState<OtherTimer | null>(null);
  const [leftOnOk, setLeftOnOk] = useState<string | null>(null);
  // S3 FR3: Change total… works on any part (the Parts list); null = the screen's part.
  const [totalPartId, setTotalPartId] = useState<string | null>(null);
  // Craft estimates FR1 (P2-5): every saved write that can change the estimate (rows, a sitting, a total, a check,
  // a rip-back, another part) re-reads it at once; the timer and notes can't change it.
  const [writes, setWrites] = useState(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const projectId = view.project.id;

  const accept = useCallback((next: Screen | undefined | null) => {
    if (!next || next.project?.id !== projectId) return;
    setView((previous) => ({ ...next, projects: next.projects ?? previous.projects, ravelry: next.ravelry !== undefined ? next.ravelry : previous.ravelry }));
    setOffset(clockOffsetMs(next.server_now, Date.now()));
  }, [projectId]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/craft/${projectId}`, { cache: "no-store" });
      if (res.ok) accept(await res.json());
    } catch { /* the next refresh tries again; the screen keeps the last server view */ }
  }, [projectId, accept]);

  // Re-read on show, every 30 s while visible, and once on mount (exact clock offset).
  useEffect(() => {
    const first = setTimeout(() => { void refresh(); }, 0);
    let interval: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (!interval) interval = setInterval(() => { void refresh(); }, VIEW_REFRESH_MS); };
    const stop = () => { if (interval) { clearInterval(interval); interval = null; } };
    const onVisibility = () => { if (document.visibilityState === "visible") { void refresh(); start(); } else stop(); };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onVisibility);
    return () => { clearTimeout(first); stop(); document.removeEventListener("visibilitychange", onVisibility); window.removeEventListener("pageshow", onVisibility); };
  }, [refresh]);

  // Duo layout: unfolding or rotating into two columns brings a scrolled page back to the top (each column scrolls on its own).
  useEffect(() => watchTwoColumn(window), []);
  // FR1/FR2: in two columns, what scrolls into view in the left column stops above the whole pinned foot (its measured
  // border-box height; craft.css). One column measures nothing.
  const frontRef = useRef<HTMLElement | null>(null);
  const footRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => (footRef.current && frontRef.current ? watchFootWhenTwoColumn(footRef.current, frontRef.current) : undefined), []);
  // Polish round 2 (Astra, s1-j): the Mark reached / raise / Switch back toast floats above the foot, so on a phone it covered
  // the counter's instruction lines. While it shows, its height is reserved as room in the column (an in-flow spacer just above
  // the foot) and the Now card is scrolled up clear of it, as in the Clay mock's reached.png.
  const reachToastRef = useRef<HTMLDivElement | null>(null);
  const [reachRoom, setReachRoom] = useState(0);

  // The clock ticks once a second while a timer runs (the digits only; nothing is counted here).
  const running = Boolean(view.timer?.running);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);

  const send: Send = useCallback(async (kind, body, method = "POST") => {
    let reply: SendReply;
    try {
      const res = await fetch(`/api/craft/${projectId}/${kind}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const json = await res.json().catch(() => null) as Record<string, unknown> | null;
      if (json && typeof json === "object" && "view" in json) accept(json.view as Screen);
      if (res.ok && kind !== "timer" && kind !== "notes") setWrites((count) => count + 1);
      reply = { ok: res.ok, status: res.status, body: json, error: res.ok ? null : writeFailureText(res.status, json as { error?: string } | null) };
    } catch {
      reply = { ok: false, status: null, body: null, error: writeFailureText(null, null) };
    }
    return reply;
  }, [projectId, accept]);

  /** A write from the screen itself (not a sheet): a failure stays on screen with Retry. */
  const actRef = useRef<Act | null>(null);
  const act: Act = useCallback(async (label: string, kind: Parameters<Send>[0], body: Record<string, unknown>, onOk?: (reply: SendReply) => void, onNotOk?: (reply: SendReply) => boolean, method: "POST" | "DELETE" = "POST") => {
    setBusy(label);
    setFailure(null);
    const reply = await send(kind, body, method);
    setBusy(null);
    if (reply.ok) { onOk?.(reply); return reply; }
    if (onNotOk?.(reply)) return reply;
    // A 409 means nothing was saved and the screen now shows the server's state: retrying the same body would be wrong.
    setFailure({ text: reply.error ?? "Not saved, retry.", retry: reply.status === 409 || (reply.status ?? 0) === 400 ? null : () => { void actRef.current?.(label, kind, body, onOk, onNotOk, method); } });
    return reply;
  }, [send]);
  useEffect(() => { actRef.current = act; }, [act]);
  // FR5 (Sol 2): "Mark all done" ticks any number of steps: calls of at most CRAFT_CHECK_IDS_MAX, in order; stops at the first that isn't saved.
  const markChecks = useCallback(async (label: string, ids: string[]) => {
    for (const batch of checkBatches(ids)) if (!(await act(label, "check", { item_ids: batch })).ok) return;
  }, [act]);

  const part = view.active_part;
  /** A part's row numbers by row: the active part's are the view's own, the others come with it (fix round 2: sheets name sections as Now does). */
  const namesOfPart = (partId: string) => (partId === part?.id ? view.row_numbers : view.row_numbers_by_part[partId]);
  const allFinished = !part && view.parts.length > 0;
  // 083's Mark reached (a listed stretch) or 084's (a measured section): the newest one not undone.
  const reachedUndo = [view.counter_undo?.reached, view.counter_undo?.mark_reached].filter((change): change is NonNullable<typeof change> => Boolean(change))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
  const measure = part?.measure ?? null;
  const facts = view.current_facts;
  const word = part?.row_word ?? "row";
  const Word = word === "round" ? "Round" : "Row";
  const nowRow = part && view.next_rows[0]?.row === part.current_row ? view.next_rows[0] : null;
  // 084: an open measured section has no listed rounds ahead of it (the next round is more of the same repeat), so nothing is shown as upcoming.
  const upcoming: UpcomingEntry[] = part && !part.measure ? upcomingWithChecks(view.next_rows.filter((row) => row.row > part.current_row).slice(0, 3), view.upcoming_checks ?? [], part.id) : [];
  // The inside screen's "Next rows": the current row's due checks first, then each check before its row.
  const nextEntries: UpcomingEntry[] = part ? upcomingWithChecks(view.next_rows, [...(view.due_checks ?? []).filter((check) => check.row === part.current_row), ...(view.upcoming_checks ?? [])], part.id) : [];
  // FR4: only a check at the current row is asked about on Row done; older unticked ones are one quiet line.
  const dueChecks = view.due_checks ?? [];
  const earlierChecks = view.earlier_checks ?? [];
  const afterLast = view.after_last_checks ?? [];
  const totalPart = view.parts.find((entry) => entry.id === (totalPartId ?? part?.id)) ?? null;
  const nextRow = part && !part.finished ? nextExistingRow(view.row_states, part.current_row, part.total_rows) : null;
  // 083 (rule 4): one numbering everywhere: the section's own number for the current row, the next row and the toast.
  const numberOf = (row: number) => view.row_numbers?.[row]?.n ?? row;
  const section = part?.section ?? null;
  // Fix round 1 (item 9): the rows where a new section starts (the first row named for a section other than the one before
  // it, starting from the current section). Only those carry the section's name, on a line of its own.
  const sectionStarts = (entries: UpcomingEntry[]) => {
    const starts = new Set<string>();
    let last = section?.name ?? null;
    for (const entry of entries) {
      if (entry.kind !== "row" || !entry.section) continue;
      if (entry.section !== last) starts.add(entry.id);
      last = entry.section;
    }
    return starts;
  };
  const upStarts = sectionStarts(upcoming), nextStarts = sectionStarts(nextEntries);
  const nextNo = nextRow !== null ? view.row_numbers?.[nextRow] : undefined;
  // 084: an open measured section goes on to its own next round, never to the section after it.
  const nextLabel = part?.measure && section ? `${section.n + 1}` : nextRow === null ? null : `${nextNo && section && nextNo.section !== section.name ? `${nextNo.section} ` : ""}${numberOf(nextRow)}`;
  // 084: the line in the repeat ("Row 2 of 2 · Wrong side") and the next shaping, only when the section has them.
  const lineText = facts && part?.measure ? lineInRepeatText(facts, word === "round" ? "round" : "row") : part?.measure && part.measure.repeat_rows > 1 ? `${Word} ${part.measure.row_in_repeat} of ${part.measure.repeat_rows}` : null;
  const sideNow = part?.measure ? sideText(facts?.side) : null;
  const shapingNow = facts && part?.measure ? shapingText(facts, word === "round" ? "round" : "row") : null;
  const measureText = part?.measure ? (facts?.measure?.text ?? view.segments.find((segment) => segment.id === part.measure?.segment_id)?.measure_text ?? null) : null;
  const timer = view.timer;
  const nowMs = tick === null ? Date.parse(view.server_now) : tick + offset;
  const elapsed = timer ? (tick === null ? timer.elapsed_seconds : timerElapsedAt(timer, nowMs)) : 0;
  const screenOn = useWakeLock(running);
  // Fix round 1 (A8): a note Convert moved to the section shows on its round again when the count reaches its number.
  const rowNotes = part ? view.notes.filter((note) => note.part_id === part.id && (note.row === part.current_row
    || (note.row === null && "section_n" in note && note.section_n !== null && section !== null && note.segment_id === section.segment_id && note.section_n === section.n))) : [];
  // Craft estimates E2: the estimate is read after the screen and again after a saved row or sitting (or a new day,
  // or another part on the screen), never on the 30-second refresh alone.
  const paceKey = [view.today.date, part?.id ?? "", `w${writes}`, ...view.parts.map((entry) => `${entry.id}:${entry.done_rows}:${entry.row_count}:${entry.total_rows}`),
    ...view.recent_sittings.map((sitting) => `${sitting.id}:${sitting.minutes}:${sitting.rows.length}:${sitting.in_progress_rows.length}:${sitting.excluded_from_stats}`)].join("|");
  const estimate = useCraftPace(projectId, paceKey);
  // Craft estimates E3: "Add rows" on the sittings saved with time but no rows (the screen's part).
  const noRowSittings = estimate?.sittings_without_rows ?? [];
  const addRows = part && noRowSittings.length > 0 ? () => setSheet("add-rows") : undefined;
  function confirm(text: string, extra: { action?: { label: string; onClick: () => void }; href?: string } = {}) {
    if (savedTimer.current) clearTimeout(savedTimer.current);
    const id = Date.now();
    setSaved({ text, id, ...extra });
    savedTimer.current = setTimeout(() => setSaved((current) => (current?.id === id ? null : current)), 10_000);
  }
  function onSittingSaved(reply: SendReply) {
    const result = reply.body?.result as Parameters<typeof savedSittingText>[0] | undefined;
    if (!part || !result) return;
    // Ravelry 1/4: the one-tap nudge. It only opens the Send sheet; nothing is sent without the sheet's own tap.
    const fresh = (reply.body?.view as Screen | undefined) ?? view;
    const link = fresh.ravelry?.available ? linkForPart(fresh.ravelry, fresh.active_part?.id ?? null) : null;
    const pct = link ? percentFor(hereFor(fresh, link) ?? { percent: null }, "keep") : null;
    const nudge = link && pct !== null ? { action: { label: `Send ${pct}% to Ravelry`, onClick: () => { setSaved(null); setRavelrySheet("send"); } } } : {};
    confirm(savedSittingText(result, part.row_word === "round" ? "round" : "row", part.name, view.parts, view.row_numbers, namesOfPart), nudge);
  }
  const ravelryLink = linkForPart(view.ravelry, part?.id ?? null);
  function onRavelrySent(result: SendResult) {
    setLastSend({ percent: result.ravelry_progress ?? result.percent, at: Date.now(), part_id: ravelryLink?.part_id ?? null });
    if (result.status === "sent" && !result.changed?.length) {
      setRavelrySheet(null);
      confirm(`✓ ${sendResultText(result)}`, ravelryLink ? { href: ravelryLink.project.url } : {});
    }
  }
  async function unlinkRavelry() {
    if (!ravelryLink) return;
    setRavelryBusy(true);
    const reply = await ravelryCall<{ view: Screen }>(`/api/craft/${projectId}/ravelry/link`, { method: "DELETE", body: JSON.stringify({ part_id: ravelryLink.part_id }) });
    setRavelryBusy(false);
    if (reply.ok && reply.body?.view) { accept(reply.body.view); setRavelrySheet(null); confirm("Unlinked from Ravelry. Imported yarn and the needles line stay."); }
    else setFailure({ text: reply.error ?? "Not unlinked. Try again.", retry: null });
  }
  function onRipped(reply: SendReply) {
    const result = reply.body?.result as { from_row?: number; to_row?: number; excluded?: string[] } | undefined;
    if (!part || !result?.from_row || !result.to_row) return;
    const w = part.row_word === "round" ? "round" : "row";
    const n = result.excluded?.length ?? 0;
    confirm(`${frogReason(w, result.from_row, result.to_row, view.row_numbers).replace(/^ripped/, "Ripped")}. ${n ? `${n} ${n === 1 ? "sitting" : "sittings"} left out of speed.` : "No sitting left out of speed."}`);
  }
  const openUndo = (mode: "undo" | "rip", to?: number) => { setUndoTo(to); setUndoMode(mode); setSheet("undo"); };

  function rowDone() {
    if (!part || part.finished) return;
    // S3 FR3: a check still showing is asked about first ("Not done yet: …. Done it?").
    if (dueChecks.length) { setSheet("check-first"); return; }
    rowDoneNow();
  }
  async function checksThenRow(): Promise<string | null> {
    const reply = await send("check", { item_ids: dueChecks.map((check) => check.id) });
    if (!reply.ok) return reply.error;
    setSheet(null);
    rowDoneNow();
    return null;
  }
  const openTotal = (partId: string | null) => { setTotalPartId(partId); setSheet("total"); };
  function rowDoneNow() {
    if (!part || part.finished) return;
    const row = part.current_row, partId = part.id, before = view.row_states, total = part.total_rows;
    const place = view.place;
    // 084: every counter tap carries a one-time key and the place the screen shows; a retry sends the same key, so a tap
    // that reached the server once is never counted twice. A second tap from the same screen is ignored quietly.
    const body = place ? { part_id: partId, mode: "next", client_key: newIdempotencyKey(), position: place } : { part_id: partId, mode: "done", expected_row: row };
    void act("row", "row", body, (reply) => {
      const result = reply.body?.result as { current_row: number; needs_check: BandCheck | null; previous_row?: number; previous_position?: CraftPosition; position?: CraftPosition } | undefined;
      const ignored = reply.body?.ignored as string | undefined;
      if (ignored) {
        confirm(ignored === "too_soon" ? `Counted once: a second tap within 3 seconds isn't counted.` : "Counted once: that was a second tap from the same screen.");
        return;
      }
      if (toastTimer.current) clearTimeout(toastTimer.current);
      setSaved(null);
      const id = Date.now();
      const fresh = (reply.body?.view as Screen | undefined) ?? view;
      const doneRow = result?.previous_row ?? row;
      const prev = result?.previous_position;
      const n = fresh.row_numbers?.[doneRow]?.n ?? (prev && typeof prev.done === "number" ? prev.done + 1 : numberOf(doneRow));
      // FR1 (Fable F2): Undo unticks only the row it names; rows after it already ticked → "Undo rows…" instead. 084: in a
      // measured section Undo is a correction of that section's count by one (the row it saved stays, unticked).
      const after = result?.position;
      const measuredUndo: ToastUndo | null = prev?.kind === "measured" && after && after.section_key === prev.section_key && typeof prev.done === "number"
        ? { kind: "one", body: { mode: "correct", to_row: prev.done, client_key: newIdempotencyKey(), position: { section_key: after.section_key, done: after.done } } } : null;
      setReachToast(null);
      setToast({ row: doneRow, n, partId, word, undo: measuredUndo ?? toastUndo(before, total, doneRow, result?.current_row ?? doneRow + 1), id });
      toastTimer.current = setTimeout(() => setToast((t) => (t?.id === id ? null : t)), UNDO_TOAST_MS);
      if (result?.needs_check) setCheck(result.needs_check);
      else {
        // 084: Next answers without needs_check; a band whose last row this was is offered the same way (its close sheet).
        const band = fresh.pending_checks?.find((pending) => doneRow >= pending.from_row && doneRow <= pending.to_row);
        if (band) setCheck(band);
      }
    });
  }
  function undoToast() {
    if (!toast) return;
    const t = toast;
    setToast(null);
    if (t.undo.kind === "sheet") { openUndo("undo", t.undo.to); return; }
    void act("undo", "row", { part_id: t.partId, ...t.undo.body });
  }
  // 084: Mark reached on a measured section: the count stays, the step is ticked, the piece moves on. With shaping left the
  // server asks first (needs_confirm) and nothing changes until Finish anyway.
  async function markReached(confirmed = false): Promise<string | null> {
    const facts = view.current_facts;
    const measure = part?.measure;
    if (!part || !measure) return null;
    const segmentId = measure.segment_id;
    setBusy("reached"); setFailure(null);
    const reply = await send("reached", { action: "mark", part_id: part.id, segment_id: segmentId, ...(confirmed ? { confirm: true } : {}) });
    setBusy(null);
    const result = reply.body?.result as { status?: string; message?: string; change_id?: string; reached_count?: number } | undefined;
    if (!reply.ok) { if (!confirmed) setFailure({ text: reply.error ?? "Not saved. Try again.", retry: null }); return reply.error ?? "Not saved. Try again."; }
    if (result?.status === "needs_confirm") { setReachAsk({ partId: part.id, segmentId, name: facts?.name ?? measure.name, message: result.message ?? "" }); return null; }
    setReachAsk(null);
    if (!result?.change_id) return null;
    showUndoToast(result.message ?? reachedRepeatsText(measure.name, result.reached_count ?? measure.repeats), result.change_id, "reached");
    return null;
  }
  function showUndoToast(text: string, changeId: string, kind: "reach" | "reached" | "raise" | "switch-back", extra: { partName?: string; more?: string[] } = {}) {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(null); setSaved(null);
    const id = Date.now();
    setReachToast({ text, changeId, id, kind, ...extra });
    toastTimer.current = setTimeout(() => setReachToast((t) => (t?.id === id ? null : t)), UNDO_TOAST_MS);
  }
  // 083: Mark reached reads a fresh preview first; what it shows is exactly what the commit may change.
  async function openReach() {
    if (!part) return;
    setBusy("reach-preview"); setFailure(null);
    const reply = await send("reach", { action: "preview", part_id: part.id });
    setBusy(null);
    const plan = reply.body?.result as ReachPlan | undefined;
    if (!reply.ok || !plan) { setFailure({ text: reply.error ?? "Not loaded. Try again.", retry: null }); return; }
    if (!plan.offered) { setFailure({ text: reachRefusalText(plan), retry: null }); void refresh(); return; }
    setReachPlan(plan); setSheet("reach");
  }
  function onReached(reply: SendReply, plan: ReachPlan) {
    setSheet(null);
    const result = reply.body?.result as { change_id?: string; partway?: boolean } | undefined;
    if (!result?.change_id) return;
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(null); setSaved(null);
    const id = Date.now();
    const kept = plan.partway && plan.current ? ` ${plan.row_word === "round" ? "Round" : "Row"} ${plan.current.n} is partway through a sitting, so it stays.` : "";
    setReachToast({ text: `${reachedText(plan)}.${kept}`, changeId: result.change_id, id });
    toastTimer.current = setTimeout(() => setReachToast((t) => (t?.id === id ? null : t)), UNDO_TOAST_MS);
  }
  useLayoutEffect(() => {
    const el = reachToastRef.current;
    if (!reachToast || !el) return;
    const measure = () => setReachRoom(Math.ceil(el.getBoundingClientRect().height) + 20); // the toast sits 8px above the foot; 12px more keeps it off the card
    measure();
    const Observer = (globalThis as { ResizeObserver?: new (cb: () => void) => { observe(t: Element): void; disconnect(): void } }).ResizeObserver;
    const observer = typeof Observer === "function" ? new Observer(measure) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [reachToast?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const room = reachToast ? reachRoom : 0;
  useLayoutEffect(() => {
    const toastEl = reachToastRef.current, card = frontRef.current?.querySelector(".craft-pf");
    if (!room || !toastEl || !card) return;
    // The toast sits 8px above its foot; read its top from the foot (the entry animation moves its own box by 8px for 160ms).
    const toastTop = (toastEl.parentElement as HTMLElement).getBoundingClientRect().top - 8 - toastEl.offsetHeight;
    const overlap = card.getBoundingClientRect().bottom + 12 - toastTop;
    if (overlap <= 0) return;
    // Two columns: the left column scrolls on its own (overflow auto); one column: the page does.
    const front = frontRef.current;
    if (front && getComputedStyle(front).overflowY === "auto") front.scrollBy({ top: overlap }); else window.scrollBy({ top: overlap });
  }, [room, reachToast?.id]);
  function undoReach() {
    if (!reachToast) return;
    const t = reachToast;
    setReachToast(null);
    // 084: a raise's Undo shows its preview first (exactly the rows it added); the others undo in one tap.
    if (t.kind === "raise") { setRaiseUndo({ changeId: t.changeId, partName: t.partName ?? "" }); setSheet("undo-raise"); return; }
    if (t.kind === "reached") { void act("reached-undo", "reached", { action: "undo", change_id: t.changeId }); return; }
    if (t.kind === "switch-back") {
      void (async () => { for (const changeId of [...(t.more ?? []), t.changeId].reverse()) if (!(await act("switch-undo", "switch-back", { action: "undo", change_id: changeId })).ok) return; })();
      return;
    }
    void act("reach-undo", "reach", { action: "undo", change_id: t.changeId });
  }
  const timerBody = (action: string, extra: Record<string, unknown> = {}) => ({ action, ...(part ? { part_id: part.id } : {}), ...(timer ? { expected_version: timer.version } : {}), ...extra });
  const onTimerRefusal = (reply: SendReply) => {
    const reason = reply.body?.reason;
    const result = reply.body?.result as { other?: OtherTimer } | undefined;
    if (reason === "conflict" && result?.other) { setConflict(result.other); return true; }
    if (reason === "new_day") { setSheet("new-day"); return true; }
    return false;
  };
  function timerButton() {
    if (!timer) void act("timer", "timer", timerBody("start"), undefined, onTimerRefusal);
    else void act("timer", "timer", timerBody(timer.running ? "pause" : "resume"), undefined, onTimerRefusal);
  }

  const timerState = !timer ? (view.other_timer ? `${view.other_timer.project_name}'s timer ${view.other_timer.running ? "is running" : "is paused"} (${minutesText(view.other_timer.elapsed_seconds / 60)} not saved)` : "Not timing")
    : timer.running ? `Since ${new Date(timer.sitting_started_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })}`
    : `Paused${timer.paused_at ? ` · stopped ${minutesText(Math.max(0, (nowMs - Date.parse(timer.paused_at)) / 60000))} ago` : ""}`;
  const leftOn = timer && timer.long_run && leftOnOk !== timer.sitting_started_at;
  const ravelryMenu = [...(view.ravelry && (view.ravelry.available || ravelryLink)
    ? [{ label: "Ravelry…", onSelect: () => setRavelrySheet(ravelryLink ? "card" : "link") }] : []),
    { label: "Needles & yarn…", onSelect: () => setGearFocus("yarn") }];

  return (
    <main className="craft-screen craft-main">
      <header className="craft-header">
        <Link href={`/projects/${view.project.id}`} className={buttonClasses({ variant: "ghost", size: "icon" })} aria-label="Back to project">←</Link>
        <h1>Craft</h1>
        <span className="craft-awake" data-on={screenOn ? "true" : undefined}>{screenOn ? "screen on" : ""}</span>
        <CraftScreenMenu projectId={view.project.id} projectName={view.project.name} canRemove={view.can_remove} partCount={view.parts.length} blockers={view.remove_blockers}
          actions={part ? [
            { label: `Undo ${word}s…`, onSelect: () => openUndo("undo") }, { label: "Fix count…", onSelect: () => setSheet("fix") },
            { label: "Ripped back…", onSelect: () => openUndo("rip") },
            ...(reachedUndo ? [{ label: "Undo Mark reached…", onSelect: () => setSheet("undo-reached") }] : []),
            ...(view.counter_undo?.raise ? [{ label: `Undo added ${word}s…`, onSelect: () => { setRaiseUndo({ changeId: view.counter_undo.raise!.id, partName: view.parts.find((p) => p.id === view.counter_undo.raise!.part_id)?.name ?? "" }); setSheet("undo-raise"); } }] : []),
            { label: `Check ${word} labels…`, onSelect: () => setSheet("relabel") },
            ...(view.counter_undo?.relabel.length ? [{ label: "Undo label fix…", onSelect: () => setSheet("undo-relabel") }] : []),
            ...(view.counter_undo?.numbers.length ? [{ label: "Undo kept numbers…", onSelect: () => setSheet("undo-numbers") }] : []),
            // 084: Convert this project… and Switch back (while a converted section is open). Raising a total is in Parts only now.
            { label: "Convert this project…", onSelect: () => setSheet("convert") },
            ...(view.conversions_open > 0 ? [{ label: `Switch back to listed ${word}s…`, onSelect: () => setSheet("switch-back") }] : []),
            ...(view.counter_undo?.switch_back ? [{ label: "Undo Switch back…", onSelect: () => setSheet("undo-switch") }] : []),
            { label: "Parts…", onSelect: () => setSheet("parts") }, { label: "Add a note…", onSelect: () => setSheet("note") },
            ...ravelryMenu,
          ] : view.parts.length ? [{ label: "Parts…", onSelect: () => setSheet("parts") }, ...ravelryMenu] : ravelryMenu.length ? ravelryMenu : undefined} />
      </header>
      <div className="craft-columns">
        <section className="craft-front" aria-label="Current progress" ref={frontRef}>
          <div className="craft-project"><p className="craft-eyebrow">{view.craft === "knit" ? "Knitting" : view.craft === "crochet" ? "Crochet" : "Craft"}</p>{(view.projects?.length ?? 0) > 1 ? <CraftProjectSwitcher currentId={view.project.id} currentName={view.project.name} projects={view.projects ?? []} /> : <h2>{view.project.name}</h2>}{view.gear && <p>{view.gear} <button type="button" className="rv-go" onClick={() => setGearFocus("needles")} aria-label="Edit the needles line">Edit</button></p>}
            <RavelryLine state={view.ravelry} view={view} lastSend={lastSend} onLink={() => setRavelrySheet("link")} onSend={() => setRavelrySheet("send")} onCard={() => setRavelrySheet("card")} /></div>
          <div className="craft-part"><span className="craft-eyebrow">{allFinished ? "Project progress" : "Active part"}</span><h3>{part?.name ?? (allFinished ? "All parts finished" : "No parts yet")}</h3>{part?.stitch_count !== null && part?.stitch_count !== undefined && !(shapingNow !== null && facts?.stitches !== null && facts?.stitches !== undefined) && <p>{part.stitch_count} stitches</p>}
            {view.parts.length > 0 && <button type="button" className="craft-parts-open" onClick={() => setSheet("parts")} aria-label={`Parts (${view.parts.length}): work on another part or change a total`}>Parts</button>}</div>
          {estimate && <CraftTodayBox estimate={estimate} onOpen={() => setSheet("pace")} onAddRows={addRows} />}
          {view.hidden_parts > 0 && <p className="craft-menu-note" role="note">{hiddenPartsText(view.hidden_parts)}</p>}
          {afterLast.length > 0 && (
            <ul className="craft-due-checks" aria-label="After the last row">{afterLast.map((check) => (
              <li key={check.id} className="craft-due-check">
                <div><small>{checkBeforeText(check, part?.id ?? null)}</small><p>{check.text}</p></div>
                <Button variant="primary" size="md" disabled={busy !== null} aria-busy={busy === `check-${check.id}` || undefined} aria-label={`Done: ${check.text}`}
                  onClick={() => { void act(`check-${check.id}`, "check", { item_ids: [check.id] }); }}>Done</Button>
              </li>
            ))}</ul>
          )}
          {part && !part.finished && dueChecks.length > 0 && (
            <ul className="craft-due-checks" aria-label="Checks before this row">{dueChecks.map((check) => (
              <li key={check.id} className="craft-due-check">
                <div><small>{checkBeforeText(check)}</small><p>{check.text}</p></div>
                <Button variant="primary" size="md" disabled={busy !== null} aria-busy={busy === `check-${check.id}` || undefined} aria-label={`Done: ${check.text}`}
                  onClick={() => { void act(`check-${check.id}`, "check", { item_ids: [check.id] }); }}>Done</Button>
              </li>
            ))}</ul>
          )}
          {part ? (
            <section className="craft-pf" aria-label="Current row instructions" data-quarter={part.quarter > 0 ? part.quarter : undefined}>
              {part.finished ? (
                <>
                  <p className="craft-pf-lab">Part complete</p>
                  <p className="craft-finished">Finished</p>
                  {part.row_count === 0
                    ? <p className="craft-pf-band"><strong>Marked reached</strong> · nothing was knitted. Undo Mark reached… is in the ⋯ menu.</p>
                    : <p className="craft-pf-band"><strong>All rows ticked</strong> · {part.done_rows} of {part.row_count} {part.row_word}s ticked</p>}
                </>
              ) : (
                <>
                  {measure ? (
                    // 084 (rule 1): a measured section shows repeats completed, never "of" and never finished; past the estimate it says so quietly.
                    <div className="craft-pf-hd craft-pf-measured"><span className="craft-pf-lab">{repeatsLabel}</span><span className="craft-pf-num">{measure.repeats}</span>{measure.past_estimate && <span className="craft-pf-of craft-pf-past">{pastEstimateText}</span>}</div>
                  ) : (
                    <div className="craft-pf-hd"><span className="craft-pf-lab">{part.quarter > 0 ? "Finish" : "Now"} · {part.row_word}</span><span className="craft-pf-num">{section?.n ?? part.current_row}</span><span className="craft-pf-of">of {section?.of ?? part.total_rows}{part.ridge !== null && <span className="craft-pf-ridge"> · ridge {part.ridge}</span>}</span></div>
                  )}
                  <p className="craft-pf-band"><strong>{section?.name || view.current_segment?.name || "No band for this row"}</strong></p>
                  {part.quarter > 0 && <p className="craft-quarter">{["", "¼", "½", "¾"][part.quarter]} of this {part.row_word} done</p>}
                  {measure && (lineText || sideNow) && <p className="craft-pf-line">{[lineText, sideNow].filter(Boolean).join(" · ")}</p>}
                  <p className="craft-pf-now">{(measure && (dueShapingWords(facts) || facts?.line?.words)) || nowRow?.words || nowRow?.text || part.row_label}</p>
                  {shapingNow && <p className="craft-pf-shaping">{shapingNow}</p>}
                  {measure && measureText !== null && (
                    <div className="craft-cue" role="group" aria-label="Measuring step">
                      <svg aria-hidden="true" viewBox="0 0 24 24" className="craft-cue-i"><path d="M2 15 15 2l7 7L9 22zM6 11l3 3m0-6 2 2m1-5 3 3" /></svg>
                      <p><b>Measure {measureTarget(measureText)}</b>{measureRest(measureText) && <span>{capitalFirst(measureRest(measureText))}</span>}</p>
                      <button type="button" className="craft-cue-btn" onClick={() => { void markReached(); }} disabled={busy !== null} aria-busy={busy === "reached" || undefined}>
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="craft-cue-i craft-cue-check"><path d="M5 12l4 4 10-10" /></svg>Mark reached
                      </button>
                    </div>
                  )}
                  {!measure && view.reach?.check && (
                    <div className="craft-cue" role="group" aria-label="Measuring step">
                      <svg aria-hidden="true" viewBox="0 0 24 24" className="craft-cue-i"><path d="M2 15 15 2l7 7L9 22zM6 11l3 3m0-6 2 2m1-5 3 3" /></svg>
                      <p><b>Measure</b><span>{capitalFirst(measureWords(view.reach.check.text))}</span></p>
                      <button type="button" className="craft-cue-btn" onClick={() => { void openReach(); }} disabled={busy !== null} aria-busy={busy === "reach-preview" || undefined}>
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="craft-cue-i craft-cue-check"><path d="M5 12l4 4 10-10" /></svg>Mark reached
                      </button>
                    </div>
                  )}
                  {rowNotes.length > 0 && <ul className="craft-pf-notes" aria-label={`Notes on ${word} ${section?.n ?? part.current_row}`}>{rowNotes.map((note) => <li key={note.id}>{note.text}</li>)}</ul>}
                  {upcoming.length > 0 && <ol className="craft-pf-then" aria-label={`Upcoming ${part.row_word}s`}>{upcoming.map((entry) => entry.kind === "row"
                    // Fix round 1 (item 9): a row of the next section names it on a line of its own above the row (it may wrap), so the
                    // short "Row N" stays in its column and never prints over the words or into the Pace column.
                    ? <li key={entry.id} data-section-start={upStarts.has(entry.id) ? "" : undefined}>{upStarts.has(entry.id) && <b className="craft-then-sec">{entry.section}</b>}<span>{entry.word ?? part.row_word} {entry.n ?? entry.row}</span><p>{entry.words || entry.text}</p></li>
                    : <li key={`check-${entry.check.id}`} className="craft-then-check"><span>check</span><p>{checkBeforeText(entry.check)} {entry.check.text}</p></li>)}</ol>}
                </>
              )}
            </section>
          ) : <p className="craft-empty">{allFinished ? "Every part is finished. All rows are ticked." : "This project has no craft parts yet."}</p>}
          {/* FR5 (Opus 3-4, Sol 3): the quiet earlier-steps line comes after the Now card, so opening its list never pushes Now under the timer and Row done bar. */}
          <EarlierSteps checks={earlierChecks} busy={busy} onDone={(label, ids) => { void markChecks(label, ids); }} />
          {view.pending_checks.length > 0 && part && (
            <div className="craft-checks">{view.pending_checks.map((pending) => (
              <button key={pending.segment_id} type="button" className="craft-check" onClick={() => setCheck(pending)}>
                <strong>{pending.name} is finished</strong><span>{pending.count ? `Count is ${pending.count.toLocaleString("en-US")}? Confirm to close the band` : "Confirm the count to close the band"}</span>
              </button>
            ))}</div>
          )}
          {/* Duo layout: the timer + Row done bar and the links under it are one foot; in two columns it is pinned at the bottom
              of the left column (craft.css). In one column the wrapper has no box (display: contents), so nothing moves. */}
          {room > 0 && <div className="craft-toast-room" style={{ height: room }} aria-hidden="true" />}
          <div className="craft-foot" ref={footRef}>
            <div className="craft-s2">
              {saved && (
                <div className="craft-toast craft-saved" role="status">
                  <span>{saved.text}{saved.action && <> <button type="button" className="rv-nudge" onClick={saved.action.onClick}>{saved.action.label}</button></>}
                    {saved.href && <> <a className="rv-nudge" href={saved.href} target="_blank" rel="noopener noreferrer">View ↗</a></>}</span>
                  <button type="button" onClick={() => setSaved(null)} aria-label="Dismiss">×</button>
                </div>
              )}
              {toast && (
                <div className="craft-toast" role="status">
                  <span>{toast.word === "round" ? "Round" : "Row"} {toast.n} done</span>
                  <button type="button" onClick={undoToast} aria-label={toast.undo.kind === "sheet" ? `Undo: choose which ${toast.word}s` : `Undo ${toast.word} ${toast.n}`}>{toast.undo.kind === "sheet" ? "Undo…" : "Undo"}</button>
                </div>
              )}
              {reachToast && (
                <div className="craft-toast craft-reach-toast" role="status" ref={reachToastRef}>
                  <span>{reachToast.text}</span>
                  <button type="button" onClick={undoReach} aria-label={reachToast.kind === "raise" ? `Undo added ${word}s` : reachToast.kind === "switch-back" ? "Undo Switch back" : "Undo Mark reached"}>{reachToast.kind === "raise" ? "Undo…" : "Undo"}</button>
                </div>
              )}
              <div className="craft-timer" data-state={timer ? (timer.running ? "running" : "paused") : "idle"}>
                <div className="craft-timer-main">
                  <span className="craft-timer-clock" role="timer" aria-label={`Timer ${clockText(elapsed)}`}>{clockText(elapsed)}</span>
                  <p className="craft-timer-state">{timer?.running && <span className="craft-dot" aria-hidden="true" />}{timerState}</p>
                </div>
                <div className="craft-timer-buttons">
                  {timer && <Button variant="secondary" size="md" onClick={() => setSheet("timer")} disabled={busy !== null}>± time</Button>}
                  <Button variant={timer?.running ? "secondary" : "primary"} size="lg" onClick={timerButton} disabled={busy !== null || !part} aria-busy={busy === "timer" || undefined}>
                    {timer ? (timer.running ? "Pause" : "Resume") : "Start"}
                  </Button>
                </div>
                {leftOn && timer && (
                  <div className="craft-leftover" role="status">
                    <p>{minutesText(elapsed / 60)} on the timer. Was it left on?</p>
                    <Button variant="secondary" size="sm" onClick={() => setSheet("timer")}>Stopped earlier…</Button>
                    <Button variant="ghost" size="sm" onClick={() => setLeftOnOk(timer.sitting_started_at)}>It&apos;s right</Button>
                  </div>
                )}
                {timer?.running && !screenOn && <p className="craft-tip">Tip: set Auto-Lock to Never while you craft.</p>}
              </div>
              {failure && (
                <div className="craft-failure" role="alert">
                  <p>{failure.text}</p>
                  {failure.retry && <Button variant="secondary" size="sm" onClick={failure.retry}>Retry</Button>}
                  <Button variant="ghost" size="sm" onClick={() => setFailure(null)} aria-label="Dismiss">×</Button>
                </div>
              )}
              {part && (
                <div className="craft-actions">
                  <Button variant="secondary" size="lg" className="craft-log" onClick={() => setSheet("log")} disabled={busy !== null}>Log sitting</Button>
                  <button type="button" className="craft-done" onClick={rowDone} disabled={busy !== null || part.finished} aria-busy={busy === "row" || undefined}>
                    <span>✓ {Word} done</span>
                    <small>{part.finished ? "all ticked" : `${word} ${section?.n ?? part.current_row}${nextLabel ? ` → ${nextLabel}` : " (last)"}`}</small>
                  </button>
                </div>
              )}
            </div>
            {part && (
              <div className="craft-actions-more">
                <button type="button" onClick={() => openUndo("undo")}>Undo {word}s…</button>
                <button type="button" onClick={() => setSheet("fix")}>Fix count…</button>
                <button type="button" onClick={() => openUndo("rip")}>Ripped back…</button>
                <button type="button" onClick={() => setSheet("note")}>Note</button>
              </div>
            )}
          </div>
          {/* E2: the Today box above replaces this; it stays only while the estimate can't be read. */}
          {!estimate && <section className="craft-today" aria-label="Today"><h3>Today</h3><p><strong>{view.today.rows}</strong> rows ticked <span>·</span> <strong>{view.today.minutes}</strong> min</p></section>}
        </section>
        <aside className="craft-inside" aria-label="Project details">
          <CraftPaceSection estimate={estimate} projectId={projectId} reload={paceKey} onAddRows={addRows} />
          {view.ravelry && (view.ravelry.available || ravelryLink) && (
            <section className="rv-section" aria-label="Pattern and yarn"><h2>Pattern &amp; yarn</h2>
              <RavelryCard state={view.ravelry} view={view} link={ravelryLink} busy={ravelryBusy} onLink={() => setRavelrySheet("link")} onImportAgain={() => setRavelrySheet("again")} onUnlink={() => { void unlinkRavelry(); }} onEditGear={setGearFocus} />
            </section>
          )}
          <section><h2>Parts</h2><PartsList view={view} estimate={estimate} busy={busy?.startsWith("part-") ? busy.slice(5) : null}
            onPick={(partId) => { void act(`part-${partId}`, "part", { part_id: partId, expected_part_id: part?.id ?? null }); }} onChangeTotal={(partId) => openTotal(partId)} />
            {view.frogs.length > 0 && (
              <div className="craft-frogs">
                <h3>Ripped back</h3>
                <ol aria-label="Ripped back history">{view.frogs.map((frog) => (
                  <li key={frog.id}>
                    <div><time dateTime={frog.created_at}>{new Date(frog.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })}</time>
                      <strong>{view.parts.length > 1 ? `${frog.part_name} · ` : ""}{namedRowsText(frog.row_word === "round" ? "round" : "row", Array.from({ length: frog.to_row - frog.from_row + 1 }, (_, i) => frog.from_row + i), namesOfPart(frog.part_id))}</strong></div>
                    {frog.note && <p>{frog.note}</p>}
                    <p className="craft-meta">{frog.sittings_left_out ? `${frog.sittings_left_out} ${frog.sittings_left_out === 1 ? "sitting" : "sittings"} left out of speed` : "No sitting left out of speed"}</p>
                  </li>
                ))}</ol>
              </div>
            )}
          </section>
          <section><h2>Bands</h2>{view.segments.length ? <><div className="craft-strip" aria-label="Band progress">{view.segments.map((segment) => <span key={segment.id} data-state={segment.state} title={`${segment.name}: ${segment.from_n ?? segment.from_row}–${segment.to_n ?? segment.to_row}, ${segment.state}`} style={{ flexGrow: segment.to_row - segment.from_row + 1 }} />)}</div><ol className="craft-bands">{view.segments.map((segment) => <li key={segment.id} data-state={segment.state} aria-current={segment.state === "current" ? "step" : undefined}><span>{segment.state === "done" ? "✓ " : ""}{segment.name}</span><span>{sectionWordOf(segment, part?.part_row_word)}s {segment.from_n ?? segment.from_row}–{segment.to_n ?? segment.to_row}<small>{segment.state}</small></span></li>)}</ol></> : <p>No bands yet.</p>}
            {view.next_segment && <div className="craft-peek"><p className="craft-eyebrow">Coming up</p><h3>{view.next_segment.name}</h3><p>{sectionWordOf(view.next_segment, part?.part_row_word)}s {view.next_segment.from_n ?? view.next_segment.from_row}–{view.next_segment.to_n ?? view.next_segment.to_row}</p></div>}
          </section>
          <section><h2>Next rows</h2>{nextEntries.length ? <ol className="craft-next">{nextEntries.map((entry) => entry.kind === "row"
            ? <li key={entry.id} className="craft-next-row" data-section-start={nextStarts.has(entry.id) ? "" : undefined}>{nextStarts.has(entry.id) && <b className="craft-then-sec">{entry.section}</b>}<span>{entry.word ?? part?.row_word} {entry.n ?? entry.row}</span><p>{entry.words || entry.text}</p></li>
            : <li key={`check-${entry.check.id}`} className="craft-next-check">{checkBeforeText(entry.check)} {entry.check.text}</li>)}</ol> : <p>No unticked rows.</p>}</section>
          <section><h2>Recent sittings</h2>{view.recent_sittings.length > 0 && <p className="craft-meta craft-wholepiece">Whole-piece history: rows here count from the piece&apos;s first row, not from each section.</p>}{view.recent_sittings.length ? <ol className="craft-sittings">{view.recent_sittings.map((sitting) => <li key={sitting.id}><div><time dateTime={sitting.date}>{sitting.date}</time><strong>{sitting.minutes} min</strong></div><p>{sittingRowsText(sitting)}</p>{sitting.note && <p>{sitting.note}</p>}{sitting.excluded_from_stats && <p className="craft-meta">{sitting.exclude_reason ? `Left out of speed: ${sitting.exclude_reason}` : "Excluded from pace stats"}</p>}</li>)}</ol> : <p>No sittings logged yet.</p>}</section>
          {view.notes.length > 0 && <section><h2>Notes</h2><p className="craft-meta craft-wholepiece">Whole-piece history: a note&apos;s row counts from the piece&apos;s first row, not from its section.</p><ul className="craft-notes">{view.notes.map((note) => <li key={note.id}><small>{"section" in note && note.section ? movedNoteLabel(note, view) : note.row ? `${view.parts.find((p) => p.id === note.part_id)?.part_row_word === "round" ? "Round" : "Row"} ${note.row}` : movedNoteLabel(note, view)} · {note.created_at.slice(0, 10)}</small><p>{note.text}</p>
            <button type="button" aria-label={`Delete note: ${note.text.slice(0, 40)}`} onClick={() => { void act("note", "notes", { id: note.id }, undefined, undefined, "DELETE"); }}>Delete</button></li>)}</ul></section>}
        </aside>
      </div>
      {part && sheet === "log" && <LogSittingSheet open onClose={() => setSheet(null)} view={view} part={part} send={send} onSaved={(reply) => { setSheet(null); onSittingSaved(reply); }} />}
      {part && sheet === "log-then-start" && <LogSittingSheet open thenStart onClose={() => setSheet(null)} view={view} part={part} send={send}
        onSaved={(reply) => { setSheet(null); onSittingSaved(reply); void act("timer", "timer", { action: "start", part_id: part.id }, undefined, onTimerRefusal); }} />}
      {part && sheet === "undo" && <UndoRowsSheet open onClose={() => setSheet(null)} view={view} part={part} send={send} initialTo={undoTo} initialMode={undoMode} onRipped={onRipped} />}
      {part && sheet === "fix" && <FixCountSheet open onClose={() => setSheet(null)} view={view} part={part} send={send} />}
      {totalPart && sheet === "total" && <ChangeTotalSheet key={totalPart.id} open onClose={() => setSheet(null)} view={view} part={totalPart} send={send}
        onSaved={(reply) => {
          setSheet(null);
          // 084 (follow-up 2): a raise can be undone while its rows are untouched: "2 rounds added · Undo…".
          const result = reply.body?.result as { change_id?: string; added?: number } | undefined;
          const w = totalPart.row_word === "round" ? "round" : "row";
          if (result?.change_id && (result.added ?? 0) > 0) showUndoToast(`${totalPart.name}: ${result.added} ${result.added === 1 ? w : `${w}s`} added`, result.change_id, "raise", { partName: totalPart.name });
        }} />}
      {sheet === "parts" && <PartsSheet open onClose={() => setSheet(null)} view={view} send={send} onChangeTotal={(partId) => openTotal(partId)} estimate={estimate} />}
      {sheet === "pace" && estimate && <CraftPaceSheet estimate={estimate} projectId={projectId} onClose={() => setSheet(null)} reload={paceKey} onAddRows={addRows} />}
      {part && sheet === "add-rows" && <AddRowsSheet open onClose={() => setSheet(null)} view={view} part={part} send={send} sittings={noRowSittings} sittingParts={estimate?.sitting_parts}
        onSaved={(reply, target) => { setSheet(null); confirm(sittingRowsAddedText(target.word, (reply.body?.result ?? {}) as Parameters<typeof sittingRowsAddedText>[1], target.parts > 1 ? target.name : null)); }} />}
      {part && sheet === "reach" && reachPlan && <MarkReachedSheet plan={reachPlan} send={send} onClose={() => setSheet(null)} onReached={onReached}
        nextSection={view.next_segment?.name ?? null} />}
      {sheet === "undo-reached" && reachedUndo && <CounterUndoSheet kind={reachedUndo.kind} changes={[reachedUndo]} word={word === "round" ? "round" : "row"} send={send} onClose={() => setSheet(null)}
        onDone={(_reply, change) => { setSheet(null); confirm(change.kind === "mark_reached" ? `Mark reached undone. ${change.section_name ?? "The section"} is open again at the same count.` : "Mark reached undone. The removed rounds are back and the step is unticked.".replace("rounds", `${word}s`)); }} />}
      {sheet === "undo-switch" && view.counter_undo?.switch_back && <CounterUndoSheet kind="switch_back" changes={[view.counter_undo.switch_back]} word={word === "round" ? "round" : "row"} send={send} onClose={() => setSheet(null)}
        onDone={(_reply, change) => { setSheet(null); confirm(`Switch back undone. ${change.section_name ?? "The section"} is measured again.`); }} />}
      {sheet === "undo-raise" && raiseUndo && <RaiseUndoSheet key={raiseUndo.changeId} changeId={raiseUndo.changeId} partName={raiseUndo.partName} word={word === "round" ? "round" : "row"} send={send} onClose={() => setSheet(null)}
        onDone={(_reply, plan) => { setSheet(null); confirm(`Removed the ${plan.rows.length} added ${plan.rows.length === 1 ? word : `${word}s`}. The total is back to ${plan.previous_total}.`); }} />}
      {sheet === "convert" && <ConvertSheet send={send} onClose={() => setSheet(null)}
        onConverted={(reply) => {
          setSheet(null);
          const done = ((reply.body?.result as { converted?: { summary?: string }[] } | undefined)?.converted ?? []);
          confirm(`Converted ${done.length} ${done.length === 1 ? "section" : "sections"}. Tap Mark reached when it measures. Switch back is in the ⋯ menu.`);
        }} />}
      {sheet === "switch-back" && <SwitchBackSheet send={send} onClose={() => setSheet(null)}
        onSwitched={(reply) => {
          setSheet(null);
          const switched = ((reply.body?.result as { switched?: { change_id?: string }[] } | undefined)?.switched ?? []).map((entry) => entry.change_id).filter((id): id is string => Boolean(id));
          if (switched.length) showUndoToast(`Switched back: listed ${word}s again`, switched[switched.length - 1], "switch-back", { more: switched.slice(0, -1) });
        }} />}
      {reachAsk && <ReachConfirmSheet message={reachAsk.message} sectionName={reachAsk.name} onContinue={() => setReachAsk(null)} onFinish={() => markReached(true)} />}
      {sheet === "undo-relabel" && view.counter_undo?.relabel.length > 0 && <CounterUndoSheet kind="relabel" changes={view.counter_undo.relabel} word={word === "round" ? "round" : "row"} send={send} onClose={() => setSheet(null)}
        onDone={(_reply, change) => { setSheet(null); confirm(`${change.section_name ?? "That section"}: label fix undone. The old labels are back.`); }} />}
      {sheet === "undo-numbers" && view.counter_undo?.numbers.length > 0 && <CounterUndoSheet kind="numbers" changes={view.counter_undo.numbers} word={word === "round" ? "round" : "row"} send={send} onClose={() => setSheet(null)}
        onDone={(_reply, change) => { setSheet(null); confirm(`${change.section_name ?? "That section"}: back to counting in the section. No words changed.`); }} />}
      {sheet === "relabel" && <RelabelSheet projectId={projectId} word={word === "round" ? "round" : "row"} partCount={view.parts.length} send={send} onClose={() => setSheet(null)}
        onFixed={(reply) => {
          setSheet(null);
          const done = ((reply.body?.result as { changes?: { action: string; section_name: string; changed: number }[] } | undefined)?.changes ?? []);
          const text = done.map((change) => change.action === "fix"
            ? `${change.section_name}: ${change.changed} ${change.changed === 1 ? "label" : "labels"} fixed`
            : `${change.section_name}: keeping the pattern's numbers`).join(" · ");
          confirm(`${text || "Saved"}. Undo is in the ⋯ menu.`);
        }} />}
      {sheet === "check-first" && <CheckFirstSheet checks={dueChecks} onClose={() => setSheet(null)} onYes={checksThenRow} onNotYet={() => { setSheet(null); rowDoneNow(); }} />}
      {sheet === "note" && <NoteSheet open onClose={() => setSheet(null)} part={part} send={send} />}
      {sheet === "timer" && <TimerFixSheet open onClose={() => setSheet(null)} view={view} send={send} />}
      {sheet === "new-day" && <NewDaySheet open onClose={() => setSheet(null)} view={view} onSaveFirst={() => setSheet("log-then-start")}
        onKeepGoing={async () => {
          const reply = await send("timer", timerBody("resume", { force: true }));
          if (reply.ok) { setSheet(null); return null; }
          return reply.error;
        }} />}
      {ravelrySheet === "link" && <RavelryLinkSheet projectId={projectId} view={view} onClose={() => setRavelrySheet(null)} onLinked={(next) => { accept(next); setRavelrySheet(null); confirm("Linked to Ravelry. Pattern & yarn imported."); }} />}
      {ravelrySheet === "again" && ravelryLink && <RavelryLinkSheet projectId={projectId} view={view} again={{ ravelry_id: ravelryLink.project.ravelry_id, url: ravelryLink.project.url, part_id: ravelryLink.part_id }}
        onClose={() => setRavelrySheet(null)} onLinked={(next) => { accept(next); setRavelrySheet(null); confirm("Imported again from Ravelry."); }} />}
      {ravelrySheet === "send" && ravelryLink && <RavelrySendSheet projectId={projectId} view={view} link={ravelryLink} onClose={() => setRavelrySheet(null)} onSent={onRavelrySent} />}
      {ravelrySheet === "card" && view.ravelry && <RavelryCardSheet state={view.ravelry} view={view} link={ravelryLink} busy={ravelryBusy} onClose={() => setRavelrySheet(null)}
        onLink={() => setRavelrySheet("link")} onImportAgain={() => setRavelrySheet("again")} onUnlink={() => { void unlinkRavelry(); }}
        onEditGear={(focus) => { setRavelrySheet(null); setGearFocus(focus); }} />}
      {gearFocus && <GearSheet projectId={projectId} focus={gearFocus} onClose={() => setGearFocus(null)}
        onSaved={(next, summary) => { accept(next as Screen); confirm(`✓ Saved. ${summary}`); }} />}
      {part && <BandCloseSheet key={check?.segment_id ?? "none"} check={check} onClose={() => setCheck(null)} part={part} send={send} />}
      <TimerConflictSheet other={conflict} onClose={() => setConflict(null)} onDiscardAndStart={async () => {
        if (!conflict) return null;
        try {
          const res = await fetch(`/api/craft/${conflict.project_id}/timer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "discard", expected_version: conflict.version }) });
          if (!res.ok) return writeFailureText(res.status, await res.json().catch(() => null));
        } catch { return writeFailureText(null, null); }
        setConflict(null);
        await act("timer", "timer", { action: "start", ...(part ? { part_id: part.id } : {}) }, undefined, onTimerRefusal);
        return null;
      }} />
    </main>
  );
}

const capitalFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** The toast's Undo: one row (074's undo_one, or 084's correction in a measured section), or the Undo rows… sheet. */
type ToastUndo = { kind: "one"; body: Record<string, unknown> } | { kind: "sheet"; to: number };

/** A sitting's rows on the screen, as S2 wrote them ("Blanket: row 61 · Blanket: row 62"), plus S3's "Blanket: part of row 63". */
function sittingRowsText(sitting: CraftView["recent_sittings"][number]): string {
  const pieces = [...sitting.rows.map((row) => `${row.part_name}: ${row.row_word} ${row.row}`),
    ...sitting.in_progress_rows.map((row) => `${row.part_name}: part of ${row.row_word} ${row.row}`)];
  return pieces.length ? pieces.join(" · ") : "No linked rows";
}
