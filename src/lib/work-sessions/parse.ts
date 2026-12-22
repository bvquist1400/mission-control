/**
 * Pure input helpers for logging work sessions: ET clock times, the rows
 * shorthand ("11-15", "11, 12", "row 10") and matching rows to checklist items
 * whose text starts with "Row N". No database access; tested in `test:pace`.
 */

export const ET_TIMEZONE = "America/New_York";
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export function isDateOnly(value: string): boolean {
  if (!DATE_ONLY.test(value)) return false;
  const ms = Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
  return new Date(ms).toISOString().slice(0, 10) === value;
}

function etParts(utcMs: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ET_TIMEZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

/** ET wall-clock offset from UTC at an instant, in minutes (e.g. -240 in EDT). */
function etOffsetMinutes(utcMs: number): number {
  const p = etParts(utcMs);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

/** The ET calendar date of an instant. */
export function etDateOf(instant: Date | string | number): string {
  const ms = new Date(instant).getTime();
  const p = etParts(ms);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Minutes since ET midnight of an instant. */
export function etMinutesOf(instant: Date | string | number): number {
  const p = etParts(new Date(instant).getTime());
  return p.hour * 60 + p.minute;
}

function addDateDays(date: string, days: number): string {
  const ms = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
  return new Date(ms + days * 86400000).toISOString().slice(0, 10);
}

function dateDiffDays(from: string, to: string): number {
  const ms = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((ms(to) - ms(from)) / 86400000);
}

/**
 * Moves a stored instant from session date `fromDate` to `toDate`, keeping its
 * ET clock time (so 1:38 PM stays 1:38 PM across a DST change). An end time
 * past midnight keeps its one-day offset from the session date.
 */
export function reanchorInstant(iso: string, fromDate: string, toDate: string): string {
  const shift = dateDiffDays(fromDate, toDate);
  return etLocalToUtcIso(addDateDays(etDateOf(iso), shift), etMinutesOf(iso));
}

/**
 * Moves a stored sitting to another date when only the date changes: the start
 * keeps its ET clock time and the end follows the start by the stored start–end
 * length (so a night that crosses a DST change keeps its length, and a sitting
 * with breaks taken off keeps its real end), or by `newMinutes` when the change
 * also sets minutes. With no start, the end keeps its clock time.
 */
export function reanchorSession(
  stored: { started_at: string | null; ended_at: string | null; minutes: number },
  fromDate: string,
  toDate: string,
  newMinutes?: number | null
): { started_at: string | null; ended_at: string | null } {
  if (stored.started_at) {
    const start = reanchorInstant(stored.started_at, fromDate, toDate);
    const length =
      typeof newMinutes === "number"
        ? newMinutes * 60000
        : stored.ended_at
          ? Date.parse(stored.ended_at) - Date.parse(stored.started_at)
          : 0;
    return {
      started_at: start,
      ended_at: stored.ended_at ? new Date(Date.parse(start) + length).toISOString() : null,
    };
  }
  return { started_at: null, ended_at: stored.ended_at ? reanchorInstant(stored.ended_at, fromDate, toDate) : null };
}

/**
 * The start a stored sitting needs for `minutes` (Craft's Adjust time). Its end stays. More minutes than start to end
 * need an earlier start (the timer was started late); fewer, or as many, keep it (a break taken out). A sitting keeps
 * its day: a start that would fall on the day before is left out instead. With no stored start or end nothing moves.
 */
export function startForMinutes(stored: { started_at: string | null; ended_at: string | null }, date: string, minutes: number): string | null {
  if (!stored.started_at || !stored.ended_at) return stored.started_at;
  const needed = Date.parse(stored.ended_at) - minutes * 60000;
  if (needed >= Date.parse(stored.started_at)) return stored.started_at;
  const start = new Date(needed).toISOString();
  return etDateOf(start) < date ? null : start;
}

/** UTC ISO string for an ET wall-clock time on an ET date. */
export function etLocalToUtcIso(date: string, minutesOfDay: number): string {
  const naive = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) + minutesOfDay * 60000;
  let utc = naive - etOffsetMinutes(naive) * 60000;
  const corrected = naive - etOffsetMinutes(utc) * 60000;
  if (corrected !== utc) utc = corrected;
  return new Date(utc).toISOString();
}

/** "13:20", "1:38 PM", "1:38pm", "9 am" → minutes since midnight. */
export function parseClockTime(value: string): number | null {
  const match = /^\s*(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*$/i.exec(value);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3]?.toLowerCase().replace(/\./g, "");
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "pm" && hour !== 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  } else if (match[2] === undefined || hour > 23) {
    return null;
  }
  return hour * 60 + minute;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/** An ET clock time on `date`, or a full ISO instant with an offset. */
export function parseSessionInstant(value: string, date: string | null): Parsed<string> {
  const trimmed = value.trim();
  if (ISO_INSTANT.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (Number.isNaN(ms)) return { ok: false, error: `"${value}" is not a valid time` };
    return { ok: true, value: new Date(ms).toISOString() };
  }
  const minutes = parseClockTime(trimmed);
  if (minutes === null) {
    return { ok: false, error: `"${value}" is not a time: use HH:MM (24-hour ET), "1:38 PM", or an ISO timestamp with an offset` };
  }
  if (!date) return { ok: false, error: "a clock time needs a date" };
  return { ok: true, value: etLocalToUtcIso(date, minutes) };
}

export interface SessionTimingInput {
  date?: string | null;
  start?: string | null;
  end?: string | null;
  minutes?: number | null;
}

export interface SessionTiming {
  session_date: string;
  started_at: string | null;
  ended_at: string | null;
  minutes: number;
}

/** The longest sitting an end past midnight may make (F0: 11:30 PM–12:15 AM yes, 2 PM–1 PM no). */
export const MAX_OVERNIGHT_MINUTES = 12 * 60;

/** A start this far after `now` still counts as now (a phone clock a little fast). */
export const FUTURE_SLACK_MINUTES = 5;

function clockLabel(iso: string): string {
  const minutes = etMinutesOf(iso);
  const hour = Math.floor(minutes / 60);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minutes % 60).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

/**
 * Date defaults to today (ET). Minutes are required unless both start and end
 * are given. A clock-time end at or before the start is the next day (a sitting
 * past midnight), up to 12 hours after the start. When all three are given,
 * minutes may be less than start–end (breaks taken off) but not more than it
 * by over 1 minute.
 *
 * A sitting never starts in the future (F0 fix round 1: Brent logs right after
 * he stops, so at 00:20 a 23:30–00:15 sitting started yesterday). With no date
 * given, a clock-time start later than now is yesterday's; with a date given
 * (or an ISO start), a start more than 5 minutes after now, or a date after
 * today, is refused in plain words.
 */
export function resolveSessionTiming(input: SessionTimingInput, now: Date = new Date()): Parsed<SessionTiming> {
  let date = input.date?.trim() || null;
  if (date && !isDateOnly(date)) return { ok: false, error: "date must be YYYY-MM-DD (ET)" };

  // An ISO start without a date sets the ET date.
  if (!date && input.start && ISO_INSTANT.test(input.start.trim())) date = etDateOf(input.start.trim());
  if (!date && input.end && ISO_INSTANT.test(input.end.trim())) date = etDateOf(input.end.trim());
  const defaulted = !date;
  date = date ?? etDateOf(now);

  const latest = now.getTime() + FUTURE_SLACK_MINUTES * 60000;
  // No date given and the start is later than now: the sitting started on the day before. Decided from
  // the start alone, BEFORE the end, the length and the minutes are checked against a day (fix round 2:
  // on a DST night today's date gives the wrong length, so a check first could refuse a real sitting).
  if (defaulted && input.start) {
    const startToday = parseSessionInstant(input.start, date);
    if (startToday.ok && Date.parse(startToday.value) > latest) date = addDateDays(date, -1);
  }
  const timing = timingOnDate(input, date);
  if (!timing.ok) return timing;
  const today = etDateOf(latest);
  if (timing.value.session_date > today) {
    return { ok: false, error: `date (${timing.value.session_date}) is after today (${today}, ET); a sitting can't be in the future` };
  }
  const start = timing.value.started_at;
  if (start && Date.parse(start) > latest) {
    const started = etDateOf(start);
    const clockStart = !ISO_INSTANT.test((input.start ?? "").trim());
    return {
      ok: false,
      error: `start (${clockLabel(start)} on ${started}) is later than now; a sitting can't start in the future${
        clockStart ? `. Set the date to the day it started (${addDateDays(started, -1)})` : ""
      }`,
    };
  }
  return timing;
}

/** Everything after the date: the instants on `date`, the next-day end, and the minutes. */
function timingOnDate(input: SessionTimingInput, date: string): Parsed<SessionTiming> {
  let startedAt: string | null = null;
  let endedAt: string | null = null;
  if (input.start) {
    const parsed = parseSessionInstant(input.start, date);
    if (!parsed.ok) return { ok: false, error: `start: ${parsed.error}` };
    startedAt = parsed.value;
  }
  if (input.end) {
    const parsed = parseSessionInstant(input.end, date);
    if (!parsed.ok) return { ok: false, error: `end: ${parsed.error}` };
    endedAt = parsed.value;
    // A clock-time end at or before the start is the next morning (Brent knits at night). An ISO end
    // names its own instant and is never moved.
    if (startedAt && Date.parse(endedAt) <= Date.parse(startedAt) && !ISO_INSTANT.test(input.end.trim())) {
      const nextDay = parseSessionInstant(input.end, addDateDays(date, 1));
      if (nextDay.ok && Date.parse(nextDay.value) - Date.parse(startedAt) <= MAX_OVERNIGHT_MINUTES * 60000) {
        endedAt = nextDay.value;
      }
    }
  }
  if (startedAt && endedAt && Date.parse(endedAt) <= Date.parse(startedAt)) {
    return {
      ok: false,
      error: "end must be after start (an end after midnight counts as the next day, up to 12 hours after the start)",
    };
  }
  // A full timestamp must fall on the session's ET date: the start (an end may
  // run past midnight), or the end when there is no start.
  const anchor = startedAt ?? endedAt;
  if (anchor && etDateOf(anchor) !== date) {
    return {
      ok: false,
      error: `${startedAt ? "start" : "end"} is on ${etDateOf(anchor)} (ET) but date is ${date}; give matching values, or clock times like "13:38"`,
    };
  }

  const span = startedAt && endedAt ? (Date.parse(endedAt) - Date.parse(startedAt)) / 60000 : null;
  let minutes: number;
  if (input.minutes !== undefined && input.minutes !== null) {
    if (typeof input.minutes !== "number" || !Number.isInteger(input.minutes)) {
      return { ok: false, error: "minutes must be a whole number" };
    }
    minutes = input.minutes;
    // Fewer minutes than start–end is a sitting with breaks taken off; more can't be right.
    if (span !== null && input.minutes - span > 1) {
      return {
        ok: false,
        error: `minutes (${input.minutes}) are more than start–end (${Math.round(span)} min); minutes can be less (breaks taken off) but not more`,
      };
    }
  } else if (span !== null) {
    minutes = Math.round(span);
  } else {
    return { ok: false, error: "give minutes, or both start and end" };
  }
  if (minutes < 1 || minutes > 1440) return { ok: false, error: "minutes must be between 1 and 1440" };
  return { ok: true, value: { session_date: date, started_at: startedAt, ended_at: endedAt, minutes } };
}

/** "11-15", "11–15", "11, 12", "row 10", "rows 11 to 15, 18" → sorted unique row numbers. */
export function parseRowsSpec(value: string): Parsed<number[]> {
  const cleaned = value.trim().replace(/^rows?\s*/i, "");
  if (!cleaned) return { ok: false, error: "rows is empty" };
  const rows = new Set<number>();
  for (const rawPart of cleaned.split(/\s*(?:,|;|\band\b|&)\s*/i)) {
    const part = rawPart.trim().replace(/^rows?\s*/i, "");
    if (!part) continue;
    const range = /^(\d+)\s*(?:-|–|—|to|through|thru)\s*(\d+)$/i.exec(part);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (to < from) return { ok: false, error: `rows "${part}": the range runs backwards` };
      if (to - from > 500) return { ok: false, error: `rows "${part}": range too large` };
      for (let row = from; row <= to; row += 1) rows.add(row);
      continue;
    }
    if (/^\d+$/.test(part)) {
      rows.add(Number(part));
      continue;
    }
    return { ok: false, error: `rows "${part}" is not a row number or range (e.g. "11-15", "11, 12", "row 10")` };
  }
  if (rows.size === 0) return { ok: false, error: "rows is empty" };
  return { ok: true, value: [...rows].sort((a, b) => a - b) };
}

/** The row number of a checklist item whose text starts with "Row N" (case-insensitive), else null. */
export function itemRowNumber(text: string): number | null {
  const match = /^\s*row\s+(\d+)\b/i.exec(text);
  return match ? Number(match[1]) : null;
}

export interface RowMatchItem {
  id: string;
  text: string;
  task_id: string;
}

export interface RowMatch {
  item_ids: string[];
  missing: number[];
  ambiguous: Array<{ row: number; items: Array<{ id: string; task_id: string; text: string }> }>;
}

/** Matches row numbers to items; never guesses (missing and ambiguous rows are reported). */
export function matchRows(rows: number[], items: RowMatchItem[]): RowMatch {
  const byRow = new Map<number, RowMatchItem[]>();
  for (const item of items) {
    const row = itemRowNumber(item.text);
    if (row === null) continue;
    const list = byRow.get(row) ?? [];
    list.push(item);
    byRow.set(row, list);
  }
  const result: RowMatch = { item_ids: [], missing: [], ambiguous: [] };
  for (const row of rows) {
    const matches = byRow.get(row) ?? [];
    if (matches.length === 0) result.missing.push(row);
    else if (matches.length > 1) {
      result.ambiguous.push({ row, items: matches.map(({ id, task_id, text }) => ({ id, task_id, text })) });
    } else result.item_ids.push(matches[0].id);
  }
  return result;
}
