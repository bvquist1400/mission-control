/**
 * Ravelry 2b Release A: what an edit in Baseline means for Ravelry's fields (pure, browser-safe). Three fields:
 *  - needles: the sizes in the needles line → needle_sizes (ids from Ravelry's own size list);
 *  - gauge: the gauge in the same line, with the row gauge → gauge, row_gauge, gauge_divisor, gauge_pattern;
 *  - notes: the craft notes, word for word → private_notes, inside whatever else that text holds.
 * Nothing is guessed: words that don't read one way only come back "ask", and Brent fills them in. A field that changed
 * on Ravelry since Baseline last put something there comes back "changed", and he picks which stays.
 */
type Json = Record<string, unknown>;

export type EditField = "needles" | "gauge" | "notes";
export const EDIT_FIELDS: readonly EditField[] = ["needles", "gauge", "notes"];
export interface GaugeValue { gauge: number | null; row_gauge: number | null; gauge_divisor: number | null; gauge_pattern: string | null }
export const GAUGE_KEYS = ["gauge", "row_gauge", "gauge_divisor", "gauge_pattern"] as const;
export const NO_GAUGE: GaugeValue = { gauge: null, row_gauge: null, gauge_divisor: null, gauge_pattern: null };

const num = (value: unknown) => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim() : null);

// ── Ravelry's size list ──────────────────────────────────────────────────────
export interface NeedleSize { id: number; us: string | null; mm: number | null; hook: string | null; text: string }
/** "8 " → "8", "10½" and "10 1/2" → "10.5"; "0", "00" and "000" stay apart. */
const usKey = (value: string) => { const text = halves(value).trim(); return /^0+$/.test(text) || !/^\d+(\.\d+)?$/.test(text) ? text : String(Number(text)); };
function halves(text: string) {
  return text.replace(/(\d)\s*½|(\d)\s+1\/2(?!\d)/g, (_, a, b) => `${a ?? b}.5`).replace(/(\d)\s*¼/g, "$1.25").replace(/(\d)\s*¾/g, "$1.75");
}
/** One of Ravelry's needle sizes, from the size list or from a project's own needle_sizes. */
export function needleSize(entry: unknown, crochet = false): NeedleSize | null {
  if (!entry || typeof entry !== "object") return null;
  const e = entry as Json;
  if (typeof e.id !== "number" || !Number.isInteger(e.id) || e.id <= 0) return null;
  const us = str(e.us), mm = num(e.metric) ?? num(e.pretty_metric), hook = str(e.hook);
  const first = crochet && hook ? hook : us ? `US ${us}` : null;
  return { id: e.id, us, mm, hook, text: [first, mm !== null ? `${mm} mm` : null].filter(Boolean).join(" / ") || str(e.name) || `size ${e.id}` };
}
export const needleSizes = (list: unknown, crochet = false): NeedleSize[] =>
  (Array.isArray(list) ? list : []).map((entry) => needleSize(entry, crochet)).filter((size): size is NeedleSize => size !== null);

// ── Reading the needles line ─────────────────────────────────────────────────
const N = String.raw`\d+(?:\.\d+)?`;
const STS = String.raw`(?:sts?\b\.?|stitch(?:es)?\b)`, ROWS = String.raw`(?:rows?\b|rnds?\b\.?|rounds?\b)`;
const UNIT = String.raw`(?:in\b\.?|inch(?:es)?\b|"|″|”|cm\b)`;
const US = String.raw`\b[Uu]\.?[Ss]\.?\s*(?:[Ss]ize\s*)?#?\s*(${N})(?![\d.]*\s*[Mm][Mm])`, MM = String.raw`(?<![\d.,-])(${N})\s*[Mm][Mm]\b`;
const GAUGE_WORDS = new RegExp(String.raw`(?<![A-Za-z])(?:${STS}|${ROWS})|\bgauge\b|\btension\b|=\s*${N}\s*${UNIT}`, "i");
const GAUGE_START = new RegExp(String.raw`${N}\s*(?:${STS}|${ROWS})`, "i");
const SIZE_WORDS = new RegExp(String.raw`${US}|${MM}|\b(?:needles?|hooks?|size)\b`, "i");
const AND = String.raw`\s*(?:x|×|\*|,|/|&|\+|and|by)\s*`;
const GAUGE = new RegExp(String.raw`^(?:(?<s1>${N})\s*${STS}(?:${AND}(?<r1>${N})\s*${ROWS})?|(?<r2>${N})\s*${ROWS}(?:${AND}(?<s2>${N})\s*${STS})?)`
  + String.raw`\s*(?:(?:=|per\b|in\b|over\b|to\b|/|:)\s*)?(?:(?<n>${N})\s*(?<unit>${UNIT})|(?<one>(?:the\s+|an?\s+)?inch\b))?\s*(?<rest>.*)$`, "i");

/** "about 20 sts": the number is there, but he isn't sure of it, so neither is Baseline. */
const ABOUT = /^(?:about|approx\.?|approximately|around|roughly|maybe|ca\.?|~|≈|not)\s*/i, ABOUT_LAST = /(?:^|\s)(?:about|approx\.?|approximately|around|roughly|maybe|ca\.?|~|≈|not)$/i;

export interface GearText { needles: string; gauge: string }
/** The needles line in its two parts, as typed. "Pattern needs 420 yards" (the import's own words) belongs to neither. */
export function splitGear(line: string | null | undefined): GearText {
  const needles: string[] = [], gauge: string[] = [];
  const tidy = (text: string) => text.replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, "");
  for (const piece of (line ?? "").split(/[·•;\n|]/).map(tidy).filter(Boolean)) {
    if (/^pattern needs\b/i.test(piece)) continue;
    if (!GAUGE_WORDS.test(piece)) { needles.push(piece); continue; }
    // "US 8, 20 sts = 4 in": the sizes before the gauge, and sizes named after a comma, belong to the needles.
    const start = GAUGE_START.exec(piece)?.index ?? 0;
    const before = tidy(piece.slice(0, start)), unsure = ABOUT_LAST.exec(before)?.[0] ?? "";
    const lead = tidy(before.slice(0, before.length - unsure.length).replace(/(?:^|[\s,])(?:my\s+)?(?:gauge|tension)\s*[:=]?$/i, ""));
    let rest = tidy(`${unsure} ${piece.slice(start)}`);
    if (/[-–\d./]$/.test(piece.slice(0, start))) { gauge.push(piece); continue; }
    if (lead) { if (GAUGE_WORDS.test(lead)) rest = piece; else needles.push(lead); }
    const after = new RegExp(String.raw`,\s*(?=${US}|${MM})`, "i").exec(rest);
    if (after) { needles.push(tidy(rest.slice(after.index))); rest = tidy(rest.slice(0, after.index)); }
    // Sizes named inside the gauge ("20 sts = 4 in on US 8"): said to both, so neither reads the line as having none.
    if (SIZE_WORDS.test(rest)) needles.push(rest);
    gauge.push(rest);
  }
  return { needles: needles.join(" · "), gauge: gauge.join(" · ") };
}

/** Words beside a size that change nothing about it. Anything else beside one is asked about, never guessed. */
const PLAIN = new Set(("needle needles hook hooks dpn dpns circular circulars circ circs straight straights double pointed point points single interchangeable tip tips cable cord fixed set of long short "
  + "and with for the a on my main body cuff cuffs rib ribbing ribbed hem hems neck neckband collar sleeve sleeves brim crown leg legs foot heel toe toes thumb hand edge edging border bind off cast smaller larger magic loop "
  + "bamboo wood wooden metal steel stainless aluminum aluminium plastic brass birch rosewood ebony carbon lace red "
  + "addi chiaogoo knitpicks knitter's pride lykke clover boye hiyahiya takumi susan bates karbonz knitpro prym tulip etimo furls").split(" "));

export type Read<V> = { sure: true; value: V } | { sure: false; partial: V };
/** The sizes a needles text names, as ids from Ravelry's list, or "not sure" with the ones that did read. */
export function readNeedles(text: string, sizes: readonly NeedleSize[], crochet = false): Read<number[]> {
  const clean = halves(text);
  const pattern = new RegExp(`(?:${US})|(?:${MM})${crochet ? String.raw`|(?<![\w-])([A-Z])(?:[-/](${N})(?![\d.]*\s*mm))?(?![\w'’])` : ""}`, "g");
  interface Token { us?: string; mm?: number; hook?: string; start: number; end: number }
  const tokens: Token[] = [...clean.matchAll(pattern)].map((m) => ({ start: m.index, end: m.index + m[0].length,
    ...(m[1] ? { us: usKey(m[1]) } : m[2] ? { mm: Number(m[2]) } : { hook: m[3], ...(m[4] ? { us: usKey(m[4]) } : {}) }) }));
  // "US 8 / 5 mm", "H-8 (5 mm)": the same size said twice; both must be one entry of the list.
  const groups: Token[] = [];
  for (const token of tokens) {
    const last = groups.at(-1);
    const joined = last && /^\s*[/(=]?\s*$/.test(clean.slice(last.end, token.start)) && (["us", "mm", "hook"] as const).every((k) => last[k] === undefined || token[k] === undefined);
    if (joined) Object.assign(last, { ...token, start: last.start }); else groups.push({ ...token });
  }
  let sure = true;
  const ids = new Set<number>();
  for (const group of groups) {
    const hits = sizes.filter((size) => (group.us === undefined || (size.us !== null && usKey(size.us) === group.us))
      && (group.mm === undefined || (size.mm !== null && Math.abs(size.mm - group.mm) < 0.001))
      && (group.hook === undefined || (size.hook ?? "").toUpperCase().split(/[^A-Z]+/).includes(group.hook)));
    if (hits.length === 1) ids.add(hits[0].id); else sure = false;
  }
  const rest = groups.reduceRight((left, group) => `${left.slice(0, group.start)} ${left.slice(group.end)}`, clean)
    .replace(new RegExp(String.raw`${N}\s*-?\s*${UNIT}`, "gi"), " ").replace(/\bset of \d+\b|\b\d+\s*(?=dpns?\b|circulars?\b|needles?\b)/gi, " ");
  if (/[^\sA-Za-z'’.,/()+&·"-]/.test(rest) || (rest.match(/[A-Za-z'’]+/g) ?? []).some((word) => !PLAIN.has(word.toLowerCase().replace(/’/g, "'")))) sure = false;
  if (!groups.length && text.trim()) sure = false;
  const value = [...ids].sort((a, b) => a - b);
  return sure ? { sure, value } : { sure, partial: value };
}

const INCHES: Record<string, number> = { "1": 1, "2": 2, "4": 4 }, CM: Record<string, number> = { "2.5": 1, "5": 2, "10": 4 };
/** "20 sts × 28 rows = 4 in stockinette" → Ravelry's four gauge fields. Without its inches a gauge isn't sure. */
export function readGauge(text: string): Read<GaugeValue> {
  const words = halves(text).replace(/^(?:my\s+)?(?:gauge|tension)\s*[:=]?\s*/i, "").trim(), clean = words.replace(ABOUT, "");
  if (!clean) return text.trim() ? { sure: false, partial: NO_GAUGE } : { sure: true, value: NO_GAUGE };
  const m = GAUGE.exec(clean)?.groups;
  if (!m) return { sure: false, partial: NO_GAUGE };
  const stitches = m.s1 ?? m.s2, rows = m.r1 ?? m.r2;
  const divisor = m.one ? 1 : m.n ? (/cm/i.test(m.unit) ? CM : INCHES)[String(Number(m.n))] ?? null : null;
  const rest = m.rest.replace(/^(?:in|of|over|on)\s+/i, "").replace(/^[\s,.:-]+/, "").trim();
  const value: GaugeValue = { gauge: stitches ? Number(stitches) : null, row_gauge: rows ? Number(rows) : null, gauge_divisor: divisor, gauge_pattern: rest || null };
  const odd = clean !== words || divisor === null || value.gauge === 0 || value.row_gauge === 0 || rest.length > 100 || rest.includes("·") || SIZE_WORDS.test(rest) || GAUGE_START.test(rest);
  return odd ? { sure: false, partial: { ...value, gauge_pattern: null } } : { sure: true, value };
}

// ── Ravelry's side ───────────────────────────────────────────────────────────
const has = (project: Json, key: string) => Object.prototype.hasOwnProperty.call(project, key);
/** The field as Ravelry shows it, or null when the read doesn't carry it (then nothing is written: missing is not empty). */
export function ravelryNeedles(project: Json): number[] | null {
  if (!has(project, "needle_sizes")) return null;
  if (project.needle_sizes === null) return [];
  if (!Array.isArray(project.needle_sizes)) return null;
  const ids = project.needle_sizes.map((entry) => (typeof entry === "number" ? entry : needleSize(entry)?.id ?? null));
  return ids.some((id) => id === null) ? null : [...new Set(ids as number[])].sort((a, b) => a - b);
}
export function ravelryGauge(project: Json): GaugeValue | null {
  if (!GAUGE_KEYS.every((key) => has(project, key))) return null;
  return { gauge: num(project.gauge), row_gauge: num(project.row_gauge), gauge_divisor: num(project.gauge_divisor), gauge_pattern: str(project.gauge_pattern) };
}
export function ravelryNotes(project: Json): string | null {
  if (!has(project, "private_notes")) return null;
  return project.private_notes === null ? "" : typeof project.private_notes === "string" ? project.private_notes : null;
}

export const sameIds = (a: readonly number[], b: readonly number[]) => a.length === b.length && [...a].sort((x, y) => x - y).join() === [...b].sort((x, y) => x - y).join();
const sameKey = (a: number | string | null, b: number | string | null) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 0.005 : a === b);
export const sameGauge = (a: GaugeValue, b: GaugeValue) => GAUGE_KEYS.every((key) => sameKey(a[key], b[key]));
const flat = (text: string) => text.replace(/\r\n/g, "\n").trimEnd();
export const sameNotes = (a: string, b: string) => flat(a) === flat(b);

// ── What to do with an edited field ──────────────────────────────────────────
/** `unedited`: the edit was elsewhere in the line, or was taken back before it went. `settled`: Ravelry already has it. */
export type Plan<V> = { kind: "unedited" } | { kind: "settled"; wanted: V } | { kind: "ask"; partial: V } | { kind: "changed"; ravelry: V; wanted: V }
  | { kind: "write"; wanted: V; body: FieldUpdate };
/** Exactly the fields Release A writes. */
export interface FieldUpdate { needle_sizes?: number[]; gauge?: number | null; row_gauge?: number | null; gauge_divisor?: number | null; gauge_pattern?: string | null; private_notes?: string }

export interface GearFacts { gear: string | null; row_gauge: number | null }
/** `seen`: the field as Ravelry showed it after Baseline's last send; `sending`: a send not checked yet; `accept`: what Ravelry showed when Brent picked Baseline's. */
interface Known<V> { seen: V | null; sending: V | null; accept: V | null }

export function planNeedles(input: Known<number[]> & { now: GearFacts; was: GearFacts | null; current: number[]; answer: { for: string; value: number[] } | null;
  sizes: readonly NeedleSize[]; crochet: boolean }): Plan<number[]> {
  const { current, seen, sending, accept, answer } = input;
  const text = splitGear(input.now.gear).needles, before = input.was ? splitGear(input.was.gear).needles : null;
  if (text === before && !sending && !accept) return { kind: "unedited" };
  const read = (words: string): Read<number[]> => (answer?.for === words ? { sure: true, value: answer.value } : readNeedles(words, input.sizes, input.crochet));
  const now = read(text);
  if (!now.sure) return { kind: "ask", partial: now.partial };
  // No size in a line whose other words don't read either: that is not "no needles", so nothing is cleared.
  if (!now.value.length && answer?.for !== text && !readGauge(splitGear(input.now.gear).gauge).sure) return { kind: "ask", partial: [] };
  const wanted = now.value;
  if (sameIds(current, wanted)) return { kind: "settled", wanted };
  const old = before === null ? null : read(before);
  const known = [accept, sending, seen ?? (old?.sure ? old.value : null)].filter((ids): ids is number[] => ids !== null);
  if (known.some((ids) => sameIds(ids, current)) || (!seen && !current.length)) return { kind: "write", wanted, body: { needle_sizes: wanted } };
  return { kind: "changed", ravelry: current, wanted };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
/** The line's gauge with the row gauge worked in: rows per inch × the gauge's inches. When both name rows and differ, the one just edited counts. */
function gaugeOf(now: GearFacts, was: GearFacts | null, current: GaugeValue, answer: { for: string; value: GaugeValue } | null, last: GaugeValue | null): Read<GaugeValue> {
  const text = splitGear(now.gear).gauge;
  const line = answer?.for === gaugeKey(now) ? { sure: true as const, value: answer.value } : readGauge(text);
  if (!line.sure || answer?.for === gaugeKey(now)) return line;
  const value = { ...line.value };
  if (now.row_gauge === null) return line;
  const lone = value.gauge === null && value.row_gauge === null;
  // Only a row gauge: it joins the inches Ravelry already has. Stitches there without inches can't be joined.
  if (lone && current.gauge !== null && current.gauge_divisor === null) return { sure: false, partial: { ...value, row_gauge: now.row_gauge, gauge_divisor: 1 } };
  const divisor = value.gauge_divisor ?? current.gauge_divisor ?? 1;
  const rows = round2(now.row_gauge * divisor);
  if (value.row_gauge !== null && Math.abs(value.row_gauge - rows) > 0.05) {
    const before = was ? readGauge(splitGear(was.gear).gauge) : null;
    const lineMoved = !before?.sure || !sameKey(before.value.row_gauge, value.row_gauge), rowsMoved = !was || was.row_gauge !== now.row_gauge;
    if (lineMoved === rowsMoved) return { sure: false, partial: { ...value, row_gauge: null } };
    if (rowsMoved) value.row_gauge = rows;
    return { sure: true, value };
  }
  // Inches Ravelry had by itself stay its own: used for the sum, not claimed as Baseline's (so never cleared later).
  const theirs = lone && current.gauge_divisor !== null && (last?.gauge_divisor ?? null) === null;
  return { sure: true, value: { ...value, row_gauge: value.row_gauge ?? rows, gauge_divisor: theirs ? null : divisor } };
}
/** What a gauge answer belongs to: the gauge words and the row gauge as they were when he was asked. */
export const gaugeKey = (facts: GearFacts) => `${splitGear(facts.gear).gauge}|${facts.row_gauge ?? ""}`;

export function planGauge(input: Known<GaugeValue> & { sizes: readonly NeedleSize[]; crochet: boolean; now: GearFacts; was: GearFacts | null; current: GaugeValue; answer: { for: string; value: GaugeValue } | null; last: GaugeValue | null }): Plan<GaugeValue> {
  const { now, was, current, seen, sending, accept, answer, last } = input;
  if (was && gaugeKey(now) === gaugeKey(was) && !sending && !accept) return { kind: "unedited" };
  const read = gaugeOf(now, was, current, answer, last);
  if (!read.sure) return { kind: "ask", partial: read.partial };
  const wanted = read.value;
  // A gauge gone from a line whose other words don't read either may still be in it: asked, not cleared.
  if (wanted.gauge === null && wanted.row_gauge === null && answer?.for !== gaugeKey(now) && (!was || splitGear(was.gear).gauge) && !readNeedles(splitGear(now.gear).needles, input.sizes, input.crochet).sure) return { kind: "ask", partial: NO_GAUGE };
  // Nothing of Baseline's there after "Keep Ravelry's": what Ravelry has is its own.
  const before = last ?? (seen ? NO_GAUGE : was ? (() => { const old = gaugeOf(was, null, current, answer, null); return old.sure ? old.value : null; })() : null);
  // Only the parts this edit changed go; one he left as it was, or kept Ravelry's of, isn't sent along. All of them when he
  // picked or filled in the whole gauge, or when the line before doesn't read.
  const line = was ? readGauge(splitGear(was.gear).gauge) : null, whole = was ? gaugeOf(was, null, current, null, last) : null;
  const old = accept || answer?.for === gaugeKey(now) ? null : whole?.sure ? whole.value : line?.sure ? line.value : null;
  const edited = (key: keyof GaugeValue) => !old || !sameKey(old[key], wanted[key]) || (sending !== null && !sameKey(sending[key], wanted[key]));
  const body: FieldUpdate = {};
  let changed = false;
  for (const key of GAUGE_KEYS) {
    // A part the line never had (and has not now) is Ravelry's own: left alone.
    if (wanted[key] === null && (before === null || before[key] === null)) continue;
    if (sameKey(current[key], wanted[key])) continue;
    // The inches go with a count that goes.
    if (!edited(key) && !(key === "gauge_divisor" && ((body.gauge ?? null) !== null || (body.row_gauge ?? null) !== null))) continue;
    const known = [accept?.[key], sending?.[key], seen ? seen[key] : before?.[key]].filter((value) => value !== undefined) as (number | string | null)[];
    if (!known.some((value) => sameKey(value, current[key])) && (seen || current[key] !== null)) changed = true;
    Object.assign(body, { [key]: wanted[key] });
  }
  if (!Object.keys(body).length) return { kind: "settled", wanted };
  // Other inches would change what a count on Ravelry that isn't sent means.
  if (!accept && "gauge_divisor" in body && (["gauge", "row_gauge"] as const).some((key) => !(key in body) && current[key] !== null && !sameKey(current[key], wanted[key]))) changed = true;
  return changed ? { kind: "changed", ravelry: current, wanted } : { kind: "write", wanted, body };
}

/** What Baseline knows of Ravelry's gauge after a send (or when nothing was left to send). A part that stands otherwise there and wasn't sent stays as it was known: not Baseline's, and not seen. */
export function gaugeKnown(shows: GaugeValue, wanted: GaugeValue, body: FieldUpdate, last: GaugeValue | null, seen: GaugeValue | null): { sent: GaugeValue; seen: GaugeValue } {
  const pick = (now: GaugeValue, then: GaugeValue | null) => Object.fromEntries(GAUGE_KEYS.map((key) => [key, key in body || sameKey(shows[key], wanted[key]) ? now[key] : then?.[key] ?? null])) as unknown as GaugeValue;
  return { sent: pick(wanted, last), seen: pick(shows, seen) };
}

/** What Baseline put in the private notes: its own words, where they start in the whole text, the blank line it added before them, and which notes they are. */
export interface SentNotes { text: string; at: number; glue: string; ids: string[] }
/**
 * A write of the notes that isn't settled: the whole text, Baseline's part of it, and the text before it. `altered`: the
 * check read showed it differently; `stored` is then what Ravelry made of Baseline's part, when that is sure.
 */
export interface SendingNotes { full: string; sent: SentNotes | null; before: string; altered?: boolean; stored?: SentNotes | null }
/** The notes Baseline carries, word for word, oldest first, a blank line between two. */
export const notesText = (notes: readonly { id: string; text: string; created_at: string }[]) =>
  [...notes].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id)).map((note) => note.text).join("\n\n");

/** Every place where `own` stands in `text` as whole lines. */
function placesOf(text: string, own: string): number[] {
  const places: number[] = [];
  for (let from = text.indexOf(own); from >= 0; from = text.indexOf(own, from + 1)) {
    if ((from === 0 || text[from - 1] === "\n") && (from + own.length === text.length || /^[ \t]*(?:\r?\n|$)/.test(text.slice(from + own.length)))) places.push(from);
  }
  return places;
}
/** Where `own` stands in `text`: at `at` when that still holds, else its only place; null when gone, altered or not unique. */
function locate(text: string, own: string, at: number | null): number | null {
  const places = placesOf(text, own);
  return at !== null && places.includes(at) ? at : places.length === 1 ? places[0] : null;
}
/**
 * Did an earlier write arrive? Yes: the text is as it was written, or its words stand there once and weren't his before.
 * No: the text is as it was before it, or the words it was to replace still stand. Anything else: nobody can tell.
 */
function arrived(text: string, sending: SendingNotes, old: SentNotes | null): boolean | null {
  const lf = (value: string) => value.replace(/\r\n/g, "\n"), now = lf(text), before = lf(sending.before), words = sending.sent && lf(sending.sent.text), was = old && lf(old.text);
  if (sameNotes(now, sending.full)) return true;
  if (!sending.altered && sameNotes(now, before)) return false;
  const at = was ? locate(before, was, old.at) : null, his = was && at !== null ? before.slice(0, at) + before.slice(at + was.length) : before;
  if (!sending.altered && was && !words?.includes(was) && placesOf(now, was).length === 1 && !placesOf(his, was).length) return false;
  return words && placesOf(now, words).length === 1 && !placesOf(his, words).length ? true : null;
}
/** The text with Baseline's part taken out, and the blank line that came with it: as it was before. */
const without = (head: string, tail: string, glue: string) => {
  const before = glue && head.endsWith(glue) ? head.slice(0, -glue.length) : head;
  return before ? before + tail : tail.replace(/^(?:[ \t]*\r?\n)+/, "");
};
export type NotesPlan = { kind: "settled"; sent: SentNotes | null }
  /** `lost`: which words there are Baseline's can't be told, so "Send Baseline's" has nothing it may replace. */
  | { kind: "changed"; ravelry: string; wanted: string; lost: boolean }
  /** `own`: Baseline's words as they stand there now, which this write replaces. */
  | { kind: "write"; full: string; sent: SentNotes | null; own: SentNotes | null };

/**
 * `ids`: the notes in `block`. `carried`: those and the removed ones, as far as they belong to this Ravelry project now.
 * The rule: a write replaces only words known to be Baseline's (its own, found exactly, or what the check read showed
 * Ravelry had made of them) and keeps every other character. It adds them only where none of them can be. Else: he is asked.
 */
export function planNotes(input: { block: string; ids: string[]; carried: string[]; current: string; sent: SentNotes | null; seen: string | null; sending: SendingNotes | null; accept: string | null }): NotesPlan {
  const { current, sending, ids } = input;
  const crlf = current.includes("\r\n"), lines = (text: string) => (crlf ? text.replace(/\r?\n/g, "\r\n") : text);
  const block = lines(input.block), picked = input.accept !== null && sameNotes(input.accept, current);
  const changed = (lost: boolean): NotesPlan => ({ kind: "changed", ravelry: current, wanted: input.block, lost });
  const put = (head: string, tail: string, glue: string, own: SentNotes | null): NotesPlan => (block
    ? { kind: "write", full: `${head}${block}${tail}`, sent: { text: input.block, at: head.length, glue, ids }, own } : { kind: "write", full: without(head, tail, glue), sent: null, own });
  const replace = (own: SentNotes, at: number) => put(current.slice(0, at), current.slice(at + lines(own.text).length), own.glue, { ...own, at });

  let landed = sending ? arrived(current, sending, input.sent) : false;
  if (landed === null) {
    // Nothing more by itself until he picks; then only what is sure.
    const stored = sending!.stored ?? null, at = stored ? locate(current, lines(stored.text), null) : null, back = sameNotes(current, sending!.before);
    if (!picked || (at === null && !back)) return changed(at === null && !back);
    if (at !== null) return replace(stored!, at);
    landed = false;
  }
  const own = landed ? sending!.sent : input.sent, base = landed ? sending!.full : sending ? sending.before : input.seen;
  if (!own) {
    if (!block) return { kind: "settled", sent: null };
    const gap = !current.trim() ? "" : /\n[ \t]*\r?\n$/.test(current) ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    return put(current.trim() ? current + lines(gap) : "", "", lines(gap), null);
  }
  const place = locate(current, lines(own.text), base !== null && sameNotes(current, base) ? own.at : null);
  if (place !== null) {
    if (lines(own.text) === block) return { kind: "settled", sent: { ...own, at: place, ids } };
    // Words of a note whose piece is linked elsewhere now stand among them: taking those out is his to say.
    return !picked && own.ids.some((id) => !input.carried.includes(id)) ? changed(false) : replace(own, place);
  }
  if (!block && !current.trim()) return { kind: "settled", sent: null };
  // He took them out, and nothing else changed: "Send Baseline's" puts them back where they stood.
  const text = base === null ? null : lines(base), at = text === null ? null : locate(text, lines(own.text), own.at);
  const head = at === null ? "" : text!.slice(0, at), tail = at === null ? "" : text!.slice(at + lines(own.text).length);
  const out = at !== null && sameNotes(current, without(head, tail, own.glue));
  return picked && out ? (block ? put(head, tail, own.glue, null) : { kind: "settled", sent: null }) : changed(!out);
}
/** After a write: where Baseline's words stand now (Ravelry may trim the text's end), or false. */
export const notesLanded = (after: string, sending: SendingNotes, old: SentNotes | null): SentNotes | null | false => {
  if (arrived(after, sending, old) !== true) return false;
  if (!sending.sent) return null;
  const at = locate(after, after.includes("\r\n") ? sending.sent.text.replace(/\r?\n/g, "\r\n") : sending.sent.text, sending.sent.at);
  return { ...sending.sent, at: at ?? sending.sent.at };
};
/** What Ravelry made of Baseline's words, read right after a write it answered: what stands between the text before and after them, when both are as written and no line came in. */
export function notesStored(after: string, sending: SendingNotes): SentNotes | null {
  if (!sending.sent) return null;
  const lf = (value: string) => value.replace(/\r\n/g, "\n"), head = lf(sending.full.slice(0, sending.sent.at)), words = lf(sending.sent.text), full = lf(sending.full), now = lf(after).trimEnd();
  const tail = full.slice(head.length + words.length).trimEnd();
  if (now.length <= head.length + tail.length || !now.startsWith(head) || !now.endsWith(tail)) return null;
  const text = now.slice(head.length, now.length - tail.length);
  return text.trim() && text.split("\n").length <= words.split("\n").length && placesOf(now, text).length === 1 ? { ...sending.sent, text, at: head.length } : null;
}

/** "20 sts × 28 rows = 4 in stockinette", "none". */
export function gaugeWords(value: GaugeValue): string {
  const counts = [value.gauge !== null ? `${value.gauge} sts` : null, value.row_gauge !== null ? `${value.row_gauge} rows` : null].filter(Boolean).join(" × ");
  return [counts || null, value.gauge_divisor !== null && counts ? `= ${value.gauge_divisor} in` : null, value.gauge_pattern].filter(Boolean).join(" ") || "none";
}

/** What a needles line edit takes to Ravelry, for the previews: " The needles and gauge also go to your Ravelry project." or "". */
export function ravelryPartsText(before: string | null, after: string | null): string {
  const was = splitGear(before), now = splitGear(after);
  const parts = [was.needles !== now.needles ? "needles" : null, was.gauge !== now.gauge ? "gauge" : null].filter(Boolean);
  return parts.length ? ` The ${parts.join(" and ")} also ${parts[0] === "gauge" ? "goes" : "go"} to your Ravelry project, by ${parts[0] === "gauge" ? "itself" : "themselves"}.` : "";
}
