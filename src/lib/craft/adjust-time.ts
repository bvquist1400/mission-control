/**
 * Craft "Adjust time": add or take off minutes (−5 −1 +1 +5) on the running sitting or on a saved one. Pure and
 * browser-safe; the sheet and CraftScreen use it.
 *
 *  - The running sitting: 074's craft_timer `adjust`, guarded by the timer version the sheet opened with.
 *  - A saved one: PATCH /api/work-sessions/[id] with the new minutes, and the minutes and `updated_at` the sheet opened
 *    with, so a sitting changed since is never overwritten, even one changed and put back. A Retry sends the same ones.
 *    The server moves the start earlier only when the sitting needs the room.
 *
 * Both can be sent again after no answer: a saved sitting's new minutes are the same however often they are sent, and
 * a timer change that did land is recognised by its version and its added seconds. Nothing is ever added twice.
 */
import { SITTING_MAX_MINUTES, minutesText, timerElapsedAt, type RowState, type RowWord } from "@/lib/craft/actions";
import { etDateOf, startForMinutes } from "@/lib/work-sessions/parse";

export const ADJUST_STEPS = [-5, -1, 1, 5] as const;
/** "Take off 5 minutes" (the button shows −5). */
export const stepLabel = (step: number) => `${step < 0 ? "Take off" : "Add"} ${Math.abs(step)} ${Math.abs(step) === 1 ? "minute" : "minutes"}`;

/** The timer as the view gives it. */
export interface AdjustTimer { sitting_started_at: string; running_since: string | null; banked_seconds: number; adjust_seconds: number; version: number }
export interface AdjustSitting { id: string; /** The project it is on, when that may not be the counter's (Pace's details). */ project_id?: string; date: string; minutes: number; started_at: string | null; ended_at: string | null; /** Its version. Null: not read yet, so nothing can be saved on it. */ updated_at: string | null }
export type AdjustTarget = { kind: "timer"; timer: AdjustTimer } | { kind: "sitting"; sitting: AdjustSitting };

/** What the counter's Adjust changes: the running sitting, else the newest one today, else null (Log sitting… opens). */
export function adjustTargetOf(view: { timer: AdjustTimer | null; today: { date: string }; recent_sittings: AdjustSitting[] }): AdjustTarget | null {
  if (view.timer) return { kind: "timer", timer: view.timer };
  const sitting = view.recent_sittings.find((entry) => entry.date === view.today.date);
  return sitting ? { kind: "sitting", sitting } : null;
}

const secondsOf = (target: AdjustTarget, nowMs: number) => (target.kind === "timer" ? timerElapsedAt(target.timer, nowMs) : target.sitting.minutes * 60);
/** The sitting's whole minutes with `delta` added (the timer's as its clock shows them). */
export const adjustedMinutes = (target: AdjustTarget, delta: number, nowMs: number) => Math.floor(secondsOf(target, nowMs) / 60) + delta;
/** Never below 1 minute or above 24 hours. Back to no change is always allowed. */
export function canAdjust(target: AdjustTarget, delta: number, nowMs: number): boolean {
  const seconds = secondsOf(target, nowMs) + delta * 60;
  return delta === 0 || (seconds >= 60 && seconds <= SITTING_MAX_MINUTES * 60);
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).replace(/\u202f/g, " ");
const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** "10:05 to 10:23 AM"; "11:50 AM to 12:20 PM"; one known end reads "from …" or "until …". */
function spanText(start: string | null, end: string | null): string | null {
  if (!start || !end) return start ? `from ${clock(start)}` : end ? `until ${clock(end)}` : null;
  const a = clock(start), b = clock(end);
  return `${a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a} to ${b}`;
}
/** When the running sitting started, with `delta` minutes more: 074 starts it that much earlier, never later. */
const timerStart = (timer: AdjustTimer, delta: number) => new Date(Date.parse(timer.sitting_started_at) - Math.max(0, timer.adjust_seconds + delta * 60) * 1000).toISOString();

/** What the sheet changes: "This sitting · started 10:05 AM · 18 min", "Mon, Dec 22 · 10:05 to 10:23 AM · 18 min". */
export function targetText(target: AdjustTarget, nowMs: number): string {
  const time = minutesText(adjustedMinutes(target, 0, nowMs));
  if (target.kind === "timer") return `This sitting · started ${clock(timerStart(target.timer, 0))} · ${time}`;
  const { date, started_at, ended_at } = target.sitting;
  return [day(date), spanText(started_at, ended_at), time].filter(Boolean).join(" · ");
}
/** What moves with the minutes, in a few words, or null: "Starts at 10:00 AM". */
export function movedText(target: AdjustTarget, delta: number): string | null {
  if (target.kind === "timer") {
    const was = timerStart(target.timer, 0), now = timerStart(target.timer, delta);
    if (was === now) return null;
    const date = etDateOf(now);
    // The timer saves a sitting on the day it started (074), so time added past midnight moves it to the day before.
    return date === etDateOf(was) ? `Starts at ${clock(now)}` : `Starts ${day(date)} at ${clock(now)}, so it is saved on that day`;
  }
  const { sitting } = target, start = startForMinutes(sitting, sitting.date, sitting.minutes + delta);
  if (start === sitting.started_at) return null;
  return start ? `Starts at ${clock(start)}` : `Stays on ${day(sitting.date)}, with no start time`;
}

/** Rows ticked on the sitting's day that no sitting has: they were counted with the timer off (a correction isn't knitting). */
export function rowsWithoutTime(target: AdjustTarget, rows: readonly RowState[], today: string): number {
  const date = target.kind === "timer" ? today : target.sitting.date;
  return rows.filter((row) => row.done && !row.linked && !row.corrected && !(target.kind === "timer" && row.since_timer)
    && Boolean(row.done_at) && etDateOf(row.done_at as string) === date).length;
}
/** Adding time doesn't add rows: said only when there are such rows and time is being added. */
export const withoutTimeText = (n: number, word: RowWord) =>
  `${n} ${n === 1 ? `${word} was` : `${word}s were`} counted with the timer off. Adding ${n === 1 ? "its" : "their"} time here makes your speed look slower. Use Log sitting… in Pace for ${n === 1 ? "it" : "them"} instead.`;

// ── Sending it ────────────────────────────────────────────────────────────────
export interface AdjustReply { ok: boolean; status: number | null; body: Record<string, unknown> | null; error: string | null }
export const timerAdjustBody = (timer: AdjustTimer, delta: number) => ({ action: "adjust", minutes: delta, expected_version: timer.version, sitting_started_at: timer.sitting_started_at });
export const sittingAdjustBody = (sitting: AdjustSitting, delta: number) => ({ minutes: sitting.minutes + delta, expected_minutes: sitting.minutes, expected_updated_at: sitting.updated_at });

/**
 * An answer counts only when it can be read and has what it changed in it: the timer and the screen's fresh view, or the
 * sitting. A 200 whose words were lost on the way says nothing about the timer's version, so it is no answer.
 */
export function readAdjustReply<R extends AdjustReply>(kind: AdjustTarget["kind"], reply: R): R {
  const body = reply.body, result = body?.result as { timer?: unknown } | null | undefined;
  const whole = body && (!reply.ok || (kind === "timer" ? Boolean(result?.timer && body.view) : Boolean(body.session)));
  return whole ? reply : { ...reply, ok: false, status: null, body: null, error: null };
}

export type AdjustOutcome =
  | { state: "saved" }
  /** No answer, or the server was busy: the same change can be sent again. */
  | { state: "unanswered" }
  /** Changed since the sheet opened: nothing was saved; this is what it is now. */
  | { state: "changed"; target: AdjustTarget }
  /** It ended or was deleted since, or was refused: nothing was saved. */
  | { state: "refused"; text: string; closed: boolean };

/** What came of a change. `again`: this one was a retry, so the first may have landed. */
export function adjustOutcome(target: AdjustTarget, delta: number, reply: AdjustReply, again: boolean): AdjustOutcome {
  if (reply.ok) return { state: "saved" };
  const body = reply.body ?? {};
  if (reply.status === null || reply.status >= 500 || body.reason === "busy") return { state: "unanswered" };
  if (target.kind === "timer") {
    const now = (body.result as { timer?: AdjustTimer | null } | undefined)?.timer ?? null;
    if (body.reason === "stale" && now) {
      const was = target.timer;
      const landed = again && now.version === was.version + 1 && now.adjust_seconds === was.adjust_seconds + delta * 60
        && Date.parse(now.sitting_started_at) === Date.parse(was.sitting_started_at);
      return landed ? { state: "saved" } : { state: "changed", target: { kind: "timer", timer: now } };
    }
    if (body.reason === "none" || body.reason === "stale") return { state: "refused", closed: true, text: "This sitting ended since. Nothing was changed. Close this and tap Adjust again for the saved one." };
  } else {
    const details = body.details as { reason?: string; session?: { minutes: number; session_date: string; started_at: string | null; ended_at: string | null; updated_at: string } } | undefined;
    if (details?.reason === "changed_since" && details.session) {
      const { minutes, session_date, started_at, ended_at, updated_at } = details.session;
      return { state: "changed", target: { kind: "sitting", sitting: { id: target.sitting.id, date: session_date, minutes, started_at, ended_at, updated_at } } };
    }
    if (reply.status === 404) return { state: "refused", closed: true, text: GONE_TEXT };
  }
  return { state: "refused", closed: false, text: reply.error ?? "Not saved. Try again." };
}
/** `was`: the sheet's own before. With the same minutes, something else about the sitting changed (its note, its rounds). */
export const changedText = (target: AdjustTarget, nowMs: number, was: AdjustTarget | null = null) => {
  const same = target.kind === "sitting" && was?.kind === "sitting" && was.sitting.minutes === target.sitting.minutes;
  return `This changed on another screen: it is ${same ? "still " : ""}${minutesText(adjustedMinutes(target, 0, nowMs))}${same ? "" : " now"}. Nothing was saved. Set the time again.`;
};
export const GONE_TEXT = "That sitting was deleted since. Nothing was changed.";
export const UNREAD_TEXT = "This sitting couldn't be read, so its time can't be changed yet.";
export const UNANSWERED_TEXT = "No answer, so this may not be saved yet. Retry is safe: the time is never added twice.";
