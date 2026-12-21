"use client";
/**
 * Craft slice 2 Part B: what sat beside the counter and in front of it before, in the new frame. The right pane holds
 * the pattern side (yarn and needles, parts, sections, next rows, notes, earlier steps); Pace holds the time side (the
 * Today box, estimates, sittings, Log sitting…, ripped-back history). The contents are slice 1's, moved, not redrawn:
 * Part C draws the tabs (Pattern · Notes · Yarn & tools) and finishes Pace.
 */
import type { Ref } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/craft/CraftChrome";
import { hiddenPartsText } from "@/components/craft/CraftScreenMenu";
import { EarlierSteps, PartsList } from "@/components/craft/CraftSheets";
import { CraftPaceSection, CraftTodayBox } from "@/components/craft/CraftPace";
import { RavelryCard, RavelryLine, type LastSend } from "@/components/craft/CraftRavelry";
import type { GearFocus } from "@/components/craft/CraftGear";
import { checkBeforeText, sectionWordOf, upcomingWithChecks, type CraftView, type UpcomingEntry } from "@/lib/craft";
import { namedRowsText } from "@/lib/craft/actions";
import type { CraftEstimate } from "@/lib/craft/estimate";
import type { RavelryLinkView, RavelryState } from "@/lib/ravelry/types";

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

export interface DetailsProps {
  view: CraftView & { ravelry?: RavelryState | null }; estimate: CraftEstimate | null; busy: string | null; hidden: boolean;
  ravelryLink: RavelryLinkView | null; ravelryBusy: boolean; lastSend: LastSend | null;
  on: {
    close: () => void; pickPart: (partId: string) => void; total: (partId: string) => void; checks: (label: string, ids: string[]) => void; deleteNote: (id: string) => void; gear: (focus: GearFocus) => void;
    ravelryLink: () => void; ravelrySend: () => void; ravelryCard: () => void; ravelryAgain: () => void; ravelryUnlink: () => void;
  };
  closeRef?: Ref<HTMLButtonElement>;
}
export function CraftDetails({ view, estimate, busy, hidden, ravelryLink, ravelryBusy, lastSend, on, closeRef }: DetailsProps) {
  const part = view.active_part;
  const nextEntries: UpcomingEntry[] = part ? upcomingWithChecks(view.next_rows, [...view.due_checks.filter((check) => check.row === part.current_row), ...view.upcoming_checks], part.id) : [];
  // A finished piece's last step ("Bind off") waits with the earlier steps while another piece is on the screen (then no cue shows it).
  const elsewhere = part && !part.finished ? view.after_last_checks : [];
  const starts = sectionStarts(nextEntries, part?.section?.name ?? null);
  return (
    <aside className="ck-pane ck-right" aria-label="Pattern and notes" data-hidden={hidden ? "" : undefined}>
      <div className="ck-right-bar"><h2>Pattern</h2><button type="button" className="ck-ico" onClick={on.close} aria-label="Back to counter" ref={closeRef}><Icon name="close" /></button></div>
      <div className="craft-inside">
        {view.hidden_parts > 0 && <p className="craft-menu-note" role="note">{hiddenPartsText(view.hidden_parts)}</p>}
        <EarlierSteps checks={[...elsewhere, ...view.earlier_checks]} busy={busy} onDone={on.checks} />
        {(view.gear || view.ravelry) && (
          <section aria-label="Needles and Ravelry">
            {view.gear && <p>{view.gear} <button type="button" className="rv-go" onClick={() => on.gear("needles")} aria-label="Edit the needles line">Edit</button></p>}
            <RavelryLine state={view.ravelry} view={view} lastSend={lastSend} onLink={on.ravelryLink} onSend={on.ravelrySend} onCard={on.ravelryCard} />
          </section>
        )}
        {view.ravelry && (view.ravelry.available || ravelryLink) && (
          <section className="rv-section" aria-label="Pattern and yarn"><h2>Pattern &amp; yarn</h2>
            <RavelryCard state={view.ravelry} view={view} link={ravelryLink} busy={ravelryBusy} onLink={on.ravelryLink} onImportAgain={on.ravelryAgain} onUnlink={on.ravelryUnlink} onEditGear={on.gear} />
          </section>
        )}
        <section><h2>Parts</h2><PartsList view={view} estimate={estimate} busy={busy?.startsWith("part-") ? busy.slice(5) : null} onPick={on.pickPart} onChangeTotal={on.total} /></section>
        <section><h2>Bands</h2>{view.segments.length ? <><div className="craft-strip" aria-label="Band progress">{view.segments.map((segment) => <span key={segment.id} data-state={segment.state} title={`${segment.name}: ${segment.from_n ?? segment.from_row}–${segment.to_n ?? segment.to_row}, ${segment.state}`} style={{ flexGrow: segment.to_row - segment.from_row + 1 }} />)}</div><ol className="craft-bands">{view.segments.map((segment) => <li key={segment.id} data-state={segment.state} aria-current={segment.state === "current" ? "step" : undefined}><span>{segment.state === "done" ? "✓ " : ""}{segment.name}</span><span>{sectionWordOf(segment, part?.part_row_word)}s {segment.from_n ?? segment.from_row}–{segment.to_n ?? segment.to_row}<small>{segment.state}</small></span></li>)}</ol></> : <p>No bands yet.</p>}
          {view.next_segment && <div className="craft-peek"><p className="craft-eyebrow">Coming up</p><h3>{view.next_segment.name}</h3><p>{sectionWordOf(view.next_segment, part?.part_row_word)}s {view.next_segment.from_n ?? view.next_segment.from_row}–{view.next_segment.to_n ?? view.next_segment.to_row}</p></div>}
        </section>
        <section><h2>Next rows</h2>{nextEntries.length ? <ol className="craft-next">{nextEntries.map((entry) => entry.kind === "row"
          ? <li key={entry.id} className="craft-next-row" data-section-start={starts.has(entry.id) ? "" : undefined}>{starts.has(entry.id) && <b className="craft-then-sec">{entry.section}</b>}<span>{entry.word ?? part?.row_word} {entry.n ?? entry.row}</span><p>{entry.words || entry.text}</p></li>
          : <li key={`check-${entry.check.id}`} className="craft-next-check">{checkBeforeText(entry.check)} {entry.check.text}</li>)}</ol> : <p>No unticked rows.</p>}</section>
        {view.notes.length > 0 && <section><h2>Notes</h2><p className="craft-meta craft-wholepiece">Whole-piece history: a note&apos;s row counts from the piece&apos;s first row, not from its section.</p><ul className="craft-notes">{view.notes.map((note) => <li key={note.id}><small>{"section" in note && note.section ? movedNoteLabel(note, view) : note.row ? `${view.parts.find((p) => p.id === note.part_id)?.part_row_word === "round" ? "Round" : "Row"} ${note.row}` : movedNoteLabel(note, view)} · {note.created_at.slice(0, 10)}</small><p>{note.text}</p>
          <button type="button" aria-label={`Delete note: ${note.text.slice(0, 40)}`} onClick={() => on.deleteNote(note.id)}>Delete</button></li>)}</ul></section>}
      </div>
    </aside>
  );
}

/** Pace until slice 3 (`?view=pace`): today's Pace, sittings and Log sitting…, off the counter. */
export function CraftPaceView({ view, estimate, projectId, reload, onOpenPace, onAddRows, onLog }: {
  view: CraftView; estimate: CraftEstimate | null; projectId: string; reload: string; onOpenPace: () => void; onAddRows?: () => void; onLog: (() => void) | null;
}) {
  const namesOfPart = (partId: string) => (partId === view.active_part?.id ? view.row_numbers : view.row_numbers_by_part[partId]);
  return (
    <section className="ck-pace" aria-label="Pace">
      <div className="ck-pace-in craft-inside">
        <div className="ck-pace-head"><h1>{view.project.name}</h1>{onLog && <Button variant="secondary" size="lg" className="craft-log" onClick={onLog}>Log sitting…</Button>}</div>
        {estimate ? <CraftTodayBox estimate={estimate} onOpen={onOpenPace} onAddRows={onAddRows} />
          : <section className="craft-today" aria-label="Today"><h3>Today</h3><p><strong>{view.today.rows}</strong> rows ticked <span>·</span> <strong>{view.today.minutes}</strong> min</p></section>}
        <CraftPaceSection estimate={estimate} projectId={projectId} reload={reload} onAddRows={onAddRows} />
        <section><h2>Recent sittings</h2>{view.recent_sittings.length > 0 && <p className="craft-meta craft-wholepiece">Whole-piece history: rows here count from the piece&apos;s first row, not from each section.</p>}{view.recent_sittings.length ? <ol className="craft-sittings">{view.recent_sittings.map((sitting) => <li key={sitting.id}><div><time dateTime={sitting.date}>{sitting.date}</time><strong>{sitting.minutes} min</strong></div><p>{sittingRowsText(sitting)}</p>{sitting.note && <p>{sitting.note}</p>}{sitting.excluded_from_stats && <p className="craft-meta">{sitting.exclude_reason ? `Left out of speed: ${sitting.exclude_reason}` : "Excluded from pace stats"}</p>}</li>)}</ol> : <p>No sittings logged yet.</p>}</section>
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
      </div>
    </section>
  );
}

/** A sitting's rows on the screen, as S2 wrote them ("Blanket: row 61 · Blanket: row 62"), plus S3's "Blanket: part of row 63". */
function sittingRowsText(sitting: CraftView["recent_sittings"][number]): string {
  const pieces = [...sitting.rows.map((row) => `${row.part_name}: ${row.row_word} ${row.row}`),
    ...sitting.in_progress_rows.map((row) => `${row.part_name}: part of ${row.row_word} ${row.row}`)];
  return pieces.length ? pieces.join(" · ") : "No linked rows";
}
