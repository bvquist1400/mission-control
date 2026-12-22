"use client";
/**
 * Craft "Adjust time": one Clay dialog for the running sitting and for a saved one. −5 −1 +1 +5 only change the number
 * on the sheet; Save sends it once (CraftScreen's `onSave`), and Cancel or Escape sends nothing.
 */
import { useEffect, useState } from "react";
import { CraftDialog } from "@/components/craft/CraftChrome";
import { minutesText, type RowState, type RowWord } from "@/lib/craft/actions";
import {
  ADJUST_STEPS, GONE_TEXT, UNANSWERED_TEXT, UNREAD_TEXT, adjustedMinutes, canAdjust, changedText, movedText, rowsWithoutTime, stepLabel, targetText, withoutTimeText,
  type AdjustOutcome, type AdjustSitting, type AdjustTarget,
} from "@/lib/craft/adjust-time";

export function AdjustTimeSheet({ target: opened, serverNow, offset, rows, today, word, onRead, onSave, onClose }: {
  target: AdjustTarget; serverNow: string; offset: number; rows: readonly RowState[]; today: string; word: RowWord;
  /** Reads a sitting whose version isn't known yet. */
  onRead: (sitting: AdjustSitting) => Promise<AdjustSitting | "gone" | null>;
  /** Sends it, or sends it again. */
  onSave: (target: AdjustTarget, delta: number, again: boolean) => Promise<AdjustOutcome>;
  /** `unsure`: closed after no answer, so the screen reads itself again. */
  onClose: (unsure: boolean) => void;
}) {
  const [target, setTarget] = useState(opened);
  const [delta, setDelta] = useState(0);
  const [state, setState] = useState<{ busy: boolean; unanswered: boolean; closed: boolean; text: string | null }>({ busy: false, unanswered: false, closed: false, text: null });
  // The running sitting's time goes on under the sheet.
  const [now, setNow] = useState(() => Date.parse(serverNow));
  const running = target.kind === "timer" && target.timer.running_since !== null;
  useEffect(() => {
    const tick = () => setNow(Date.now() + offset);
    const first = setTimeout(tick, 0), id = running ? setInterval(tick, 1000) : null;
    return () => { clearTimeout(first); if (id) clearInterval(id); };
  }, [running, offset]);
  // Nothing can be set or saved before the sitting's version is known: that is what Save is checked against.
  const unread = target.kind === "sitting" && target.sitting.updated_at === null && !state.closed;
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!unread || opened.kind !== "sitting") return;
    let live = true;
    void onRead(opened.sitting).then((now) => {
      if (!live) return;
      if (now && now !== "gone") { setTarget({ kind: "sitting", sitting: now }); setState((was) => ({ ...was, text: null })); }
      else setState((was) => ({ ...was, closed: now === "gone", text: now === "gone" ? GONE_TEXT : UNREAD_TEXT }));
    });
    return () => { live = false; };
    // One read when it opens, and one for each Try again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reads]);
  const locked = unread || state.busy || state.unanswered || state.closed;
  const without = delta > 0 ? rowsWithoutTime(target, rows, today) : 0;
  const moved = delta === 0 ? null : movedText(target, delta);

  async function save() {
    setState((was) => ({ ...was, busy: true, text: null }));
    const out = await onSave(target, delta, state.unanswered);
    if (out.state === "saved") return;
    if (out.state === "changed") { setTarget(out.target); setDelta(0); setNow(Date.now() + offset); }
    setState({ busy: false, unanswered: out.state === "unanswered", closed: out.state === "refused" && out.closed,
      text: out.state === "changed" ? changedText(out.target, Date.now() + offset, target) : out.state === "unanswered" ? UNANSWERED_TEXT : out.text });
  }
  // While it is on its way the sheet stays: closing it then couldn't promise that nothing was changed.
  const close = () => { if (!state.busy) onClose(state.unanswered); };
  return (
    <CraftDialog title="Adjust time" onClose={close}>
      <p className="ck-adjust-what">{targetText(target, now)}</p>
      <output className="ck-adjust-time" aria-live="polite"><strong>{minutesText(adjustedMinutes(target, delta, now))}</strong><small>{unread ? (state.text ? "" : "Reading this sitting…") : delta === 0 ? "No change yet" : `${delta > 0 ? "+" : "−"}${Math.abs(delta)} min`}{moved && ` · ${moved}`}</small></output>
      <div className="ck-adjust-steps" role="group" aria-label="Change the time">{ADJUST_STEPS.map((step) => (
        <button key={step} type="button" className="ck-outline" aria-label={stepLabel(step)} disabled={locked || !canAdjust(target, delta + step, now)} onClick={() => { setDelta(delta + step); if (state.text) setState({ ...state, text: null }); }}>{step < 0 ? "−" : "+"}{Math.abs(step)}</button>
      ))}</div>
      {without > 0 && <p className="ck-adjust-rows">{withoutTimeText(without, word)}</p>}
      {state.text && <p className="ck-adjust-said" role="alert">{state.text}</p>}
      <div className="ck-adjust-end">
        <button type="button" className="ck-outline" onClick={close} disabled={state.busy}>{state.unanswered || state.closed ? "Close" : "Cancel"}</button>
        {unread && state.text !== null && <button type="button" className="ck-primary" onClick={() => { setState({ ...state, text: null }); setReads(reads + 1); }}>Try again</button>}
        {!state.closed && !(unread && state.text !== null) && <button type="button" className="ck-primary" onClick={() => { void save(); }} disabled={state.busy || unread || delta === 0 || !canAdjust(target, delta, now)} aria-busy={state.busy || undefined}>{state.unanswered ? "Retry" : "Save"}</button>}
      </div>
    </CraftDialog>
  );
}
