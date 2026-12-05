/**
 * Ravelry 2a: a pattern's yardage as a range. Pure and browser-safe (the card, the import and the read tools share it).
 * Ravelry gives `yardage` (the low end), `yardage_max` (the top) and a free-text `yardage_description`
 * ("437 - 722 yards"). Baseline stores the top in craft_yarns.yards_needed (as 1/4 did) and, since migration 078, the
 * low end in craft_yarns.yards_needed_min, only when it is a real range (low < top).
 */
type Json = Record<string, unknown>;
const num = (value: unknown) => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const amount = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** "437–722 yd" when both exist and differ, "722 yd" with one number, null with none. */
export function yardageRangeText(min: number | null | undefined, max: number | null | undefined): string | null {
  const lo = typeof min === "number" && Number.isFinite(min) ? min : null;
  const hi = typeof max === "number" && Number.isFinite(max) ? max : null;
  if (lo !== null && hi !== null && lo < hi) return `${amount(lo)}–${amount(hi)} yd`;
  const one = hi ?? lo;
  return one === null ? null : `${amount(one)} yd`;
}

/** The card's words: "pattern needs 437–722 yd", or one number, or null. */
export function patternNeedsText(min: number | null | undefined, max: number | null | undefined): string | null {
  const text = yardageRangeText(min, max);
  return text ? `pattern needs ${text}` : null;
}

/** A range written in the text: "437 - 722 yards", "200 to 300 yds" (yards only; never a lone number). */
function textRange(text: unknown): { min: number; max: number } | null {
  if (typeof text !== "string") return null;
  const m = text.replace(/(\d),(\d{3})/g, "$1$2").match(/(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*(?:yards?|yds?)\b/i);
  if (!m) return null;
  const min = Number(m[1]), max = Number(m[2]);
  return min > 0 && min < max && max < 100_000 ? { min, max } : null;
}

/**
 * The pattern's low end, ONLY when it is a real range: `yardage` below `yardage_max`, else a "200 – 300 yards" range in
 * the text. One number (or two equal ones) → null, so the card shows that one number.
 */
export function patternYardsMin(pattern: Json | null): number | null {
  if (!pattern) return null;
  const min = num(pattern.yardage), max = num(pattern.yardage_max);
  if (min !== null && max !== null) return min < max ? min : null;
  if (min !== null || max !== null) return null;
  return textRange(pattern.yardage_description)?.min ?? null;
}
