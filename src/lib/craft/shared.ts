/**
 * Craft estimates E4 (Baseline f98e79da; plan `baseline-plans/craft-estimates/PLAN.md` "Sharing time across projects",
 * Brent's pick B, 11/23): the Pace sheet's All projects tab. Pure: no database, no React.
 *
 * It adds nothing to the forecast. Every number comes from each project's own estimate (`buildCraftEstimate`, which
 * takes its minutes from the shared `computeForecast`), so a project's minutes a day here are exactly its This project
 * numbers, and one project alone reads the same as This project:
 * - Shared: open craft projects with a due date (Done, Cancelled and On Hold projects, all-done ones and ones with no
 *   due date are left out; the ones with no due date or on hold are named).
 * - Needed: the sum of each project's minutes a day needed (minutes, never rows: rows aren't the same size across
 *   projects).
 * - You: every minute of knitting on these projects in the last 14 days (not the wait before the timer stopped) ÷ the days since you started in them (the forecast's
 *   own cadence rule, `activeDays`, over all of them together).
 * - Soonest due first, day by day (pace fixes 4): each day the soonest due project takes its own minutes a day, what is
 *   left goes to the next, and so on (same due date: the one needing fewer minutes first); minutes nobody needs go to
 *   the soonest due project with work left. Once a project is done (or past its date) its minutes go to the others, so
 *   "Sophie gets 56 min a day until Dec 18, then 115". Fits means its work runs out 3 or more days before the due
 *   date, Tight within 2 days of it (the due date included), Short after it (`simulateShared`). A project that gets
 *   less than it needs today shows the rows that fit in what it gets (`rowsWithin`, the same walk as "rows needed").
 * - Past due: listed first, never given time (its daily need can't be worked out); rows only (no stitch counts or
 *   speed): listed with its rows a day, not in the minutes.
 */
import { CADENCE_WINDOW_DAYS, MIN_DAYS_WITH_ROWS_FOR_FINISH, MIN_SITTINGS_WITH_ROWS_FOR_FINISH, WORK_DUST, activeDays, addDays, daysBetween, round } from "@/lib/pace";
import { OPEN_CHIP, isOpen, knitOn, monthDay, rowsWithin, weekdayDate, type CraftEstimate, type EstimateFact, type EstimateTile } from "@/lib/craft/estimate";

/** Project stages that are not shared (a parked project is On Hold). */
export const NOT_SHARED_STAGES = ["Done", "Cancelled", "On Hold"] as const;

export interface SharedProjectInput {
  project_id: string;
  name: string | null;
  /** The project's stage (null when unknown: treated as open). */
  stage: string | null;
  estimate: CraftEstimate | null;
}
export type SharedState = "fits" | "tight" | "short" | "no_time" | "rows_only" | "past_due";
/** The Pace header's chip on All projects: the worst project state (Past due, Short, Tight, Fits); `kind` picks the colour. */
export interface SharedChip { kind: "fits" | "tight" | "short" | "past_due" | "none"; label: string }
/** Tight: the shared finish is within this many days of the due date (the due date included). Fits: more early than that. */
export const TIGHT_DAYS = 2;
export interface SharedProjectLine {
  project_id: string;
  name: string;
  due: string;
  due_text: string;
  state: SharedState;
  /** Minutes a day needed (the project's own, unrounded to the minute); null for rows only and past due. */
  needed: number | null;
  /** Minutes a day it gets, soonest due first; null when it isn't given time. */
  given: number | null;
  /** Rows a day: needed when it fits, what fits in `given` when short; null when there is no daily row count. */
  rows: number | null;
  rows_text: string;
  minutes_text: string | null;
  /** Share of the need it gets today (0–1) for the bar; null with no need. */
  bar: number | null;
  /** The day its work runs out when time is shared (null: not within the horizon, or no time / no minutes to share). */
  finish: string | null;
  /** Rule 8b: `finish` is a floor: a measured section is open on it, or on a gift that gets its time first. */
  at_least?: boolean;
  /** Minutes a day it gets, in runs: "56 min until Dec 18, then 115" (whole minutes; the day it finishes isn't a run). */
  schedule: Array<{ from: string; to: string; minutes: number }>;
  line: string;
}
export interface SharedFact { key: "order" | "finish"; label: string; strong: string; small: string }
export interface SharedTime {
  today: string;
  /** Projects given time (a minutes need, not past due). */
  counted: number;
  needed_minutes_per_day: number | null;
  you_minutes_per_day: number;
  you_days: number;
  tiles: [EstimateTile, EstimateTile];
  warn: { strong: string; rest: string } | null;
  /** Good news worth saying ("Both fit: Sophie gets 56 min a day until Dec 18, then 115."): only when there is no warning. */
  note: { strong: string; rest: string } | null;
  /** The Pace header's chip on this tab; null when no project has a state to show. */
  chip: SharedChip | null;
  projects: SharedProjectLine[];
  facts: SharedFact[];
  left_out: string | null;
  /** No project to share: the one line shown instead. */
  empty: string | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const whole = (n: number) => Math.round(n).toLocaleString("en-US");
const listOf = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const allOf = (n: number) => (n === 2 ? "both" : `all ${n}`);

/** The day-by-day walk follows at least this many days from today, and always through the latest due date (up to the cap). */
const HORIZON_DAYS = 3660;
/** The longest the walk ever goes (a hundred years); past it a project not done has no finish date and is not called Short. */
const MAX_HORIZON_DAYS = 36600;

export interface SimProject {
  id: string;
  /** Due date (a day not before today), in the order they should be served. */
  due: string;
  /** Minutes of work left. */
  work: number;
  /** Minutes a day it needs to finish by its due date (the project's own, as shown). */
  need: number;
  /** Days from its start to the due date, today and the due date both counting; null: from today. */
  days: number | null;
  /**
   * Pace fixes FR3 + FR4: its work as lanes, first to last: each can start on `release`. A lane uses the minutes the project is given
   * on a day until it is done, and the rest of that day's minutes go to the next lane if it is released ("Same day"); a lane not yet
   * released leaves the rest of the day to the other projects. Without lanes the work is one lane that can start on its first available day.
   */
  lanes?: Array<{ release: string; minutes: number }>;
  /**
   * Minutes of shortfall (per day to its due date) a project may have before it asks for more than its `need`. Default: the rounding of a
   * `need` given as shown, to a tenth (`ROUNDED_NEED` × days). The real estimates pass 0: their need is exact (work ÷ days), so only dust.
   */
  allow?: number;
}
export interface SimResult {
  /** The day its work runs out (null: not within the walk). */
  finish: string | null;
  /**
   * The last day the walk followed. With no finish, "late" is only true when this is on or after the due date: a walk that
   * stopped before it hasn't shown the project runs out late.
   */
  checked_to: string;
  /** Minutes it gets today. */
  today: number;
  /** Minutes a day in runs of the same whole number, up to the day before it finishes. */
  schedule: Array<{ from: string; to: string; minutes: number }>;
}

/** Work counts as used up when this little is left: floating-point dust only (the same as the forecast's, `WORK_DUST`). */
const DONE_EPS = WORK_DUST;
/** A minutes a day given only as shown (to a tenth) can be this much (a half) under what finishes the work, per day. */
const ROUNDED_NEED = 0.05;

/**
 * Pace fixes 4: share `you` minutes a day across projects by due date, day by day. Every day, soonest due first, each
 * project takes its own minutes a day (what it needs to finish by its due date; once its due date has passed, all it has
 * left), limited to what is left of the day. Minutes nobody needs go to the soonest due project with work left. A project
 * whose work is used up gives its minutes to the others from the next day. A project starts on its first available day
 * (`days` counted back from its due date), and today and the due date both count (the forecast's rule). A project is done
 * when its work is used up, to floating-point dust and nothing more (the same rule as the project's own finish date: 540.4 min
 * at 60 a day is 10 days, 540 is 9). Pace fixes FR3: a project's work can be several lanes (`lanes`): its minutes go to its current
 * lane first, a lane that ends part way through a day passes the rest of that day's minutes to the next lane if it is released (else they go
 * to the others); that is the forecast's lane walk (`walkLanes`), so one project alone ends on the same day as its own finish.
 * A project that was given less than its own pace on earlier days (it is behind: what is left is more than its need for the days
 * to its due date) asks for the rate that finishes it by its due date (left ÷ days to it, today and the due date counting)
 * instead of its fixed need, before the later projects take theirs. That keeps the walk in step with the due-date check: when
 * every due date passes "the work due by then <= your minutes a day x days to it", nobody is late.
 * Pace fixes FR2: that split reads well but only looks at projects already started, so a project that can't start yet
 * (a later planned start) can still be squeezed out. When it leaves anyone late and a plain soonest-due-first walk (every
 * day's minutes to the soonest due project that has started and has work left: the best any plan can do) finishes everyone
 * by their due dates, that walk is the answer; so a set that can be done never reads Short. A set that really can't keeps the
 * readable split's dates and lateness.
 * The walk goes through the latest due date (at least `HORIZON_DAYS`, at most `MAX_HORIZON_DAYS`): a project still unfinished
 * when it stops has no finish, and `checked_to` says whether the walk reached its due date.
 * `projects` come in order (soonest due first).
 */
export function simulateShared(projects: SimProject[], today: string, you: number): Map<string, SimResult> {
  const out = new Map<string, SimResult>();
  const lastDue = projects.reduce((latest, project) => (project.due > latest ? project.due : latest), today);
  const limit = Math.min(MAX_HORIZON_DAYS, Math.max(HORIZON_DAYS, daysBetween(today, lastDue) + 1));
  const starts = projects.map((project) => {
    const days = project.days !== null && project.days > 0 ? project.days : daysBetween(today, project.due) + 1;
    const start = addDays(project.due, -(days - 1));
    return { start: start > today ? start : today, days };
  });
  if (!(you > 0)) {
    projects.forEach((project) => out.set(project.id, { finish: project.work <= DONE_EPS ? today : null, checked_to: today, today: 0, schedule: [] }));
    return out;
  }

  const walk = (plain: boolean): Map<string, SimResult> => {
    const result = new Map<string, SimResult>();
    const state = projects.map((project, i) => {
      const lanes = (project.lanes ?? [{ release: starts[i].start, minutes: project.work }])
        .filter((lane) => lane.minutes > DONE_EPS)
        .map((lane) => ({ release: lane.release, left: lane.minutes }));
      return { project, index: i, start: starts[i].start, lanes, lane: 0, left: lanes.reduce((sum, lane) => sum + lane.left, 0), finish: null as string | null, today: 0, perDay: [] as Array<[string, number]> };
    });
    for (const entry of state) if (entry.lanes.length === 0) entry.finish = today;
    // What a project can work on this day: its current lane's minutes and, when that lane ends part way through the day, the next
    // lane's too if it is released (FR4, "Same day"); a lane not yet released leaves the rest of the day to the other projects.
    const room = (entry: (typeof state)[number], date: string) => {
      let total = 0;
      for (let i = entry.lane; i < entry.lanes.length && entry.lanes[i].release <= date; i += 1) total += entry.lanes[i].left;
      return total;
    };
    let checkedTo = today;
    for (let index = 0; index < limit && state.some((entry) => entry.finish === null); index += 1) {
      const date = addDays(today, index);
      checkedTo = date;
      const live = state.filter((entry) => entry.finish === null && entry.start <= date);
      const got = new Map<(typeof state)[number], number>();
      let free = you;
      for (const entry of live) {
        const toDue = daysBetween(date, entry.project.due) + 1;
        // Plain walk: the soonest due takes all it can. Otherwise: on its due date or past it, all it has left; behind its own
        // pace the catch-up rate, before the later projects; else its own minutes a day. It can only work its current lane.
        const want = plain || toDue <= 1 ? entry.left : entry.left - entry.project.need * toDue > (entry.project.allow ?? ROUNDED_NEED * starts[entry.index].days) + DONE_EPS ? entry.left / toDue : entry.project.need;
        const give = Math.max(0, Math.min(want, room(entry, date), free));
        got.set(entry, give);
        free -= give;
      }
      for (const entry of live) {
        if (free <= 1e-9) break;
        const give = Math.max(0, Math.min(room(entry, date) - (got.get(entry) ?? 0), free));
        got.set(entry, (got.get(entry) ?? 0) + give);
        free -= give;
      }
      for (const entry of live) {
        const give = got.get(entry) ?? 0;
        entry.left -= give;
        entry.perDay.push([date, give]);
        if (index === 0) entry.today = give;
        // The day's minutes go to the current lane first; what is left of the day when it is done goes to the next lane, if released.
        let rest = give;
        while (rest > 0 && entry.lane < entry.lanes.length && entry.lanes[entry.lane].release <= date) {
          const lane = entry.lanes[entry.lane];
          const use = Math.min(rest, lane.left);
          lane.left -= use;
          rest -= use;
          if (lane.left > DONE_EPS) break;
          entry.lane += 1;
        }
        if (entry.finish === null && entry.lane >= entry.lanes.length) entry.finish = date;
      }
    }
    for (const entry of state) {
      // The day it finishes is usually a part day: not a run of its own (unless it is the only day).
      const days = entry.finish !== null && entry.perDay.length > 1 ? entry.perDay.slice(0, -1) : entry.perDay;
      const schedule: SimResult["schedule"] = [];
      for (const [date, minutes] of days) {
        const whole = Math.round(minutes);
        const last = schedule[schedule.length - 1];
        if (last && last.minutes === whole) last.to = date;
        else schedule.push({ from: date, to: date, minutes: whole });
      }
      result.set(entry.project.id, { finish: entry.finish, checked_to: checkedTo, today: entry.today, schedule });
    }
    return result;
  };
  // Late: it runs out after its due date, or the walk went past the due date and it hadn't run out.
  const anyLate = (result: Map<string, SimResult>) => projects.some((project) => {
    const r = result.get(project.id) as SimResult;
    return r.finish === null ? r.checked_to >= project.due : r.finish > project.due;
  });

  const readable = walk(false);
  const chosen = anyLate(readable) ? (() => { const plain = walk(true); return anyLate(plain) ? readable : plain; })() : readable;
  for (const [id, result] of chosen) out.set(id, result);
  return out;
}

export function buildSharedTime(inputs: SharedProjectInput[], today: string): SharedTime {
  const wd = (date: string) => `${weekdayDate(date)}${date.slice(0, 4) === today.slice(0, 4) ? "" : `, ${date.slice(0, 4)}`}`;
  const md = (date: string) => `${monthDay(date)}${date.slice(0, 4) === today.slice(0, 4) ? "" : `, ${date.slice(0, 4)}`}`;

  // Which projects share time.
  const noDue: string[] = [], onHold: string[] = [];
  let unreadable = 0;
  const shared: Array<{ input: SharedProjectInput; estimate: CraftEstimate; name: string; due: string }> = [];
  for (const input of inputs) {
    const name = input.name?.trim() || "A craft project";
    const estimate = input.estimate;
    if (!estimate) { unreadable += 1; continue; }
    if (input.stage === "On Hold") { onHold.push(name); continue; }
    if (NOT_SHARED_STAGES.includes(input.stage as (typeof NOT_SHARED_STAGES)[number])) continue;
    if (estimate.chip.kind === "done") continue;
    if (!estimate.target_date) { noDue.push(name); continue; }
    shared.push({ input, estimate, name, due: estimate.target_date });
  }
  const leftOut = [
    noDue.length ? `${listOf(noDue)} (no due date)` : null,
    onHold.length ? `${listOf(onHold)} (on hold)` : null,
  ].filter(Boolean).join("; ");
  const leftOutText = [leftOut ? `Not shared: ${leftOut}.` : null, unreadable ? `${plural(unreadable, "project")} couldn't be read.` : null].filter(Boolean).join(" ") || null;

  // Every minute of knitting on these projects in the last 14 days ÷ the days since you started in them (the forecast's rule,
  // so without the wait before the timer stopped).
  const byDay = new Map<string, number>();
  for (const { estimate } of shared) for (const day of estimate.sitting_days) if (knitOn(day) > 0) byDay.set(day.date, (byDay.get(day.date) ?? 0) + knitOn(day));
  const windowStart = addDays(today, -(CADENCE_WINDOW_DAYS - 1));
  const onlyWait = shared.some(({ estimate }) => estimate.sitting_days.some((day) => day.date >= windowStart && day.date <= today));
  const windowMinutes = [...byDay].filter(([date]) => date >= windowStart && date <= today).reduce((sum, [, minutes]) => sum + minutes, 0);
  const span = activeDays([...byDay.keys()], today);
  // Exact: dates and states are worked out from it; only what is shown is rounded (`you_minutes_per_day`, the words).
  const you = span.days > 0 ? windowMinutes / span.days : 0;

  const needOf = (estimate: CraftEstimate): number | null => {
    if (estimate.mode === "rows" || estimate.target_date === null || estimate.target_date < today) return null;
    return estimate.forecast.needed_minutes_per_day;
  };
  // Soonest due first; same due date: the one needing fewer minutes first (more projects fit), then by name.
  const ordered = [...shared].sort((a, b) => a.due.localeCompare(b.due)
    || (needOf(a.estimate) ?? Infinity) - (needOf(b.estimate) ?? Infinity)
    || a.name.localeCompare(b.name) || a.input.project_id.localeCompare(b.input.project_id));
  const tie = ordered.some((entry, i) => i > 0 && ordered[i - 1].due === entry.due);

  // Pace fixes 4: one day-by-day plan for every project that has a minutes need (`simulateShared`). Pace fixes FR3: from the exact work,
  // the exact need (work ÷ days) and the project's lanes, never the rounded minutes shown; an estimate without them (hand-made) uses
  // its shown work and need.
  const planned = ordered.filter(({ estimate }) => needOf(estimate) !== null);
  const simNeeds = new Map<string, number>();
  const sim = simulateShared(planned.map(({ input, estimate, due }) => {
    const shownNeed = needOf(estimate) as number;
    const days = estimate.available_days;
    const work = estimate.work_left_exact ?? estimate.work_left_minutes ?? shownNeed * (days ?? 1);
    const exact = estimate.work_left_exact != null && Boolean(days);
    const simNeed = exact ? work / (days as number) : shownNeed;
    simNeeds.set(input.project_id, simNeed);
    return { id: input.project_id, due, need: simNeed, work, days, lanes: estimate.work_lanes?.length ? estimate.work_lanes : undefined, allow: exact ? 0 : ROUNDED_NEED * (days ?? 1) };
  }), today, you);
  const shareCount = planned.length;
  /** The gift whose open measured section makes this one's shared date a floor: its own, else the first that gets its time before it. */
  const openAt = planned.findIndex(({ estimate }) => isOpen(estimate));
  const lines: SharedProjectLine[] = ordered.map(({ input, estimate, name, due }) => {
    const word = estimate.row_word;
    const rowsWord = (n: number) => (n === 1 ? word : `${word}s`);
    const need = needOf(estimate);
    const base = { project_id: input.project_id, name, due, due_text: `due ${wd(due)}`, finish: null, schedule: [] };
    if (due < today) {
      const past = daysBetween(due, today);
      return {
        ...base, state: "past_due", needed: null, given: null, rows: null, bar: null, minutes_text: null,
        rows_text: `${plural(estimate.rows_left, word)} left`,
        line: `${plural(past, "day")} past. No time is set aside for it until it has a new due date.`,
      };
    }
    // Pace fixes 3: this count is "from now"; today's target (set this morning) is the front's own number.
    const rowsText = (rows: number | null) => (rows === null ? (estimate.rows_left === 0 ? "Finishing" : "—") : `${rows} ${rowsWord(rows)} a day from now`);
    if (need === null) {
      const rows = estimate.rows_needed_per_day;
      return {
        ...base, state: "rows_only", needed: null, given: null, rows, bar: null, minutes_text: null,
        rows_text: rows === null ? `${plural(estimate.rows_left, word)} left` : rowsText(rows),
        line: "Rows only: no stitch counts or speed, so its time isn't in the minutes above.",
      };
    }
    if (you <= 0) {
      return {
        ...base, state: "no_time", needed: need, given: 0, rows: estimate.rows_needed_per_day, bar: 0, minutes_text: `${whole(need)} min`,
        rows_text: rowsText(estimate.rows_needed_per_day), line: `Needs ${whole(need)} min a day.`,
      };
    }
    const result = sim.get(input.project_id) as SimResult;
    const given = result.today;
    const slack = result.finish === null ? null : daysBetween(result.finish, due);
    // No finish is "short" only when the walk went past the due date; a walk that stopped before it proved nothing.
    const unproven = result.finish === null && result.checked_to < due;
    const state: SharedState = unproven ? "fits" : slack === null || slack < 0 ? "short" : slack <= TIGHT_DAYS ? "tight" : "fits";
    const fits = state !== "short";
    const rows = fits || given >= (simNeeds.get(input.project_id) as number) - 1e-9 ? estimate.rows_needed_per_day : estimate.walk_minutes ? rowsWithin(estimate.walk_minutes, given) : null;
    const speed = estimate.measured ? "your" : "plan";
    // Rule 8b: a measured section still open makes its date a floor, and nothing "fits" that isn't known.
    const own = isOpen(estimate), open = own || (openAt >= 0 && openAt < planned.findIndex((entry) => entry.input === input)), late = () => (result.finish ? ` Finish ${open ? "at least" : "about"} ${md(result.finish)}, ${open ? "at least " : ""}${plural(daysBetween(due, result.finish), "day")} late.` : "");
    const finishText = result.finish === null ? "" : ` · finish about ${md(result.finish)}`;
    let line: string;
    if (fits && open) {
      const tight = state === "tight" ? ` Tight: ${slack === 0 ? "on the due date" : `at most ${plural(slack as number, "day")} before the due date`}.` : "";
      line = `${result.finish === null ? "No date yet" : `At least ${md(result.finish)}`}${shareCount > 1 ? " with time shared" : ` at ${speed} speed`}${own ? ", open until it measures" : `: ${planned[openAt].name} comes first and is open until it measures`}.${tight}`;
    } else if (fits) {
      const tight = state === "tight" ? ` Tight: ${slack === 0 ? "on the due date" : `${plural(slack as number, "day")} before the due date`}.` : "";
      line = `${shareCount > 1 ? "Fits with time shared" : `Fits, at ${speed} speed`}${finishText}.${tight}`;
    } else if (given <= 1e-9) {
      line = `Short: no time left for it at ${whole(you)} min a day.${late()}`;
    } else {
      line = `Short: ${whole(given)} min a day left for it${rows !== null && estimate.walk_minutes ? `, about ${rows} ${rowsWord(rows)}` : ""}.${late()}`;
    }
    return {
      ...base, state, needed: need, given, rows, bar: need > 0 ? Math.min(1, given / need) : 1, finish: result.finish, schedule: result.schedule, ...(open ? { at_least: true } : {}),
      minutes_text: `${whole(need)} min`, rows_text: rowsText(estimate.rows_needed_per_day), line,
    };
  });

  const counted = lines.filter((line) => line.needed !== null);
  const anyOpen = counted.some((line) => line.at_least);
  const needed = counted.length ? counted.reduce((sum, line) => sum + (line.needed as number), 0) : null;
  const notCounted = lines.length - counted.length;
  const tiles: [EstimateTile, EstimateTile] = [
    {
      label: "Needed", value: needed === null ? "—" : whole(needed), unit: "min a day",
      sub: notCounted > 0 ? `for ${counted.length} of ${plural(lines.length, "project")}` : `for ${plural(counted.length, "project")}`,
    },
    { label: "You", value: whole(you), unit: "min a day", sub: span.days > 0 ? `over ${plural(span.days, "day")}` : onlyWait ? "only the timer's wait in 14 days" : "no sittings in 14 days" },
  ];

  // The warning: who gives way, and what plan speed would need.
  let warn: SharedTime["warn"] = null;
  const short = counted.filter((line) => line.state === "short");
  if (counted.length > 0 && you <= 0) {
    warn = { strong: onlyWait ? "Only the timer's wait on these projects in the last 14 days." : "No sittings on these projects in the last 14 days.", rest: " So far there is no time to share." };
  } else if (short.length > 0) {
    const fitting = counted.filter((line) => line.state === "fits" || line.state === "tight").map((line) => line.name);
    const n = counted.length;
    const strong = fitting.length === 0
      ? `At ${whole(you)} min a day there isn't time for ${n === 1 ? "it" : n === 2 ? "either" : "any of them"}.`
      : `At ${whole(you)} min a day there is time for ${listOf(fitting)}${counted.some((line) => line.state !== "short" && line.at_least) ? " so far" : ""}, but not ${allOf(n)}.`;
    const byId = new Map(ordered.map((entry) => [entry.input.project_id, entry.estimate]));
    const faster = counted.filter((line) => {
      const plan = byId.get(line.project_id)?.forecast.plan_cadence_minutes_per_day;
      return plan !== null && plan !== undefined && Math.round(plan) < Math.round(line.needed as number);
    });
    const alt = counted.reduce((sum, line) => {
      const plan = byId.get(line.project_id)?.forecast.plan_cadence_minutes_per_day;
      return sum + (faster.includes(line) ? (plan as number) : (line.needed as number));
    }, 0);
    const rest = faster.length > 0 && Math.round(alt) < Math.round(needed as number)
      ? ` If ${listOf(faster.map((line) => line.name))} ${faster.length === 1 ? "reaches its" : "reach their"} plan speed, ${n === 1 ? "it needs" : `${allOf(n)} need`} ${whole(alt)}.`
      : "";
    warn = { strong, rest };
  }

  // Good news, only when nothing is short: who gets how many minutes when (the plan the day-by-day walk found).
  let note: SharedTime["note"] = null;
  if (!warn && counted.length > 1) {
    const changing = counted.filter((line) => line.schedule.length > 1);
    if (changing.length > 0) {
      // Up to three runs; when there are more, the last one shown still ends on its date (never read as "from then on").
      const runs = (line: SharedProjectLine) => line.schedule.slice(0, 3).map((run, i, all) => {
        const more = line.schedule.length > all.length;
        const until = `until ${anyOpen ? "at least " : ""}${md(run.to)}`;
        return i === 0 ? `${whole(run.minutes)} min a day ${until}`
          : i < all.length - 1 || more ? `${whole(run.minutes)} ${until}` : `${whole(run.minutes)}`;
      }).join(", then ") + (line.schedule.length > 3 ? ", and so on" : "");
      note = { strong: anyOpen ? "With time shared: " : `${allOf(counted.length)[0].toUpperCase()}${allOf(counted.length).slice(1)} fit: `, rest: `${changing.map((line) => `${line.name} gets ${runs(line)}`).join("; ")}.` };
    }
  }
  // The header chip on this tab: the worst project state.
  const has = (state: SharedState) => lines.some((line) => line.state === state);
  const chip: SharedChip | null = has("past_due") ? { kind: "past_due", label: "Past due" }
    : has("short") ? { kind: "short", label: "Short" }
      : has("no_time") ? { kind: "none", label: onlyWait ? "No knitting time" : "No sittings" }
        : has("tight") ? { kind: "tight", label: "Tight" }
          : has("fits") && anyOpen ? { kind: "none", label: OPEN_CHIP.label }
            : has("fits") ? { kind: "fits", label: "Fits" } : null;

  const facts: SharedFact[] = [{
    key: "order", label: "Order", strong: "Soonest due first",
    small: `Its ${ordered.length > 0 && ordered.every(({ estimate }) => estimate.row_word === "round") ? "rounds" : "rows"} come first. The rest goes to the next one.${tie ? " Same due date: the smaller one first." : ""}${lines.some((line) => line.state === "past_due") ? " Past due projects get no time until they have a new due date." : ""}`,
  }];
  const notReady = ordered.filter(({ estimate }) => !estimate.forecast.finish_ready);
  if (counted.length > 0 && you > 0) {
    facts.push({
      key: "finish", label: "Finish", strong: `With time shared, at ${whole(you)} min a day`,
      small: `Each date is when its work runs out if all your time goes in this order. This project's own date comes from its own sittings.${notReady.length > 0 ? ` ${listOf(notReady.map((entry) => entry.name))} ${notReady.length === 1 ? "doesn't" : "don't"} have ${MIN_SITTINGS_WITH_ROWS_FOR_FINISH} sittings with rows on ${MIN_DAYS_WITH_ROWS_FOR_FINISH} different days yet, so ${notReady.length === 1 ? "its" : "their"} speed is the plan's.` : ""}`,
    });
  }

  return {
    today, counted: counted.length, needed_minutes_per_day: needed === null ? null : round(needed, 1),
    you_minutes_per_day: round(you, 1), you_days: span.days, tiles, warn, note, chip, projects: lines, facts, left_out: leftOutText,
    empty: lines.length === 0 ? "No open craft project has a due date, so there is no time to share." : null,
  };
}

/**
 * Pace fixes 5: the This project tab's Finish fact when the project shares time with another: its own date stays
 * ("About Fri, Dec 18 at this project's pace") and the shared date is added ("About Tue, Dec 22 with time shared").
 * Facts come back unchanged when the project isn't shared (alone, or no shared time read yet). `untilMeasures`
 * (084): the project has a measured section still open, so the shared date reads "At least" too (as it does after such a gift).
 */
export function finishFactWithShared(facts: EstimateFact[], shared: SharedTime | "failed" | null, projectId: string, untilMeasures = false): EstimateFact[] {
  if (!shared || shared === "failed" || shared.counted < 2) return facts;
  const line = shared.projects.find((project) => project.project_id === projectId);
  if (!line || line.needed === null || line.state === "no_time") return facts;
  const wd = (date: string) => `${weekdayDate(date)}${date.slice(0, 4) === shared.today.slice(0, 4) ? "" : `, ${date.slice(0, 4)}`}`;
  const withShared = line.finish === null ? (line.state === "short" ? "No date with time shared (it doesn't finish within the plan)." : "No date with time shared (too far out to work out).") : `${untilMeasures || line.at_least ? "At least" : "About"} ${wd(line.finish)} with time shared`
    + `${line.state === "short" ? ` (${plural(daysBetween(line.due, line.finish), "day")} late)` : line.state === "tight" && line.finish === line.due ? " (the due date)" : ""}.`;
  return facts.map((fact) => {
    if (fact.key !== "finish") return fact;
    // 084 (rule 8b): a measured section still open makes every finish date "at least".
    const own = /^(About|At least) /.test(fact.strong) ? `${fact.strong} at this project's pace` : fact.strong;
    return { ...fact, strong: own, small: `${fact.small} ${withShared}`.trim() };
  });
}
