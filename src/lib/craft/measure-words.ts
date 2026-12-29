/**
 * Craft slice 4: the words that say how long a section goes ("foot 8 in from back of heel"), and the section's SAVED
 * length in them. Pure and browser-safe. These words are knitted from, so a number is replaced only when the words hold
 * exactly one complete length and nothing that could be read as another size; when they are unclear, the saved length is
 * said by itself and the words stay beside it exactly as written.
 */

/** The measuring step's words on the cue: "Check: hand 3 in above the thumb gap?" → "hand 3 in above the thumb gap". */
export function measureWords(text: string): string {
  return text.replace(/^[\s]*check:[\s]*/i, "").replace(/[\s?]+$/, "").trim();
}
/** The cue's bold part: the measurement itself ("3 in", "2½ in", 3”), else the whole step. */
export function measureTarget(text: string): string {
  const m = text.match(/[0-9½¼¾⅓⅔⅛⅜⅝⅞](?:[.,/0-9½¼¾⅓⅔⅛⅜⅝⅞]|[ \t]+[0-9]+\/[0-9]+)*[ \t]*(?:inches|inch|cm|mm|["”″]|in(?![A-Za-z]))/i);
  return m ? m[0].trim() : measureWords(text);
}
/** The words after the measurement ("above the thumb gap"), or "" when it is the whole step. */
export function measureRest(text: string): string {
  const words = measureWords(text);
  const target = measureTarget(text);
  const at = words.indexOf(target);
  if (at < 0) return "";
  return words.slice(at + target.length).trim();
}
const LENGTH = /(?:[0-9]+(?:\.[0-9]+)?[ \t]*(?:-|–|to)[ \t]*)?[0-9½¼¾⅓⅔⅛⅜⅝⅞](?:[.,/0-9½¼¾⅓⅔⅛⅜⅝⅞]|[ \t]+[0-9]+\/[0-9]+)*[ \t]*(?:inches|inch|cm|mm|["”″]|in(?![A-Za-z]))/i;
/** Whether the words name a length ("8 in"). */
export const hasLength = (text: string) => LENGTH.test(text);

type Unit = "in" | "cm";
/** The number written: "2 1/2", "2-1/2", "2½" and "2.5" are 2.5. */
const valueOf = (written: string) => (written.replace(/[¼-¾⅐-⅞]/g, (sign) => ` ${sign.normalize("NFKC")}`).replace(/[⁄∕]/g, "/").match(/[0-9]+\/[0-9]+|[0-9]*[.,]?[0-9]+/g) ?? [])
  .reduce((sum, part) => { const [over, under] = part.split("/"); return sum + (under ? Number(over) / Number(under) : Number(part.replace(",", "."))); }, 0);
const equal = (a: number, b: number) => Math.abs(a - b) < 1e-9;

// ── The one complete length ──────────────────────────────────────────────────
const FRACTION = "[0-9]+[/⁄∕][0-9]+";
const NUMBER = `(?:${FRACTION}|[¼-¾⅐-⅞]|(?:[0-9]+(?:[.,][0-9]+)?|\\.[0-9]+)(?:\\s*[¼-¾⅐-⅞]|(?:\\s+|[-‑])${FRACTION})?)`;
/** Every number in the words, a range ("2 1/2–3 1/2", "6 to 8") as one. */
const SPANS = new RegExp(`(${NUMBER})(?:(?:\\s*[-‑–—−]\\s*|\\s+to\\s+)(${NUMBER}))?`, "gi");
const UNIT = /^\s*[-‑]?\s*(inches|inch|ins?|cms?|centimet(?:er|re)s?|["”″]|''|’’)(?![A-Za-z0-9])/i;
/** After a length: words that leave it one. "the 60 in pattern" is stitches; "8 in ribbing" could be either and "2 cm band" is a band's size, so they are unclear. */
const INCHES_NEXT = /^\.?\s*(?:$|[^\sA-Za-z0-9]|(?:long|length|tall|high|height|wide|width|deep|depth|from|above|below|past|beyond|under|over|of|overall|altogether|measured|measuring|when|after|around|across|or|and|at|then|to|up|down|along|on|in|with|as|is|unstretched|stretched|blocked|if|straight|square|until|between|including|inside)\b)/i;
const STITCHES_BEFORE = /\b(?:the|all|these|those|remaining|rem)\s+$/i;
const STITCHES_NEXT = /^\s+(?:pattern|patt|the|rib|ribbing|stockinette|stocking|garter|seed|moss|lace|established|each|every|rounds?|rows?|rnds?)\b/i;
/** A length that is not how long the section is ("every 2 in", "2 in less than"), or not all of it ("8 or 9 in", "8 and 1/2 in"). */
const NOT_BEFORE = /(?:\b(?:every|each|per|first|last|next|within|less|minus|plus|another|rows?|rounds?|rnds?|chart|step|size|no\.?)|[=<>≤≥+*/±#]|[0-9¼-¾⅐-⅞]\s*(?:or|and|to|[&x×,–—−‑-])?)$/i;
const NOT_AFTER = /^\.?\s*(?:(?:less|short|shorter|shy|before|away|apart|per|by|extra|more|than|larger|smaller|wider|longer|bigger|of\s+ease|ease)\b|and\s+(?:an?\s+|one[\s-]+)?(?:half|quarter)\b)/i;
/** Numbers that are plainly counts or names, beside a length: "60 stitches", "k2, p2", "rows 1–4", "2nd", "2x2 rib". */
const COUNT_AFTER = /^(?:(?:st|nd|rd|th)\b|[\s-]*(?:(?!(?:mm|cm|in|m|ft|feet|yds?|yards?|until|to|for|and|or|then|from|with|at|on)\b)[a-z]+\s+)?(?:sts?|stitch(?:es)?|rnds?|rounds?|rows?|reps?|repeats?|times|ridges?)\b|\s*[x×]\s*[0-9]+\s*rib)/i;
const COUNT_BEFORE = /(?:[A-Za-z]|\b(?:cast on|bind off|k|p|knit|purl|sl|slip|co|bo|yo|ch|chain|sc|dc|hdc|tr|dec|inc|decrease|increase|rows?|rounds?|rnds?|chart|step|section|sleeve|sock|mitten|glove|cuff|piece|side|panel|part)\s+)$/i;
/** "8-inch tail" sizes something else: with a hyphen only "2-1/2-inch long", ending the words, is a length. */
const HYPHEN = /^\s*[-‑]/, HYPHEN_NEXT = /^\s+long[\s.?]*$/i;
/** With a length, it could be theirs ("a tail of 8 inches"). */
const STRANDS = /\b(?:tails?|cables?|cords?|chains?)\b/i;
/** Needles, hooks and gauge: the words name another size. */
const TOOLS = /\b(?:needles?|circulars?|circs?|dpns?|hooks?|gauge|tension|swatch)\b|\b(?:US|UK|size)\s*#?[0-9]|\b(?:sts?|stitch(?:es)?|rows?|rounds?|rnds?)\s*(?:per\b|\/)|=/i;
/** A measurement whose number isn't written as one ("eight inches", "6 feet", "half an inch"). */
const OTHER_UNITS = /\b(?:inch(?:es)?|cms?|centimet\w*|mm|millimet\w*|feet|ft|yards?|yds?|meters?|metres?)\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|quarter)\s+in\b/i;

interface Found { start: number; end: number; value: number; range: boolean; unit: Unit }
/** `one`: the only complete length in the words, when nothing else could be meant. `none`: no measurement of any kind. */
function readLengths(words: string): { one: Found | null; none: boolean } {
  const lengths: Found[] = [];
  let unclear = TOOLS.test(words) && /[0-9]/.test(words), stitchesIn = false;
  for (const span of words.matchAll(SPANS)) {
    const start = span.index, before = words.slice(0, start), after = words.slice(start + span[0].length);
    const unit = UNIT.exec(after);
    if (!unit) {
      const rib = /[0-9]\s*[x×]\s*$/.test(before) && /^\s*rib/i.test(after);
      if (!COUNT_AFTER.test(after) && !COUNT_BEFORE.test(before) && !rib) unclear = true;
      continue;
    }
    // "8 in. band": the period is the unit's when a small letter follows.
    const next = after.slice(unit[0].length).replace(/^\.(?=\s+[a-z])/, ""), short = /^in$/i.test(unit[1]);
    if (short && /^[0-9]+$/.test(span[0]) && STITCHES_BEFORE.test(before) && STITCHES_NEXT.test(next)) { stitchesIn = true; continue; }
    const low = valueOf(span[1]), high = span[2] === undefined ? low : valueOf(span[2]);
    // “Row 8”: the mark closes a quotation, it isn't inches.
    const quoted = unit[1] === "”" ? before.lastIndexOf("“") > before.lastIndexOf("”") : unit[1] === '"' && (before.match(/"/g)?.length ?? 0) % 2 === 1;
    if (quoted || !(HYPHEN.test(unit[0]) ? HYPHEN_NEXT : INCHES_NEXT).test(next) || /[A-Za-z]$/.test(before) || NOT_BEFORE.test(before.trimEnd()) || NOT_AFTER.test(next) || (span[2] !== undefined && low >= high)) { unclear = true; continue; }
    lengths.push({ start, end: start + span[0].length + unit[0].length, value: high, range: span[2] !== undefined, unit: /^c/i.test(unit[1]) ? "cm" : "in" });
  }
  if (lengths.length && STRANDS.test(words)) unclear = true;
  const only = lengths.length === 1 ? lengths[0] : null;
  if (OTHER_UNITS.test(only ? `${words.slice(0, only.start)} ${words.slice(only.end)}` : words)) unclear = true;
  return { one: unclear ? null : only, none: !lengths.length && !unclear && !stitchesIn };
}

// ── The saved length ─────────────────────────────────────────────────────────
/** Words saved after a length was set that they could be taken to say already (wordsToSave): "2 in (as written: foot 1/2 in long)". */
const SET = /^[0-9.]+ (?:in|cm) \(as written: ([\s\S]*)\)$/;
/** The pattern's own words, and whether they are marked as having had their length set. */
export function writtenWords(text: string): { words: string; set: boolean } {
  const marked = SET.exec(text);
  return marked ? { words: marked[1], set: true } : { words: text, set: false };
}
const beside = (says: string, words: string) => `${says} (as written: ${words})`;

/** 084's Convert reads the number right before a unit ("2 1/2 in" was saved as 2), and a range is its upper end. */
function readAs(words: string, amount: number, unit: string): boolean {
  const read = /([0-9]+(?:\.[0-9]+)?)[ \t]*(inches|inch|in|"|”|″|cm)(?![A-Za-z])/i.exec(words);
  const first = LENGTH.exec(words)?.[0].split(/[ \t]*(?:-|–|to)[ \t]*(?=[0-9½¼¾⅓⅔⅛⅜⅝⅞])/i).at(-1);
  const same = (value: number, written: string) => equal(value, amount) && (/cm$/i.test(written) ? "cm" : /mm$/i.test(written) ? "mm" : "in") === unit;
  return Boolean((read && same(Number(read[1]), read[2])) || (first && same(valueOf(first), first)));
}
/** The words' one length is this number, as a single number. */
const saysExactly = (words: string, amount: number, unit: string) => {
  const { one } = readLengths(words);
  return one !== null && !one.range && one.unit === unit && equal(one.value, amount);
};
/** Shown as written only because Convert could have read this length from them: nothing in the words says who set it. */
const looksUnedited = (words: string, amount: number, unit: string) => readAs(words, amount, unit) && !saysExactly(words, amount, unit);
/** The words as they stand put this length first, as the cue would say it. */
const showsFirst = (words: string, amount: number, unit: string) => {
  const target = measureTarget(words);
  return hasLength(target) && !/mm$/i.test(target) && (/cm$/i.test(target) ? "cm" : "in") === unit && equal(valueOf(target), amount);
};

/** The words with the saved length: whole (`text`), and as the counter and Pattern say them. `target` null = the words as written. */
export interface SaidLength { text: string | null; target: string | null; rest: string; written: string | null }
/**
 * A measuring step's words with the section's SAVED length:
 * - one complete length in them: replaced whole ("foot 2 1/2–3 1/2 in long" → "foot 4 in long");
 * - no measurement in them: said in front ("12 in long enough");
 * - unclear (another size, a second length): "10 in (as written: Use 4 mm needles until foot 8 in long)", the words untouched.
 * As written when there is no saved length, when they already say it, and when it is only what Convert read from them and
 * nobody has set it since (`set`, or the words' own mark, says somebody has).
 */
export function saidLength(text: string | null, amount: number | null | undefined, unit: string | null | undefined, set = false): SaidLength {
  const own = writtenWords(text ?? ""), words = own.words;
  if (amount === null || amount === undefined || !unit) return { text: text === null ? null : words, target: null, rest: "", written: null };
  const value = Number(amount), says = `${value} ${unit}`;
  if (!measureWords(words)) return { text: says, target: says, rest: "", written: null };
  const { one, none } = readLengths(words), edited = own.set || set;
  const after = (from: number) => words.slice(from).replace(/[\s?]+$/, "").replace(/^\.(?=\s|$)/, "").trim();
  if (one && saysExactly(words, value, unit)) return { text: words, target: !edited && showsFirst(words, value, unit) ? null : words.slice(one.start, one.end), rest: after(one.end), written: null };
  if (!edited && readAs(words, value, unit)) return { text: words, target: null, rest: "", written: null };
  if (one) return { text: `${words.slice(0, one.start)}${says}${words.slice(one.end)}`, target: says, rest: after(one.end), written: null };
  const bare = measureWords(words);
  if (none) {
    const rest = bare.replace(/^[A-Z](?=[a-z ])/, (first) => first.toLowerCase());
    return { text: `${says} ${rest}`, target: says, rest, written: null };
  }
  const at = words.indexOf(bare);
  return { text: `${words.slice(0, at)}${beside(says, bare)}${words.slice(at + bare.length)}`, target: says, rest: "", written: bare };
}
export const lengthWords = (text: string | null, amount: number | null | undefined, unit: string | null | undefined) => saidLength(text, amount, unit).text;

type SavedLength = { measure_text?: string | null; measure_amount?: number | null; measure_unit?: string | null };
/**
 * The same for a listed checklist line (a section switched back to listed rounds): only while the line still reads as it
 * did when Convert took it (`was`); a line edited on the project page since says its own number. The line itself never
 * changes, so whether the length was set is the section's to say: marked, or its words show it where the line can't.
 */
export function saidStep(line: string, was: string | null | undefined, section: SavedLength): SaidLength {
  const key = (text: string) => measureWords(text).replace(/\s+/g, " ").toLowerCase();
  const own = writtenWords(section.measure_text ?? ""), amount = section.measure_amount, unit = section.measure_unit;
  const before = was ?? own.words;
  if (!before || key(before) !== key(line)) return { text: line, target: null, rest: "", written: null };
  const set = own.set || (section.measure_text !== undefined && amount !== null && amount !== undefined && Boolean(unit) && !showsFirst(line, Number(amount), unit as string) && !looksUnedited(own.words, Number(amount), unit as string));
  return saidLength(line, amount, unit, set);
}
export const stepWithLength = (line: string, was: string | null | undefined, section: SavedLength) => saidStep(line, was, section).text ?? line;

/**
 * The words to save with a length. They stay the knitter's own, letter for letter: the readers put the saved length in.
 * Only where they could be taken for what Convert read ("foot 1/2 in long" set to 2 in), so that nothing would show it was
 * set, are they marked with it ("2 in (as written: foot 1/2 in long)").
 */
export function wordsToSave(before: SavedLength, after: SavedLength): string | null {
  const text = after.measure_text ?? null, was = writtenWords(before.measure_text ?? ""), now = writtenWords(text ?? "");
  const sameWords = was.words === now.words;
  const setNow = (before.measure_amount ?? null) !== (after.measure_amount ?? null) || (before.measure_unit ?? null) !== (after.measure_unit ?? null);
  if (sameWords && !setNow) return before.measure_text ?? null;
  const amount = after.measure_amount ?? null, unit = after.measure_unit ?? null;
  if (!now.words || amount === null || !unit || !looksUnedited(now.words, amount, unit)) return text === null ? null : now.words;
  const untouched = before.measure_amount !== null && before.measure_amount !== undefined && Boolean(before.measure_unit) && !was.set
    && looksUnedited(was.words, before.measure_amount, before.measure_unit as string);
  // New words typed with the length may say it their own way ("3–4 in"); they are marked only when they don't show it.
  const mark = sameWords || (was.set && !setNow) || (!showsFirst(now.words, amount, unit) && (setNow || !untouched));
  return mark ? beside(`${Number(amount)} ${unit}`, now.words) : now.words;
}
/**
 * The changes to a section as they are saved: a new length brings its words with it (wordsToSave), and a section with no
 * unit yet gets one, as the editor gives it. Values that aren't a length are left for the database to refuse.
 */
export function withSavedLength(before: SavedLength, changes: Record<string, unknown>): Record<string, unknown> {
  if (!["measure_text", "measure_amount", "measure_unit"].some((field) => field in changes)) return changes;
  const after = { measure_text: before.measure_text ?? null, measure_amount: before.measure_amount ?? null, measure_unit: before.measure_unit ?? null, ...changes } as SavedLength;
  const { measure_text: text, measure_amount: amount, measure_unit: unit } = after;
  if ((text !== null && typeof text !== "string") || (amount !== null && !(typeof amount === "number" && amount > 0)) || (unit !== null && unit !== "in" && unit !== "cm")) return changes;
  const out = { ...changes };
  if (amount !== null && unit === null && !("measure_unit" in changes) && "measure_amount" in changes) out.measure_unit = after.measure_unit = readLengths(writtenWords(text ?? "").words).one?.unit ?? "in";
  const words = wordsToSave(before, after);
  if (words !== text) out.measure_text = words;
  return out;
}
