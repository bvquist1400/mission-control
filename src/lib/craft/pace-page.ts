/**
 * Craft slice 3: the Pace page (`?view=pace`): every gift side by side, the speeds and today's bar. Pure: no database, no
 * React. It works nothing out about the knitting: every number is `buildCraftEstimate`'s or `buildSharedTime`'s, and a card's
 * line about today is `todayLine`'s, the counter's own. What isn't known says so ("No date yet"), and with a measured
 * section still open every "left", "needed" and "forecast" is a floor ("At least").
 */
import { formatWorkType, daysBetween, UNTYPED_WORK_TYPE } from "@/lib/pace";
import type { CraftProjectOption } from "@/lib/craft";
import { minutesText } from "@/lib/craft/actions";
import { isOpen, knitAndDayText, knitOn, monthDay, type CraftEstimate } from "@/lib/craft/estimate";
import type { CraftPaceEntry } from "@/lib/craft/pace-service";
import type { SharedProjectLine, SharedTime } from "@/lib/craft/shared";
import { DONE_TODAY, roundGoalMet, todayLine } from "@/lib/craft/today-line";

export interface GiftStat { key: "left" | "need" | "forecast" | "gift"; label: string; value: string; small: string | null }
export interface GiftCard {
  project_id: string;
  name: string;
  /** Where the knitting is: "Hand", or "Mitten 2 · Hand" on a project of several pieces; "Finishing" once every round is ticked. */
  section: string | null;
  /** "34 min knit · 48 min goal" (the need set this morning); "12 min today" when there is no such need. With a wait in the day: "20 min knit · 48 min goal · 65 min total". */
  today: string;
  bar: number | null;
  /** The counter's own line: "7 rounds to go today, about 35 min". Its "Done for today" reads "Today's round goal met" while the minutes above it are under their need. */
  line: string | null;
  stats: GiftStat[];
  /** With time shared: "Fits with time shared.", "Short: 53 min a day left for it, about 6 rounds." Its date is in the details. */
  shared: string;
  /** "Hand: at least 1 more round, until it measures". */
  until: string[];
}
export interface StitchSpeed { key: string; label: string; project: string | null; value: string; basis: string }
export interface TodayShare { project_id: string; name: string; minutes: number; /** Its colour, the same on its card. */ tone: number }
export interface PacePageModel {
  /** Minutes today across every craft project, gift or not. */
  minutes_today: number;
  /** Those knitted: less than `minutes_today` when some of it is the wait before the timer stopped. The bars count these. */
  knit_today: number;
  /** "85 min": the cards' needs added up, the gift goals. Null when no gift has one. */
  target: { minutes: number; text: string } | null;
  gifts: GiftCard[];
  speeds: StitchSpeed[];
  /** Projects whose pace could not be read: named, never left out in silence. */
  unread: string | null;
  /** `shares` split today's knitting by project; `left` is about the gift goals, each on its own: a full bar says nothing about them. */
  today: { shares: TodayShare[]; left: string | null };
}

/** How many colours the cards and today's bar go through. */
export const TONES = 5;
const whole = (minutes: number) => (minutes > 0 ? Math.max(1, Math.round(minutes)) : 0);
const day = (date: string, today: string) => `${monthDay(date)}${date.slice(0, 4) === today.slice(0, 4) ? "" : `, ${date.slice(0, 4)}`}`;
/** One day's minutes: all of them, and those knitted (without the wait before the timer stopped), which the bars and what is left go by. */
function minutesOn(estimate: CraftEstimate, date: string): { knit: number; all: number } {
  const day = estimate.sitting_days.find((entry) => entry.date === date);
  return day ? { knit: knitOn(day), all: day.minutes } : { knit: 0, all: 0 };
}

/** A card's forecast: the project's own date, as the Finish fact in its details gives it. */
function forecastOf(estimate: CraftEstimate, today: string): Pick<GiftStat, "value" | "small"> {
  const { date, far_late: far } = estimate.finish;
  if (far) return { value: "Over a month late", small: null };
  if (!date || !estimate.finish.ready) return { value: "No date yet", small: null };
  const late = estimate.target_date ? daysBetween(estimate.target_date, date) : 0;
  return { value: `${isOpen(estimate) ? "At least " : ""}${day(date, today)}`, small: late > 0 ? `${isOpen(estimate) ? "at least " : ""}${late} ${late === 1 ? "day" : "days"} late` : null };
}

function giftOf(line: SharedProjectLine, estimate: CraftEstimate, section: string | null, today: string): GiftCard {
  const { row_word: word, rows_left: rows } = estimate, rounds = (n: number) => `${n} ${n === 1 ? word : `${word}s`}`;
  const floor = isOpen(estimate) ? "At least " : "", past = daysBetween(line.due, today);
  const { knit, all } = minutesOn(estimate, today), need = estimate.today_need_minutes;
  const needed = estimate.forecast.needed_minutes_per_day, perDay = estimate.rows_needed_per_day, priced = estimate.mode !== "rows";
  const left = priced && estimate.work_left_minutes !== null ? minutesText(Math.max(1, estimate.work_left_minutes)) : rounds(rows);
  const daily: Pick<GiftStat, "value" | "small"> = past > 0 ? { value: "No days left", small: null }
    : needed === null || !priced ? { value: perDay === null ? "Not known" : `${floor}${rounds(perDay)}`, small: perDay === null ? null : "from now" }
      : { value: `${floor}${minutesText(whole(needed))}`, small: perDay ? `${rounds(perDay)} a day from now` : "from now" };
  const own = todayLine(estimate, today);
  return {
    project_id: line.project_id, name: line.name, section: rows === 0 ? "Finishing" : section,
    today: need !== null && need > 0 ? `${knit} min knit · ${isOpen(estimate) ? "at least " : ""}${whole(need)} min goal${knit < all ? ` · ${all} min total` : ""}`
      : knit < all ? knitAndDayText(knit, all) : `${minutesText(all)} today`,
    bar: need !== null && need > 0 ? Math.min(1, knit / whole(need)) : null,
    line: own?.text === DONE_TODAY && need !== null && knit < whole(need) ? roundGoalMet(word, all > 0) : own?.text ?? null,
    stats: [
      { key: "left", label: priced ? "Time left" : "Left", value: `${floor}${left}`, small: priced && rows > 0 ? rounds(rows) : null },
      { key: "need", label: "Daily pace needed", ...daily },
      { key: "forecast", label: "At your pace", ...forecastOf(estimate, today) },
      { key: "gift", label: "Gift date", value: day(line.due, today), small: past > 0 ? `${past} ${past === 1 ? "day" : "days"} past` : past === 0 ? "today" : null },
    ],
    // Today's share can be under its need though it fits (it gets more once another gift is done); a short one's line says it.
    shared: `${line.line}${line.state !== "short" && line.given !== null && line.needed !== null && whole(line.given) < whole(line.needed) && line.given > 0 ? ` Gets ${whole(line.given)} of ${whole(line.needed)} min a day for now.` : ""}`,
    until: estimate.until_measures ?? [],
  };
}

export function buildPacePage(entries: readonly CraftPaceEntry[], shared: SharedTime, places: ReadonlyMap<string, Pick<CraftProjectOption, "section" | "piece"> & { name?: string }>): PacePageModel {
  const { today } = shared;
  const byId = new Map(entries.flatMap((entry) => (entry.estimate ? [[entry.project_id, { name: entry.name?.trim() || "A craft project", estimate: entry.estimate }] as const] : [])));
  const gifts = shared.projects.flatMap((line) => {
    const place = places.get(line.project_id), estimate = byId.get(line.project_id)?.estimate;
    return estimate ? [giftOf(line, estimate, place?.section ? [place.piece, place.section].filter((name, i, all) => name && all.indexOf(name) === i).join(" · ") : null, today)] : [];
  });

  // The gifts in their order, then any other project knitted today: a colour each.
  const order = [...gifts.map((gift) => gift.project_id), ...[...byId.keys()].filter((id) => !gifts.some((gift) => gift.project_id === id))];
  const shares = order.map((id, i) => ({ project_id: id, name: byId.get(id)!.name, minutes: minutesOn(byId.get(id)!.estimate, today).knit, tone: i % TONES })).filter((share) => share.minutes > 0);
  const knit = shares.reduce((sum, share) => sum + share.minutes, 0), minutes = order.reduce((sum, id) => sum + minutesOn(byId.get(id)!.estimate, today).all, 0);
  const needing = gifts.map((gift) => byId.get(gift.project_id)!.estimate).filter((estimate) => (estimate.today_need_minutes ?? 0) > 0);
  const target = needing.reduce((sum, estimate) => sum + whole(estimate.today_need_minutes!), 0);
  const floor = needing.some(isOpen);
  // Each gift's own shortfall: more time on one (or on something else) doesn't make up for another.
  const left = needing.reduce((sum, estimate) => sum + Math.max(0, whole(estimate.today_need_minutes!) - minutesOn(estimate, today).knit), 0);

  // A stitch on two projects has a speed on each; then each says whose it is.
  const measured = order.flatMap((id) => { const { name, estimate } = byId.get(id)!; return estimate.chip.kind === "done" ? [] : estimate.speeds.map((speed) => ({ ...speed, id, name })); });
  const speeds = measured.map((speed) => ({
    key: `${speed.id}:${speed.work_type}:${speed.sample}`, label: speed.work_type === UNTYPED_WORK_TYPE ? "No stitch type" : formatWorkType(speed.work_type),
    project: measured.some((other) => other.id !== speed.id) ? speed.name : null,
    value: `${speed.seconds_per_unit.toFixed(1)} s a ${speed.unit}`,
    basis: `from ${speed.n_sessions} ${speed.n_sessions === 1 ? "sitting" : "sittings"}${speed.sample ? " on the swatch" : ""}`,
  })).sort((a, b) => a.label.localeCompare(b.label));

  const missing = entries.filter((entry) => entry.error).map((entry) => entry.name ?? places.get(entry.project_id)?.name ?? "a craft project");
  return {
    unread: missing.length ? `Couldn't be read just now, so not counted here: ${missing.join(", ")}.` : null,
    minutes_today: minutes, knit_today: knit, target: target > 0 ? { minutes: target, text: `${floor ? "at least " : ""}${minutesText(target)}` } : null, gifts, speeds,
    today: { shares, left: target === 0 ? null : left > 0 ? `${floor ? "At least " : ""}${minutesText(left)} left across gift goals` : "Today's minutes are done across gift goals" },
  };
}
