/**
 * Craft: "7 rounds to go today, about 35 min", the counter's line about this project's day. Words only: every number is
 * `buildCraftEstimate`'s (the estimate the screen has already read), nothing is counted here.
 */
import { minutesText } from "@/lib/craft/actions";
import type { CraftEstimate } from "@/lib/craft/estimate";

export interface TodayLine { text: string; /** 0 to 1: how much of today's target is done. Null = no target, no bar. */ bar: number | null }

export function todayLine(estimate: CraftEstimate | null, today: string): TodayLine | null {
  // Not read yet, or yesterday's; no due date is no target; a piece with no rows has nothing to say.
  if (!estimate || estimate.today !== today || !estimate.target_date || estimate.parts.length === 0) return null;
  const { front, target_date: due, rows_left: left, rows_to_go_today: toGo, minutes_to_go_today: minutes, today_target: target, row_word: word } = estimate;
  // All ticked: finishing if some is left ("Every round is ticked; about 30 min of finishing left."). Due today or past: what is left in all.
  if (left === 0 || due <= today) return { text: front.line, bar: null };
  if (!target || target.rows === 0) return null;
  if (toGo === 0) return { text: "Done for today", bar: front.bar };
  // A measured section still open: what is left is a floor, and so is each day's share of it.
  const floor = estimate.until_measures?.length ? "At least " : "";
  return { text: `${floor}${toGo} ${toGo === 1 ? word : `${word}s`} to go today${minutes === null ? "" : `, about ${minutesText(Math.max(1, minutes))}`}`, bar: front.bar };
}
