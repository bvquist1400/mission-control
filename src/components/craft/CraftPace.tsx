"use client";
/**
 * Craft estimates on the screen: the reads (`GET /api/craft/pace`, after the screen and again after every saved write, by the
 * `reload` key, never on a timer; a failed one leaves the screen working), and the pieces the Pace page shows them with. Words
 * and numbers come from the pure `buildCraftEstimate` and `buildSharedTime`; nothing is counted here. Slice 3: one Pace, the
 * page (`CraftPacePage`); the Today box, This project / All projects tabs and the sheet are now its parts.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { CraftEstimate } from "@/lib/craft/estimate";
import type { CraftPaceReply } from "@/lib/craft/pace-service";
import { finishFactWithShared, type SharedTime } from "@/lib/craft/shared";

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
 * Slice 3: every craft project's estimate and the time they share, in one read, while the Pace page is open. `old`: what is
 * shown is from before the newest change, until its read is in; `failed`: that read failed.
 */
export interface AllPace { reply: Required<CraftPaceReply> | null; old: boolean; failed: boolean }
export function useAllPace(enabled: boolean, reload: string): AllPace {
  const [state, setState] = useState<{ key: string; reply: Required<CraftPaceReply> } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetch("/api/craft/pace", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: CraftPaceReply | null) => {
        if (!live) return;
        if (json?.shared) setState({ key: reload, reply: json as Required<CraftPaceReply> }); else setFailed(reload);
      })
      .catch(() => { if (live) setFailed(reload); });
    return () => { live = false; };
  }, [enabled, reload]);
  const old = state?.key !== reload;
  return { reply: state?.reply ?? null, old, failed: old && failed === reload };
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

/** Rows (or rounds) each day (after 3 days), with the ones needed now as a dashed line. */
function RowsChart({ chart, word }: { chart: NonNullable<CraftEstimate["sheet"]["chart"]>; word: CraftEstimate["row_word"] }) {
  const Rows = word === "round" ? "Rounds" : "Rows";
  const width = 280, height = 64, gap = 4;
  const top = Math.max(1, chart.needed ?? 0, ...chart.days.map((day) => day.rows)) * 1.15;
  const bar = Math.max(2, (width - gap * (chart.days.length - 1)) / chart.days.length);
  const y = (rows: number) => height - (rows / top) * height;
  const first = chart.days[0]?.date ?? "", last = chart.days[chart.days.length - 1]?.date ?? "";
  const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
  return (
    <div className="cp-chart">
      <div className="cp-ct"><strong>{Rows} each day</strong>{chart.needed !== null && <span><i aria-hidden="true" />{chart.needed} needed now</span>}</div>
      <svg viewBox={`0 0 ${width} ${height + 16}`} role="img" aria-label={`${Rows} each day from ${md(first)} to ${md(last)}: ${chart.days.map((day) => day.rows).join(", ")}${chart.needed !== null ? `. ${chart.needed} needed a day now.` : ""}`}>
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

/** Pace's Sharing your time: needed vs you in minutes a day, the order it goes in and what each date means. Each project's own line is on its card. */
export function SharedTimeBox({ shared }: { shared: SharedTime }) {
  if (shared.empty) return null;
  return (
    <section className="pg-box" aria-labelledby="pg-share">
      <h2 id="pg-share">Sharing your time</h2>
      <Tiles tiles={shared.tiles} />
      <dl className="cp-facts">{shared.facts.map((fact) => (
        <div key={fact.key}><dt>{fact.label}</dt><dd><strong>{fact.strong}</strong><small>{fact.small}</small></dd></div>
      ))}</dl>
    </section>
  );
}

/**
 * One project's pace, in its details: today against today's target, needed and you, the warning, what an open measured
 * section still needs, the sittings with no rows, rows each day, and the finish facts (or why there is no date yet).
 */
export function ProjectPace({ estimate, shared, projectId, onAddRows }: { estimate: CraftEstimate; shared: SharedTime | null; projectId: string; onAddRows?: () => void }) {
  const { front, sheet } = estimate, open = Boolean(estimate.until_measures?.length);
  // The meter's colour follows the project's state; the chip is only about today's target (pace fixes 2).
  const short = estimate.chip.kind === "behind" || estimate.chip.kind === "behind_so_far";
  return (
    <div className="craft-pace">
      <div className="cp-strip" role="group" aria-label="Today">
        <span className="cp-l1"><span><em>Today</em><strong>{front.head}</strong></span>{front.chip && <PaceChip chip={front.chip} />}</span>
        {front.bar !== null && <span className={`cp-meter${short ? " short" : ""}`} aria-hidden="true"><i style={{ width: `${Math.round(front.bar * 100)}%` }} /></span>}
        <span className="cp-cap">{front.line}</span>
      </div>
      <Tiles tiles={sheet.tiles} />
      {sheet.warn && <p className="cp-warn"><strong>{sheet.warn.strong}</strong>{sheet.warn.rest}</p>}
      {/* 084 (rule 8b): an open measured section is named, never counted as done. */}
      {open && <p className="craft-clay-note cp-measure">{estimate.until_measures!.join(" · ")}</p>}
      {sheet.fix && <div className="cp-fix"><p>{sheet.fix}</p>{onAddRows && <Button variant="secondary" size="md" className="cp-addrows" onClick={onAddRows}>Add rows…</Button>}</div>}
      {sheet.chart && <RowsChart chart={sheet.chart} word={estimate.row_word} />}
      <dl className="cp-facts">{finishFactWithShared(sheet.facts, shared, projectId, open).map((fact) => (
        <div key={fact.key}><dt>{fact.label}</dt><dd><strong>{fact.strong}</strong>{fact.small && <small>{fact.small}</small>}</dd></div>
      ))}</dl>
    </div>
  );
}

/** The Parts list's estimate line for a part ("268 rows left · finish by about Dec 4"). */
export function partEstimateText(estimate: CraftEstimate | null, partId: string): string | null {
  return estimate?.parts.find((part) => part.part_id === partId)?.text ?? null;
}
