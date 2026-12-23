/**
 * Craft slice 2: the needles beside the stitches, and the needle change on the cue ("Next · Body / Switch to 4 mm
 * needles."). Pure and browser-safe. Baseline stores no needle size per section, only the project's free needles line
 * (craft_projects.gear) and the pattern's own words ("Switch to 4 mm needles", on a round or as a plain step). So:
 *
 * - The size shown is the last change the pattern names at or before the current place in this piece; with none, the one
 *   size in the needles line; else the needles line as it was typed. It is never guessed.
 */

/** A needle change the pattern names: the round it comes with or before, and the size it says (null: "the larger needles"). */
export interface NeedleChange { part_id: string; row: number; size: string | null }

const MM = String.raw`\d+(?:\.\d+)?\s*mm`, US = String.raw`(?:US|size)\s*#?\d+(?:\.\d+)?`;
const SIZE = new RegExp(String.raw`${US}(?:\s*\(\s*${MM}\s*\))?|${MM}(?:\s*\(\s*${US}\s*\))?`, "gi");
/** "switch to …", "change to …", up to the end of the sentence (a decimal point is not an end). */
const CHANGE = /\b(?:switch|change|go|move)\b(?:[^.;]|\.(?=\d)){0,40}?\bto\b\s*((?:[^.;,]|\.(?=\d)){1,60})/i;
const TOOL = /\b(?:needles?|hooks?|dpns?|circulars?)\b/i;

const tidy = (size: string) => size.replace(/\s+/g, " ").replace(/(\d)\s*mm/gi, "$1 mm").replace(/\(\s+|\s+\)/g, (m) => m.trim()).trim();
const sizesIn = (text: string) => [...new Set([...text.matchAll(SIZE)].map((match) => tidy(match[0])))];

/** The needle change a round's or a step's words name, or null ("switch to colour B" is not one). */
export function needleChangeIn(text: string | null | undefined): { size: string | null } | null {
  const to = text?.match(CHANGE)?.[1];
  if (!to) return null;
  const size = sizesIn(to)[0] ?? null;
  return size || TOOL.test(to) ? { size } : null;
}

/** What the craft is worked with: "hook" for crochet, "needles" for everything else. */
export const toolWord = (craft: string | null | undefined) => (craft === "crochet" ? "hook" : "needles");

/** "Switch to 4 mm needles." / "Switch to the 5 mm hook." */
export const switchText = (size: string, craft?: string | null) => (craft === "crochet" ? `Switch to the ${size} hook.` : `Switch to ${size} needles.`);

/** "3.5 mm needles" for the place, "5 mm hook", or the needles line as typed when it names no single size; null with nothing to say. */
export function needlesNow(changes: readonly NeedleChange[], gear: string | null, craft: string | null, place: { part_id: string; row: number } | null): string | null {
  const last = place ? changes.filter((change) => change.part_id === place.part_id && change.row <= place.row).sort((a, b) => b.row - a.row)[0] : undefined;
  if (last?.size) return `${last.size} ${toolWord(craft)}`;
  const line = gear?.replace(/\s+/g, " ").trim() || null;
  if (!line) return null;
  const sizes = sizesIn(line);
  // A change with no size ("the larger needles") makes the one size in the line unsure: show the line whole.
  return sizes.length === 1 && !last ? `${sizes[0]} ${toolWord(craft)}` : line;
}
