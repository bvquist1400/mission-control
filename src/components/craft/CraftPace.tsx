"use client";
/**
 * Craft estimates (E2, mockup `baseline-plans/craft-estimates/mockup.html`): the front's Today box under the active
 * part, the Pace section (inside screen, and the same body in a sheet from the Today box) with This project /
 * All projects tabs, and the rows-left / finish-by line in the Parts list. Words and numbers come from the pure
 * `buildCraftEstimate` (via `GET /api/craft/pace`); nothing is counted here. The estimate is read after the screen
 * and again after a saved row or sitting (the `reload` key), never on a timer; if it fails the screen still works.
 * E4: All projects is the shared time across open craft projects with a due date (`buildSharedTime`, the reply's
 * `shared` when every project is read). Pace fixes: the same shared time also feeds the Pace header chip (the worst project
 * on All projects) and the This project Finish fact ("about Dec 22 with time shared"), so the Pace section reads it as soon
 * as the project's estimate exists, on either tab and even when the section is hidden (a phone), and the Pace sheet reads
 * its own copy when it opens; each re-reads with the same `reload` key (one extra GET /api/craft/pace per read). E3:
 * "Add rows…" on the sittings with time but no rows opens the screen's Add rows sheet.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import type { CraftEstimate } from "@/lib/craft/estimate";
import { finishFactWithShared, type SharedTime } from "@/lib/craft/shared";

export type PaceTab = "this" | "all";

/**
 * The project's estimate, re-read whenever `reload` changes (rows ticked, a sitting saved, another part). A read that a newer
 * one has replaced is dropped, and the last estimate is kept: `fresh` says it is for what is on the screen now, `failed` that
 * the read for that failed. The counter's line about today goes by both (useTodayLine).
 */
export function useCraftPace(projectId: string, reload: string): { estimate: CraftEstimate | null; fresh: boolean; failed: boolean } {
  const [failed, setFailed] = useState<string | null>(null);
  const [state, setState] = useState<{ key: string; estimate: CraftEstimate | null } | null>(null);
  useEffect(() => {
    let live = true;
    const key = `${projectId}|${reload}`;
    fetch(`/api/craft/pace?project_id=${encodeURIComponent(projectId)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { projects?: Array<{ project_id: string; estimate: CraftEstimate | null }> } | null) => {
        if (!live) return;
        const entry = json?.projects?.find((project) => project.project_id === projectId);
        // A failed read keeps the last estimate (the screen never depends on it).
        if (entry?.estimate) setState({ key, estimate: entry.estimate }); else setFailed(key);
      })
      .catch(() => { if (live) setFailed(key); /* the next saved row or sitting tries again */ });
    return () => { live = false; };
  }, [projectId, reload]);
  const now = `${projectId}|${reload}`;
  const fresh = state?.key === now;
  return { estimate: state?.estimate ?? null, fresh, failed: !fresh && failed === now };
}

/**
 * E4 + pace fixes: the shared time across craft projects, read while `enabled` (the Pace section once its project's estimate
 * exists, whichever tab is open; the sheet whenever it is open) and again when `reload` changes. Nothing is read while
 * disabled, and never on a timer.
 */
export function useSharedTime(enabled: boolean, reload: string): SharedTime | "failed" | null {
  const [state, setState] = useState<{ key: string; shared: SharedTime | "failed" } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const key = reload;
    fetch("/api/craft/pace", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { shared?: SharedTime } | null) => {
        if (!live) return;
        // A failed read keeps the last shared time; with none yet the tab says it couldn't be read.
        if (json?.shared) setState({ key, shared: json.shared });
        else setState((previous) => previous ?? { key, shared: "failed" });
      })
      .catch(() => { if (live) setState((previous) => previous ?? { key, shared: "failed" }); });
    return () => { live = false; };
  }, [enabled, reload]);
  return enabled ? state?.shared ?? null : null;
}

/** A chip's words and colour: the project's (EstimateChip) or the shared time's (SharedChip). */
type AnyChip = { kind: string; label: string };
function chipClass(chip: AnyChip): string {
  return chip.kind === "ok" || chip.kind === "done" || chip.kind === "fits" ? "cp-chip ok"
    : chip.kind === "behind" || chip.kind === "behind_so_far" || chip.kind === "short" || chip.kind === "past_due" ? "cp-chip behind"
      : chip.kind === "tight" ? "cp-chip tight" : "cp-chip";
}
export function PaceChip({ chip }: { chip: AnyChip }) {
  return <span className={chipClass(chip)}>{chip.label}</span>;
}

/** The front's Today box: today's rows against today's target, a bar, one line, the chip; tapping opens Pace. */
export function CraftTodayBox({ estimate, onOpen, onAddRows }: { estimate: CraftEstimate; onOpen: () => void; onAddRows?: () => void }) {
  const { front } = estimate;
  // The meter's colour still follows the project's state; the chip is only about today's target (pace fixes 2).
  const short = estimate.chip.kind === "behind" || estimate.chip.kind === "behind_so_far";
  return (
    <div className="cp-strip">
      <button type="button" className="cp-open" onClick={onOpen} aria-label={`Today: ${front.head}. ${front.chip ? `${front.chip.label}. ` : ""}${front.line}. Open Pace`}>
        <span className="cp-l1"><span><em>Today</em><strong>{front.head}</strong></span>{front.chip && <PaceChip chip={front.chip} />}</span>
        {front.bar !== null && <span className={`cp-meter${short ? " short" : ""}`} aria-hidden="true"><i style={{ width: `${Math.round(front.bar * 100)}%` }} /></span>}
        <span className="cp-cap">{front.line}</span>
      </button>
      {front.no_rows_line && <button type="button" className="cp-link" onClick={onAddRows ?? onOpen}>{front.no_rows_line}{onAddRows ? " Add rows" : ""}</button>}
    </div>
  );
}

/** Rows each day (after 3 days), with the rows needed now as a dashed line. */
function RowsChart({ chart }: { chart: NonNullable<CraftEstimate["sheet"]["chart"]> }) {
  const width = 280, height = 64, gap = 4;
  const top = Math.max(1, chart.needed ?? 0, ...chart.days.map((day) => day.rows)) * 1.15;
  const bar = Math.max(2, (width - gap * (chart.days.length - 1)) / chart.days.length);
  const y = (rows: number) => height - (rows / top) * height;
  const first = chart.days[0]?.date ?? "", last = chart.days[chart.days.length - 1]?.date ?? "";
  const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
  return (
    <div className="cp-chart">
      <div className="cp-ct"><strong>Rows each day</strong>{chart.needed !== null && <span><i aria-hidden="true" />{chart.needed} needed now</span>}</div>
      <svg viewBox={`0 0 ${width} ${height + 16}`} role="img" aria-label={`Rows each day from ${md(first)} to ${md(last)}: ${chart.days.map((day) => day.rows).join(", ")}${chart.needed !== null ? `. ${chart.needed} needed a day now.` : ""}`}>
        {chart.days.map((day, index) => (
          <rect key={day.date} x={index * (bar + gap)} y={y(day.rows)} width={bar} height={height - y(day.rows)} className="cp-bar" />
        ))}
        {chart.needed !== null && <line x1="0" x2={width} y1={y(chart.needed)} y2={y(chart.needed)} className="cp-need" />}
        <line x1="0" x2={width} y1={height} y2={height} className="cp-axis" />
        <text x="0" y={height + 13}>{md(first)}</text>
        <text x={width} y={height + 13} textAnchor="end">{md(last)}</text>
      </svg>
    </div>
  );
}

function Tiles({ tiles }: { tiles: CraftEstimate["sheet"]["tiles"] }) {
  return (
    <div className="cp-tiles">{tiles.map((tile) => (
      <div key={tile.label} className="cp-tile">
        <span className="craft-eyebrow">{tile.label}</span>
        <p className="cp-num"><strong>{tile.value}</strong> {tile.unit}</p>
        <p className="cp-sub">{tile.sub}</p>
      </div>
    ))}</div>
  );
}

/** E4: All projects: needed vs you in minutes, who gives way, each project soonest due first, the order and finish. */
export function SharedTimeBody({ shared }: { shared: SharedTime | "failed" | null }) {
  if (shared === null) return <p className="cp-sub cp-all-wait">Working out the shared time…</p>;
  if (shared === "failed") return <p className="cp-sub cp-all-wait">The shared time couldn&apos;t be read. It tries again after the next saved row or sitting.</p>;
  if (shared.empty) {
    return (
      <div className="cp-all">
        <p>{shared.empty}</p>
        {shared.left_out && <p className="cp-sub">{shared.left_out}</p>}
      </div>
    );
  }
  return (
    <>
      <Tiles tiles={shared.tiles} />
      {shared.warn && <p className="cp-warn"><strong>{shared.warn.strong}</strong>{shared.warn.rest}</p>}
      {shared.note && <p className="cp-note"><strong>{shared.note.strong}</strong>{shared.note.rest}</p>}
      <ol className="cp-projects" aria-label="Projects, soonest due first">{shared.projects.map((project) => (
        <li key={project.project_id} data-state={project.state}>
          <div className="cp-p1"><strong>{project.name}</strong><span>{project.due_text}</span></div>
          <div className="cp-p2"><strong>{project.rows_text}</strong>{project.minutes_text && <span>{project.minutes_text}</span>}</div>
          {project.bar !== null && (
            <span className={`cp-meter${project.state === "short" || project.state === "no_time" ? " short" : ""}`} role="img"
              aria-label={project.given !== null && project.needed !== null ? `Gets ${Math.round(project.given)} of ${Math.round(project.needed)} min a day` : undefined}>
              <i style={{ width: `${Math.round(project.bar * 100)}%` }} />
            </span>
          )}
          <p className="cp-pl">{project.line}</p>
        </li>
      ))}</ol>
      <dl className="cp-facts">{shared.facts.map((fact) => (
        <div key={fact.key}><dt>{fact.label}</dt><dd><strong>{fact.strong}</strong><small>{fact.small}</small></dd></div>
      ))}</dl>
      {shared.left_out && <p className="cp-sub">{shared.left_out}</p>}
    </>
  );
}

/** The Pace body: tabs, This project (tiles, warning, sittings with no rows, chart, facts) and All projects (E4). */
export function CraftPaceBody({ estimate, tab, onTab, shared = null, projectId = null, onAddRows }: {
  estimate: CraftEstimate; tab: PaceTab; onTab: (tab: PaceTab) => void; shared?: SharedTime | "failed" | null; projectId?: string | null; onAddRows?: () => void;
}) {
  const { sheet } = estimate;
  return (
    <div className="craft-pace">
      <div className="cp-tabs" role="group" aria-label="Pace for">
        <Button variant="toggle" size="lg" active={tab === "this"} onClick={() => onTab("this")}>This project</Button>
        <Button variant="toggle" size="lg" active={tab === "all"} onClick={() => onTab("all")}>All projects</Button>
      </div>
      {tab === "this" ? (
        <>
          <Tiles tiles={sheet.tiles} />
          {sheet.warn && <p className="cp-warn"><strong>{sheet.warn.strong}</strong>{sheet.warn.rest}</p>}
          {/* 084 (rule 8b): an open measured section is named, never counted as done. */}
          {estimate.until_measures?.length ? <p className="craft-clay-note cp-measure">{estimate.until_measures.join(" · ")}</p> : null}
          {sheet.fix && <div className="cp-fix"><p>{sheet.fix}</p>{onAddRows && <Button variant="secondary" size="md" className="cp-addrows" onClick={onAddRows}>Add rows…</Button>}</div>}
          {sheet.chart && <RowsChart chart={sheet.chart} />}
          <dl className="cp-facts">{(projectId ? finishFactWithShared(sheet.facts, shared, projectId, Boolean(estimate.until_measures?.length)) : sheet.facts).map((fact) => (
            <div key={fact.key}><dt>{fact.label}</dt><dd><strong>{fact.strong}</strong><small>{fact.small}</small></dd></div>
          ))}</dl>
        </>
      ) : <SharedTimeBody shared={shared} />}
    </div>
  );
}

/** Pace fixes 1: the header chip follows the tab: the project's own on This project, the worst project's on All projects (none while it is read). */
export function paceHeaderChip(tab: PaceTab, estimate: CraftEstimate, shared: SharedTime | "failed" | null): AnyChip | null {
  if (tab === "this") return estimate.chip;
  return shared && shared !== "failed" ? shared.chip : null;
}

/** The inside screen's Pace section. `reload` is the screen's estimate key (E4 re-reads the shared time with it). */
export function CraftPaceSection({ estimate, projectId = null, reload = "", onAddRows }: { estimate: CraftEstimate | null; projectId?: string | null; reload?: string; onAddRows?: () => void }) {
  const [tab, setTab] = useState<PaceTab>("this");
  // Read with the estimate (not only on All projects): the header chip and the Finish fact use it too (pace fixes 1, 5).
  const shared = useSharedTime(estimate !== null, reload);
  const chip = estimate ? paceHeaderChip(tab, estimate, shared) : null;
  return (
    <section className="cp-section" aria-label="Pace">
      <div className="cp-hd"><h2>Pace</h2>{chip && <PaceChip chip={chip} />}</div>
      {estimate ? <CraftPaceBody estimate={estimate} tab={tab} onTab={setTab} shared={shared} projectId={projectId} onAddRows={onAddRows} /> : <p className="cp-sub">Working out the pace…</p>}
    </section>
  );
}

/** The same Pace, as a sheet from the front's Today box. */
export function CraftPaceSheet({ estimate, projectId = null, onClose, reload = "", onAddRows }: { estimate: CraftEstimate; projectId?: string | null; onClose: () => void; reload?: string; onAddRows?: () => void }) {
  const [tab, setTab] = useState<PaceTab>("this");
  const shared = useSharedTime(true, reload);
  const chip = paceHeaderChip(tab, estimate, shared);
  return (
    <Modal open onClose={onClose} title="Pace">
      <div className="craft-sheet cp-sheet">
        <div className="cp-hd cp-hd-sheet">{chip && <PaceChip chip={chip} />}</div>
        <CraftPaceBody estimate={estimate} tab={tab} onTab={setTab} shared={shared} projectId={projectId} onAddRows={onAddRows} />
      </div>
    </Modal>
  );
}

/** The Parts list's estimate line for a part ("268 rows left · finish by about Dec 4"). */
export function partEstimateText(estimate: CraftEstimate | null, partId: string): string | null {
  return estimate?.parts.find((part) => part.part_id === partId)?.text ?? null;
}
