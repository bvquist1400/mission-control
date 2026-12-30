"use client";
/**
 * Craft slice 2: the counter, the left pane of mock-craft-v3-clay. It only draws `counterModel(view)` and hands taps back:
 * the project and piece, the quiet timer's clock, the big number, the instruction, the one cue, − / Next / +, and the
 * footnote, where a message takes the row's place for a moment. Every write is CraftScreen's.
 */
import { useEffect, useState, type Ref } from "react";
import { Icon, NeedlesLine, Sprig, Words } from "@/components/craft/CraftChrome";
import { dayClockSeconds, dayClockText, lastTapText, VERY_LONG_INSTRUCTION, type CounterModel, type CueAction } from "@/lib/craft/counter-view";
import { timerElapsedAt } from "@/lib/craft/actions";
import type { TodayLine } from "@/lib/craft/today-line";
import type { CraftView } from "@/lib/craft";

/** The server's time now (its own clock on the first paint, then this device's plus the offset), once a second. */
function useNow(serverNow: string, offset: number, active = true): number {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now === null ? Date.parse(serverNow) : Math.max(now + offset, Date.parse(serverNow));
}

/** This project's time today: its saved sittings plus the running one, so a pause keeps the number. */
function TimerClock({ view, offset, carry }: { view: CraftView; offset: number; carry: number }) {
  const now = useNow(view.server_now, offset, Boolean(view.timer?.running));
  const elapsed = view.timer ? (view.timer.running ? timerElapsedAt(view.timer, now) : view.timer.elapsed_seconds) : 0;
  return <span role="timer">{dayClockText(dayClockSeconds(view.today.minutes, elapsed, carry))}</span>;
}
function LastTap({ view, offset }: { view: CraftView; offset: number }) {
  return <span className="ck-last">{lastTapText(view.last_next_at, useNow(view.server_now, offset))}</span>;
}

/** The footnote's message: what happened, with its one button. `sticky` ones wait for a tap (a failure). */
export interface Notice { id: number; text: string; tone?: "fail"; button?: { label: string; onClick: () => void }; also?: { label: string; onClick: () => void }; offerSend?: boolean; href?: string; sticky?: boolean;
  /** Stays until the next tap that does something. */
  untilTap?: boolean;
  /** Said over the Pattern pane too, where it is the only one showing (a phone). */
  inPane?: boolean }

export interface CounterProps {
  model: CounterModel; view: CraftView; offset: number; carry: number; busy: string | null; offline: boolean; hidden: boolean;
  /** This project's day; `dayPlace` keeps its room while it is being read, so nothing jumps. */
  day: TodayLine | null; dayPlace: boolean;
  notice: Notice | null; onDismiss: () => void;
  /** A tap that never got an answer: the same one-time key again. */
  onRetry: (() => void) | null;
  awake: boolean; ravelry: boolean; notes: { id: string; text: string }[]; undoFinish: boolean;
  on: { projects: () => void; parts: () => void; timer: () => void; elsewhere: () => void; adjust: () => void; pace: () => void; awake: () => void; cue: (does: CueAction) => void; next: () => void; undo: () => void; count: (to: number) => void; note: () => void; pattern: () => void; ravelry: () => void };
  patternRef?: Ref<HTMLButtonElement>;
}

export function CraftCounter({ model, view, offset, carry, busy, offline, hidden, notice, day, dayPlace, onDismiss, onRetry, awake, ravelry, notes, undoFinish, on, patternRef }: CounterProps) {
  const part = view.active_part;
  const section = part && !part.finished ? part.section?.name ?? "" : "";
  const running = Boolean(view.timer?.running);
  const locked = busy !== null || offline;
  const { cue, measure } = model;
  return (
    <section className="ck-pane ck-left" aria-label={view.craft === "crochet" ? "Crochet counter" : "Knitting counter"} data-hidden={hidden ? "" : undefined}>
      <div className="ck-top">
        <div className="ck-name">
          <button type="button" className="ck-project" onClick={on.projects} aria-label={`${view.project.name}: your projects`}>{view.project.name}<Icon name="down" /></button>
          {part && <div className="ck-section"><button type="button" onClick={on.parts} aria-label={`${part.name}: pieces`}>{part.name}</button>{section && section !== part.name && <><Icon name="right" /><b>{section}</b></>}</div>}
        </div>
        <div className="ck-time"><div className="ck-timer">
          <button type="button" className="ck-clock" onClick={on.timer} disabled={!part || busy === "timer"} aria-busy={busy === "timer" || undefined} aria-label={running ? "Pause timer" : "Start timer"} title={running ? "Pause timer" : "Start timer"}>
            <Icon name={running ? "pause" : "play"} /><TimerClock view={view} offset={offset} carry={carry} />
          </button>
          <button type="button" className="ck-ico ck-awake" onClick={on.awake} aria-pressed={awake} aria-label="Keep screen awake" title="Keep screen awake"><Icon name="awake" /></button>
        </div>
          {/* What the pill's number is, and the way to change it. */}
          <div className="ck-today"><span>Time today</span><button type="button" onClick={on.adjust} disabled={!part && !view.recent_sittings.length} aria-label="Adjust time">Adjust</button></div>
        </div>
      </div>

      <div className="ck-counter">
        <p className="ck-eyebrow">{model.eyebrow}</p>
        <div className="ck-number" aria-live="polite" aria-atomic="true"><Sprig /><strong aria-hidden="true">{model.number}</strong><span className="ck-sr">{model.numberLabel}</span><Sprig /></div>
        {model.of && <div className="ck-of">{model.of}{model.bar !== null && <div className="ck-progress"><i style={{ width: `${Math.round(model.bar * 1000) / 10}%` }} /></div>}</div>}
        <h1 className="ck-instruction" data-long={model.long ? (model.instruction.length > VERY_LONG_INSTRUCTION ? "very" : "") : undefined}><Words text={model.instruction} /></h1>
        {notes.length > 0 && <ul className="ck-notes" aria-label={`Notes on this ${model.word}`}>{notes.map((note) => <li key={note.id}><Words text={note.text} /></li>)}</ul>}
        {(model.stitches || model.needles) && <div className="ck-meta">
          {model.stitches && <span><Icon name="stitch" />{model.stitches}</span>}
          {model.stitches && model.needles && <i className="ck-dot" aria-hidden="true" />}
          {model.needles && <NeedlesLine text={model.needles} />}
        </div>}
      </div>

      <div className="ck-foot">
        {/* Never announced by itself: Next already says the count. */}
        {dayPlace && <div className="ck-day">{day && <button type="button" onClick={on.pace} aria-label={`${day.text.replace(/\.$/, "")}. Open Pace`}>
          <span>{day.text}</span>{day.bar !== null && <i aria-hidden="true"><b style={{ width: `${Math.round(day.bar * 100)}%` }} /></i>}
        </button>}</div>}
        {/* With a step due, Mark reached is here, never in the step's card: Done is the only thing that card does. */}
        {measure && <div className="ck-measure" role="group" aria-label="Measurement">
          <p><Words text={measure.text} />{measure.written && <small><Words text={measure.written} /></small>}</p>
          <div>{[measure.also, measure.action].map((link) => link && <button key={link.does} type="button" onClick={() => on.cue(link.does)} disabled={locked}>{link.label}</button>)}</div>
        </div>}
        <div className="ck-cue" data-kind={cue.kind} role="group" aria-label={cue.kind === "measure" ? "Measuring step" : "What's next"}>
          {cue.icon && <Icon name={cue.icon} />}
          <p><b><Words text={cue.title} /></b>{cue.text && <span><Words text={cue.text} /></span>}
            {cue.also && <button type="button" className="ck-cue-also" onClick={() => on.cue(cue.also!.does)} disabled={locked}>{cue.also.label}</button>}</p>
          {cue.action && <button type="button" className="ck-outline" onClick={() => on.cue(cue.action!.does)} disabled={locked} aria-busy={busy === "cue" || undefined}>{(cue.action.does === "reached" || cue.action.does === "reach") && <Icon name="check" />}{cue.action.label}</button>}
        </div>
        <div className="ck-actions">
          <button type="button" className="ck-outline" onClick={() => on.count(model.minus as number)} disabled={locked || model.minus === null} aria-label="Correct count down" title="Correct count down"><Icon name="minus" /></button>
          {model.primary.does === "undo"
            ? <button type="button" className="ck-primary" onClick={on.undo} disabled={locked || !undoFinish} aria-busy={busy === "undo" || undefined}>{model.primary.label}<Icon name="undo" /></button>
            : <button type="button" className="ck-primary" onClick={on.next} disabled={locked} aria-busy={busy === "next" || undefined}>{model.primary.label}<Icon name="next" /></button>}
          <button type="button" className="ck-outline" onClick={() => on.count(model.plus as number)} disabled={locked || model.plus === null} aria-label="Correct count up" title="Correct count up"><Icon name="plus" /></button>
        </div>
        <div className="ck-footnote">
          {offline ? (
            <div className="ck-announce" data-tone="fail" role="status"><span>Offline · not saved</span>{onRetry && <button type="button" onClick={onRetry}>Retry</button>}</div>
          ) : onRetry ? (
            <div className="ck-announce" data-tone="fail" role="alert"><span>Not saved. The connection dropped.</span><button type="button" onClick={onRetry}>Retry</button><button type="button" onClick={onDismiss} aria-label="Dismiss"><Icon name="close" /></button></div>
          ) : notice ? (
            <div className="ck-announce" data-tone={notice.tone} data-two={notice.also ? "" : undefined} role={notice.tone === "fail" ? "alert" : "status"}><span>{notice.text}</span>
              {notice.button && <button type="button" onClick={notice.button.onClick}>{notice.button.label}</button>}
              {notice.also && <button type="button" onClick={notice.also.onClick}>{notice.also.label}</button>}
              {notice.href && <a href={notice.href} target="_blank" rel="noopener noreferrer">View ↗</a>}
              {notice.sticky && <button type="button" onClick={onDismiss} aria-label="Dismiss"><Icon name="close" /></button>}</div>
          ) : (
            <>
              <button type="button" className="ck-note" onClick={on.note} aria-label="Add a note" title="Add a note"><Icon name="pen" /><span>Note</span></button>
              {view.other_timer?.running
                // Another project's timer is running (this screen never stops it by itself): said where "Last tap" is, so the count keeps its room.
                ? <div className="ck-elsewhere" role="status"><span><span className="ck-other">{view.other_timer.project_name}</span> <span>timer is running</span></span>
                    <button type="button" onClick={on.elsewhere} disabled={locked} aria-busy={busy === "other-timer" || undefined} aria-label={`Pause the ${view.other_timer.project_name} timer`}>Pause</button></div>
                : <LastTap view={view} offset={offset} />}
              <button type="button" className="ck-phone" onClick={on.pattern} ref={patternRef}><Icon name="book" />Pattern</button>
              {ravelry ? <button type="button" className="ck-desk" onClick={on.ravelry} aria-label="Ravelry" title="Ravelry"><Icon name="yarn" /><span>Ravelry</span></button> : <span className="ck-desk" />}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
