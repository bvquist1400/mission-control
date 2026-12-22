"use client";
/**
 * Craft "Adjust time": one Clay dialog for the running sitting and for a saved one. −5 −1 +1 +5 only change the number
 * on the sheet; Save sends it once (CraftScreen's `onSave`), and Cancel or Escape sends nothing.
 */
import { useEffect, useState } from "react";
import { CraftDialog } from "@/components/craft/CraftChrome";
import { minutesText, type RowState, type RowWord } from "@/lib/craft/actions";
import {
  ADJUST_STEPS, UNANSWERED_TEXT, adjustedMinutes, canAdjust, changedText, movedText, rowsWithoutTime, stepLabel, targetText, withoutTimeText,
  type AdjustOutcome, type AdjustTarget,
} from "@/lib/craft/adjust-time";

export function AdjustTimeSheet({ target: opened, serverNow, offset, rows, today, word, onSave, onClose }: {
  target: AdjustTarget; serverNow: string; offset: number; rows: readonly RowState[]; today: string; word: RowWord;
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
  const locked = state.busy || state.unanswered || state.closed;
  const without = delta > 0 ? rowsWithoutTime(target, rows, today) : 0;
  const moved = delta === 0 ? null : movedText(target, delta);

  async function save() {
    setState((was) => ({ ...was, busy: true, text: null }));
    const out = await onSave(target, delta, state.unanswered);
    if (out.state === "saved") return;
    if (out.state === "changed") { setTarget(out.target); setDelta(0); setNow(Date.now() + offset); }
    setState({ busy: false, unanswered: out.state === "unanswered", closed: out.state === "refused" && out.closed,
      text: out.state === "changed" ? changedText(out.target, Date.now() + offset) : out.state === "unanswered" ? UNANSWERED_TEXT : out.text });
  }
  // While it is on its way the sheet stays: closing it then couldn't promise that nothing was changed.
  const close = () => { if (!state.busy) onClose(state.unanswered); };
  return (
    <CraftDialog title="Adjust time" onClose={close}>
      <p className="ck-adjust-what">{targetText(target, now)}</p>
      <output className="ck-adjust-time" aria-live="polite"><strong>{minutesText(adjustedMinutes(target, delta, now))}</strong><small>{delta === 0 ? "No change yet" : `${delta > 0 ? "+" : "−"}${Math.abs(delta)} min`}{moved && ` · ${moved}`}</small></output>
      <div className="ck-adjust-steps" role="group" aria-label="Change the time">{ADJUST_STEPS.map((step) => (
        <button key={step} type="button" className="ck-outline" aria-label={stepLabel(step)} disabled={locked || !canAdjust(target, delta + step, now)} onClick={() => { setDelta(delta + step); if (state.text) setState({ ...state, text: null }); }}>{step < 0 ? "−" : "+"}{Math.abs(step)}</button>
      ))}</div>
      {without > 0 && <p className="ck-adjust-rows">{withoutTimeText(without, word)}</p>}
      {state.text && <p className="ck-adjust-said" role="alert">{state.text}</p>}
      <div className="ck-adjust-end">
        <button type="button" className="ck-outline" onClick={close} disabled={state.busy}>{state.unanswered || state.closed ? "Close" : "Cancel"}</button>
        {!state.closed && <button type="button" className="ck-primary" onClick={() => { void save(); }} disabled={state.busy || delta === 0 || !canAdjust(target, delta, now)} aria-busy={state.busy || undefined}>{state.unanswered ? "Retry" : "Save"}</button>}
      </div>
    </CraftDialog>
  );
}
