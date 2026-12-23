/**
 * Craft slice 1 (migration 084, follow-up 3): one label reader for the counter. The same rule as the database's
 * craft_counter_label and craft_reach_words: "Row", "Rnd" or "Round" in any case, white space (JavaScript's \s plus the
 * zero-width spaces U+200B–U+200D and U+2060), ASCII digits, then a character that is not [0-9A-Za-z_] (or the end).
 * A dash, "to", "and", a comma or a decimal after the number makes it a range. The setup planner keeps its own stricter
 * rule (spaces and tabs only; anything else is a near miss): that one decides what becomes a counted row at all.
 */
export const LABEL_WS = "\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200d\\u2028\\u2029\\u202f\\u205f\\u2060\\u3000\\ufeff";
/** Range marks: ASCII hyphen, the Unicode dashes and minus, wave and swung dashes, small and fullwidth forms, ~ / & , +. */
export const LABEL_DASHES = "\\-\\u2010-\\u2015\\u2053\\u2212\\u301c\\ufe58\\ufe63\\uff0d\\uff5e~/&,+";
/** What may sit between a label and its words: a middle dot, a colon or a dash. */
export const LABEL_SEPARATORS = "\\u00b7:\\-\\u2010-\\u2015\\u2053\\u2212\\u301c\\ufe58\\ufe63\\uff0d";

const HEAD = new RegExp(`^((?:Row|Rnd|Round)[${LABEL_WS}]+)([0-9]+)(?![0-9A-Za-z_])`, "i");
const RANGED = new RegExp(`^(?:[${LABEL_WS}]*(?:[${LABEL_DASHES}]|(?:to|through|thru|and)(?![0-9A-Za-z_]))[${LABEL_WS}]*[0-9]|\\.[0-9])`, "i");
const RANGE_TAIL = new RegExp(`^[${LABEL_WS}]*(?:[${LABEL_DASHES}]|(?:to|through|thru|and)(?![0-9A-Za-z_]))[${LABEL_WS}]*[0-9]+(?:\\.[0-9]+)?|^\\.[0-9]+`, "i");
const EST_SEP = new RegExp(`^(?:[${LABEL_WS}]+\\(est\\.\\))?[${LABEL_WS}]*(?:[${LABEL_SEPARATORS}][${LABEL_WS}]*)?`, "i");
const EST_AFTER = new RegExp(`^[${LABEL_WS}]+\\(est\\.\\)`, "i");
const WS_RUN = new RegExp(`[${LABEL_WS}]+`, "g");
const EDGES = new RegExp(`^[${LABEL_WS}]+|[${LABEL_WS}]+$`, "g");

export interface CraftLabel {
  /** The label word as written ("Rnd"). */
  word: string;
  /** The number. */
  n: number;
  /** Everything after the number, as written. */
  rest: string;
  /** A range or a fraction follows ("Rnd 4–6"). */
  ranged: boolean;
  /** "(est.)" right after the label. */
  est: boolean;
}

/** The row's leading label, or null (the same answer as craft_counter_label). */
export function readCraftLabel(text: string | null | undefined): CraftLabel | null {
  const m = (text ?? "").match(HEAD);
  if (!m) return null;
  const rest = (text ?? "").slice(m[0].length);
  return { word: m[1].replace(WS_RUN, ""), n: Number(m[2]), rest, ranged: RANGED.test(rest), est: EST_AFTER.test(rest) };
}

/** The row's words after its label (a leading range too), "(est.)" and the separator, as written and trimmed. */
export function craftLabelDescription(text: string | null | undefined): string {
  const label = readCraftLabel(text);
  if (!label) return (text ?? "").replace(EDGES, "");
  const rest = label.ranged ? label.rest.replace(RANGE_TAIL, "") : label.rest;
  return rest.replace(EST_SEP, "").replace(EDGES, "");
}

/** The words that decide "the same instructions" (craft_reach_words): no label, no "(est.)", no case, no white space. */
export function craftLabelWords(text: string | null | undefined): string {
  const label = readCraftLabel(text);
  const words = label ? (label.ranged ? label.rest.replace(RANGE_TAIL, "") : label.rest).replace(EST_SEP, "") : (text ?? "");
  return words.replace(/\(est\.\)/gi, "").replace(WS_RUN, "").toLowerCase();
}

/** A plain step's words as the counter says them: without the pattern's "Check:" in front (rule 11). */
export function stepWords(text: string): string {
  const rest = text.replace(/^\s*check:\s*/i, "");
  return rest === text ? text : rest.charAt(0).toUpperCase() + rest.slice(1);
}
