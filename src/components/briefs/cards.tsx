"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  DISMISS_NOTE_MAX,
  DISMISS_REASONS,
  type BriefAction,
  type BriefItemKind,
  type BriefItemRow,
  type BriefMeetingRef,
  type BriefTaskSummary,
  type BriefWorkDigestRef,
  type DismissReason,
} from "@/lib/briefs/types";
import {
  ACCEPT_DUE_PRESETS,
  defaultAcceptDueChoice,
  isAcceptDuePreset,
  isDatePassed,
  earliestPickedDate,
  isDateOnlyString,
  latestPickedDate,
  pickedDateProblem,
  resolveAcceptDueDate,
  type AcceptDueChoice,
  type AcceptDuePreset,
} from "@/lib/briefs/due";
import { deferralText } from "@/lib/briefs/carry-plan";
import { isUnblockedRow, keepLabel, keepLeads, keptText } from "@/lib/briefs/unblocked";
import { UNBLOCK_OPEN_STATUSES } from "@/lib/task-unblocks";
import type { TaskStatus } from "@/types/database";
import { etClock, etDay, etTime, notesDueParts, shortId, weekdayDate } from "@/components/briefs/format";

export interface ActRequest {
  n: number;
  action: BriefAction;
  reason?: DismissReason | null;
  note?: string | null;
  choice?: string | null;
  /** accept only; the page always sends the card's pick. */
  due?: AcceptDueChoice;
  /** move only: the ET day (YYYY-MM-DD) the task(s) move to. */
  date?: string;
}

/** What the Due row has selected: a choice Accept can send, or "Pick a date…" (the field below holds the day). */
export type DueSelection = AcceptDueChoice | "pick";

/** The choice Accept sends, or null while "Pick a date…" has no valid day yet. */
export function effectiveAcceptDue(selection: DueSelection, pickedDate: string, now: Date = new Date()): AcceptDueChoice | null {
  if (selection !== "pick") return selection;
  return pickedDateProblem(pickedDate, now) === null ? (pickedDate as AcceptDueChoice) : null;
}

export interface DismissDraft {
  reason: DismissReason | null;
  note: string;
}

export interface BriefCardContext {
  tasks: Record<string, BriefTaskSummary>;
  /** The brief's date (YYYY-MM-DD, ET); "Tomorrow" counts from it. */
  briefDate: string;
  /** The Due row's selection for this card. */
  dueChoice: DueSelection;
  setDueChoice: (choice: DueSelection) => void;
  /** The day typed into "Pick a date…" (YYYY-MM-DD, or "" while empty or incomplete). */
  pickedDate: string;
  setPickedDate: (date: string) => void;
  /** What Accept will send, or null while "Pick a date…" has no valid day. */
  acceptDue: AcceptDueChoice | null;
  meetingColor: (meetingId: string) => string;
  meetingLabel: (meeting: BriefMeetingRef) => string;
  pending: boolean;
  focused: boolean;
  draft: DismissDraft | null;
  showSource: boolean;
  act: (request: ActRequest) => void;
  startDismiss: () => void;
  cancelDismiss: () => void;
  setDraft: (draft: DismissDraft) => void;
  toggleSource: () => void;
  focus: () => void;
  openSheet: (key: string) => void;
}

type CardProps = { item: BriefItemRow; ctx: BriefCardContext };

export type BriefSection = "meetings" | "unblocked" | "calls";

/** Section headings come from the kind, never from the edition. */
export const BRIEF_SECTIONS: Record<BriefSection, { title: string; hint?: string }> = {
  meetings: { title: "From meetings", hint: "Nothing becomes a task until you accept it." },
  unblocked: { title: "Recently unblocked", hint: "Ready to move now." },
  calls: { title: "Needs a call" },
};

/** Where an item is drawn: its kind's section, except that a Recently unblocked row has its own. */
export function sectionOf(item: Pick<BriefItemRow, "kind" | "payload">): BriefSection {
  return isUnblockedRow(item) ? "unblocked" : CARD_REGISTRY[item.kind].section;
}

/**
 * The proposals section's heading, from the items' sources (never the
 * edition): "From meetings", "From mail and Teams" when every proposal comes
 * from the work digest, "From meetings and mail" when both appear.
 */
export function proposalSectionTitle(items: Pick<BriefItemRow, "kind" | "source">[]): string {
  const proposals = items.filter((item) => item.kind === "proposed_task");
  const digest = proposals.some((item) => item.source.work_digest);
  const meetings = proposals.some((item) => item.source.meetings.length > 0);
  if (digest && meetings) return "From meetings and mail";
  if (digest) return "From mail and Teams";
  return BRIEF_SECTIONS.meetings.title;
}

export const ACCEPT_DUE_LABELS: Record<AcceptDuePreset, string> = {
  today: "Today",
  tomorrow: "Tomorrow",
  this_week: "This week",
  none: "No date",
};

/** A proposal's due date from its notes, if it carries a real one. */
export function suggestedDue(item: BriefItemRow): string | null {
  return isDateOnlyString(item.payload.suggested_due) ? item.payload.suggested_due : null;
}

/**
 * Where a card's due choice starts: the notes' date when it is today or later,
 * else Tomorrow (also when the notes' date has already passed, ET).
 */
export function defaultAcceptDue(item: BriefItemRow, now: Date = new Date()): AcceptDueChoice {
  return defaultAcceptDueChoice(suggestedDue(item), now);
}

export const DISMISS_REASON_LABELS: Record<DismissReason, string> = {
  already_tracked: "Already tracked",
  not_mine: "Not mine",
  not_worth_it: "Not worth it",
};

const CheckIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <path d="M2.5 6.2 5 8.5l4.5-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const CrossIcon = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
    <path d="M2 2l6 6M8 2 2 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);
const ArrowIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <path d="M2.5 6h7M6.5 3l3 3-3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function TaskLink({ id }: { id: string }) {
  return (
    <a className="idlink" href={`/r/task/${id}`}>
      {shortId(id)}
    </a>
  );
}

function StateIcon({ ok }: { ok: boolean }) {
  return <span className={`ic ${ok ? "ok" : "no"}`}>{ok ? <CheckIcon /> : <CrossIcon />}</span>;
}

/** "Wed 11/4" for a moved task's due date (ET day); "tomorrow" if the task isn't loaded. */
function dueLabel(dueAt: string | null | undefined): string {
  return etDay(dueAt) || "tomorrow";
}

/**
 * What a deferred carry row says (D1, 082): "Planned for Sat 19 · Due Mon 21" when
 * the plan moved, "Due moved to Sat 19" when the due date did; a group counts each.
 * An item moved before 082 keeps the old line ("Due Wed 11/4", "All 3 due Wed 11/4").
 */
function deferredLine(item: BriefItemRow, ctx: BriefCardContext): string {
  if (item.deferral) return deferralText(item.deferral, item.task_ids, (id) => ctx.tasks[id]?.due_at);
  const firstDue = ctx.tasks[item.task_ids[0]]?.due_at;
  return item.task_ids.length > 1 ? `All ${item.task_ids.length} due ${dueLabel(firstDue)}` : `Due ${dueLabel(firstDue)}`;
}

/**
 * The inline date field of "Pick a date…": native date input (earliest = today, ET;
 * latest = 2 years ahead), the weekday it lands on, an inline message for a day that
 * is too early, and the card's confirm button (Move) when it has one.
 */
function PickRow({
  label,
  value,
  onChange,
  onEnter,
  children,
}: {
  label: string;
  value: string;
  onChange: (date: string) => void;
  onEnter?: () => void;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!value) ref.current?.focus();
    // Only when the row opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const problem = value ? pickedDateProblem(value) : null;
  return (
    <div className="pickrow">
      <input
        ref={ref}
        type="date"
        className="note-in"
        min={earliestPickedDate()}
        max={latestPickedDate()}
        value={value}
        aria-label={label}
        aria-invalid={problem ? true : undefined}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && onEnter) {
            event.preventDefault();
            onEnter();
          }
        }}
      />
      <span className="lands" aria-live="polite">
        Lands on <span className="when">{value && !problem ? weekdayDate(value) : "pick a day"}</span>
      </span>
      {children}
      {problem ? (
        <span className="perr" role="alert">
          {value < earliestPickedDate() ? "Past dates aren\u2019t allowed." : "That\u2019s too far ahead."}
        </span>
      ) : null}
    </div>
  );
}

function uniqueMeetings(item: BriefItemRow): BriefMeetingRef[] {
  const seen = new Set<string>();
  return item.source.meetings.filter((meeting) => (seen.has(meeting.id) ? false : (seen.add(meeting.id), true)));
}

function cardClass(base: string, ctx: BriefCardContext): string {
  return [base, ctx.focused ? "kfocus" : "", ctx.pending ? "pending" : ""].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// proposed_task — a meeting action item: Accept / Dismiss
// ---------------------------------------------------------------------------

/** The chip for a work digest source: "Mail · Work digest AM". Never names the tool that wrote the digest. */
export function workDigestChipLabel(ref: BriefWorkDigestRef): string {
  return `${ref.where ?? "Mail"} · Work digest ${ref.edition.toUpperCase()}`;
}

/** Where a work digest quote links: the note, on the record page. */
export function workDigestNoteHref(ref: BriefWorkDigestRef): string {
  return `/r/note/${encodeURIComponent(ref.note_id)}`;
}

/** Where a proposal's suggested date came from: meeting notes, or the digest's mail / Teams item. */
export function dueSourceWord(item: Pick<BriefItemRow, "source">): string {
  const digest = item.source.work_digest;
  if (!digest || item.source.meetings.length > 0) return "notes";
  return digest.where === "Teams" ? "Teams" : digest.where === "Mail and Teams" ? "mail and Teams" : "mail";
}

/** The colour of a work digest source; meetings use their timeline colours. */
const WORK_DIGEST_COLOR = "var(--muted)";

function SourceRow({ item, ctx }: CardProps) {
  const digest = item.source.work_digest;
  return (
    <div className="src-row">
      {uniqueMeetings(item).map((meeting) => (
        <span key={meeting.id} className="m" style={{ ["--mc" as string]: ctx.meetingColor(meeting.id) }}>
          <span className="dot" />
          {ctx.meetingLabel(meeting)} <span className="t">{etClock(meeting.start)}</span>
        </span>
      ))}
      {digest ? (
        <span className="m wd" style={{ ["--mc" as string]: WORK_DIGEST_COLOR }}>
          <span className="dot" />
          {workDigestChipLabel(digest)} <span className="t">{digest.blocks.join(" ")}</span>
        </span>
      ) : null}
      <span className="n">#{item.n}</span>
    </div>
  );
}

/** "yours · due Wed 9/30" / "yours · no date" for an accepted proposal's task, once it's loaded. */
function acceptedWhere(task: BriefTaskSummary | undefined): string | null {
  if (!task) return null;
  return [task.owner === "brent" ? "yours" : null, task.due_at ? `due ${etDay(task.due_at)}` : "no date"].filter(Boolean).join(" · ");
}

/** Today / Tomorrow / This week / No date, plus the notes' date when there is one. */
function DuePicker({ item, ctx }: CardProps) {
  const suggested = suggestedDue(item);
  const selected = ctx.dueChoice;
  // "Passed" is judged in ET at render time, so a stale page can't offer yesterday as the default.
  const notesParts = suggested ? notesDueParts(suggested, isDatePassed(suggested), dueSourceWord(item)) : null;
  // Show which day a relative choice lands on (the notes' date already says it).
  const lands = isAcceptDuePreset(selected) && selected !== "none" ? resolveAcceptDueDate(selected, ctx.briefDate) : null;
  return (
    <div className="seg due" role="group" aria-label={`Due date if you accept #${item.n}`}>
      <span>Due</span>
      {suggested ? (
        <button
          type="button"
          aria-pressed={selected === suggested}
          suppressHydrationWarning
          // A notes date that has already passed can't be picked: the earliest due date is today (ET).
          disabled={ctx.pending || isDatePassed(suggested)}
          onClick={() => ctx.setDueChoice(suggested as AcceptDueChoice)}
        >
          {notesParts?.day} <span className="from" suppressHydrationWarning>
            {notesParts?.note}
          </span>
        </button>
      ) : null}
      {ACCEPT_DUE_PRESETS.map((preset) => (
        <button key={preset} type="button" aria-pressed={selected === preset} disabled={ctx.pending} onClick={() => ctx.setDueChoice(preset)}>
          {ACCEPT_DUE_LABELS[preset]}
        </button>
      ))}
      <button type="button" aria-pressed={selected === "pick"} disabled={ctx.pending} onClick={() => ctx.setDueChoice("pick")}>
        Pick a date&hellip;
      </button>
      {lands ? (
        <span className="when" suppressHydrationWarning>
          {weekdayDate(lands)}
        </span>
      ) : null}
    </div>
  );
}

function ProposedTaskCard({ item, ctx }: CardProps) {
  const title = item.payload.title;

  if (item.state === "accepted") {
    const where = acceptedWhere(item.created_task_id ? ctx.tasks[item.created_task_id] : undefined);
    return (
      <div className={cardClass("slim", ctx)} data-n={item.n}>
        <StateIcon ok />
        <span className="tx">
          <span className="n">#{item.n}</span>
          {title}
        </span>
        <span className="st">
          {where ? `Accepted · ${where}` : `Accepted ${etTime(item.acted_at)}`}
          {item.created_task_id ? (
            <>
              <ArrowIcon /> <TaskLink id={item.created_task_id} />
            </>
          ) : null}
        </span>
      </div>
    );
  }

  if (item.state === "dismissed" || item.state === "expired") {
    return (
      <div className={cardClass("slim", ctx)} data-n={item.n}>
        <StateIcon ok={false} />
        <span className="tx">
          <span className="n">#{item.n}</span>
          {title}
        </span>
        <span className="st">
          {item.state === "expired"
            ? "Expired"
            : item.dismissed_reason
              ? DISMISS_REASON_LABELS[item.dismissed_reason]
              : "Dismissed"}
          {item.dismissed_note ? <span className="dn">“{item.dismissed_note}”</span> : null}
          {item.state === "dismissed" ? (
            <button type="button" className="linkbtn" disabled={ctx.pending} onClick={() => ctx.act({ n: item.n, action: "undo" })}>
              Undo
            </button>
          ) : null}
        </span>
      </div>
    );
  }

  const maybe = item.payload.maybe_tracked;
  const maybeTask = maybe ? ctx.tasks[maybe.task_id] : undefined;
  const digest = item.source.work_digest;
  const lineCount = item.source.meetings.reduce((sum, meeting) => sum + meeting.lines.length, 0) + (digest?.lines.length ?? 0);

  const body = (
    <div className="body">
      <SourceRow item={item} ctx={ctx} />
      <h3>{title}</h3>
      {item.payload.detail ? <p className="detail">{item.payload.detail}</p> : null}
      {maybe ? (
        <div className="maybe">
          <span className="dot" />
          <span>
            Maybe already tracked: <TaskLink id={maybe.task_id} /> {maybeTask?.title ?? ""}
            {maybe.text ? `; ${maybe.text}` : ""}
          </span>
        </div>
      ) : null}
      {ctx.showSource ? (
        <div className="quotes">
          {item.source.meetings.map((meeting) => {
            const from = (
              <span className="from">
                {meeting.title}
                {meeting.start ? ` · ${etClock(meeting.start)}` : ""}
                {meeting.url ? " · open in Granola ↗" : ""}
              </span>
            );
            return (
              <div key={meeting.id} className="quote" style={{ ["--mc" as string]: ctx.meetingColor(meeting.id) }}>
                {meeting.lines.length ? meeting.lines.map((line) => <div key={line}>“{line}”</div>) : null}
                {meeting.url ? (
                  <a href={meeting.url} target="_blank" rel="noopener noreferrer">
                    {from}
                  </a>
                ) : (
                  from
                )}
              </div>
            );
          })}
          {digest ? (
            <div className="quote" style={{ ["--mc" as string]: WORK_DIGEST_COLOR }}>
              {digest.lines.map((line) => (
                <div key={line}>“{line}”</div>
              ))}
              <a href={workDigestNoteHref(digest)}>
                <span className="from">
                  {workDigestChipLabel(digest)}
                  {digest.date ? ` ${digest.date.slice(5).replace("-", "/")}` : ""} · {digest.blocks.join(", ")} · open note
                </span>
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
      {!ctx.draft ? (
        <button type="button" className="srcbtn" onClick={ctx.toggleSource}>
          {ctx.showSource ? "Hide" : "Show"} note line{lineCount === 1 ? "" : "s"}
        </button>
      ) : null}
    </div>
  );

  if (ctx.draft) {
    const draft = ctx.draft;
    const ready = Boolean(draft.reason || draft.note.trim());
    return (
      <article className={cardClass("card", ctx)} tabIndex={0} data-n={item.n} id={`item-${item.n}`} onFocus={ctx.focus}>
        {body}
        <form
          className="dbox"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) ctx.act({ n: item.n, action: "dismiss", reason: draft.reason, note: draft.note.trim() || null });
          }}
        >
          <div className="seg" role="group" aria-label="Why dismiss?">
            <span>Why?</span>
            {DISMISS_REASONS.map((reason) => (
              <button
                key={reason}
                type="button"
                aria-pressed={draft.reason === reason}
                onClick={() => ctx.setDraft({ ...draft, reason: draft.reason === reason ? null : reason })}
              >
                {DISMISS_REASON_LABELS[reason]}
              </button>
            ))}
          </div>
          <label htmlFor={`note-${item.n}`} hidden>
            Note
          </label>
          <input
            id={`note-${item.n}`}
            className="note-in"
            placeholder="Add a note (optional)"
            maxLength={DISMISS_NOTE_MAX}
            value={draft.note}
            autoFocus
            onChange={(event) => ctx.setDraft({ ...draft, note: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Escape") ctx.cancelDismiss();
            }}
          />
          <div className="row-end">
            {draft.note.length > DISMISS_NOTE_MAX - 100 ? (
              <span className="left">
                {draft.note.length}/{DISMISS_NOTE_MAX}
              </span>
            ) : null}
            <button type="button" className="btn sm" onClick={ctx.cancelDismiss}>
              Cancel
            </button>
            <button type="submit" className="btn sm solid" disabled={!ready || ctx.pending}>
              Dismiss
            </button>
          </div>
        </form>
      </article>
    );
  }

  return (
    <article className={cardClass("card", ctx)} tabIndex={0} data-n={item.n} id={`item-${item.n}`} onFocus={ctx.focus}>
      {body}
      <DuePicker item={item} ctx={ctx} />
      {ctx.dueChoice === "pick" ? (
        <PickRow label="Pick a due date" value={ctx.pickedDate} onChange={ctx.setPickedDate} />
      ) : null}
      <div className="side">
        <button
          type="button"
          className="btn solid"
          disabled={ctx.pending || ctx.acceptDue === null}
          onClick={() => ctx.acceptDue && ctx.act({ n: item.n, action: "accept", due: ctx.acceptDue })}
        >
          Accept <kbd>A</kbd>
        </button>
        <button type="button" className="btn" disabled={ctx.pending} onClick={ctx.startDismiss}>
          Dismiss <kbd>D</kbd>
        </button>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Tiles for items that need a call
// ---------------------------------------------------------------------------

function HandledTile({ item, ctx, label, text, ok, children }: CardProps & { label: string; text: string; ok: boolean; children?: ReactNode }) {
  return (
    <article className={cardClass("tile call span-2 handled", ctx)} data-n={item.n} id={`item-${item.n}`}>
      <div className="tile-k">
        #{item.n} · {label}
      </div>
      <div className="handled-row">
        <StateIcon ok={ok} />
        <span>{text}</span>
      </div>
      <p className="tile-p">{item.payload.title}</p>
      <div className="tile-foot">{children}</div>
    </article>
  );
}

/**
 * Undo on a deferred tile (Tomorrow or a picked date): puts back exactly what the
 * move changed on each task (its plan, its due date, or both: 082) and reopens the
 * card. On a kept Recently unblocked row it reopens the card.
 */
function UndoLink({ item, ctx }: CardProps) {
  if ((item.state !== "deferred" && item.state !== "decided") || !item.can_undo) return null;
  return (
    <button type="button" className="linkbtn lift" disabled={ctx.pending} onClick={() => ctx.act({ n: item.n, action: "undo" })}>
      Undo
    </button>
  );
}

/** The "Pick a date…" chip, its field and the confirm button, shared by the single and the group card. */
function usePickState() {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  return { open, toggle: () => setOpen((current) => !current), date, setDate };
}

/**
 * A "Recently unblocked" row: Today, Pick a date… and Keep (Brent 10/30). Keep and
 * a move to the date it already has clear the pill on the server; the row's task
 * link stays. A task closed since the row was added has nothing left to decide.
 */
function UnblockedCard({ item, ctx }: CardProps) {
  const pick = usePickState();
  const taskId = item.task_ids[0];
  const task = taskId ? ctx.tasks[taskId] : undefined;
  const label = item.payload.label ?? BRIEF_SECTIONS.unblocked.title;
  const closed = task && !UNBLOCK_OPEN_STATUSES.includes(task.status as TaskStatus);

  if (item.state !== "open" || closed) {
    const text =
      item.state === "decided"
        ? keptText(task?.due_at)
        : item.state === "deferred"
          ? deferredLine(item, ctx)
          : item.state === "open"
            ? (task?.status ?? "Handled")
            : item.state === "done"
              ? "Done"
              : item.state === "parked"
                ? "Parked"
                : "Expired";
    return (
      <HandledTile item={item} ctx={ctx} label={label} text={text} ok={item.state !== "expired"}>
        {taskId ? <TaskLink id={taskId} /> : <span />}
        <UndoLink item={item} ctx={ctx} />
      </HandledTile>
    );
  }

  const keepFirst = keepLeads(task?.due_at);
  const today = (
    <button
      type="button"
      className={`btn ${keepFirst ? "" : "solid grow"}`}
      disabled={ctx.pending}
      onClick={() => ctx.act({ n: item.n, action: "move", date: earliestPickedDate() })}
    >
      Today
    </button>
  );
  const keep = (
    <button
      type="button"
      className={`btn ${keepFirst ? "solid grow" : ""}`}
      disabled={ctx.pending}
      suppressHydrationWarning
      onClick={() => ctx.act({ n: item.n, action: "keep" })}
    >
      {keepLabel(task?.due_at)}
    </button>
  );
  const pickButton = (
    <button type="button" className="btn" aria-pressed={pick.open} disabled={ctx.pending} onClick={pick.toggle}>
      Pick a date&hellip;
    </button>
  );

  return (
    <article className={cardClass("tile call span-2", ctx)} tabIndex={0} data-n={item.n} id={`item-${item.n}`} onFocus={ctx.focus}>
      <div className="tile-k">
        #{item.n} · <span className="ub-pill">{label}</span>
        {taskId ? <> · <TaskLink id={taskId} /></> : null}
      </div>
      <h3>{item.payload.title}</h3>
      {item.payload.why ? <p className="why">{item.payload.why}</p> : null}
      <div className="call-actions">
        {keepFirst ? keep : today}
        {keepFirst ? today : pickButton}
        {keepFirst ? pickButton : keep}
      </div>
      {pick.open ? (
        <PickRow
          label="Move to which day?"
          value={pick.date}
          onChange={pick.setDate}
          onEnter={() => pickedDateProblem(pick.date) === null && ctx.act({ n: item.n, action: "move", date: pick.date })}
        >
          <button
            type="button"
            className="btn sm solid"
            disabled={ctx.pending || pickedDateProblem(pick.date) !== null}
            onClick={() => ctx.act({ n: item.n, action: "move", date: pick.date })}
          >
            Move
          </button>
        </PickRow>
      ) : null}
    </article>
  );
}

function CarryOverCard({ item, ctx }: CardProps) {
  const pick = usePickState();
  const taskId = item.task_ids[0];
  const label = item.payload.label ?? "Carry-over";

  if (item.state !== "open") {
    const text =
      item.state === "done" ? "Done" : item.state === "deferred" ? deferredLine(item, ctx) : item.state === "parked" ? "Parked" : "Expired";
    return (
      <HandledTile item={item} ctx={ctx} label={label} text={text} ok={item.state === "done"}>
        {taskId ? <TaskLink id={taskId} /> : <span />}
        <UndoLink item={item} ctx={ctx} />
      </HandledTile>
    );
  }

  return (
    <article className={cardClass("tile call span-2", ctx)} tabIndex={0} data-n={item.n} id={`item-${item.n}`} onFocus={ctx.focus}>
      <div className="tile-k">
        #{item.n} · {label}
        {taskId ? <> · <TaskLink id={taskId} /></> : null}
      </div>
      <h3>{item.payload.title}</h3>
      {item.payload.why ? <p className="why">{item.payload.why}</p> : null}
      <div className="call-actions">
        <button type="button" className="btn solid grow" disabled={ctx.pending} onClick={() => ctx.act({ n: item.n, action: "done" })}>
          Done
        </button>
        <button type="button" className="btn" disabled={ctx.pending} onClick={() => ctx.act({ n: item.n, action: "tomorrow" })}>
          Tomorrow
        </button>
        <button type="button" className="btn" aria-pressed={pick.open} disabled={ctx.pending} onClick={pick.toggle}>
          Pick a date&hellip;
        </button>
        <button type="button" className="btn" disabled={ctx.pending} onClick={() => ctx.act({ n: item.n, action: "park" })}>
          Park
        </button>
      </div>
      {pick.open ? (
        <PickRow
          label="Move to which day?"
          value={pick.date}
          onChange={pick.setDate}
          onEnter={() => pickedDateProblem(pick.date) === null && ctx.act({ n: item.n, action: "move", date: pick.date })}
        >
          <button
            type="button"
            className="btn sm solid"
            disabled={ctx.pending || pickedDateProblem(pick.date) !== null}
            onClick={() => ctx.act({ n: item.n, action: "move", date: pick.date })}
          >
            Move
          </button>
        </PickRow>
      ) : null}
    </article>
  );
}

function CarryGroupCard({ item, ctx }: CardProps) {
  const pick = usePickState();
  const count = item.task_ids.length;
  const label = item.payload.label ?? `${count} tasks`;

  if (item.state !== "open") {
    const text = item.state === "deferred" ? deferredLine(item, ctx) : item.state === "parked" ? `All ${count} parked` : "Expired";
    return (
      <HandledTile item={item} ctx={ctx} label={label} text={text} ok={false}>
        <button type="button" className="linkbtn lift" onClick={() => ctx.openSheet(`item:${item.n}`)}>
          See the {count}
        </button>
        <UndoLink item={item} ctx={ctx} />
      </HandledTile>
    );
  }

  return (
    <article className={cardClass("tile call span-2", ctx)} tabIndex={0} data-n={item.n} id={`item-${item.n}`} onFocus={ctx.focus}>
      <div className="tile-k">
        #{item.n} · {label}
      </div>
      <h3>{item.payload.title}</h3>
      <p className="why">
        {item.payload.why ? `${item.payload.why} ` : ""}
        <button type="button" className="linkbtn" onClick={() => ctx.openSheet(`item:${item.n}`)}>
          See the {count}
        </button>
      </p>
      <div className="call-actions">
        <button type="button" className="btn solid grow" disabled={ctx.pending} onClick={() => ctx.act({ n: item.n, action: "tomorrow" })}>
          All tomorrow
        </button>
        <button type="button" className="btn" aria-pressed={pick.open} disabled={ctx.pending} onClick={pick.toggle}>
          Pick a date&hellip;
        </button>
        <button type="button" className="btn" disabled={ctx.pending} onClick={() => ctx.act({ n: item.n, action: "park" })}>
          Park all
        </button>
      </div>
      {pick.open ? (
        <PickRow
          label={`Move all ${count} to which day?`}
          value={pick.date}
          onChange={pick.setDate}
          onEnter={() => pickedDateProblem(pick.date) === null && ctx.act({ n: item.n, action: "move", date: pick.date })}
        >
          <button
            type="button"
            className="btn sm solid"
            disabled={ctx.pending || pickedDateProblem(pick.date) !== null}
            onClick={() => ctx.act({ n: item.n, action: "move", date: pick.date })}
          >
            Move all {count}
          </button>
        </PickRow>
      ) : null}
    </article>
  );
}

function ChoiceCard({ item, ctx }: CardProps) {
  const options = item.payload.options ?? [];
  const label = item.payload.label ?? "Choice";

  if (item.state === "decided") {
    const picked = options.find((option) => option.key === item.choice);
    return (
      <HandledTile item={item} ctx={ctx} label={label} text={picked?.label ?? item.choice ?? ""} ok>
        <button type="button" className="linkbtn lift" disabled={ctx.pending} onClick={() => ctx.act({ n: item.n, action: "undo" })}>
          Undo
        </button>
      </HandledTile>
    );
  }
  if (item.state !== "open") {
    return <HandledTile item={item} ctx={ctx} label={label} text="Expired" ok={false} />;
  }

  return (
    <article className={cardClass("tile call span-2", ctx)} tabIndex={0} data-n={item.n} id={`item-${item.n}`} onFocus={ctx.focus}>
      <div className="tile-k">
        #{item.n} · {label}
      </div>
      <h3>{item.payload.title}</h3>
      {item.payload.why ? <p className="why">{item.payload.why}</p> : null}
      <div className="call-actions stack">
        {options.map((option) => (
          <button
            key={option.key}
            type="button"
            className={`btn ${option.recommended ? "solid" : ""}`}
            disabled={ctx.pending}
            onClick={() => ctx.act({ n: item.n, action: "pick", choice: option.key })}
          >
            <span>{option.label}</span>
            {option.recommended ? <span className="badge">my pick</span> : null}
          </button>
        ))}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Registry: every item kind maps to a section and one card component. Adding a
// kind means adding it here (and to the migration's kind check); nothing in the
// page switches on kind.
// ---------------------------------------------------------------------------

export const CARD_REGISTRY: Record<
  BriefItemKind,
  { section: BriefSection; Card: (props: CardProps) => ReactNode; keyboard: "decide" | "call" }
> = {
  proposed_task: { section: "meetings", Card: ProposedTaskCard, keyboard: "decide" },
  carry_over: {
    section: "calls",
    Card: ({ item, ctx }) => (isUnblockedRow(item) ? <UnblockedCard item={item} ctx={ctx} /> : <CarryOverCard item={item} ctx={ctx} />),
    keyboard: "call",
  },
  carry_group: { section: "calls", Card: CarryGroupCard, keyboard: "call" },
  choice: { section: "calls", Card: ChoiceCard, keyboard: "call" },
};
