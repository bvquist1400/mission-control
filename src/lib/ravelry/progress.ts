/**
 * Ravelry 1/4: the one number Baseline sends to Ravelry's progress bar (plan §3, Brent's default 12/2: by stitches).
 * Pure and browser-safe (the line, the Send sheet and the send route all use it).
 *
 * - Stitches done ÷ all stitches across every part on the craft screen (each row's stitch count is its `unit_count`).
 *   When ANY counted row has no stitch count, the whole number falls back to rows done ÷ all rows, and says why.
 * - Linked at part level → that part only.
 * - Whole numbers, rounded DOWN, capped at 99 until every counted part is finished, and 100 only goes with status
 *   Finished (`percentFor`); a project with no rows has no number.
 * - Only rows that exist up to each part's total count (row numbers may have gaps); "(est.)" rows make
 *   `estimated` true ("Totals include estimated rows").
 * - 084 (rule 8b): a measured section still open counts the rounds it has left as not done (at least one, each with the
 *   section's last stitch count), so the % stays under 100 and Finished is not offered until it is marked reached.
 */
import { partRowsOf } from "@/lib/craft";
import { isEstRowText, type RowState } from "@/lib/craft/actions";

interface ProgressPart { id: string; name: string; row_word: string; total_rows: number; finished: boolean;
  /** 084: open measured sections and the rows they still count as left, not saved as rows yet. */
  open_sections?: { from_row: number; to_row: number; unsaved: number }[] }
export interface ProgressView {
  parts: ProgressPart[];
  active_part: { id: string } | null;
  row_states: RowState[];
  part_rows: Record<string, RowState[]>;
}

export interface PartProgress {
  part_id: string; name: string; finished: boolean;
  stitches_done: number; stitches_all: number; rows_done: number; rows_all: number;
  /** Rows of this part without a stitch count. */
  rows_without_stitches: number;
}

export interface RavelryProgress {
  /** The whole-number percent (0–100), or null when nothing is counted. 100 only when every counted part is finished. */
  percent: number | null;
  by: "stitches" | "rows";
  /** Rows (any counted part) with no stitch count: the reason for "rows". */
  rows_without_stitches: number;
  estimated: boolean;
  all_finished: boolean;
  parts: PartProgress[];
}

export function ravelryProgress(view: ProgressView, partId: string | null = null): RavelryProgress {
  const parts = view.parts.filter((part) => partId === null || part.id === partId);
  let estimated = false;
  const rows: PartProgress[] = parts.map((part) => {
    const states = partRowsOf(view, part.id).filter((state) => state.row <= part.total_rows);
    if (states.some((state) => isEstRowText(state.text))) estimated = true;
    const stitches = (state: RowState) => (typeof state.units === "number" && Number.isFinite(state.units) && state.units > 0 ? state.units : null);
    // 084: an open measured section's rows still to come, with its last row's stitch count (none → counted by rows).
    const open = (part.open_sections ?? []).filter((section) => section.unsaved > 0).map((section) => {
      const last = [...states].reverse().find((state) => state.row >= section.from_row && state.row <= section.to_row && stitches(state) !== null);
      return { rows: section.unsaved, units: last ? stitches(last) : null };
    });
    return {
      part_id: part.id, name: part.name, finished: part.finished,
      stitches_done: states.reduce((sum, state) => sum + (state.done ? stitches(state) ?? 0 : 0), 0),
      stitches_all: states.reduce((sum, state) => sum + (stitches(state) ?? 0), 0) + open.reduce((sum, entry) => sum + entry.rows * (entry.units ?? 0), 0),
      rows_done: states.filter((state) => state.done).length,
      rows_all: states.length + open.reduce((sum, entry) => sum + entry.rows, 0),
      rows_without_stitches: states.filter((state) => stitches(state) === null).length + open.reduce((sum, entry) => sum + (entry.units === null ? entry.rows : 0), 0),
    };
  });
  const withoutStitches = rows.reduce((sum, part) => sum + part.rows_without_stitches, 0);
  const by = withoutStitches > 0 ? "rows" as const : "stitches" as const;
  const done = rows.reduce((sum, part) => sum + (by === "stitches" ? part.stitches_done : part.rows_done), 0);
  const all = rows.reduce((sum, part) => sum + (by === "stitches" ? part.stitches_all : part.rows_all), 0);
  const all_finished = rows.length > 0 && rows.every((part) => part.finished);
  let percent: number | null = null;
  if (all > 0) {
    percent = Math.floor((done * 100) / all);
    percent = all_finished ? 100 : Math.min(99, percent);
  }
  return { percent, by, rows_without_stitches: withoutStitches, estimated, all_finished, parts: rows };
}

/** What is sent: 100 only with Finished; any other status choice caps it at 99 (plan §3, mockup C1). */
export function percentFor(progress: Pick<RavelryProgress, "percent">, status: "keep" | "in_progress" | "finished"): number | null {
  if (progress.percent === null) return null;
  return progress.percent === 100 && status !== "finished" ? 99 : progress.percent;
}

/** "By stitches." / "By rows: 12 rows have no stitch count." + "Totals include estimated rows." */
export function progressBasisText(progress: RavelryProgress, word = "row"): string {
  const basis = progress.by === "stitches" ? "By stitches."
    : `By ${word}s: ${progress.rows_without_stitches} ${progress.rows_without_stitches === 1 ? `${word} has` : `${word}s have`} no stitch count.`;
  return progress.estimated ? `${basis} Totals include estimated ${word}s, so the % can move when a total changes.` : basis;
}

/** "Mitten 1 · 61% · 3,260 of 5,350 sts" for the per-part list. */
export function partProgressText(part: PartProgress, by: RavelryProgress["by"], word = "row"): string {
  const [done, all, unit] = by === "stitches" ? [part.stitches_done, part.stitches_all, "sts"] : [part.rows_done, part.rows_all, `${word}s`];
  const pct = all > 0 ? Math.floor((done * 100) / all) : 0;
  return `${pct}% · ${done.toLocaleString("en-US")} of ${all.toLocaleString("en-US")} ${unit}`;
}
