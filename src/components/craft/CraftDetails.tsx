"use client";
/**
 * Craft slice 2 Part C: the right pane (mock-craft-v3-clay's `right()`), three tabs beside the counter: Pattern (the
 * textile band, then the piece's sections, the current one open), Notes, and Yarn & tools (CraftYarnTools). All three stay
 * mounted, so a tab, an open section and the phone's × lose nothing. And Pace (`?view=pace`, until slice 3): the time side,
 * with Add back on the sittings the timer cut.
 */
import type { Ref } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/craft/CraftChrome";
import { hiddenPartsText } from "@/components/craft/CraftScreenMenu";
import { EarlierSteps } from "@/components/craft/CraftSheets";
import { CraftPaceSection, CraftTodayBox } from "@/components/craft/CraftPace";
import { CraftTextile } from "@/components/craft/CraftTextile";
import { CraftYarnTools, type YarnToolsProps } from "@/components/craft/CraftYarnTools";
import { checkBeforeText, sectionWordOf, upcomingWithChecks, type CraftView, type UpcomingEntry } from "@/lib/craft";
import { minutesText, namedRowText, namedRowsText } from "@/lib/craft/actions";
import type { CraftEstimate } from "@/lib/craft/estimate";
import { roundWords } from "@/lib/craft/measured";
import { patternModel, type PatternSection } from "@/lib/craft/pattern-view";
import type { RavelryState } from "@/lib/ravelry/types";

/** Fix round 1 (A8): a note with no row reads "Project", or, when Convert moved it off a round, its section and that round's number. */
function movedNoteLabel(note: CraftView["notes"][number], view: Pick<CraftView, "parts" | "segments">): string {
  if (!("section" in note) || !note.section) return "Project";
  const word = sectionWordOf(view.segments.find((segment) => segment.id === note.segment_id), view.parts.find((p) => p.id === note.part_id)?.part_row_word) === "row" ? "Row" : "Round";
  return note.section_n !== null && note.section_n !== undefined ? `${note.section} · ${word} ${note.section_n}` : note.section;
}

/** Fix round 1 (item 9): the rows where a new section starts (the first row named for a section other than the one before it). */
function sectionStarts(entries: UpcomingEntry[], current: string | null): Set<string> {
  const starts = new Set<string>();
  let last = current;
  for (const entry of entries) {
    if (entry.kind !== "row" || !entry.section) continue;
    if (entry.section !== last) starts.add(entry.id);
    last = entry.section;
  }
  return starts;
}

export type DetailsTab = "pattern" | "notes" | "gear";
const TABS: { id: DetailsTab; label: string; icon: IconName }[] = [{ id: "pattern", label: "Pattern", icon: "book" }, { id: "notes", label: "Notes", icon: "pen" }, { id: "gear", label: "Yarn & tools", icon: "yarn" }];
/** The tab's button (⋯ → Yarn & tools puts the cursor there). */
export const tabButtonId = (tab: DetailsTab) => `ck-tab-${tab}`;

export interface DetailsProps extends Omit<YarnToolsProps, "view" | "on"> {
  view: CraftView & { ravelry?: RavelryState | null }; busy: string | null; hidden: boolean; tab: DetailsTab;
  on: YarnToolsProps["on"] & { close: () => void; tab: (tab: DetailsTab) => void; checks: (label: string, ids: string[]) => void; addNote: () => void; deleteNote: (id: string) => void };
  closeRef?: Ref<HTMLButtonElement>; paneRef?: Ref<HTMLElement>;
}
export function CraftDetails({ view, busy, hidden, tab, on, closeRef, paneRef, ...tools }: DetailsProps) {
  return (
    <aside className="ck-pane ck-right" aria-label="Pattern and notes" data-hidden={hidden ? "" : undefined} ref={paneRef}>
      <nav className="ck-tabs" aria-label="Pattern, notes and yarn">
        {TABS.map((entry) => <button key={entry.id} type="button" id={tabButtonId(entry.id)} aria-pressed={tab === entry.id} onClick={() => on.tab(entry.id)}><Icon name={entry.icon} />{entry.label}</button>)}
        <button type="button" className="ck-ico" onClick={on.close} aria-label="Back to counter" ref={closeRef}><Icon name="close" /></button>
      </nav>
      <div className="ck-panel" data-tab="pattern" hidden={tab !== "pattern"}><PatternTab view={view} busy={busy} on={on} ravelry={tools.ravelryOpen} link={tools.ravelryLink} /></div>
      <div className="ck-panel" data-tab="notes" hidden={tab !== "notes"}><NotesTab view={view} busy={busy} onAdd={on.addNote} onDelete={on.deleteNote} /></div>
      <div className="ck-panel" data-tab="gear" hidden={tab !== "gear"}><CraftYarnTools view={view} on={on} {...tools} /></div>
    </aside>
  );
}

// ── Pattern ──────────────────────────────────────────────────────────────────
function PatternTab({ view, busy, on, ravelry, link }: Pick<DetailsProps, "view" | "busy" | "on"> & { ravelry: boolean; link: DetailsProps["ravelryLink"] }) {
  const part = view.active_part, model = patternModel(view);
  // A finished piece's last step ("Bind off") waits with the earlier steps while another piece is on the screen (then no cue shows it).
  const elsewhere = part && !part.finished ? view.after_last_checks : [];
  return (
    <>
      <CraftTextile name={view.project.name} />
      <div className="ck-pattern craft-inside">
        <div className="ck-pattern-head"><h2>{model?.title ?? view.project.name}</h2>{model?.place && <small>{model.place}</small>}</div>
        {view.hidden_parts > 0 && <p className="craft-menu-note" role="note">{hiddenPartsText(view.hidden_parts)}</p>}
        <EarlierSteps checks={[...elsewhere, ...view.earlier_checks]} busy={busy} onDone={on.checks} />
        {model ? <div className="ck-secs">{model.sections.map((section) => (
          <details key={section.key} className="ck-sec" data-state={section.state} open={section.state === "now"}>
            <summary aria-current={section.state === "now" ? "step" : undefined}>
              <span className="ck-status" data-state={section.state}>{section.state === "done" && <Icon name="check" />}</span>
              <span className="ck-sec-name">{section.name}{section.state !== "now" && <span className="ck-sr">, {section.state}</span>}</span>
              {section.state === "now" && <span className="ck-tag">Now</span>}<span className="ck-arrow"><Icon name="down" /></span>
            </summary>
            <div className="ck-sec-in">{section.text.map((line, i) => <p key={i}>{line}</p>)}{section.small.map((line, i) => <small key={i}>{line}</small>)}
              {section.state === "now" && <NextRows view={view} section={section} />}</div>
          </details>
        ))}</div> : view.parts.length ? <><p>All parts finished.</p><ul className="ck-secs">{view.parts.map((entry) => <li key={entry.id} className="ck-sec ck-sec-flat"><span className="ck-status" data-state="done"><Icon name="check" /></span>{entry.name}</li>)}</ul></>
          : <p>This project has no craft parts yet.</p>}
        {ravelry && <div className="ck-ravel"><button type="button" onClick={on.ravelry}><Icon name="yarn" />Ravelry<Icon name="right" /></button><small>{link?.pattern?.name ?? link?.project.title ?? "Not linked yet"}</small></div>}
      </div>
    </>
  );
}

/** The current section's next rows, with the steps that come before them. A measured section has no listed rows, only its steps. */
function NextRows({ view, section }: { view: CraftView; section: PatternSection }) {
  const part = view.active_part;
  if (!part) return null;
  const entries: UpcomingEntry[] = upcomingWithChecks(section.rows ? view.next_rows : [], [...view.due_checks.filter((check) => check.row === part.current_row), ...view.upcoming_checks]
    .filter((check) => section.rows || check.part_id === part.id), part.id);
  // With no rows listed, the steps still show, in pattern order.
  const steps: UpcomingEntry[] = section.rows ? [] : [...view.due_checks, ...view.upcoming_checks].filter((check) => !entries.some((entry) => entry.kind === "check" && entry.check.id === check.id)).map((check) => ({ kind: "check" as const, check }));
  const all = [...steps, ...entries];
  if (!all.length) return null;
  const starts = sectionStarts(all, part.section?.name ?? null);
  // Under a measured section a step's round is another section's, so its name comes with it ("Before Top decreases round 1:").
  const before = (check: Parameters<typeof checkBeforeText>[0] & { part_id: string }) => (section.rows || check.after_last || check.part_id !== part.id ? checkBeforeText(check) : `Before ${namedRowText(check.row_word, check.row, view.row_numbers)}:`);
  return (
    <>
      <h3 className="ck-next-head">{section.rows ? `Next ${part.row_word}s` : "Steps coming up"}</h3>
      <ol className="craft-next">{all.map((entry) => entry.kind === "row"
        ? <li key={entry.id} className="craft-next-row" data-section-start={starts.has(entry.id) ? "" : undefined}>{starts.has(entry.id) && <b className="craft-then-sec">{entry.section}</b>}<span>{entry.word ?? part.row_word} {entry.n ?? entry.row}</span><p>{(entry.row === part.current_row && roundWords(view.current_facts)) || entry.words || entry.text}</p></li>
        : <li key={`check-${entry.check.id}`} className="craft-next-check">{before(entry.check)} {entry.check.text}</li>)}</ol>
    </>
  );
}

// ── Notes ────────────────────────────────────────────────────────────────────
function NotesTab({ view, busy, onAdd, onDelete }: { view: CraftView; busy: string | null; onAdd: () => void; onDelete: (id: string) => void }) {
  return (
    <div className="ck-pattern craft-inside">
      <div className="ck-pattern-head"><h2>My notes</h2><button type="button" className="ck-outline" onClick={onAdd}><Icon name="plus" />Add note</button></div>
      {view.notes.length > 0 ? <><p className="craft-meta craft-wholepiece">Whole-piece history: a note&apos;s row counts from the piece&apos;s first row, not from its section.</p><ul className="craft-notes">{view.notes.map((note) => <li key={note.id}><small>{"section" in note && note.section ? movedNoteLabel(note, view) : note.row ? `${view.parts.find((p) => p.id === note.part_id)?.part_row_word === "round" ? "Round" : "Row"} ${note.row}` : movedNoteLabel(note, view)} · {note.created_at.slice(0, 10)}</small><p>{note.text}</p>
        <button type="button" disabled={busy !== null} aria-label={`Delete note: ${note.text.slice(0, 40)}`} onClick={() => onDelete(note.id)}>Delete</button></li>)}</ul></>
        : <p className="ck-empty">Keep a note with the {view.active_part?.row_word ?? "row"} you&apos;re working on.</p>}
    </div>
  );
}

// ── Pace ─────────────────────────────────────────────────────────────────────
type Sitting = CraftView["recent_sittings"][number];
/** Pace until slice 3 (`?view=pace`): today's Pace, sittings (with Add back) and Log sitting…, off the counter. */
export function CraftPaceView({ view, estimate, projectId, reload, onOpenPace, onAddRows, onLog, locked = false, busy = null, onAddBack, onUndoAddBack, onAdjust }: {
  view: CraftView; estimate: CraftEstimate | null; projectId: string; reload: string; onOpenPace: () => void; onAddRows?: () => void; onLog: (() => void) | null;
  /** A write is on its way, or the connection is down. */
  locked?: boolean; busy?: string | null; onAddBack: (sitting: Sitting) => void; onUndoAddBack: (sitting: Sitting) => void; onAdjust: (sitting: Sitting) => void;
}) {
  const namesOfPart = (partId: string) => (partId === view.active_part?.id ? view.row_numbers : view.row_numbers_by_part[partId]);
  return (
    <section className="ck-pace" aria-label="Pace">
      {/* Two blocks: one under the other, and one on each of the Duo's screens. */}
      <div className="ck-pace-in"><div className="craft-inside">
        <div className="ck-pace-head"><h1>{view.project.name}</h1>{onLog && <Button variant="secondary" size="lg" className="craft-log" onClick={onLog}>Log sitting…</Button>}</div>
        {estimate ? <CraftTodayBox estimate={estimate} onOpen={onOpenPace} onAddRows={onAddRows} />
          : <section className="craft-today" aria-label="Today"><h3>Today</h3><p><strong>{view.today.rows}</strong> rows ticked <span>·</span> <strong>{view.today.minutes}</strong> min</p></section>}
        <CraftPaceSection estimate={estimate} projectId={projectId} reload={reload} onAddRows={onAddRows} />
      </div><div className="craft-inside">
        <section><h2>Recent sittings</h2>{view.recent_sittings.length > 0 && <p className="craft-meta craft-wholepiece">Whole-piece history: rows here count from the piece&apos;s first row, not from each section.</p>}{view.recent_sittings.length ? <ol className="craft-sittings">{view.recent_sittings.map((sitting) => <li key={sitting.id}><div><time dateTime={sitting.date}>{sitting.date}</time><strong>{sitting.minutes} min</strong></div><p>{sittingRowsText(sitting)}</p><SittingTimeLine sitting={sitting} locked={locked} busy={busy === `add-back-${sitting.id}`} onAdd={() => onAddBack(sitting)} onUndo={() => onUndoAddBack(sitting)} onAdjust={() => onAdjust(sitting)} />{sitting.note && <p>{sitting.note}</p>}{sitting.excluded_from_stats && <p className="craft-meta">{sitting.exclude_reason ? `Left out of speed: ${sitting.exclude_reason}` : "Excluded from pace stats"}</p>}</li>)}</ol> : <p>No sittings logged yet.</p>}</section>
        {view.frogs.length > 0 && (
          <section className="craft-frogs">
            <h3>Ripped back</h3>
            <ol aria-label="Ripped back history">{view.frogs.map((frog) => (
              <li key={frog.id}>
                <div><time dateTime={frog.created_at}>{new Date(frog.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })}</time>
                  <strong>{view.parts.length > 1 ? `${frog.part_name} · ` : ""}{namedRowsText(frog.row_word === "round" ? "round" : "row", Array.from({ length: frog.to_row - frog.from_row + 1 }, (_, i) => frog.from_row + i), namesOfPart(frog.part_id))}</strong></div>
                {frog.note && <p>{frog.note}</p>}
                <p className="craft-meta">{frog.sittings_left_out ? `${frog.sittings_left_out} ${frog.sittings_left_out === 1 ? "sitting" : "sittings"} left out of speed` : "No sitting left out of speed"}</p>
              </li>
            ))}</ol>
          </section>
        )}
      </div></div>
    </section>
  );
}

/** "Adjust time" on each sitting, after rule 6's "Ended by the timer · Add back 3 h 40 min", then "3 h 40 min added back · Undo". */
function SittingTimeLine({ sitting, locked, busy, onAdd, onUndo, onAdjust }: { sitting: Sitting; locked: boolean; busy: boolean; onAdd: () => void; onUndo: () => void; onAdjust: () => void }) {
  const cut = sitting.cut;
  const adjust = <button type="button" onClick={onAdjust} aria-label={`Adjust time: ${sitting.date}, ${sitting.minutes} min`}>Adjust time</button>;
  if (!cut) return <p className="ck-cut">{adjust}</p>;
  const time = minutesText(cut.minutes);
  return (
    <p className="ck-cut"><span>Ended by the timer</span>
      {cut.state === "offer" ? <button type="button" onClick={onAdd} disabled={locked} aria-busy={busy || undefined}>Add back {time}</button>
        : cut.state === "added" ? <><span>{time} added back</span>{cut.change_id && <button type="button" onClick={onUndo} disabled={locked} aria-busy={busy || undefined} aria-label={`Undo: take off the ${time} added back`}>Undo</button>}</>
          : <span>{time} can&apos;t be added back: the sitting would be over 24 hours</span>}
      {adjust}
    </p>
  );
}

/** A sitting's rows on the screen, as S2 wrote them ("Blanket: row 61 · Blanket: row 62"), plus S3's "Blanket: part of row 63". */
function sittingRowsText(sitting: Sitting): string {
  const pieces = [...sitting.rows.map((row) => `${row.part_name}: ${row.row_word} ${row.row}`),
    ...sitting.in_progress_rows.map((row) => `${row.part_name}: part of ${row.row_word} ${row.row}`)];
  return pieces.length ? pieces.join(" · ") : "No linked rows";
}
