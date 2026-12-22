/**
 * Craft slice 2: opening another project in the app (Your projects, or Resume knitting on a task) saves the running
 * sitting first (rule 6, 085's `switch`). Pure and browser-safe; the taps are `useProjectSwitch`'s.
 *
 * Only a choice does this. A page that loads, refreshes or comes back is never a switch: it shows that the other
 * project's timer is running, with Pause.
 */
import { minutesText } from "@/lib/craft/actions";
import type { QuietOutcome, QuietReply, QuietTimer } from "@/lib/craft/quiet-timer";

/** What 085 says it saved. */
export interface QuietSaved { session_id: string; session_date: string; started_at: string | null; ended_at: string | null; minutes: number; ended_by: string | null; project_id: string; project_name?: string | null }
export type SwitchReply = QuietReply & { body?: Record<string, unknown> | null };
export const savedOf = (reply: SwitchReply | null): QuietSaved | null => (reply?.body?.result as { saved?: QuietSaved | null } | undefined)?.saved ?? null;

/** Another project's sitting was saved, in Start's words. */
export function savedElsewhereText(saved: QuietSaved, name: string | null = null): string {
  const other = saved.project_name ?? name;
  return saved.ended_by === "break" ? `${other ?? "The other"} timer ended at your break time · ${minutesText(saved.minutes)} saved. Add back is in Pace.`
    : `${minutesText(saved.minutes)} saved on ${other ?? "the other project"}.`;
}
/** The switch got no answer. */
export const switchUnsavedText = (name: string | null) => `No answer. ${name ? `The ${name} timer` : "A running timer"} may not be saved yet.`;

/** The words for the project being opened: kept in this page's memory only, so a refresh never repeats them. */
let note: { project_id: string; text: string; at: number } | null = null;
const NOTE_MS = 60_000;
export function leaveNote(project_id: string, text: string, now = Date.now()) { note = { project_id, text, at: now }; }
export function takeNote(project_id: string, now = Date.now()): string | null {
  const mine = note?.project_id === project_id && now - note.at < NOTE_MS ? note.text : null;
  if (note?.project_id === project_id) note = null;
  return mine;
}

/** go: open the project. failed: no answer, so say so and offer Retry. stay: nothing more to do (a second tap, or a later one). */
export type Choice = { does: "go" | "failed" | "stay"; saved: QuietSaved | null };
/**
 * One choice = one call: a second tap while it is out does nothing, and choosing the same project again after no answer
 * sends the same call with the same key, so the sitting is never saved twice.
 */
export function createProjectSwitch<R extends SwitchReply>(quiet: QuietTimer<R>) {
  let out = false;
  return {
    choose: async (projectId: string): Promise<Choice> => {
      if (out) return { does: "stay", saved: null };
      out = true;
      try {
        const reply: QuietOutcome<R> = await ((quiet.switching() === projectId ? quiet.retry() : null) ?? quiet.switchTo(projectId));
        if (reply.state === "superseded") return { does: "stay", saved: null };
        // A refusal (the project is gone, say) saved nothing and never will: its page says why.
        return reply.state === "unanswered" ? { does: "failed", saved: null } : { does: "go", saved: savedOf(reply.reply) };
      } finally { out = false; }
    },
  };
}
