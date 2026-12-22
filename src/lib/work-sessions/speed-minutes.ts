/**
 * Craft slice 3 (Brent, 12/22): a sitting the timer ended at the break time holds the wait after the last tap (up to the
 * whole break). That wait stays in the day's minutes but not in speed, until he taps Add back. Pure; the service reads
 * the sittings, the taps and the Add backs.
 */
export interface TimedSitting { minutes: number; started_at: string | null; ended_at: string | null }

/**
 * The minutes speed counts of such a sitting: up to its last tap, as a pause at that tap would have saved them (whole
 * minutes, at least 1, never more than the sitting has, so Adjust time still holds). `taps`: the project's taps, in ms.
 * No tap in it: all of it is the wait, 0. Null when that can't be told (no times; or rounds in it, but no tap of theirs
 * left): the sitting then counts as it is.
 */
export function minutesToLastTap(sitting: TimedSitting, taps: readonly number[], hasRounds: boolean): number | null {
  const end = sitting.ended_at ? Date.parse(sitting.ended_at) : NaN;
  const start = sitting.started_at ? Date.parse(sitting.started_at) : end - sitting.minutes * 60_000;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const last = taps.reduce((latest, tap) => (tap >= start && tap <= end && tap > latest ? tap : latest), -Infinity);
  if (last === -Infinity) return hasRounds ? null : 0;
  return Math.min(sitting.minutes, Math.max(1, Math.round((last - start) / 60_000)));
}
