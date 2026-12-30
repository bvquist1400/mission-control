"use client";
/**
 * Craft slice 3: Pace (`?view=pace`, mock-craft-v3-clay's `pace()`): every gift side by side, soonest first, the speeds and
 * today's knitting; then one project's details, the open one until a card's Details is tapped. Numbers are the pure
 * `buildPacePage`'s (the estimates and the shared time), and each reads again after every saved write. Looking at another
 * project never touches the timer; Resume does what choosing it in Projects does. On the Duo the gifts are on the left
 * screen and the details on the right.
 */
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { CraftDialog, Icon } from "@/components/craft/CraftChrome";
import { ProjectPace, PaceChip, SharedTimeBox, type AllPace } from "@/components/craft/CraftPace";
import type { ProjectSwitch } from "@/components/craft/useProjectSwitch";
import { craftProjectHref, type CraftProjectOption, type CraftView } from "@/lib/craft";
import { minutesText, namedRowsText, withPiece } from "@/lib/craft/actions";
import { weekdayDate } from "@/lib/craft/estimate";
import { buildPacePage, type GiftCard, type PacePageModel } from "@/lib/craft/pace-page";

export type Sitting = CraftView["recent_sittings"][number];
export interface PacePageProps {
  /** The project on the counter. */
  openId: string;
  pace: AllPace;
  /** Where each project is ("Hand"), from the Projects list. */
  places: readonly CraftProjectOption[];
  /** The project whose details show; its view is null while it is read. */
  shown: { id: string; view: CraftView | null; failed: boolean };
  /** The project the timer is running on. */
  runningId: string | null;
  change: ProjectSwitch; unsaved: string;
  /** A write is on its way, or the connection is down. */
  locked: boolean; busy: string | null;
  breakTime: ReactNode;
  on: {
    show: (id: string) => void; resume: () => void; again: () => void; log: (() => void) | null; addRows?: () => void;
    addBack: (sitting: Sitting) => void; undoAddBack: (sitting: Sitting) => void; adjust: (sitting: Sitting) => void; remove: (sitting: Sitting) => void;
  };
}

export function CraftPacePage(props: PacePageProps) {
  const { pace, places, on } = props;
  const page = pace.reply ? buildPacePage(pace.reply.projects, pace.reply.shared, new Map(places.map((place) => [place.id, place]))) : null;
  // A card's Details goes to the details: their heading takes the focus and comes into view.
  const heading = useRef<HTMLHeadingElement>(null), [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!asked) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }, [asked]);
  const show = (id: string) => { on.show(id); setAsked((n) => n + 1); };
  return (
    <section className="ck-pace" aria-label="Pace">
      <div className="ck-pace-in">
        <div className="pg-all craft-inside">
          <div className="pg-head"><h1>Knitting pace</h1>{page && <p>{minutesText(page.knit_today)} knit today{waited(page) && `, ${minutesText(page.minutes_today)} total including the wait`}{page.target && ` · ${page.target.text} daily target across gift goals`}</p>}</div>
          {pace.failed && <p className="pg-stale" role="status">{page ? "These numbers are from before your last change." : "Pace couldn't be read."} <button type="button" onClick={on.again}>Try again</button></p>}
          {page && pace.reply ? (
            <div aria-busy={pace.old || undefined}>
              <Gifts page={page} {...props} shared={pace.reply.shared} onShow={show} />
              <div className="pg-boxes"><Speeds page={page} /><Today page={page} /><SharedTimeBox shared={pace.reply.shared} /></div>
            </div>
          ) : !pace.failed && <p className="pg-wait">Working out the pace…</p>}
        </div>
        <Details {...props} headingRef={heading} />
      </div>
    </section>
  );
}

/** Some of today's time is the wait before the timer stopped. */
const waited = (page: PacePageModel) => page.knit_today < page.minutes_today;
/** "At least 7 h 07 min" may wrap after "At least", never inside the time. */
const unbroken = (text: string) => (/\d/.test(text) ? text.replace(/^(At least )?(.*)$/, (_, floor = "", rest: string) => `${floor}${rest.replaceAll(" ", "\u00a0")}`) : text);
/** "then 56 min/day": a line never ends between the number and its unit. */
const minutesWhole = (text: string) => text.replace(/(\d) (?=min\b)/g, "$1\u00a0");

// ── Every gift ───────────────────────────────────────────────────────────────
function Gifts({ page, shared, shown, openId, runningId, change, unsaved, onShow, on }: PacePageProps & { page: PacePageModel; shared: NonNullable<AllPace["reply"]>["shared"]; onShow: (id: string) => void }) {
  return (
    <section aria-labelledby="pg-gifts">
      <div className="pg-title"><h2 id="pg-gifts">Gifts in progress</h2>{shared.chip && <PaceChip chip={shared.chip} />}</div>
      {shared.warn && <p className="cp-warn"><strong>{shared.warn.strong}</strong>{shared.warn.rest}</p>}
      {shared.note && <p className="cp-note"><strong>{shared.note.strong}</strong>{minutesWhole(shared.note.rest)}</p>}
      {page.gifts.length === 0 ? <p className="pg-empty">No gifts in progress. An open craft project shows here once it has a due date.</p>
        : <ol className="pg-cards">{page.gifts.map((gift, i) => (
          <li key={gift.project_id} className="pg-card" data-tone={i % 5} data-shown={gift.project_id === shown.id ? "" : undefined}>
            <span className="ck-eyebrow">{gift.section}</span>
            <h3>{gift.name}</h3>
            <p className="pg-today">{gift.today}</p>
            {gift.bar !== null && <span className="pg-bar" aria-hidden="true"><i style={{ width: `${Math.round(gift.bar * 100)}%` }} /></span>}
            {gift.line && <p className="pg-line">{gift.line}</p>}
            {gift.project_id === runningId && <p className="pg-line">The timer is running. Its time is added when it stops.</p>}
            <dl className="pg-stats">{gift.stats.map((stat) => <div key={stat.key}><dt>{stat.label}</dt><dd>{unbroken(stat.value)}{stat.small && <small>{stat.small}</small>}</dd></div>)}</dl>
            {gift.until.map((line) => <p key={line} className="pg-line">{line}</p>)}
            <p className="pg-line">{gift.shared}</p>
            <Resume gift={gift} here={gift.project_id === openId} change={change} unsaved={unsaved} onResume={on.resume} />
            <button type="button" className="pg-more" aria-pressed={gift.project_id === shown.id} aria-label={`Details: ${gift.name}`} onClick={() => onShow(gift.project_id)}>Details</button>
          </li>
        ))}</ol>}
      {page.unread && <p className="pg-left-out" role="status">{page.unread}</p>}
      {shared.left_out && <p className="pg-left-out">{shared.left_out}</p>}
    </section>
  );
}

/** Back to the counter at its place. Another project: as in Projects, the running sitting is saved first, and no answer says so here. */
function Resume({ gift, here, change, unsaved, onResume }: { gift: GiftCard; here: boolean; change: ProjectSwitch; unsaved: string; onResume: () => void }) {
  const label = `Resume ${gift.name}`, body = <>Resume<Icon name="next" /></>;
  if (here) return <button type="button" className="ck-outline pg-resume" aria-label={label} onClick={onResume}>{body}</button>;
  return (
    <>
      {change.failed === gift.project_id && <div className="pg-unsaved" role="alert"><p>{unsaved}</p><button type="button" onClick={change.retry}>Retry</button><button type="button" onClick={change.onAnyway}>Open it anyway</button></div>}
      <Link href={craftProjectHref(gift.project_id)} className="ck-outline pg-resume" aria-label={label} aria-busy={change.busy === gift.project_id || undefined} onClick={(event) => change.onLink(event, gift.project_id)}>{body}</Link>
    </>
  );
}

function Speeds({ page }: { page: PacePageModel }) {
  return (
    <section className="pg-box" aria-labelledby="pg-speeds">
      <h2 id="pg-speeds">Speed by stitch</h2>
      {page.speeds.length ? <ul className="pg-speeds">{page.speeds.map((speed) => (
        <li key={speed.key}><span>{speed.label}{speed.project && <small>{speed.project}</small>}</span><span><strong>{speed.value}</strong><small>{speed.basis}</small></span></li>
      ))}</ul> : <p>No speed yet. It comes from sittings with finished rounds that have a stitch count.</p>}
    </section>
  );
}

/** Today's time split by project, then, apart from it, what each gift's own goal still needs (one gift's time never fills another's goal). */
function Today({ page }: { page: PacePageModel }) {
  const { shares, left } = page.today;
  return (
    <section className="pg-box" aria-labelledby="pg-today">
      <h2 id="pg-today">Today&apos;s knitting</h2>
      <p className="pg-total"><strong>{unbroken(minutesText(page.knit_today))}</strong> knit</p>
      {waited(page) && <p>{unbroken(minutesText(page.minutes_today))} total including the wait</p>}
      {shares.length > 0 && <>
        <h3 id="pg-by">Time by project</h3>
        <span className="pg-bar" aria-hidden="true">{shares.map((share) => <i key={share.project_id} data-tone={share.tone} style={{ flex: `${share.minutes} 0 0` }} />)}</span>
        <ul className="pg-shares" aria-labelledby="pg-by">{shares.map((share) => <li key={share.project_id}><i data-tone={share.tone} aria-hidden="true" />{share.name}<span>{minutesText(share.minutes)}</span></li>)}</ul>
      </>}
      {page.minutes_today === 0 && <p>Nothing saved yet today.</p>}
      {left && <p className="pg-goals"><strong>{left}</strong>{page.target && <small>Daily target: {page.target.text}</small>}</p>}
    </section>
  );
}

// ── One project ──────────────────────────────────────────────────────────────
function Details({ pace, shown, places, locked, busy, breakTime, on, headingRef }: PacePageProps & { headingRef: Ref<HTMLHeadingElement> }) {
  const { view } = shown;
  const entry = pace.reply?.projects.find((project) => project.project_id === shown.id) ?? null, estimate = entry?.estimate ?? null;
  const [asking, setAsking] = useState<Sitting | null>(null);
  return (
    <section className="pg-one craft-inside" aria-labelledby="pg-one">
      <div className="pg-title pg-one-title"><h2 id="pg-one" ref={headingRef} tabIndex={-1}>{view?.project.name ?? entry?.name ?? places.find((place) => place.id === shown.id)?.name ?? "This project"}</h2>
        {estimate && <PaceChip chip={estimate.chip} />}{on.log && <button type="button" className="ck-outline" onClick={on.log}>Log sitting…</button>}</div>
      <div className="pg-one-in">
        <div>
          {estimate ? <ProjectPace estimate={estimate} shared={pace.reply?.shared ?? null} projectId={shown.id} onAddRows={on.addRows} />
            : <p>{pace.failed || entry?.error ? "This project's pace couldn't be read." : "Working out the pace…"}{view && ` Today: ${view.today.rows} rows ticked, ${minutesText(view.today.minutes)}.`}</p>}
          {breakTime && <section className="pg-sub" aria-labelledby="pg-break"><h3 id="pg-break">Timer break time</h3>{breakTime}</section>}
        </div>
        <div>
          <section className="pg-sub" aria-labelledby="pg-sittings"><h3 id="pg-sittings">Recent sittings</h3>
            {!view ? shown.failed ? <p role="alert">The sittings couldn&apos;t be read. <button type="button" className="pg-link" onClick={on.again}>Try again</button></p> : <p>Reading the sittings…</p>
              : view.recent_sittings.length ? <><p className="craft-meta craft-wholepiece">Whole-piece history: rows here count from the piece&apos;s first row, not from each section.</p>
                <ol className="craft-sittings">{view.recent_sittings.map((sitting) => (
                  <li key={sitting.id}>
                    <div><time dateTime={sitting.date}>{weekdayDate(sitting.date)}</time><strong>{minutesText(sitting.minutes)}</strong></div>
                    <p>{sittingRowsText(sitting)}</p>
                    <SittingLine sitting={sitting} wait={estimate?.sitting_waits[sitting.id] ?? 0} locked={locked} busy={busy === `add-back-${sitting.id}`} onAdd={() => on.addBack(sitting)} onUndo={() => on.undoAddBack(sitting)} onAdjust={() => on.adjust(sitting)} onDelete={() => setAsking(sitting)} />
                    {sitting.note && <p>{sitting.note}</p>}
                    {sitting.excluded_from_stats && <p className="craft-meta">{sitting.exclude_reason ? `Left out of speed: ${sitting.exclude_reason}` : "Excluded from pace stats"}</p>}
                  </li>
                ))}</ol></> : <p>No sittings logged yet.</p>}
          </section>
          {view && view.frogs.length > 0 && <Ripped view={view} />}
        </div>
      </div>
      {asking && <DeleteSitting sitting={asking} onClose={() => setAsking(null)} onDelete={() => { setAsking(null); on.remove(asking); }} />}
    </section>
  );
}

/** Rule 6's "Ended by the timer · Add back 3 h 40 min", then "3 h 40 min added back · Undo"; Adjust time and Delete on every sitting. */
export function SittingLine({ sitting, wait, locked, busy, onAdd, onUndo, onAdjust, onDelete }: { sitting: Sitting; /** Minutes of it that are the wait: in the day's total only. */ wait: number; locked: boolean; busy: boolean; onAdd: () => void; onUndo: () => void; onAdjust: () => void; onDelete: () => void }) {
  const { cut } = sitting, time = cut ? minutesText(cut.minutes) : "", which = `${sitting.date}, ${sitting.minutes} min`;
  return (
    <p className="ck-cut">
      {cut && <span>{["Ended by the timer", wait > 0 && `${minutesText(wait)} of it is the wait, left out of your pace`, cut.state === "added" && `${time} added back`, cut.state === "too_long" && `${time} can't be added back: the sitting would be over 24 hours`].filter(Boolean).join(" · ")}</span>}
      {cut?.state === "offer" && <button type="button" onClick={onAdd} disabled={locked} aria-busy={busy || undefined}>Add back {time}</button>}
      {cut?.change_id && <button type="button" onClick={onUndo} disabled={locked} aria-busy={busy || undefined} aria-label={`Undo: take off the ${time} added back`}>Undo</button>}
      <button type="button" onClick={onAdjust} aria-label={`Adjust time: ${which}`}>Adjust time</button>
      <button type="button" onClick={onDelete} disabled={locked} aria-label={`Delete: ${which}`}>Delete</button>
    </p>
  );
}

export function DeleteSitting({ sitting, onClose, onDelete }: { sitting: Sitting; onClose: () => void; onDelete: () => void }) {
  return (
    <CraftDialog title="Delete this sitting?" onClose={onClose}>
      <p><b>{weekdayDate(sitting.date)} · {minutesText(sitting.minutes)}</b><br />{sittingRowsText(sitting)}</p>
      <p>Its time comes off your day and your speed.{sitting.rows.length > 0 && ` Its ${sitting.rows[0].row_word}s stay ticked, so your count doesn't change.`} This can&apos;t be undone.</p>
      <div className="ck-adjust-end"><button type="button" className="ck-outline" onClick={onClose}>Keep it</button><button type="button" className="ck-primary" onClick={onDelete}>Delete sitting</button></div>
    </CraftDialog>
  );
}

function Ripped({ view }: { view: CraftView }) {
  const namesOfPart = (partId: string) => (partId === view.active_part?.id ? view.row_numbers : view.row_numbers_by_part[partId]);
  const rowsOf = (frog: CraftView["frogs"][number]) => {
    const named = namedRowsText(frog.row_word === "round" ? "round" : "row", Array.from({ length: frog.to_row - frog.from_row + 1 }, (_, i) => frog.from_row + i), namesOfPart(frog.part_id));
    return view.parts.length > 1 ? withPiece(frog.part_name, named) : named;
  };
  return (
    <section className="craft-frogs pg-sub">
      <h3>Ripped back</h3>
      <ol aria-label="Ripped back history">{view.frogs.map((frog) => (
        <li key={frog.id}>
          <div><time dateTime={frog.created_at}>{new Date(frog.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })}</time>
            <strong>{rowsOf(frog)}</strong></div>
          {frog.note && <p>{frog.note}</p>}
          <p className="craft-meta">{frog.sittings_left_out ? `${frog.sittings_left_out} ${frog.sittings_left_out === 1 ? "sitting" : "sittings"} left out of speed` : "No sitting left out of speed"}</p>
        </li>
      ))}</ol>
    </section>
  );
}

/** A sitting's rows on the screen, as S2 wrote them ("Blanket: row 61 · Blanket: row 62"), plus S3's "Blanket: part of row 63". */
function sittingRowsText(sitting: Sitting): string {
  const pieces = [...sitting.rows.map((row) => `${row.part_name}: ${row.row_word} ${row.row}`),
    ...sitting.in_progress_rows.map((row) => `${row.part_name}: part of ${row.row_word} ${row.row}`)];
  return pieces.length ? pieces.join(" · ") : "No linked rows";
}
