"use client";
/**
 * Craft slice 2 Part C: the right pane (mock-craft-v3-clay's `right()`), three tabs beside the counter: Pattern (the
 * textile band, then the piece's sections, the current one open), Notes, and Yarn & tools (CraftYarnTools). All three stay
 * mounted, so a tab, an open section and the phone's × lose nothing.
 */
import type { ReactNode, Ref } from "react";
import type { Notice } from "@/components/craft/CraftCounter";
import { Icon, Words, type IconName } from "@/components/craft/CraftChrome";
import { hiddenPartsText } from "@/components/craft/CraftScreenMenu";
import { EarlierSteps } from "@/components/craft/CraftSheets";
import { CraftTextile } from "@/components/craft/CraftTextile";
import { CraftYarnTools, type YarnToolsProps } from "@/components/craft/CraftYarnTools";
import { checkBeforeText, sectionWordOf, upcomingWithChecks, type CraftView, type UpcomingEntry } from "@/lib/craft";
import { namedRowText } from "@/lib/craft/actions";
import { stepWords } from "@/lib/craft/counter";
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
  on: YarnToolsProps["on"] & { close: () => void; tab: (tab: DetailsTab) => void; checks: (label: string, ids: string[]) => void; addNote: () => void; deleteNote: (id: string) => void; editSection?: (segmentId: string) => void };
  closeRef?: Ref<HTMLButtonElement>; paneRef?: Ref<HTMLElement>;
  /** Edit section, over the pane while it's open (the tabs wait behind it). */
  editing?: ReactNode;
  /** On a phone the counter's message is behind this pane: "Section saved · Undo" is said here. */
  notice?: Notice | null; onDismiss?: () => void;
}
export function CraftDetails({ view, busy, hidden, tab, on, closeRef, paneRef, editing, notice, onDismiss, ...tools }: DetailsProps) {
  return (
    <aside className="ck-pane ck-right" aria-label="Pattern and notes" data-hidden={hidden ? "" : undefined} data-editing={editing ? "" : undefined} ref={paneRef}>
      {editing}
      <nav className="ck-tabs" aria-label="Pattern, notes and yarn">
        {TABS.map((entry) => <button key={entry.id} type="button" id={tabButtonId(entry.id)} aria-pressed={tab === entry.id} onClick={() => on.tab(entry.id)}><Icon name={entry.icon} />{entry.label}</button>)}
        <button type="button" className="ck-ico" onClick={on.close} aria-label="Back to counter" ref={closeRef}><Icon name="close" /></button>
      </nav>
      <div className="ck-panel" data-tab="pattern" hidden={tab !== "pattern"}><PatternTab view={view} busy={busy} on={on} ravelry={tools.ravelryOpen} link={tools.ravelryLink} /></div>
      <div className="ck-panel" data-tab="notes" hidden={tab !== "notes"}><NotesTab view={view} busy={busy} onAdd={on.addNote} onDelete={on.deleteNote} /></div>
      <div className="ck-panel" data-tab="gear" hidden={tab !== "gear"}><CraftYarnTools view={view} on={on} {...tools} /></div>
      {notice && !editing && <div className="ck-announce ck-pane-note" role="status"><span>{notice.text}</span>
        {notice.button && <button type="button" onClick={notice.button.onClick}>{notice.button.label}</button>}
        {notice.sticky && <button type="button" onClick={onDismiss} aria-label="Dismiss"><Icon name="close" /></button>}</div>}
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
            <div className="ck-sec-in">{section.text.map((line, i) => <p key={i}><Words text={line} /></p>)}{section.small.map((line, i) => <small key={i}>{line}</small>)}
              {section.state === "now" && <NextRows view={view} section={section} />}
              {on.editSection && view.segments.some((segment) => segment.id === section.key) && (
                <button type="button" className="ck-outline ck-edit-sec" aria-label={`Edit section: ${section.name}`} onClick={() => on.editSection!(section.key)}><Icon name="pen" />Edit section</button>
              )}</div>
          </details>
        ))}</div> : view.parts.length ? <><p>All pieces finished.</p><ul className="ck-secs">{view.parts.map((entry) => <li key={entry.id} className="ck-sec ck-sec-flat"><span className="ck-status" data-state="done"><Icon name="check" /></span>{entry.name}</li>)}</ul></>
          : <p>This project has no pieces yet.</p>}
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
    .filter((check) => section.rows || check.part_id === part.id), part.id, section.rows && view.next_rows.length < 5);
  // With no rows listed, the steps still show, in pattern order.
  const steps: UpcomingEntry[] = section.rows ? [] : [...view.due_checks, ...view.upcoming_checks].filter((check) => !entries.some((entry) => entry.kind === "check" && entry.check.id === check.id)).map((check) => ({ kind: "check" as const, check }));
  const all = [...steps, ...entries];
  if (!all.length) return null;
  const starts = sectionStarts(all, part.section?.name ?? null);
  // Under a measured section a step's round is another section's, so its name comes with it ("Before Top decreases round 1:").
  const before = (check: Parameters<typeof checkBeforeText>[0] & { part_id: string }) => (section.rows || check.after_last || check.part_id !== part.id || !view.row_numbers[check.row] ? checkBeforeText(check) : `Before ${namedRowText(check.row_word, check.row, view.row_numbers)}:`);
  return (
    <>
      <h3 className="ck-next-head">{section.rows ? `Next ${part.row_word}s` : "Steps coming up"}</h3>
      <ol className="craft-next">{all.map((entry) => entry.kind === "row"
        ? <li key={entry.id} className="craft-next-row" data-section-start={starts.has(entry.id) ? "" : undefined}>{starts.has(entry.id) && <b className="craft-then-sec">{entry.section}</b>}<span>{entry.word ?? part.row_word} {entry.n ?? entry.row}</span><p><Words text={(entry.row === part.current_row && roundWords(view.current_facts)) || entry.words || entry.text} /></p></li>
        : <li key={`check-${entry.check.id}`} className="craft-next-check">{before(entry.check)} <Words text={stepWords(entry.check.text)} /></li>)}</ol>
    </>
  );
}

// ── Notes ────────────────────────────────────────────────────────────────────
function NotesTab({ view, busy, onAdd, onDelete }: { view: CraftView; busy: string | null; onAdd: () => void; onDelete: (id: string) => void }) {
  return (
    <div className="ck-pattern craft-inside">
      <div className="ck-pattern-head"><h2>My notes</h2><button type="button" className="ck-outline" onClick={onAdd}><Icon name="plus" />Add note</button></div>
      {view.notes.length > 0 ? <><p className="craft-meta craft-wholepiece">Whole-piece history: a note&apos;s row counts from the piece&apos;s first row, not from its section.</p><ul className="craft-notes">{view.notes.map((note) => <li key={note.id}><small>{"section" in note && note.section ? movedNoteLabel(note, view) : note.row ? `${"row_word" in note && note.row_word === "round" ? "Round" : "Row"} ${note.row}` : movedNoteLabel(note, view)} · {note.created_at.slice(0, 10)}</small><p>{note.text}</p>
        <button type="button" disabled={busy !== null} aria-label={`Delete note: ${note.text.slice(0, 40)}`} onClick={() => onDelete(note.id)}>Delete</button></li>)}</ul></>
        : <p className="ck-empty">Keep a note with the {view.active_part?.row_word ?? "row"} you&apos;re working on.</p>}
    </div>
  );
}
