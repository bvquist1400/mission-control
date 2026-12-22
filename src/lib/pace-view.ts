/**
 * Pace tracking (slice 2): the words and numbers on the Portfolio pace line and the
 * project page's Pace section, built in code from the forecast so they can be tested
 * without a browser. Pure: no database, no React.
 */

import {
  MIN_SITTINGS_WITH_ROWS_FOR_FINISH,
  SAMPLE_SPEED_LABEL,
  UNCOUNTED_ROWS_TYPE,
  singularUnit,
  type PaceForecast,
  type PlanRatio,
  type SpeedSource,
} from "@/lib/pace";
import { etDateOf, etMinutesOf, itemRowNumber } from "@/lib/work-sessions/parse";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-10-19" → "Oct 19". */
export function formatMonthDay(date: string): string {
  return `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;
}

/** "2027-09-14" → "Sep 2027". */
export function formatMonthYear(date: string): string {
  return `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
}

/** A finish date: "Dec 1" within the year of today, "Oct 2027" beyond it. */
export function formatFinish(date: string, today: string): string {
  return date.slice(0, 4) === today.slice(0, 4) ? formatMonthDay(date) : formatMonthYear(date);
}

/** Whole minutes: 31.1 → "31". */
function minutesText(value: number): string {
  return String(Math.round(value));
}

/** "width" → "wide": how the plan's size reads next to its number ("195 wide"). */
function sizeAdjective(label: string): string | null {
  switch (label.trim().toLowerCase()) {
    case "width":
      return "wide";
    case "height":
      return "tall";
    case "length":
      return "long";
    default:
      return null;
  }
}

// ── Chip and the Portfolio pace line ────────────────────────────────────────

export type PaceChipKind = "ok" | "behind" | "none" | "measuring";

export interface PaceChip {
  kind: PaceChipKind;
  label: string;
}

/**
 * The health chip for a project's forecast. E1: before 3 counted sittings with rows on 3 days it is
 * "Behind so far" when the minutes a day needed are more than your longest day, else "Measuring".
 */
export function paceChip(forecast: Pick<PaceForecast, "health" | "counted_sessions"> & Partial<Pick<PaceForecast, "behind_so_far" | "sittings_with_rows">>): PaceChip {
  switch (forecast.health) {
    case "on_track":
      return { kind: "ok", label: "On track" };
    case "behind":
      return { kind: "behind", label: "Behind" };
    case "no_target":
      return { kind: "none", label: "No target" };
    case "unknown":
      return { kind: "none", label: "No speed yet" };
    default:
      if (forecast.behind_so_far) return { kind: "behind", label: "Behind so far" };
      return { kind: "measuring", label: `Measuring · ${forecast.sittings_with_rows ?? forecast.counted_sessions} of ${MIN_SITTINGS_WITH_ROWS_FOR_FINISH} sittings with rows` };
  }
}

export interface PaceLine {
  chip: PaceChip;
  /** The sentence after the chip. */
  text: string;
  /** True when the page puts a "·" between the chip and the sentence (the no-target wording). */
  separator: boolean;
}

function unpricedText(forecast: PaceForecast): string | null {
  if (forecast.unpriced_units.length === 0) return null;
  const label = forecast.unit_label?.trim() || "units";
  const list = forecast.unpriced_units.map((entry) => (entry.work_type === UNCOUNTED_ROWS_TYPE
    ? `${entry.units_left} rows with no stitch count or estimate` : `${entry.units_left} ${entry.work_type} ${label}`));
  const joined = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0];
  return `${joined} ${list.length === 1 && forecast.unpriced_units[0].units_left === 1 ? "has" : "have"} no speed yet`;
}

/**
 * The strip under a Portfolio lane's status line, e.g. "Swatch speeds are 3.1× the plan ·
 * 195 wide needs 229 min a day from Oct 19 · at 90 min a day, 63 stitches wide fits".
 * Once the width is locked the width parts become "you're at 31 min a day"; with no target
 * it reads "projected Dec 2026 at 31 min a day" after a "No target" chip.
 */
export function buildPaceLine(forecast: PaceForecast): PaceLine {
  const chip = paceChip(forecast);
  if (forecast.health === "no_target") {
    const text = forecast.projected_finish && forecast.cadence_minutes_per_day > 0
      ? `projected ${formatMonthYear(forecast.projected_finish)} at ${minutesText(forecast.cadence_minutes_per_day)} min a day`
      : forecast.finish_ready === false && forecast.counted_sessions > 0
        ? "a projection after 3 sittings with rows on 3 days"
        : "log a sitting to get a projection";
    return { chip, text, separator: true };
  }
  const parts: string[] = [];
  if (forecast.plan_ratio) {
    parts.push(`${forecast.plan_ratio.sample_based ? "Swatch" : "Body"} speeds are ${forecast.plan_ratio.ratio.toFixed(1)}× the plan`);
  }
  const fit = forecast.size_fit;
  const from = forecast.available_from ? ` from ${formatMonthDay(forecast.available_from)}` : "";
  if (forecast.size_fit_reason === "locked") {
    parts.push(`you're at ${minutesText(forecast.cadence_minutes_per_day)} min a day`);
  } else if (fit) {
    const adjective = sizeAdjective(fit.label);
    const size = adjective ? `${fit.current} ${adjective}` : `${fit.current} ${fit.unit}`;
    parts.push(`${size} needs ${minutesText(fit.needed_minutes_per_day_at_current)} min a day${from}`);
    const at90 = fit.fits.find((entry) => entry.source === "fixed" && entry.minutes_per_day === 90);
    if (at90) {
      parts.push(
        at90.widest === null
          ? `at 90 min a day, not even ${fit.widths[0]?.size ?? "the minimum"} ${fit.unit} ${adjective ?? "wide"} fits`
          : `at 90 min a day, ${at90.widest} ${fit.unit} ${adjective ?? "wide"} fits`
      );
    }
  } else if (forecast.needed_minutes_per_day !== null) {
    parts.push(`needs ${minutesText(forecast.needed_minutes_per_day)} min a day${from}`);
  } else {
    const unpriced = unpricedText(forecast);
    if (unpriced) parts.push(unpriced);
  }
  return { chip, text: parts.join(" · "), separator: false };
}

// ── Source labels ───────────────────────────────────────────────────────────

export type SourceTone = "body" | "swatch" | "other" | "plan" | "none";

export interface SourceLabel {
  text: string;
  tone: SourceTone;
  /** The tooltip / the line under the table. */
  title: string;
}

function sittings(n: number): string {
  return `${n} ${n === 1 ? "sitting" : "sittings"}`;
}

/** The short "Source" cell of the speed table ("Body · 4 sittings", "Plan × 3.1") with what it means. */
export function sourceLabel(
  row: { source: SpeedSource; n_sessions: number },
  planRatio: Pick<PlanRatio, "ratio"> | null
): SourceLabel {
  switch (row.source) {
    case "measured":
      return {
        text: `Body · ${sittings(row.n_sessions)}`,
        tone: "body",
        title: "Body: measured on this project's own work, total minutes ÷ total units over the last 8 counted sittings.",
      };
    case "measured_sample":
      return {
        text: `Swatch · ${sittings(row.n_sessions)}`,
        tone: "swatch",
        title: `Swatch: ${SAMPLE_SPEED_LABEL}. Body sittings replace it as soon as there are any.`,
      };
    case "other_projects":
      return {
        text: `Other projects · ${sittings(row.n_sessions)}`,
        tone: "other",
        title: "Other projects: measured on your other projects with the same unit and work type. This is how a new project gets its first estimate.",
      };
    case "plan_x_ratio": {
      const ratio = planRatio ? planRatio.ratio.toFixed(1) : "your ratio";
      return {
        text: `Plan × ${ratio}`,
        tone: "plan",
        title: `Plan × ${ratio}: nothing measured for this type yet, so the plan time is multiplied by your measured ratio to the plan.`,
      };
    }
    case "plan":
      return {
        text: "Plan",
        tone: "plan",
        title: "Plan: the plan time alone. Nothing is measured and there is no ratio to apply yet.",
      };
    default:
      return {
        text: "No speed yet",
        tone: "none",
        title: "No speed yet: no sittings, no other project with this unit, and no estimate on the task to take a plan time from.",
      };
  }
}

// ── Tiles ───────────────────────────────────────────────────────────────────

export interface PaceTile {
  key: "work_left" | "pace" | "needed" | "speed_vs_plan" | "finish";
  label: string;
  value: string;
  sub: string;
  tone: "" | "warn";
}

/** The four stat tiles. With no target the Needed tile becomes "Speed vs plan". */
export function buildTiles(forecast: PaceForecast): PaceTile[] {
  const fit = forecast.size_fit;
  const adjective = fit ? sizeAdjective(fit.label) : null;
  const atWidth = fit ? `at ${fit.current} ${adjective ?? fit.unit}` : "at current counts";
  const cadence = forecast.cadence_minutes_per_day;
  const hours = forecast.work_left_hours;
  const workLeft: PaceTile = {
    key: "work_left",
    label: "Work left",
    value: hours === null ? "—" : `≈ ${hours >= 10 ? Math.round(hours) : hours.toFixed(1)} h`,
    sub: hours === null ? "some work has no speed yet" : atWidth,
    tone: "",
  };
  const pace: PaceTile = {
    key: "pace",
    label: "Your pace",
    value: `${minutesText(cadence)} min/day`,
    sub: `${averageText(forecast)}${forecast.excluded_sessions > 0 ? ", learning included" : ""}`,
    tone: "",
  };
  let third: PaceTile;
  if (!forecast.target_date) {
    third = {
      key: "speed_vs_plan",
      label: "Speed vs plan",
      value: forecast.plan_ratio ? `${forecast.plan_ratio.ratio.toFixed(1)}×` : "—",
      sub: "measured ÷ plan, no target date",
      tone: "",
    };
  } else {
    const needed = forecast.needed_minutes_per_day;
    third = {
      key: "needed",
      label: "Needed",
      value: needed === null ? "—" : `${minutesText(needed)} min/day`,
      sub:
        needed === null
          ? forecast.unpriced_units.length > 0 ? "some work has no speed yet" : "no days left before the target"
          : `${forecast.available_from ? formatMonthDay(forecast.available_from) : "today"} – ${formatMonthDay(forecast.target_date)}${fit ? `, ${atWidth}` : ""}`,
      tone: needed !== null && needed > cadence ? "warn" : "",
    };
  }
  const finish = forecast.projected_finish;
  // E1: more than a month past the target is never a far date.
  const farLate = Boolean(finish && forecast.finish_far_late && forecast.target_date);
  const finishTile: PaceTile = {
    key: "finish",
    label: "Projected finish",
    value: farLate ? "Over a month late" : finish ? formatFinish(finish, forecast.today) : "—",
    sub: farLate
      ? `more than a month after ${formatMonthDay(forecast.target_date as string)} at ${minutesText(cadence)} min/day`
      : finish
        ? `at ${minutesText(cadence)} min/day${fit ? `, ${fit.current} ${adjective ?? fit.unit}` : ""}`
        : forecast.unpriced_units.length > 0 ? "some work has no speed yet"
          : forecast.finish_ready === false && forecast.counted_sessions > 0 ? "after 3 sittings with rows on 3 days"
            : "log a sitting to get a projection",
    tone: finish && forecast.target_date && finish > forecast.target_date ? "warn" : "",
  };
  return [workLeft, pace, third, finishTile];
}

/** "14-day average", or E1's "average over 2 days" while you started less than 14 days ago. */
function averageText(forecast: Pick<PaceForecast, "cadence_days" | "wait_in_cadence_window">): string {
  const days = forecast.cadence_days;
  if (days === undefined || days >= 14) return "14-day average";
  if (days <= 0) return forecast.wait_in_cadence_window ? "only the timer's wait in 14 days" : "no sittings in 14 days";
  return days === 1 ? "today only" : `average over ${days} days`;
}

/** "5 sittings logged (3 counted) · 436 min in the last 14 days · speeds from the swatch". */
export function buildSourceLine(forecast: PaceForecast, sessionTotal: number): string {
  if (sessionTotal <= 0) return "No sittings logged yet";
  const sources = new Set(forecast.work_types.map((row) => row.source));
  const body = sources.has("measured");
  const swatch = sources.has("measured_sample");
  let speeds: string;
  if (body && swatch) speeds = "speeds from your body rows and the swatch";
  else if (body) speeds = "speeds from your body rows";
  else if (swatch) speeds = "speeds from the swatch";
  else if (sources.has("other_projects")) speeds = "speeds from your other projects";
  else speeds = "no speeds measured yet (plan times)";
  return [
    `${sessionTotal} ${sessionTotal === 1 ? "sitting" : "sittings"} logged (${forecast.counted_sessions} counted)`,
    // The sittings below show their whole minutes, so the total has the wait too, and says so.
    `${forecast.minutes_in_cadence_window + (forecast.wait_in_cadence_window ?? 0)} min in the last 14 days${forecast.wait_in_cadence_window ? ` (${forecast.wait_in_cadence_window} waiting for the timer to stop, not in your pace)` : ""}`,
    speeds,
  ].join(" · ");
}

// ── Speed table ─────────────────────────────────────────────────────────────

const WORK_TYPE_COLORS: Record<string, string> = {
  chain: "#6e7681",
  sc: "#e9e2cf",
  "plain-dc": "#b8b09a",
  waffle: "#d6c7a1",
  "colorwork-dc": "#8a9a3b",
};
const FALLBACK_COLORS = ["#7aa2c9", "#c98a7a", "#9a7ac9", "#7ac9a4", "#c9b87a", "#c97aa6"];

/** A stable colour for a work-type swatch. */
export function workTypeColor(workType: string): string {
  if (WORK_TYPE_COLORS[workType]) return WORK_TYPE_COLORS[workType];
  let hash = 0;
  for (const char of workType) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
}

export interface SpeedRow {
  /** Null for the "no units" row (tasks priced by their estimate). */
  work_type: string | null;
  label: string;
  note: string | null;
  color: string | null;
  units_total: number | null;
  units_done: number | null;
  units_left: number | null;
  /** "27.1 s", or "—". */
  speed: string;
  source: SourceLabel;
  /** "80.2", or "—". */
  hours_left: string;
}

/** Seven columns per work type, plus a "no units" row when open tasks are priced by estimate. */
export function buildSpeedRows(forecast: PaceForecast, options: { unitlessNote?: string | null } = {}): SpeedRow[] {
  const rows: SpeedRow[] = forecast.work_types.map((row) => ({
    work_type: row.work_type,
    label: row.work_type,
    note: null,
    color: workTypeColor(row.work_type),
    units_total: row.units_total,
    units_done: row.units_done,
    units_left: row.units_left,
    speed: row.seconds_per_unit === null ? "—" : `${row.seconds_per_unit.toFixed(1)} s`,
    source: sourceLabel(row, forecast.plan_ratio),
    hours_left: row.hours_left === null ? "—" : row.hours_left.toFixed(1),
  }));
  if (forecast.unitless_minutes_left > 0) {
    rows.push({
      work_type: null,
      label: "no units",
      note: options.unitlessNote ?? null,
      color: null,
      units_total: null,
      units_done: null,
      units_left: null,
      speed: "—",
      source: sourceLabel({ source: "plan", n_sessions: 0 }, forecast.plan_ratio),
      hours_left: (forecast.unitless_minutes_left / 60).toFixed(1),
    });
  }
  return rows;
}

// ── Width that fits ─────────────────────────────────────────────────────────

export interface FitRow {
  label: string;
  minutes_per_day: number;
  /** Null when not even the minimum width fits. */
  width: number | null;
  none: boolean;
  length: number | null;
  lengthUnit: string | null;
  /** "under the 27-stitch minimum", "the plan". */
  note: string;
}

export interface FitView {
  title: string;
  window: string;
  rows: FitRow[];
  hasGauge: boolean;
  /** Shown instead of inches when no gauge is set. */
  gaugeNote: string | null;
  /** When it shows and why the widths read low. */
  note: string;
}

export const GAUGE_NOTE = "Add your gauge after measuring the swatch (step 5) to see inches";

/**
 * Your 14-day pace, 60, 90 and 120 min a day, and the full width with its needed min a day.
 * Null when the forecast has no `size_fit` (no target, width locked, no size setting).
 */
export function buildFitView(forecast: PaceForecast): FitView | null {
  const fit = forecast.size_fit;
  if (!fit) return null;
  const unit = singularUnit(fit.unit);
  const hasGauge = fit.length_unit !== null;
  const minimum = fit.widths[0]?.size;
  const rows: FitRow[] = [];
  fit.fits.forEach((entry) => {
    rows.push({
      label: entry.source === "measured" ? "Your 14-day pace" : "",
      minutes_per_day: entry.minutes_per_day,
      width: entry.widest,
      none: entry.widest === null,
      length: entry.widest_length,
      lengthUnit: entry.widest_length === null ? null : fit.length_unit,
      note: entry.widest === null ? `under the ${minimum ?? "minimum"}-${unit} minimum` : "",
    });
  });
  rows.push({
    label: "Full width",
    minutes_per_day: fit.needed_minutes_per_day_at_current,
    width: fit.current,
    none: false,
    length: fit.current_length,
    lengthUnit: fit.length_unit,
    note: "the plan",
  });
  const from = forecast.available_from ? formatMonthDay(forecast.available_from) : null;
  const to = forecast.target_date ? formatMonthDay(forecast.target_date) : null;
  return {
    title: `Width that fits by ${to ?? "the target"}`,
    window: from && to ? `${from} – ${to}${forecast.available_days ? `, ${forecast.available_days} days` : ""}` : "",
    rows,
    hasGauge,
    gaugeNote: hasGauge ? null : GAUGE_NOTE,
    note: [
      "Shown until the first body row is ticked, then off for good, because the width is locked then.",
      forecast.work_types.some((row) => row.source === "measured_sample")
        ? "Speeds come from the swatch, where narrower rows make each stitch look slower, so body rows will likely be faster and these widths are on the low side."
        : null,
      fit.perimeter_minutes_left > 0 ? "The border scales with the perimeter (2 × (width + side)), not just the width." : null,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

// ── Sittings ────────────────────────────────────────────────────────────────

export interface PaceTaskLite {
  id: string;
  title: string;
  status: string;
  section_id: string | null;
  work_type: string | null;
  unit_count: number | null;
}

export interface PaceItemLite {
  id: string;
  task_id: string;
  text: string;
  is_done: boolean;
  unit_count: number | null;
  work_type: string | null;
}

export interface PaceSessionLite {
  id: string;
  task_id: string | null;
  session_date: string;
  started_at: string | null;
  ended_at: string | null;
  created_at?: string | null;
  minutes: number;
  note: string | null;
  exclude_from_stats: boolean;
  exclude_reason: string | null;
  item_ids: string[];
  /** 074: rows worked on but not finished in this sitting. */
  in_progress_item_ids?: string[];
  /** Craft slice 3: the minutes that are in speed, when not all of `minutes` (`minutesInSpeed`). */
  speed_minutes?: number;
  /** Craft slice 3: the wait before the timer ended it, in `minutes` but in no pace. */
  wait_minutes?: number;
  extra_units: number | null;
  extra_work_type: string | null;
}

export interface SessionRow {
  id: string;
  session_date: string;
  /** "Oct 4". */
  when: string;
  task_id: string | null;
  /** The task, or "Several tasks (no single task)". */
  what: string;
  /** "rows 11–15", "row 10", "rows 61–62 · part of row 63", "part of row 63", or "". */
  rows: string;
  minutes: number;
  /** "135 colorwork-dc · 27.1 s/stitch · 1:38–2:39 PM", or "Not counted: ..." for an excluded one. */
  detail: string;
  note: string | null;
  excluded: boolean;
  excluded_reason: string | null;
}

const REASON_TEXT: Record<string, string> = {
  learning: "learning, not counted toward speed",
  "reading-instructions": "included reading the instructions",
  interrupted: "interrupted",
  frogged: "frogged (ripped out)",
  unclean: "not a clean sitting",
};

/** [11, 12, 13, 15] → "rows 11–13, 15"; [10] → "row 10". */
export function formatRowNumbers(rows: number[]): string {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  const flush = () => parts.push(start === prev ? String(start) : `${start}–${prev}`);
  for (const row of sorted.slice(1)) {
    if (row === prev + 1) {
      prev = row;
      continue;
    }
    flush();
    start = row;
    prev = row;
  }
  flush();
  return `${sorted.length === 1 ? "row" : "rows"} ${parts.join(", ")}`;
}

function clockText(iso: string): string {
  const minutes = etMinutesOf(iso);
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")}`;
}

function meridiem(iso: string): string {
  return etMinutesOf(iso) >= 12 * 60 ? "PM" : "AM";
}

/** "1:38–2:39 PM" (the meridiem once when both are the same). */
export function formatTimeRange(startedAt: string | null, endedAt: string | null): string | null {
  if (!startedAt || !endedAt) return null;
  const sameDay = etDateOf(startedAt) === etDateOf(endedAt);
  if (sameDay && meridiem(startedAt) === meridiem(endedAt)) return `${clockText(startedAt)}–${clockText(endedAt)} ${meridiem(endedAt)}`;
  return `${clockText(startedAt)} ${meridiem(startedAt)}–${clockText(endedAt)} ${meridiem(endedAt)}`;
}

/**
 * Sittings newest first, each with its task and rows, minutes, s/unit when it was one work type, and
 * the reason when it is left out of speed.
 */
export function buildSessionRows(
  sessions: PaceSessionLite[],
  tasks: PaceTaskLite[],
  items: PaceItemLite[],
  unitLabel: string | null
): SessionRow[] {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const itemById = new Map(items.map((item) => [item.id, item]));
  const unit = singularUnit(unitLabel);
  const ordered = [...sessions].sort((a, b) => {
    if (a.session_date !== b.session_date) return a.session_date < b.session_date ? 1 : -1;
    const aKey = a.ended_at ?? a.started_at ?? a.created_at ?? "";
    const bKey = b.ended_at ?? b.started_at ?? b.created_at ?? "";
    if (aKey !== bKey) return aKey < bKey ? 1 : -1;
    return a.id < b.id ? 1 : -1;
  });
  return ordered.map((session) => {
    const task = session.task_id ? taskById.get(session.task_id) ?? null : null;
    const rowNumbers: number[] = [];
    const byType = new Map<string, number>();
    const addUnits = (type: string | null, units: number | null) => {
      if (!units || units <= 0) return;
      const key = type ?? "units";
      byType.set(key, (byType.get(key) ?? 0) + units);
    };
    for (const itemId of new Set(session.item_ids)) {
      const item = itemById.get(itemId);
      if (!item) continue;
      const row = itemRowNumber(item.text);
      if (row !== null) rowNumbers.push(row);
      addUnits(item.work_type ?? taskById.get(item.task_id)?.work_type ?? null, item.unit_count);
    }
    addUnits(session.extra_work_type ?? task?.work_type ?? null, session.extra_units);
    // 074: a row in progress is named as "part of row 63", never as a finished row (no units here).
    const partway = [...new Set(session.in_progress_item_ids ?? [])].filter((id) => !session.item_ids.includes(id))
      .map((id) => itemById.get(id)).flatMap((item) => (item ? [itemRowNumber(item.text)] : [])).filter((row): row is number => row !== null);
    const rows = [formatRowNumbers(rowNumbers), ...[...new Set(partway)].sort((a, b) => a - b).map((row) => `part of row ${row}`)]
      .filter(Boolean).join(" · ");
    const detailParts: string[] = [];
    if (session.exclude_from_stats) {
      const reason = session.exclude_reason ? REASON_TEXT[session.exclude_reason] ?? session.exclude_reason : "left out of speed";
      detailParts.push(`Not counted: ${reason}`);
    } else if (byType.size === 1) {
      const [[type, units]] = [...byType];
      const speed = Math.round((((session.speed_minutes ?? session.minutes) * 60) / units) * 10) / 10;
      detailParts.push(`${units} ${type === "units" ? unit : type}`, `${speed.toFixed(1)} s/${unit}`);
    } else if (byType.size > 1) {
      detailParts.push(`${[...byType.values()].reduce((sum, value) => sum + value, 0)} ${unit}s, ${byType.size} work types`);
    }
    const range = formatTimeRange(session.started_at, session.ended_at);
    if (range) detailParts.push(range);
    if (session.wait_minutes) detailParts.push(`${session.wait_minutes} min of it is the wait before the timer stopped`);
    return {
      id: session.id,
      session_date: session.session_date,
      when: formatMonthDay(session.session_date),
      task_id: session.task_id,
      what: task?.title ?? "Several tasks (no single task)",
      rows,
      minutes: session.minutes,
      detail: detailParts.join(" · "),
      note: session.note,
      excluded: session.exclude_from_stats,
      excluded_reason: session.exclude_reason,
    };
  });
}

/** The task a new sitting defaults to: the one holding the lowest-numbered undone row. */
export function defaultSittingTask(tasks: PaceTaskLite[], items: PaceItemLite[]): string | null {
  const open = new Set(tasks.filter((task) => task.status !== "Done" && task.status !== "Parked" && task.status !== "Missed").map((task) => task.id));
  let best: { task_id: string; row: number } | null = null;
  for (const item of items) {
    if (item.is_done || !open.has(item.task_id)) continue;
    const row = itemRowNumber(item.text);
    if (row === null) continue;
    if (!best || row < best.row) best = { task_id: item.task_id, row };
  }
  return best?.task_id ?? null;
}

// ── F0: "Save without rows" on the Log-a-sitting form ───────────────────────

export const SAVE_WITHOUT_ROWS_LABEL = "Save without rows";
const NOTE_MAX = 2000;

/** What the form shows when the rows it sent can't be ticked: the plain-words reason and the offer. */
export interface RowsProblem {
  message: string;
  offer: string;
}

function rowsSentence(rows: number[]): string {
  const text = formatRowNumbers(rows);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function missingSentence(missing: number[], where: string): string {
  if (missing.length === 1) return `This ${where} has no step named "Row ${missing[0]}" yet, so that row can't be ticked off.`;
  if (missing.length <= 3) {
    const names = missing.map((row) => `"Row ${row}"`);
    return `This ${where} has no step named ${names.slice(0, -1).join(", ")} or ${names[names.length - 1]} yet, so those rows can't be ticked off.`;
  }
  return `This ${where} has no steps for ${formatRowNumbers(missing)} yet, so those rows can't be ticked off.`;
}

/**
 * Reads a `POST /api/work-sessions` 400 body (F0): rows that match no "Row N" step, rows in more than one
 * task, or rows text that isn't a row number. Anything else is not a rows problem (null). `scope` is "task"
 * when the form named a task, "project" for a sitting across several tasks.
 */
export function rowsProblemFrom(body: unknown, rowsText: string, scope: "task" | "project"): RowsProblem | null {
  const typed = rowsText.trim();
  if (!typed || !body || typeof body !== "object") return null;
  const details = (body as { details?: unknown }).details;
  if (!details || typeof details !== "object") return null;
  const d = details as { missing_rows?: unknown; ambiguous_rows?: unknown; row_items_in_scope?: unknown; rows_unreadable?: unknown };
  const offer = `${SAVE_WITHOUT_ROWS_LABEL} keeps the time and puts "Rows: ${typed}" in the note.`;
  if (d.rows_unreadable === true) return { message: `"${typed}" isn't a row number or range (e.g. 84–96, or 96).`, offer };
  const missing = Array.isArray(d.missing_rows) ? d.missing_rows.filter((row): row is number => typeof row === "number") : [];
  const ambiguous = Array.isArray(d.ambiguous_rows)
    ? d.ambiguous_rows.map((entry) => (entry as { row?: unknown })?.row).filter((row): row is number => typeof row === "number")
    : [];
  if (missing.length === 0 && ambiguous.length === 0) return null;
  if (d.row_items_in_scope === 0) {
    return { message: `This ${scope} has no checklist steps named "Row N", so rows can't be ticked off here.`, offer };
  }
  const parts: string[] = [];
  if (missing.length > 0) parts.push(missingSentence(missing, scope));
  if (ambiguous.length > 0 && scope === "task") {
    // A task in the form: the duplicates are two steps of that one task, so picking a task can't help.
    const which = ambiguous.length === 1 ? `step named "Row ${ambiguous[0]}"` : `step for ${formatRowNumbers(ambiguous)}`;
    parts.push(`This task has more than one ${which}, so rows can't be matched; save without rows, or rename the extra step.`);
  } else if (ambiguous.length > 0) {
    parts.push(`${rowsSentence(ambiguous)} ${ambiguous.length === 1 ? "is" : "are"} in more than one task; pick the task above, or save without rows.`);
  }
  return { message: parts.join(" "), offer };
}

/** Cuts to at most `max` UTF-16 units (the API's length rule) without splitting an emoji's surrogate pair. */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** The note a "Save without rows" resend carries: what was typed, then "Rows: …", within the 2,000-character limit. */
export function noteWithRows(note: string, rowsText: string): string {
  const rows = cutText(`Rows: ${rowsText.trim()}`, NOTE_MAX);
  const kept = cutText(note.trim(), Math.max(0, NOTE_MAX - rows.length - 3)).trimEnd();
  return kept ? `${kept} · ${rows}` : rows;
}

// ── F0 fix round 1: the form's date, and a sitting that started before midnight ──

/** The "Log a sitting" form's fields, as typed (the panel's LogSittingInput). */
export interface LogSittingFields {
  /** "" = a sitting across several tasks (project level). */
  task_id: string;
  date: string;
  /** True once the user picked a date; the prefilled today is not a choice. */
  date_touched: boolean;
  start: string;
  end: string;
  minutes: string;
  rows: string;
  note: string;
  exclude_from_stats: boolean;
  /** One per form open, so a retried save can't log the sitting twice. */
  idempotency_key: string;
}

/**
 * The `POST /api/work-sessions` body for the form. The date is left out while it is the untouched prefill
 * and still today (ET), so the server's rule applies: a start later than now was the day before (at 00:20,
 * 23:30–00:15 is last night). A date the user picked, or a prefill from an earlier day, is sent as is.
 */
export function buildLogSittingBody(input: LogSittingFields, projectId: string, now: Date = new Date()): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (input.date_touched || input.date !== etDateOf(now)) body.date = input.date;
  body.exclude_from_stats = input.exclude_from_stats;
  body.idempotency_key = input.idempotency_key;
  if (input.task_id) body.task_id = input.task_id;
  else body.project_id = projectId;
  if (input.start && input.end) {
    body.start = input.start;
    body.end = input.end;
  }
  if (input.minutes.trim()) body.minutes = Number(input.minutes.trim());
  if (input.rows.trim()) body.rows = input.rows.trim();
  if (input.note.trim()) body.note = input.note.trim();
  return body;
}

/** Said in the saved toast when the server put the sitting on another day than the form showed. */
export function savedOnText(input: LogSittingFields, savedDate: string | null | undefined): string | null {
  if (input.date_touched || !savedDate || savedDate === input.date) return null;
  return `Saved on ${formatMonthDay(savedDate)}, the day it started.`;
}
