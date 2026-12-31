"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { CraftProjectOption, CraftView } from "@/lib/craft";
import { CraftScreenMenu, type CraftMenuAction } from "@/components/craft/CraftScreenMenu";
import { CraftDialog, CraftHeader, LastChangeDialog, MatchDialog, ProjectsDialog, type CraftMode } from "@/components/craft/CraftChrome";
import { CraftCounter, type Notice } from "@/components/craft/CraftCounter";
import { CraftDetails, tabButtonId, type DetailsTab } from "@/components/craft/CraftDetails";
import { EditSection, type SavedSection } from "@/components/craft/CraftEdit";
import {
  AddRowsSheet, BandCloseSheet, ChangeTotalSheet, CheckFirstSheet, ConvertSheet, CounterUndoSheet, FixCountSheet, LogSittingSheet, MarkReachedSheet, NoteSheet, PartsSheet,
  RaiseUndoSheet, ReachConfirmSheet, RelabelSheet, SwitchBackSheet, UndoRowsSheet, type BandCheck, type Send, type SendReply,
} from "@/components/craft/CraftSheets";
import { AdjustTimeSheet } from "@/components/craft/CraftAdjustTime";
import { useWakeLock } from "@/components/craft/useWakeLock";
import { useAllPace, useCraftPace } from "@/components/craft/CraftPace";
import { CraftPacePage, type Sitting } from "@/components/craft/CraftPacePage";
import { BreakTime } from "@/components/craft/CraftBreakTime";
import {
  VIEW_REFRESH_MS, checkBatches, clockOffsetMs, frogReason, minutesText, newIdempotencyKey, savedSittingText, sittingRowsAddedText, timerElapsedAt, writeFailureText, type RowWord,
} from "@/lib/craft/actions";
import { RavelryCardSheet, RavelryLinkSheet, RavelrySendSheet, hereFor, pauseSendOffer, ravelryCall, sendResultText, type LastSend, type SendResult } from "@/components/craft/CraftRavelry";
import { RavelryEditsSheet, useRavelryEdits } from "@/components/craft/CraftRavelryEdits";
import { linkForPart, type RavelryEdits, type RavelryState } from "@/lib/ravelry/types";
import { GearSheet, type GearFocus } from "@/components/craft/CraftGear";
import { percentFor } from "@/lib/ravelry/progress";
import { CRAFT_TWO_COLUMN_QUERY, watchTwoColumn } from "@/lib/craft/layout";
import { reachRefusalText, reachedText, type ReachPlan } from "@/lib/craft/counter";
import { toolWord } from "@/lib/craft/needles";
import { reachedRepeatsText, type CraftPosition } from "@/lib/craft/measured";
import { checkFirstActions } from "@/lib/craft/check-first";
import { arrivalText, carryAfter, counterModel, dayClockSeconds, noticeMs, type CueAction } from "@/lib/craft/counter-view";
import { undoKey, type LastChange, type UndoRequest } from "@/lib/craft/last-change";
import { createQuietTimer, readQuietReply, type QuietOutcome } from "@/lib/craft/quiet-timer";
import { savedElsewhereText, switchUnsavedText, takeNote, type QuietSaved } from "@/lib/craft/project-switch";
import { adjustOutcome, adjustTargetOf, adjustedMinutes, readAdjustReply, sittingAdjustBody, timerAdjustBody, type AdjustOutcome, type AdjustReply, type AdjustSitting, type AdjustTarget } from "@/lib/craft/adjust-time";
import { breakLabel, craftBreak } from "@/lib/craft/break-time";
import { dayMark } from "@/lib/craft/today-line";
import { useTodayLine } from "@/components/craft/useTodayLine";
import { useProjectSwitch } from "@/components/craft/useProjectSwitch";
import "./craft.css";
import "./craft-clay.css";
import "./craft-counter.css";
import "./craft-pace.css";

type Screen = CraftView & { projects?: CraftProjectOption[]; ravelry?: RavelryState | null };
type SheetName = "log" | "undo" | "fix" | "total" | "note" | "parts" | "check-first" | "break" | "add-rows" | "reach" | "undo-reached" | "undo-relabel" | "undo-numbers" | "relabel"
  | "convert" | "switch-back" | "undo-switch" | "undo-raise" | "projects" | "match" | "last-change";
type Position = { section_key: string; done: number };
/** A write that never got an answer: the same body (the same one-time key) again, while the place it was made from still stands. */
interface Unsent { retry: () => void; position: Position | null }
interface Attempt { /** The project it is for: this screen's, or the one whose details Pace shows. */ target?: string; onOk?: (reply: SendReply) => void; onNotOk?: (reply: SendReply) => boolean; method?: "POST" | "DELETE" }
/** What the last quiet pause or start rounded off the clock, for as long as today's saved minutes stay what they were. */
interface Carry { date: string; minutes: number; seconds: number }

type TimerReply = SendReply & { reason: string | null; lost: boolean };
/** While the connection is down the screen asks again this often. */
const OFFLINE_RETRY_MS = 5000;

/**
 * The craft screen (slice 2: mock-craft-v3-clay). The counter on the left, the pattern on the right (on a phone, one tap
 * away), Pace behind the header. Every tap is one server write guarded by a one-time key and the place the screen showed,
 * and each reply carries the fresh view, so the count is always the server's: nothing is ever counted on the screen
 * alone. The timer is quiet (085): it saves its own sittings on pause, on a switch of project and past the break time;
 * the screen asks it to settle on load and whenever it is visible again. 074's timer route is only called for Adjust time.
 */
export function CraftScreen({ view: initial, mode: firstMode = "counter" }: { view: Screen; mode?: CraftMode }) {
  const [view, setView] = useState<Screen>(initial);
  const [offset, setOffset] = useState(0);
  const [mode, setMode] = useState<CraftMode>(firstMode);
  const [busy, setBusy] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [unsent, setUnsent] = useState<Unsent | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [carry, setCarry] = useState<Carry | null>(null);
  // Keep awake: the ☀ / the ⋯ line; until it is tapped the screen stays awake while the timer runs, as before.
  const [awake, setAwake] = useState<boolean | null>(null);
  // Phone: the pattern covers the counter. Both panes stay mounted, so the count, the timer, open lines and both scrolls keep.
  const [reading, setReading] = useState(false);
  /** Edit section, over the right pane. `back`: whether the pane was open before (a phone goes back to the counter). */
  const [editing, setEditing] = useState<{ segmentId: string; back: boolean; undo?: SavedSection } | null>(null);
  // The right pane's tab. All three stay mounted, so a line opened by hand is still open on the way back.
  const [tab, setTab] = useState<DetailsTab>("pattern");
  const [sheet, setSheet] = useState<SheetName | null>(null);
  // 084: Mark reached with shaping left asks first ("One decrease remaining. …").
  const [reachAsk, setReachAsk] = useState<{ partId: string; segmentId: string; name: string; message: string } | null>(null);
  // 084: the raise whose Undo sheet is open.
  const [raiseUndo, setRaiseUndo] = useState<{ changeId: string; partName: string } | null>(null);
  const [reachPlan, setReachPlan] = useState<ReachPlan | null>(null);
  // Adjust time: the sitting whose sheet is open.
  const [adjusting, setAdjusting] = useState<AdjustTarget | null>(null);
  const [undoTo, setUndoTo] = useState<number | undefined>(undefined);
  const [undoMode, setUndoMode] = useState<"undo" | "rip">("undo");
  const [ravelrySheet, setRavelrySheet] = useState<"link" | "again" | "send" | "card" | "edits" | null>(null);
  const [lastSend, setLastSend] = useState<LastSend | null>(null);
  const [ravelryBusy, setRavelryBusy] = useState(false);
  const [gearFocus, setGearFocus] = useState<GearFocus | null>(null);
  const [check, setCheck] = useState<BandCheck | null>(null);
  // S3 FR3: Change total… works on any part (the Parts list); null = the screen's part.
  const [totalPartId, setTotalPartId] = useState<string | null>(null);
  // Craft estimates FR1 (P2-5): every saved write that can change the estimate re-reads it at once; notes and Match can't.
  const [writes, setWrites] = useState(0);
  // Pace: the project whose details show (this screen's until a card's Details), and that project's own view when it is another.
  const [paceId, setPaceId] = useState(initial.project.id);
  const [other, setOther] = useState<{ view: Screen | null; failed: boolean }>({ view: null, failed: false });
  // Pace is read again when the page comes back into view, or by Try again.
  const [looks, setLooks] = useState(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The message showing is "No answer" to a tap on the timer. */
  const unsure = useRef(false);
  const projectId = view.project.id;

  // ── Messages: one at a time, in the footnote's place ───────────────────────
  const say = useCallback((text: string, extra: Omit<Notice, "id" | "text"> = {}) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    const id = Date.now() + Math.random(); unsure.current = false;
    setNotice({ id, text, ...extra });
    if (!extra.sticky) noticeTimer.current = setTimeout(() => setNotice((now) => (now?.id === id ? null : now)), noticeMs(text, Boolean(extra.button || extra.href)));
  }, []);
  const fail = useCallback((text: string, retry: (() => void) | null = null) => say(text, { tone: "fail", sticky: true, ...(retry ? { button: { label: "Retry", onClick: retry } } : {}) }), [say]);
  const hush = useCallback(() => { if (noticeTimer.current) clearTimeout(noticeTimer.current); unsure.current = false; setNotice(null); }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  // ── Reading and writing ────────────────────────────────────────────────────
  const accept = useCallback((next: Screen | undefined | null) => {
    if (!next) return;
    if (next.project?.id !== projectId) {
      // A write for the project Pace shows; any other project's reply is for no one here.
      setOther((now) => (now.view?.project.id === next.project?.id && Date.parse(next.server_now) >= Date.parse(now.view.server_now) ? { view: next, failed: false } : now));
      return;
    }
    // A read that left before a write but came back after it is older than what is on the screen: it is dropped.
    setView((now) => (Date.parse(next.server_now) < Date.parse(now.server_now) ? now
      : { ...next, projects: next.projects ?? now.projects, ravelry: next.ravelry !== undefined ? next.ravelry : now.ravelry }));
    setOffset(clockOffsetMs(next.server_now, Date.now()));
  }, [projectId]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/craft/${projectId}`, { cache: "no-store" });
      setOffline(false);
      if (res.ok) accept(await res.json());
    } catch { setOffline(true); }
  }, [projectId, accept]);

  const sendTo = useCallback(async (target: string, kind: Parameters<Send>[0], body: Record<string, unknown>, method: "POST" | "DELETE" = "POST"): Promise<SendReply> => {
    let res: Response;
    try {
      res = await fetch(`/api/craft/${target}/${kind}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      setOffline(true);
      return { ok: false, status: null, body: null, error: writeFailureText(null, null) };
    }
    setOffline(false);
    const json = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (json && typeof json === "object" && "view" in json) accept(json.view as Screen);
    const saved = kind === "quiet-timer" ? Boolean((json?.result as { saved?: unknown } | undefined)?.saved) : kind === "section" ? body.action === "commit" : kind !== "notes" && kind !== "match" && kind !== "break";
    if (res.ok && saved) setWrites((n) => n + 1);
    return { ok: res.ok, status: res.status, body: json, error: res.ok ? null : writeFailureText(res.status, json as { error?: string } | null) };
  }, [accept]);
  const send: Send = useCallback((kind, body, method) => sendTo(projectId, kind, body, method), [projectId, sendTo]);

  /**
   * A write from the screen itself (not a sheet). No answer: the same body, with the same one-time key, can be sent
   * again. A 409 or 400 means nothing was saved and the screen now shows the server's state: its words, and no retry.
   */
  const act = useCallback((label: string, kind: Parameters<Send>[0], body: Record<string, unknown>, { target, onOk, onNotOk, method = "POST" }: Attempt = {}): Promise<SendReply> => {
    const attempt = async (): Promise<SendReply> => {
      setBusy(label); hush(); setUnsent(null);
      const reply = await sendTo(target ?? projectId, kind, body, method);
      setBusy(null);
      if (reply.ok) { onOk?.(reply); return reply; }
      if (onNotOk?.(reply)) return reply;
      if (reply.status === null) setUnsent({ retry: () => { void attempt(); }, position: (body.position as Position | undefined) ?? null });
      else fail(reply.error ?? "Not saved. Try again.", reply.status >= 500 ? () => { void attempt(); } : null);
      return reply;
    };
    return attempt();
  }, [sendTo, projectId, hush, fail]);

  // Ravelry 2b: edits of the needles, gauge and notes that are still to go; the screen asks for them while it is open.
  const acceptEdits = useCallback((edits: RavelryEdits) => setView((now) => (now.ravelry ? { ...now, ravelry: { ...now.ravelry, edits } } : now)), []);
  useRavelryEdits(projectId, view.ravelry, offline, looks, acceptEdits);

  // ── The quiet timer ────────────────────────────────────────────────────────
  const quiet = useMemo(() => createQuietTimer(async (body, to) => {
    const reply = await sendTo(to ?? projectId, "quiet-timer", { ...body });
    return readQuietReply({ ...reply, reason: (reply.body?.reason as string | undefined) ?? null, lost: false as boolean });
  }, newIdempotencyKey), [projectId, sendTo]);
  const tapAgain = useRef<(out: QuietOutcome<TimerReply>, other: string | null, shown: number | null) => void>(() => {});
  /** What a timer call did, in a few words (nothing when it simply runs or saved as expected). */
  const timerSaid = useCallback((out: QuietOutcome<TimerReply>, other: string | null, shown: number | null) => {
    if (out.state !== "answered") return;
    // "No answer" has its answer now, whichever way the tap went again.
    if (unsure.current) hush();
    if (!out.reply.ok) { fail(out.reply.error ?? "The timer wasn't saved. Try again."); return; }
    const result = out.reply.body?.result as { status?: string; saved?: QuietSaved | null; today_minutes?: number } | undefined;
    const reply = out.reply.body?.view as Screen | undefined;
    // Paused from here, the timer was another project's: that project's view isn't this screen's, so it is read again.
    const elsewhere = Boolean(reply && reply.project?.id !== projectId), fresh = elsewhere ? undefined : reply;
    if (elsewhere) void refresh();
    const saved = result?.saved ?? null;
    const today = result?.today_minutes ?? fresh?.today.minutes ?? 0;
    if (saved && saved.project_id !== projectId) { if (saved.ended_by === "break") setCarry(null); say(savedElsewhereText(saved, other)); return; }
    // The sitting just saved can be put right at once (forgot to start, forgot to pause). Its version comes with the fresh view; else the sheet reads it.
    const adjust = saved ? { offerSend: true, button: { label: "Adjust", onClick: () => setAdjusting({ kind: "sitting", sitting: fresh?.recent_sittings.find((sitting) => sitting.id === saved.session_id)
      ?? { id: saved.session_id, date: saved.session_date, minutes: saved.minutes, started_at: saved.started_at, ended_at: saved.ended_at, updated_at: null } }) } } : {};
    if (saved?.ended_by === "break") { setCarry(null); say(`Timer ended at your break time · ${minutesText(saved.minutes)} saved. Add back is in Pace.`, adjust); return; }
    if (saved && out.action === "pause") say(`${minutesText(saved.minutes)} saved`, adjust);
    if (saved && shown !== null && fresh) { setCarry({ date: fresh.today.date, minutes: today, seconds: carryAfter(shown, today) }); return; }
    if (out.action === "pause" && result?.status === "ok" && !saved) { setCarry(null); say("Under a minute, so nothing was saved."); }
  }, [fail, say, hush, projectId, refresh]);
  /** A tap on the timer that got no answer while the connection is up: says so, with the same tap again. (Offline, the screen sends it by itself.) */
  const tapSaid = useCallback((out: QuietOutcome<TimerReply>, other: string | null, shown: number | null) => {
    timerSaid(out, other, shown);
    if (out.state !== "unanswered" || (out.reply.status === null && !out.reply.lost)) return;
    const again = async () => {
      const turn = quiet.retry();
      if (!turn) return;
      setBusy("timer"); hush();
      const next = await turn;
      setBusy(null); tapAgain.current(next, other, shown);
    };
    fail(out.reply.lost ? "No answer, so the timer may not be saved yet." : out.reply.error ?? "The timer wasn't saved.", () => { void again(); });
    unsure.current = true;
  }, [timerSaid, quiet, hush, fail]);
  useEffect(() => { tapAgain.current = tapSaid; }, [tapSaid]);
  // Settle on load and when the page is visible again (a GET never writes); every 30 s while visible, read only.
  useEffect(() => {
    let live = true;
    const settle = async () => {
      const out = await quiet.settle(null);
      if (!live) return;
      timerSaid(out, null, null);
      if (out.state !== "answered" || !out.reply.ok) void refresh();
    };
    const first = setTimeout(() => {
      // Opened by a choice that saved another project's sitting: its words, once.
      const said = takeNote(projectId);
      if (said) say(said);
      void settle();
    }, 0);
    let interval: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (!interval) interval = setInterval(() => { void refresh(); }, VIEW_REFRESH_MS); };
    const stop = () => { if (interval) { clearInterval(interval); interval = null; } };
    const onVisibility = () => { if (document.visibilityState === "visible") { void settle(); start(); setLooks((n) => n + 1); } else stop(); };
    const onOnline = () => { void settle(); setLooks((n) => n + 1); };
    const onOffline = () => setOffline(true);
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      live = false; clearTimeout(first); stop();
      document.removeEventListener("visibilitychange", onVisibility); window.removeEventListener("pageshow", onVisibility);
      window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline);
    };
  }, [quiet, refresh, timerSaid, projectId, say]);
  // Offline: ask again every few seconds, sending an unanswered timer tap first; the buttons come back with the answer.
  useEffect(() => {
    if (!offline) return;
    const id = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (quiet.waiting()) void quiet.settle(null).then((out) => timerSaid(out, null, null)); else void refresh();
    }, OFFLINE_RETRY_MS);
    return () => clearInterval(id);
  }, [offline, quiet, refresh, timerSaid]);

  const part = view.active_part;
  const timer = view.timer;
  const running = Boolean(timer?.running);
  const carrySeconds = carry && carry.date === view.today.date && carry.minutes === view.today.minutes ? carry.seconds : 0;
  async function toggleTimer() {
    const shown = dayClockSeconds(view.today.minutes, timer ? timerElapsedAt(timer, Date.now() + offset) : 0, carrySeconds);
    const other = view.other_timer?.project_name ?? null;
    setBusy("timer"); hush();
    const out = await (running && timer ? quiet.pause(part?.id ?? null, timer.version) : quiet.start(part?.id ?? null));
    setBusy(null);
    tapSaid(out, other, shown);
  }

  // ── Adjust time ────────────────────────────────────────────────────────────
  /** The running sitting, else today's newest; with neither, Log sitting…. */
  function openAdjust() {
    const target = adjustTargetOf(view);
    if (target) { hush(); setAdjusting(target); } else if (part) setSheet("log");
  }
  /** A sitting whose version the screen doesn't have, read before its sheet can save. "gone": deleted since. Null: not read. */
  async function readSitting({ id, date, project_id = projectId }: AdjustSitting): Promise<AdjustSitting | "gone" | null> {
    try {
      const res = await fetch(`/api/work-sessions?project_id=${encodeURIComponent(project_id)}&since=${date}`, { cache: "no-store" });
      if (!res.ok) return null;
      const { sessions } = await res.json() as { sessions: (Omit<AdjustSitting, "date"> & { session_date: string })[] };
      const now = sessions.find((session) => session.id === id);
      return now ? { id, project_id, date: now.session_date, minutes: now.minutes, started_at: now.started_at, ended_at: now.ended_at, updated_at: now.updated_at } : "gone";
    } catch { return null; }
  }
  /** PATCH /api/work-sessions/[id]: the minutes, and the sitting as the sheet opened on it. */
  async function patchSitting(id: string, body: Record<string, unknown>): Promise<AdjustReply> {
    try {
      const res = await fetch(`/api/work-sessions/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      setOffline(false);
      const json = await res.json().catch(() => null) as Record<string, unknown> | null;
      return { ok: res.ok, status: res.status, body: json, error: res.ok ? null : writeFailureText(res.status, json as { error?: string } | null) };
    } catch { setOffline(true); return { ok: false, status: null, body: null, error: null }; }
  }
  async function saveAdjust(target: AdjustTarget, delta: number, again: boolean): Promise<AdjustOutcome> {
    // The pill waits for the answer, so no pause goes out with the version this changes.
    if (target.kind === "timer") setBusy("timer");
    const reply = target.kind === "sitting" ? readAdjustReply("sitting", await patchSitting(target.sitting.id, sittingAdjustBody(target.sitting, delta)))
      : await quiet.adjust(async () => { const sent = readAdjustReply("timer", await send("timer", timerAdjustBody(target.timer, delta))); return { ...sent, reason: (sent.body?.reason as string | undefined) ?? null, lost: false }; });
    if (target.kind === "timer") setBusy(null);
    if (!reply) return { state: "refused", closed: false, text: "The timer is still saving your last tap. Nothing was changed. Try again in a moment." };
    const out = adjustOutcome(target, delta, reply, again);
    if (target.kind === "sitting") { if (out.state === "saved") setWrites((n) => n + 1); if (out.state !== "unanswered") { await refresh(); setLooks((n) => n + 1); } }
    if (out.state === "saved") { setAdjusting(null); say(`Time adjusted · ${minutesText(adjustedMinutes(target, delta, Date.now() + offset))}`); }
    return out;
  }

  /** The timer running on another project, paused from here (this screen never stops it by itself). */
  const elsewhere = view.other_timer?.running ? view.other_timer : null;
  async function pauseElsewhere() {
    if (!elsewhere) return;
    const name = elsewhere.project_name;
    setBusy("other-timer"); hush();
    const out = await quiet.pause(null, elsewhere.version, elsewhere.project_id);
    setBusy(null);
    tapSaid(out, name, null);
  }
  const runningName = running ? view.project.name : elsewhere?.project_name ?? null;
  const change = useProjectSwitch(quiet, { needsAnswer: runningName !== null, onStayed: (saved) => { say(savedElsewhereText(saved)); void refresh(); } });

  // ── The page around it ─────────────────────────────────────────────────────
  // Unfolding or rotating into two panes brings a scrolled page back to the top (each pane scrolls on its own).
  useEffect(() => watchTwoColumn(window), []);
  const patternButton = useRef<HTMLButtonElement | null>(null), closeButton = useRef<HTMLButtonElement | null>(null);
  const wasReading = useRef(false);
  useEffect(() => {
    if (reading) closeButton.current?.focus({ preventScroll: true });
    else if (wasReading.current) patternButton.current?.focus({ preventScroll: true });
    wasReading.current = reading;
    if (!reading) return;
    const onKey = (event: KeyboardEvent) => {
      // Edit section has its own Back: Escape would drop what's typed.
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open], [role=\"dialog\"], .ce")) setReading(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [reading]);
  // Counter | Pace is in the address (?view=pace), so back, forward and reload keep it.
  useEffect(() => {
    const onBack = () => setMode(new URLSearchParams(window.location.search).get("view") === "pace" ? "pace" : "counter");
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);
  function showMode(next: CraftMode) {
    if (next === mode) return;
    setPaceId(projectId); setMode(next); setReading(false); hush();
    window.history.pushState(null, "", next === "pace" ? `${window.location.pathname}?view=pace` : window.location.pathname);
  }
  const patternPane = useRef<HTMLElement | null>(null);
  /** A tab of the right pane; on a phone the pane opens over the counter first. A different tab starts at its top. */
  function showTab(next: DetailsTab, focus = false) {
    if (next !== tab) patternPane.current?.scrollTo(0, 0);
    setTab(next);
    if (!window.matchMedia(CRAFT_TWO_COLUMN_QUERY).matches) setReading(true);
    // From the ⋯ menu the cursor goes to the tab, once the menu has closed and handed it back.
    if (focus) setTimeout(() => document.getElementById(tabButtonId(next))?.focus({ preventScroll: true }), 0);
  }
  const wantsAwake = awake ?? running;
  const screenOn = useWakeLock(wantsAwake);
  function toggleAwake() {
    if (screenOn) { setAwake(false); say("Screen can sleep"); return; }
    if (!("wakeLock" in navigator)) { say("Keep awake is unavailable in this browser."); return; }
    setAwake(true); say("Screen will stay awake while visible");
  }

  // ── Words and facts the sheets share ───────────────────────────────────────
  const model = counterModel(view);
  const word: RowWord = model.word;
  // 083's Mark reached (a listed stretch) or 084's (a measured section): the newest one not undone.
  const reachedUndo = [view.counter_undo?.reached, view.counter_undo?.mark_reached].filter((change): change is NonNullable<typeof change> => Boolean(change))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
  const totalPart = view.parts.find((entry) => entry.id === (totalPartId ?? part?.id)) ?? null;
  const section = part?.section ?? null;
  // Fix round 1 (A8): a note Convert moved to the section shows on its round again when the count reaches its number.
  const rowNotes = part && !part.finished ? view.notes.filter((note) => note.part_id === part.id && (note.row === part.current_row
    || (note.row === null && "section_n" in note && note.section_n !== null && section !== null && note.segment_id === section.segment_id && note.section_n === section.n))) : [];
  // Craft estimates E2: the estimate is read after the screen and again after a saved row or sitting (or a new day,
  // or another part on the screen), never on the 30-second refresh alone.
  const paceKey = [view.today.date, part?.id ?? "", `w${writes}`, ...view.parts.map((entry) => `${entry.id}:${entry.done_rows}:${entry.row_count}:${entry.total_rows}`),
    ...view.recent_sittings.map((sitting) => `${sitting.id}:${sitting.minutes}:${sitting.rows.length}:${sitting.in_progress_rows.length}:${sitting.excluded_from_stats}`)].join("|");
  const own = useCraftPace(projectId, paceKey), { estimate } = own;
  // Today's line on the counter. Its place is kept from the first paint when there is a due date and something to count; an
  // older number only bridges the moment until the new one is in (useTodayLine).
  const dayLine = useTodayLine(own, view.today.date, dayMark(view.parts));
  const dayPlace = dayLine !== null || Boolean(view.project.target_date && view.parts.some((entry) => entry.row_count > 0));

  // ── Pace ───────────────────────────────────────────────────────────────────
  // Every project's numbers, read again after every saved write, a change another screen made, and once the connection is back.
  const inPace = mode === "pace", away = inPace && paceId !== projectId;
  const pace = useAllPace(inPace, `${paceKey}|${looks}|${offline ? "offline" : ""}`);
  // Another project's details need its own view (its sittings, its pieces); its writes go to it, never to this one.
  useEffect(() => {
    if (!away) return;
    let live = true;
    fetch(`/api/craft/${paceId}`, { cache: "no-store" }).then((res) => (res.ok ? res.json() : null)).catch(() => null)
      .then((next: Screen | null) => { if (live) setOther((now) => (next ? { view: next, failed: false } : { ...now, failed: true })); });
    return () => { live = false; };
  }, [away, paceId, writes, looks, offline]);
  const otherView = other.view?.project.id === paceId ? other.view : null;
  /** The view behind Pace's details and the sheets they open. */
  const shown = away ? otherView : view, shownPart = shown?.active_part ?? null;
  const sendShown: Send = useCallback((kind, body, method) => sendTo(away ? paceId : projectId, kind, body, method), [sendTo, away, paceId, projectId]);
  const shownEstimate = inPace ? pace.reply?.projects.find((project) => project.project_id === paceId)?.estimate ?? null : estimate;
  const noRowSittings = shownEstimate?.sittings_without_rows ?? [];
  const addRows = shownPart && noRowSittings.length > 0 ? () => setSheet("add-rows") : undefined;
  function setBreak(minutes: number) {
    const target = shown?.project.id;
    if (!target) return;
    void act("break", "break", { minutes }, { target, onOk: () => { say(minutes === 0 ? "The timer stops only when you pause" : `Break time: ${minutes} minutes`); if (away) setLooks((n) => n + 1); else void refresh(); } });
  }
  const breakTime = shown && <BreakTime projectId={shown.project.id} craft={shown.craft} minutes={shown.break_minutes} partId={shownPart?.id ?? null} row={shownPart?.current_row ?? null} locked={busy !== null || offline} onSet={setBreak} />;
  const ravelryLink = linkForPart(view.ravelry, part?.id ?? null);
  // A saved timer session's message also offers Send. Worked out now, so it goes once Ravelry has it or the connection drops.
  const sendOffer = notice?.offerSend ? pauseSendOffer({ view, lastSend, offline, away, unanswered: quiet.waiting() !== null || busy === "timer" }) : null;
  const message = notice && sendOffer
    ? { ...notice, also: { label: `Send ${sendOffer.percent}% to Ravelry`, onClick: () => { hush(); setRavelrySheet("send"); } } } : notice;

  // ── Counting ───────────────────────────────────────────────────────────────
  const undoOf = (reply: SendReply, key: string): Partial<Notice> => {
    // The Undo is the server's own newest change, and only when it is this tap's (never another screen's).
    const change = (reply.body?.view as Screen | undefined)?.last_change;
    return change && change.client_key === key ? { button: { label: "Undo", onClick: () => takeBack(change) } } : {};
  };
  function nextRow() {
    if (!part || part.finished) return;
    // S3 FR3: a check still showing is asked about first ("Not done yet: …. Done it?").
    if (view.due_checks.length) { setSheet("check-first"); return; }
    nextRowNow();
  }
  function nextRowNow() {
    if (!part || part.finished) return;
    const partId = part.id, row = part.current_row, key = newIdempotencyKey();
    // 084: every counter tap carries a one-time key and the place the screen shows; a retry sends the same key, so a tap
    // that reached the server once is never counted twice. A second tap from the same screen is ignored quietly.
    const body = view.place ? { part_id: partId, mode: "next", client_key: key, position: view.place } : { part_id: partId, mode: "done", expected_row: row };
    void act("next", "row", body, { onOk: (reply) => {
      const ignored = reply.body?.ignored as string | undefined;
      if (ignored) { say(ignored === "too_soon" ? "Counted once: a second tap within 3 seconds isn't counted." : "Counted once: that was a second tap from the same screen."); return; }
      const result = reply.body?.result as { needs_check?: BandCheck | null; previous_row?: number; previous_position?: CraftPosition; position?: CraftPosition } | undefined;
      const fresh = (reply.body?.view as Screen | undefined) ?? view;
      const after = result?.position;
      if (after && (after.finished || after.section_key !== result?.previous_position?.section_key)) say(arrivalText(fresh, partId), undoOf(reply, key));
      // A band whose last row this was is offered its close sheet, as before.
      const doneRow = result?.previous_row ?? row;
      const band = result?.needs_check ?? fresh.pending_checks?.find((pending) => doneRow >= pending.from_row && doneRow <= pending.to_row);
      if (band) setCheck(band);
    } });
  }
  /** The step-due sheet's buttons, built on the tap: only Yes and "Count … anyway" send anything. */
  function checkFirst() {
    return checkFirstActions({ checkIds: view.due_checks.map((entry) => entry.id), close: () => setSheet(null), next: nextRowNow,
      tickChecks: async (ids) => { const reply = await send("check", { item_ids: ids }); return reply.ok ? { ok: true } : { ok: false, error: reply.error ?? "Not saved." }; } });
  }
  /** − and +: a correction of this section's count. Never knitting, time or speed (rule 5). */
  function setCount(to: number) {
    if (!part || !view.place) return;
    const key = newIdempotencyKey();
    void act("count", "row", { part_id: part.id, mode: "correct", client_key: key, position: view.place, to_row: to }, { onOk: (reply) => say("Count adjusted", undoOf(reply, key)) });
  }
  const openUndo = (kind: "undo" | "rip", to?: number) => { setUndoTo(to); setUndoMode(kind); setSheet("undo"); };

  // ── Undo ───────────────────────────────────────────────────────────────────
  const undone = { onOk: () => say("Last change undone") };
  function undoBy(request: UndoRequest, changeId: string, partName: string | null) {
    switch (request.via) {
      // The key names the change it takes back, so Undo last change… then goes one further back.
      case "row": void act("undo", "row", request.body.mode === "correct" ? { ...request.body, client_key: undoKey(changeId) } : { ...request.body }, undone); return;
      case "rows-sheet": openUndo("undo", request.to); return;
      case "raise": setRaiseUndo({ changeId: request.change_id, partName: partName ?? "" }); setSheet("undo-raise"); return;
      case "match": void act("undo", "match", { action: "unmatch", segment_id: request.segment_id }, { onOk: () => say("Match removed") }); return;
      default: void act("undo", request.via, { action: "undo", change_id: request.change_id }, undone);
    }
  }
  const takeBack = (change: LastChange) => undoBy(change.undo, change.id, change.part_name);
  /** Undo finish: the change that finished the piece, else (finished before 084's log) the Undo rounds… sheet. */
  const finishing = view.last_change && ["next", "minus", "plus", "fix", "mark_reached", "reached"].includes(view.last_change.kind) ? view.last_change : null;
  function undoFinish() {
    if (finishing) takeBack(finishing);
    else if (reachedUndo) setSheet("undo-reached");
    else openUndo("undo");
  }

  // ── Add back (rule 6) ──────────────────────────────────────────────────────
  /** Already so on the server (a retry of a tap that did land, or another screen's): the fresh view shows it, no alarm. */
  const alreadySo = (reason: string, words: string) => ({ onNotOk: (reply: SendReply) => {
    if (reply.status !== 409) return false;
    void refresh(); setLooks((n) => n + 1);
    if (reply.body?.reason !== reason) return false;
    say(words); return true;
  } });
  function addBack(sitting: Sitting) {
    if (!sitting.cut) return;
    const time = minutesText(sitting.cut.minutes), label = `add-back-${sitting.id}`;
    void act(label, "add-back", { action: "add", session_id: sitting.id }, { target: paceId, ...alreadySo("already_added", `${time} added back`), onOk: (reply) => {
      const changeId = (reply.body?.result as { change_id?: string } | undefined)?.change_id;
      say(`${time} added back`, changeId ? { button: { label: "Undo", onClick: () => undoAddBack(label, changeId, time) } } : {});
    } });
  }
  function undoAddBack(label: string, changeId: string, time: string) {
    void act(label, "add-back", { action: "undo", change_id: changeId }, { target: paceId, ...alreadySo("already_undone", `${time} taken off again`), onOk: () => say(`${time} taken off again`) });
  }

  // ── Delete a sitting ───────────────────────────────────────────────────────
  /** DELETE /api/work-sessions/[id]: its time goes, its rounds stay ticked. Sent again after no answer, "not found" means it went. */
  async function removeSitting(sitting: Sitting) {
    setBusy(`delete-${sitting.id}`); hush(); setUnsent(null);
    let status: number | null = null, body: { error?: string } | null = null;
    try {
      const res = await fetch(`/api/work-sessions/${sitting.id}`, { method: "DELETE" });
      status = res.status; body = await res.json().catch(() => null);
      setOffline(false);
    } catch { setOffline(true); }
    setBusy(null);
    if (status === null) { setUnsent({ retry: () => { void removeSitting(sitting); }, position: null }); return; }
    if (status !== 200 && status !== 404) { fail(writeFailureText(status, body)); return; }
    setWrites((n) => n + 1);
    void refresh();
    say(`${minutesText(sitting.minutes)} deleted${sitting.rows.length ? `. Its ${sitting.rows[0].row_word}s stay done` : ""}`);
  }

  // ── The cue ────────────────────────────────────────────────────────────────
  // 084: Mark reached on a measured section: the count stays, the step is ticked, the piece moves on. With shaping left the
  // server asks first (needs_confirm) and nothing changes until Finish anyway.
  async function markReached(confirmed = false): Promise<string | null> {
    const measure = part?.measure;
    if (!part || !measure) return null;
    const segmentId = measure.segment_id, partId = part.id, name = view.current_facts?.name ?? measure.name;
    let error: string | null = null;
    const reply = await act("cue", "reached", { action: "mark", part_id: partId, segment_id: segmentId, ...(confirmed ? { confirm: true } : {}) },
      { onNotOk: (failed) => { error = failed.error ?? "Not saved. Try again."; return confirmed; } });
    if (!reply.ok) return error;
    const result = reply.body?.result as { status?: string; message?: string; change_id?: string; reached_count?: number } | undefined;
    if (result?.status === "needs_confirm") { setReachAsk({ partId, segmentId, name, message: result.message ?? "" }); return null; }
    setReachAsk(null);
    if (!result?.change_id) return null;
    const changeId = result.change_id, fresh = reply.body?.view as Screen | undefined;
    say(fresh ? arrivalText(fresh, partId) : reachedRepeatsText(measure.name, result.reached_count ?? measure.done, measure.repeat_rows, part.row_word === "round" ? "round" : "row"),
      { button: { label: "Undo", onClick: () => undoBy({ via: "reached", change_id: changeId }, changeId, null) } });
    return null;
  }
  // 083: Mark reached on a listed stretch reads a fresh preview first; what it shows is exactly what the commit may change.
  async function openReach() {
    if (!part) return;
    await act("cue", "reach", { action: "preview", part_id: part.id }, { onOk: (reply) => {
      const plan = reply.body?.result as ReachPlan | undefined;
      if (!plan) { fail("Not loaded. Try again."); return; }
      if (!plan.offered) { fail(reachRefusalText(plan)); void refresh(); return; }
      setReachPlan(plan); setSheet("reach");
    } });
  }
  function onReached(reply: SendReply, plan: ReachPlan) {
    setSheet(null);
    const result = reply.body?.result as { change_id?: string } | undefined;
    if (!result?.change_id) return;
    const changeId = result.change_id, fresh = reply.body?.view as Screen | undefined;
    // A round partway through a sitting stays, so the place does too: say why.
    const text = plan.partway && plan.current ? `${reachedText(plan)}. ${plan.row_word === "round" ? "Round" : "Row"} ${plan.current.n} is partway through a session, so it stays.` : fresh ? arrivalText(fresh, plan.part_id) : reachedText(plan);
    say(text, { button: { label: "Undo", onClick: () => undoBy({ via: "reach", change_id: changeId }, changeId, null) } });
  }
  const offer = view.match_offer;
  /** Match (rule 7): the other piece's section points at this count. A reference only: no count and no knitting change. */
  function match(target: { segment_id: string; part_name: string }) {
    if (!offer) return;
    setSheet(null);
    void act("cue", "match", { action: "match", segment_id: target.segment_id, match_segment_id: offer.segment_id }, { onOk: () => say(`Reference saved for ${target.part_name}`,
      { button: { label: "Undo", onClick: () => undoBy({ via: "match", segment_id: target.segment_id }, target.segment_id, null) } }) });
  }
  async function unmatch() {
    const matched = offer?.matched ?? [], from = offer?.segment_id;
    for (const target of matched) if (!(await act("cue", "match", { action: "unmatch", segment_id: target.segment_id })).ok) return;
    const again = matched[0];
    say("Match removed", matched.length === 1 && from ? { button: { label: "Undo", onClick: () => { void act("cue", "match", { action: "match", segment_id: again.segment_id, match_segment_id: from }, { onOk: () => say(`Reference saved for ${again.part_name}`) }); } } } : {});
  }
  function cue(does: CueAction) {
    if (does === "reached") void markReached();
    else if (does === "reach") void openReach();
    else if (does === "unmatch") void unmatch();
    else if (does === "match") { if (offer?.targets.length === 1) match(offer.targets[0]); else setSheet("match"); }
    else if (does === "band") setCheck(view.pending_checks[0] ?? null);
    else {
      const due = part && !part.finished ? view.due_checks[0] : view.after_last_checks[0];
      if (due) void act("cue", "check", { item_ids: [due.id] });
    }
  }

  // ── Ravelry, parts and the rest, as slice 1 has them ───────────────────────
  function onSittingSaved(reply: SendReply) {
    const result = reply.body?.result as Parameters<typeof savedSittingText>[0] | undefined;
    if (!shown || !shownPart || !result) return;
    // Ravelry 1/4: the one-tap nudge. It only opens the Send sheet (this screen's project's); nothing is sent without the sheet's own tap.
    const fresh = (reply.body?.view as Screen | undefined) ?? shown;
    const link = !away && fresh.ravelry?.available ? linkForPart(fresh.ravelry, fresh.active_part?.id ?? null) : null;
    const pct = link ? percentFor(hereFor(fresh, link) ?? { percent: null }, "keep") : null;
    say(savedSittingText(result, shownPart.row_word === "round" ? "round" : "row", shownPart.name, shown.parts, shown.row_numbers, (partId) => (partId === shownPart.id ? shown.row_numbers : shown.row_numbers_by_part[partId])),
      link && pct !== null ? { button: { label: `Send ${pct}% to Ravelry`, onClick: () => { hush(); setRavelrySheet("send"); } } } : {});
  }
  function onRavelrySent(result: SendResult) {
    setLastSend({ percent: result.ravelry_progress ?? result.percent, at: Date.now(), part_id: ravelryLink?.part_id ?? null });
    if (result.status === "sent" && !result.changed?.length) {
      setRavelrySheet(null);
      say(`✓ ${sendResultText(result)}`, ravelryLink ? { href: ravelryLink.project.url } : {});
    }
  }
  async function unlinkRavelry() {
    if (!ravelryLink) return;
    setRavelryBusy(true);
    const reply = await ravelryCall<{ view: Screen }>(`/api/craft/${projectId}/ravelry/link`, { method: "DELETE", body: JSON.stringify({ part_id: ravelryLink.part_id }) });
    setRavelryBusy(false);
    if (reply.ok && reply.body?.view) { accept(reply.body.view); setRavelrySheet(null); say(`Unlinked from Ravelry. Imported yarn and the ${toolWord(view.craft)} line stay.`); }
    else fail(reply.error ?? "Not unlinked. Try again.");
  }
  function onRipped(reply: SendReply) {
    const result = reply.body?.result as { from_row?: number; to_row?: number; excluded?: string[] } | undefined;
    if (!part || !result?.from_row || !result.to_row) return;
    const n = result.excluded?.length ?? 0;
    say(`${frogReason(word, result.from_row, result.to_row, view.row_numbers).replace(/^ripped/, "Ripped")}. ${n ? `${n} ${n === 1 ? "session" : "sessions"} left out of speed.` : "No time left out of speed."}`);
  }
  // FR5 (Sol 2): "Mark all done" ticks any number of steps: calls of at most CRAFT_CHECK_IDS_MAX, in order; stops at the first that isn't saved.
  async function markChecks(label: string, ids: string[]) {
    for (const batch of checkBatches(ids)) if (!(await act(label, "check", { item_ids: batch })).ok) return;
  }
  const openTotal = (partId: string | null) => { setTotalPartId(partId); setSheet("total"); };
  const ravelryOpen = Boolean(view.ravelry && (view.ravelry.available || ravelryLink));
  const editsGo = Boolean(ravelryLink && view.ravelry?.available && view.ravelry.edits?.on);
  const openRavelry = () => setRavelrySheet(ravelryLink ? "card" : "link");

  // ── The ⋯ menu: the mock's order, then slice 1's setup lines ───────────────
  // A piece marked reached at 0 has no round to undo, fix or rip back (carried from slice 1).
  const hasRows = Boolean(part && part.row_count > 0);
  const actions: CraftMenuAction[] = [
    ...(hasRows || (part && !part.finished) ? [
      { label: "Fix count…", icon: "pen" as const, onSelect: () => setSheet("fix") },
      { label: "Ripped back…", icon: "undo" as const, onSelect: () => openUndo("rip") },
    ] : []),
    { label: "Undo last change…", icon: "undo", note: view.last_change ? `${view.last_change.title} · ${view.last_change.text}` : null, disabled: !view.last_change, onSelect: () => setSheet("last-change") },
    ...(hasRows || (part && !part.finished) ? [{ label: `Undo ${word}s…`, icon: "undo" as const, onSelect: () => openUndo("undo") }] : []),
    ...(part || adjustTargetOf(view) ? [{ label: "Adjust time…", icon: "timer" as const, onSelect: openAdjust }] : []),
    { label: "Timer break time…", icon: "timer", note: breakLabel(view.break_minutes ?? craftBreak(view.craft)), onSelect: () => setSheet("break") },
    { label: "Add a note…", icon: "pen", onSelect: () => setSheet("note") },
    { label: "Yarn & tools", icon: "needle", onSelect: () => showTab("gear", true) },
    ...(ravelryOpen ? [{ label: "Ravelry…", icon: "yarn" as const, onSelect: openRavelry }] : []),
    { label: screenOn ? "Allow screen sleep" : "Keep screen awake", icon: "awake", onSelect: toggleAwake },
    { label: "Projects", icon: "stack", onSelect: () => setSheet("projects") },
    ...(view.parts.length ? [{ label: "Pieces…", icon: "menu" as const, onSelect: () => setSheet("parts") }] : []),
    { label: "Open project page", icon: "book", href: `/projects/${view.project.id}` },
  ];
  const currentSection = view.segments.find((segment) => segment.state === "current") ?? null;
  const editSection = (segmentId: string, undo?: SavedSection, back = reading) => { hush(); setEditing({ segmentId, back, undo }); setReading(true); };
  const closeEditor = () => { setReading(Boolean(editing?.back)); setEditing(null); };
  const sectionSaved = (saved: SavedSection | null) => {
    const segmentId = editing?.segmentId, undone = Boolean(editing?.undo);
    const back = Boolean(editing?.back);
    closeEditor();
    void refresh();
    // Said where the knitter lands (the counter, or Pattern on a phone); Undo waits for the next thing he taps.
    if (undone) say("Change undone", { inPane: true });
    else say("Section saved", saved && segmentId ? { inPane: true, sticky: true, untilTap: true, button: { label: "Undo", onClick: () => editSection(segmentId, saved, back) } } : { inPane: true });
  };
  const setup: CraftMenuAction[] = !part ? [] : [
    ...(currentSection ? [{ label: "Edit section…", onSelect: () => editSection(currentSection.id) }] : []),
    { label: "Convert this project…", onSelect: () => setSheet("convert") },
    ...(view.conversions_open > 0 ? [{ label: `Switch back to listed ${word}s…`, onSelect: () => setSheet("switch-back") }] : []),
    ...(view.counter_undo?.switch_back ? [{ label: "Undo Switch back…", onSelect: () => setSheet("undo-switch") }] : []),
    { label: `Check ${word} labels…`, onSelect: () => setSheet("relabel") },
    ...(view.counter_undo?.relabel.length ? [{ label: "Undo label fix…", onSelect: () => setSheet("undo-relabel") }] : []),
    ...(view.counter_undo?.numbers.length ? [{ label: "Undo kept numbers…", onSelect: () => setSheet("undo-numbers") }] : []),
    ...(reachedUndo ? [{ label: "Undo Mark reached…", onSelect: () => setSheet("undo-reached") }] : []),
    ...(view.counter_undo?.raise ? [{ label: `Undo added ${word}s…`, onSelect: () => { const raise = view.counter_undo.raise!; setRaiseUndo({ changeId: raise.id, partName: view.parts.find((p) => p.id === raise.part_id)?.name ?? "" }); setSheet("undo-raise"); } }] : []),
  ];

  // A message kept until the next tap: a tap on anything that does something (its own buttons aside) takes it away.
  const hushOnTap = (event: MouseEvent<HTMLElement>) => {
    if (!notice?.untilTap) return;
    const tapped = event.target instanceof Element ? event.target.closest("button, a, summary, input, select, textarea, label, [role^=menuitem]") : null;
    if (tapped && !tapped.closest(".ck-announce")) hush();
  };
  // A tap that got no answer can go again only while the screen still shows the place it was made from.
  const retry = unsent && (!unsent.position || (view.place?.section_key === unsent.position.section_key && view.place.done === unsent.position.done)) ? unsent.retry : null;
  const close = () => setSheet(null);

  return (
    <main className="ck craft-main" data-view={mode} data-reading={reading ? "" : undefined} onClickCapture={hushOnTap}>
      <CraftHeader mode={mode} onMode={showMode} onProjects={() => setSheet("projects")}
        menu={mode === "pace" ? null : <CraftScreenMenu projectId={view.project.id} projectName={view.project.name} canRemove={view.can_remove} partCount={view.parts.length} blockers={view.remove_blockers} actions={actions} setup={setup} />} />
      {mode === "pace" ? (
        <CraftPacePage openId={projectId} pace={pace} places={view.projects ?? []} shown={{ id: paceId, view: shown, failed: away && other.failed && !otherView }} runningId={running ? projectId : elsewhere?.project_id ?? null}
          change={change} unsaved={switchUnsavedText(runningName)} locked={busy !== null || offline} busy={busy} breakTime={breakTime}
          on={{ show: (id) => { hush(); if (id !== paceId) { setOther({ view: null, failed: false }); setPaceId(id); } }, resume: () => showMode("counter"), again: () => { void refresh(); setLooks((n) => n + 1); }, log: shownPart ? () => setSheet("log") : null, addRows, addBack,
            undoAddBack: (sitting) => { if (sitting.cut?.change_id) undoAddBack(`add-back-${sitting.id}`, sitting.cut.change_id, minutesText(sitting.cut.minutes)); },
            adjust: (sitting) => { hush(); setAdjusting({ kind: "sitting", sitting: { ...sitting, project_id: paceId } }); }, remove: (sitting) => { void removeSitting(sitting); } }} />
      ) : (
        <div className="ck-panes">
          <CraftCounter model={model} view={view} offset={offset} carry={carrySeconds} busy={busy} offline={offline} hidden={reading} notice={message} day={dayLine} dayPlace={dayPlace}
            onDismiss={() => { hush(); setUnsent(null); }} onRetry={retry} awake={screenOn} ravelry={ravelryOpen} notes={rowNotes} undoFinish={Boolean(finishing || reachedUndo || hasRows)} patternRef={patternButton}
            on={{ projects: () => setSheet("projects"), parts: () => setSheet("parts"), timer: () => { void toggleTimer(); }, elsewhere: () => { void pauseElsewhere(); }, adjust: openAdjust, pace: () => showMode("pace"), awake: toggleAwake, cue, next: nextRow, undo: undoFinish, count: setCount,
              note: () => setSheet("note"), pattern: () => showTab("pattern"), ravelry: openRavelry }} />
          <CraftDetails view={view} busy={busy} hidden={!reading} notice={notice?.inPane ? notice : null} onDismiss={() => { hush(); setUnsent(null); }} tab={tab} ravelryLink={ravelryLink} ravelryOpen={ravelryOpen} lastSend={lastSend} offline={offline} send={send} closeRef={closeButton} paneRef={patternPane}
            editing={editing && <EditSection key={`${editing.segmentId}:${editing.undo ? "undo" : "edit"}`} segmentId={editing.segmentId} undo={editing.undo} projectId={projectId}
              projectName={view.project.name} partCount={view.parts.length} send={send} onClose={closeEditor} onSaved={sectionSaved}
              onConvert={() => { closeEditor(); setSheet("convert"); }} canSwitchBack={view.conversions_open > 0} />}
            on={{ close: () => setReading(false), tab: showTab, editSection: (segmentId) => editSection(segmentId), checks: (label, ids) => { void markChecks(label, ids); }, addNote: () => setSheet("note"),
              deleteNote: (id) => { void act("note", "notes", { id }, { method: "DELETE" }); }, gear: setGearFocus,
              ravelryLink: () => setRavelrySheet("link"), ravelrySend: () => setRavelrySheet("send"), ravelry: openRavelry, ravelryEdits: () => setRavelrySheet("edits") }} />
        </div>
      )}
      {mode === "pace" && <PaceNote offline={offline} retry={retry} notice={message} onDismiss={() => { hush(); setUnsent(null); }} />}

      {adjusting && <AdjustTimeSheet target={adjusting} serverNow={view.server_now} offset={offset} rows={(shown ?? view).row_states} today={view.today.date} word={shownPart?.row_word === "row" ? "row" : shownPart ? "round" : word} onRead={readSitting} onSave={saveAdjust}
        onClose={(unsure) => { setAdjusting(null); if (unsure) { void refresh(); setLooks((n) => n + 1); } }} />}
      {sheet === "projects" && <ProjectsDialog projects={view.projects ?? []} currentId={projectId} currentName={view.project.name} change={change} unsaved={switchUnsavedText(runningName)} onClose={() => { change.cancel(); close(); }} />}
      {sheet === "match" && offer && <MatchDialog offer={offer} onPick={match} onClose={close} />}
      {sheet === "last-change" && view.last_change && <LastChangeDialog change={view.last_change} partCount={view.parts.length} busy={busy !== null} onClose={close} onUndo={() => { const change = view.last_change!; close(); takeBack(change); }} />}
      {shown && shownPart && sheet === "log" && <LogSittingSheet open onClose={close} view={shown} part={shownPart} send={sendShown} onSaved={(reply) => { close(); onSittingSaved(reply); }} />}
      {part && sheet === "undo" && <UndoRowsSheet open onClose={close} view={view} part={part} send={send} initialTo={undoTo} initialMode={undoMode} onRipped={onRipped} />}
      {part && sheet === "fix" && <FixCountSheet open onClose={close} view={view} part={part} send={send} />}
      {totalPart && sheet === "total" && <ChangeTotalSheet key={totalPart.id} open onClose={close} view={view} part={totalPart} send={send}
        onSaved={(reply) => {
          close();
          // 084 (follow-up 2): a raise can be undone while its rows are untouched: "2 rounds added · Undo…".
          const result = reply.body?.result as { change_id?: string; added?: number } | undefined;
          const w = totalPart.row_word === "round" ? "round" : "row", changeId = result?.change_id;
          if (changeId && (result?.added ?? 0) > 0) say(`${totalPart.name}: ${result?.added} ${result?.added === 1 ? w : `${w}s`} added`, { button: { label: "Undo…", onClick: () => undoBy({ via: "raise", change_id: changeId }, changeId, totalPart.name) } });
        }} />}
      {sheet === "parts" && <PartsSheet open onClose={close} view={view} send={send} onChangeTotal={openTotal} estimate={estimate} />}
      {sheet === "break" && <CraftDialog title="Timer break time" onClose={close}>{breakTime}</CraftDialog>}
      {shown && shownPart && sheet === "add-rows" && <AddRowsSheet open onClose={close} view={shown} part={shownPart} send={sendShown} sittings={noRowSittings} sittingParts={shownEstimate?.sitting_parts}
        onSaved={(reply, target) => { close(); say(sittingRowsAddedText(target.word, (reply.body?.result ?? {}) as Parameters<typeof sittingRowsAddedText>[1], target.parts > 1 ? target.name : null)); }} />}
      {part && sheet === "reach" && reachPlan && <MarkReachedSheet plan={reachPlan} send={send} onClose={close} onReached={onReached} nextSection={view.next_segment?.name ?? null} />}
      {sheet === "undo-reached" && reachedUndo && <CounterUndoSheet kind={reachedUndo.kind} changes={[reachedUndo]} word={word} send={send} onClose={close}
        onDone={(_reply, change) => { close(); say(change.kind === "mark_reached" ? `Mark reached undone. ${change.section_name ?? "The section"} is open again at the same count.` : "Mark reached undone. The removed rounds are back and the step is open again.".replace("rounds", `${word}s`)); }} />}
      {sheet === "undo-switch" && view.counter_undo?.switch_back && <CounterUndoSheet kind="switch_back" changes={[view.counter_undo.switch_back]} word={word} send={send} onClose={close}
        onDone={(_reply, change) => { close(); say(`Switch back undone. ${change.section_name ?? "The section"} is measured again.`); }} />}
      {sheet === "undo-raise" && raiseUndo && <RaiseUndoSheet key={raiseUndo.changeId} changeId={raiseUndo.changeId} partName={raiseUndo.partName} word={word} send={send} onClose={close}
        onDone={(_reply, plan) => { close(); say(`Removed the ${plan.rows.length} added ${plan.rows.length === 1 ? word : `${word}s`}. The total is back to ${plan.previous_total}.`); }} />}
      {sheet === "convert" && <ConvertSheet send={send} onClose={close}
        onConverted={(reply) => {
          close();
          const done = ((reply.body?.result as { converted?: { summary?: string }[] } | undefined)?.converted ?? []);
          say(`Converted ${done.length} ${done.length === 1 ? "section" : "sections"}. Tap Mark reached when it measures. Switch back is in the ⋯ menu.`);
        }} />}
      {sheet === "switch-back" && <SwitchBackSheet send={send} onClose={close}
        onSwitched={(reply) => {
          close();
          const switched = ((reply.body?.result as { switched?: { change_id?: string }[] } | undefined)?.switched ?? []).map((entry) => entry.change_id).filter((id): id is string => Boolean(id));
          if (switched.length) say(`Switched back: listed ${word}s again`, { button: { label: "Undo", onClick: () => {
            void (async () => { for (const changeId of [...switched].reverse()) if (!(await act("undo", "switch-back", { action: "undo", change_id: changeId })).ok) return; say("Last change undone"); })();
          } } });
        }} />}
      {reachAsk && <ReachConfirmSheet message={reachAsk.message} sectionName={reachAsk.name} onContinue={() => setReachAsk(null)} onFinish={() => markReached(true)} />}
      {sheet === "undo-relabel" && view.counter_undo?.relabel.length > 0 && <CounterUndoSheet kind="relabel" changes={view.counter_undo.relabel} word={word} send={send} onClose={close}
        onDone={(_reply, change) => { close(); say(`${change.section_name ?? "That section"}: label fix undone. The old labels are back.`); }} />}
      {sheet === "undo-numbers" && view.counter_undo?.numbers.length > 0 && <CounterUndoSheet kind="numbers" changes={view.counter_undo.numbers} word={word} send={send} onClose={close}
        onDone={(_reply, change) => { close(); say(`${change.section_name ?? "That section"}: back to counting in the section. No words changed.`); }} />}
      {sheet === "relabel" && <RelabelSheet projectId={projectId} word={word} partCount={view.parts.length} send={send} onClose={close}
        onFixed={(reply) => {
          close();
          const done = ((reply.body?.result as { changes?: { action: string; section_name: string; changed: number }[] } | undefined)?.changes ?? []);
          const text = done.map((change) => change.action === "fix"
            ? `${change.section_name}: ${change.changed} ${change.changed === 1 ? "label" : "labels"} fixed`
            : `${change.section_name}: keeping the pattern's numbers`).join(" · ");
          say(`${text || "Saved"}. Undo is in the ⋯ menu.`);
        }} />}
      {sheet === "check-first" && <CheckFirstSheet view={view} onClose={close} onYes={() => checkFirst().yes()} onNotYet={() => checkFirst().notYet()} onAnyway={() => checkFirst().anyway()} />}
      {sheet === "note" && <NoteSheet open onClose={close} part={part} send={send} toRavelry={editsGo} />}
      {ravelrySheet === "link" && <RavelryLinkSheet projectId={projectId} view={view} onClose={() => setRavelrySheet(null)} onLinked={(next) => { accept(next); setRavelrySheet(null); say("Linked to Ravelry. Pattern & yarn imported."); }} />}
      {ravelrySheet === "again" && ravelryLink && <RavelryLinkSheet projectId={projectId} view={view} again={{ ravelry_id: ravelryLink.project.ravelry_id, url: ravelryLink.project.url, part_id: ravelryLink.part_id }}
        onClose={() => setRavelrySheet(null)} onLinked={(next) => { accept(next); setRavelrySheet(null); say("Imported again from Ravelry."); }} />}
      {ravelrySheet === "send" && ravelryLink && <RavelrySendSheet projectId={projectId} view={view} link={ravelryLink} onClose={() => setRavelrySheet(null)} onSent={onRavelrySent} />}
      {ravelrySheet === "card" && view.ravelry && <RavelryCardSheet state={view.ravelry} view={view} link={ravelryLink} busy={ravelryBusy} lastSend={lastSend} onSend={() => setRavelrySheet("send")} onEdits={() => setRavelrySheet("edits")} onClose={() => setRavelrySheet(null)}
        onLink={() => setRavelrySheet("link")} onImportAgain={() => setRavelrySheet("again")} onUnlink={() => { void unlinkRavelry(); }}
        onEditGear={(focus) => { setRavelrySheet(null); setGearFocus(focus); }} />}
      {ravelrySheet === "edits" && view.ravelry && ravelryLink && <RavelryEditsSheet projectId={projectId} state={view.ravelry} link={ravelryLink} crochet={view.craft === "crochet"} onClose={() => setRavelrySheet(null)} onEdits={acceptEdits} />}
      {gearFocus && <GearSheet projectId={projectId} focus={gearFocus} toRavelry={editsGo} onClose={() => setGearFocus(null)}
        onSaved={(next, summary) => { accept(next as Screen); say(`✓ Saved. ${summary}`); }} />}
      {part && <BandCloseSheet key={check?.segment_id ?? "none"} check={check} onClose={() => setCheck(null)} part={part} send={send} />}
    </main>
  );
}

/** Pace's one line at the foot, with the counter's own words: offline, a write that got no answer, or what just happened. */
function PaceNote({ offline, retry, notice, onDismiss }: { offline: boolean; retry: (() => void) | null; notice: Notice | null; onDismiss: () => void }) {
  if (offline) return <div className="ck-pace-note" role="status"><span>Offline · not saved</span>{retry && <button type="button" onClick={retry}>Retry</button>}</div>;
  if (retry) return <div className="ck-pace-note" role="alert"><span>Not saved. The connection dropped.</span><button type="button" onClick={retry}>Retry</button><button type="button" onClick={onDismiss}>Dismiss</button></div>;
  if (!notice) return null;
  return (
    <div className="ck-pace-note" role={notice.tone === "fail" ? "alert" : "status"}><span>{notice.text}</span>
      {notice.button && <button type="button" onClick={notice.button.onClick}>{notice.button.label}</button>}
      {notice.also && <button type="button" onClick={notice.also.onClick}>{notice.also.label}</button>}
      {notice.href && <a href={notice.href} target="_blank" rel="noopener noreferrer">View ↗</a>}
      {notice.sticky && <button type="button" onClick={onDismiss}>Dismiss</button>}
    </div>
  );
}
