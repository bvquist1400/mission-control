import { useEffect, useState } from "react";
import type { CraftEstimate } from "@/lib/craft/estimate";
import { DONE_TODAY, todayLine, wentBack, type DayMark, type TodayLine } from "@/lib/craft/today-line";

/** How long the last line may stay while the new number is read, so it doesn't blink on every Next. */
export const OLD_LINE_MS = 1500;

/**
 * Today's line on the counter. After a write the old line stays for at most OLD_LINE_MS, counted from the first write its
 * estimate is behind (more taps don't start it again); then its place is empty until a new estimate is in. It is empty at
 * once after a read that failed, and when "Done for today" is no longer sure (an Undo, a minus). A line that has gone
 * never comes back: only a read that succeeds (a new estimate) ends that.
 */
export function useTodayLine({ estimate, fresh, failed }: { estimate: CraftEstimate | null; fresh: boolean; failed: boolean }, today: string, mark: DayMark): TodayLine | null {
  /** The place on the screen when this estimate was its own. */
  const [read, setRead] = useState<{ estimate: CraftEstimate; mark: DayMark } | null>(null);
  const [gone, setGone] = useState<CraftEstimate | null>(null);
  const line = todayLine(estimate, today);
  if (fresh && estimate && read?.estimate !== estimate) setRead({ estimate, mark });
  const undone = !fresh && line?.text === DONE_TODAY && (read?.estimate !== estimate || wentBack(read!.mark, mark));
  const empty = !fresh && (failed || undone || gone === estimate);
  if (empty && gone !== estimate) setGone(estimate);
  useEffect(() => {
    if (fresh || !estimate) return;
    const id = setTimeout(() => setGone(estimate), OLD_LINE_MS);
    return () => clearTimeout(id);
  }, [fresh, estimate]);
  return empty ? null : line;
}
