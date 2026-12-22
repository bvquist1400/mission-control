/** Craft slice 3 (rule 6): the timer's break time in words. Pure; the times are 084's (`craft_break_minutes`). */
import { minutesText } from "@/lib/craft/actions";

/** 0 = only when he pauses. */
export const BREAK_CHOICES: readonly number[] = [30, 45, 60, 90, 0];
/** 084's default when none is set. */
export const craftBreak = (craft: string) => (craft === "crochet" ? 60 : 45);
export const breakLabel = (minutes: number) => (minutes === 0 ? "Only when I pause" : `${minutes} minutes`);
/** What the server would use on the round he is on (0 = never). */
export interface BreakNow { minutes_now: number }
/** A break is never under three times his usual time for a round here: said only when that makes it longer than the one chosen. */
export const longerText = ({ minutes_now: now }: BreakNow, set: number) =>
  (set > 0 && now > set ? `Slow rounds get longer: here it waits ${minutesText(now)}, three times your usual round.` : null);
