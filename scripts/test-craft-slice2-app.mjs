#!/usr/bin/env node
// Craft slice 2, offline (no database).
// Part A: the write service refuses the retired part-wide Fix count and bad quiet-timer / row-gauge bodies before it
// reads anything; the two new routes are wired. A client that throws on any use proves nothing was read or written.
// Part B: the counter as a person reads it (every eyebrow, number, "of" line, cue and button), the quiet timer's rules
// for sending again, Undo last change, the ⋯ menu's order, Projects, Match and offline. The new modules load softly, so
// on 532c4a9 (Part A only) each Part B test fails on its own. The routes and the database are test-craft-slice2-app-db.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { counter, menuLines, rightPane } from "./fixtures/craft/counter-html.mjs";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e.message); }
}
const soft = async (path) => { try { return await import(path); } catch (e) { console.error(`(not loaded: ${path}: ${e.message.split("\n")[0]})`); return {}; } };
const W = await import("../src/lib/craft/write-service.ts");
const quietRoute = await soft("../src/app/api/craft/[projectId]/quiet-timer/route.ts");
const gaugeRoute = await soft("../src/app/api/craft/[projectId]/row-gauge/route.ts");

/** A Supabase client that fails the test if anything touches it. */
const untouchable = () => {
  const touched = [];
  const client = new Proxy({}, { get(_t, prop) { touched.push(String(prop)); throw new Error(`the database was used (${String(prop)})`); } });
  return { client, touched };
};
const USER = "00000000-0000-4000-8000-000000000001", PROJECT = "00000000-0000-4000-8000-000000000002", PART = "00000000-0000-4000-8000-000000000003";
const refusal = async (fn) => {
  try { await fn(); } catch (e) { return e; }
  assert.fail("expected a refusal");
};
const FIX_WORDS = "Fix count works on one section now. Use Fix count… in the ⋯ menu. Nothing was changed.";

await test("S2A app 1 the old part-wide Fix count (mode fix) is refused 409 fix_retired with the plain words, before anything is read", async () => {
  for (const body of [
    { part_id: PART, mode: "fix", expected_row: 43, to_row: 46 },
    { part_id: PART, mode: "fix" },
    { mode: "fix", to_row: "x" },
  ]) {
    const { client, touched } = untouchable();
    const e = await refusal(() => W.writeRows(client, USER, PROJECT, body));
    assert.deepEqual([e.status, e.reason, e.message], [409, "fix_retired", FIX_WORDS], JSON.stringify(body));
    assert.deepEqual(touched, []);
  }
  assert.equal(W.FIX_RETIRED_TEXT, FIX_WORDS);
});

await test("S2A app 2 the other row modes still validate as before (a bad mode names the modes left; to_row only for undo and undo_one)", async () => {
  const { client } = untouchable();
  const bad = await refusal(() => W.writeRows(client, USER, PROJECT, { part_id: PART, mode: "sideways", expected_row: 4 }));
  assert.equal(bad.status, 400);
  assert.match(bad.message, /^mode must be next, correct, done, undo, undo_one or close$/);
  const extra = await refusal(() => W.writeRows(client, USER, PROJECT, { part_id: PART, mode: "done", expected_row: 4, to_row: 5 }));
  assert.deepEqual([extra.status, extra.message], [400, "to_row is only for undo and undo_one"]);
});

await test("S2A app 3 the quiet timer refuses a bad action, a missing or long key, a bad part or version, and unknown keys (400) without touching the database", async () => {
  assert.equal(typeof W.writeQuietTimer, "function", "writeQuietTimer exists");
  for (const body of [
    { action: "stop", client_key: "k" },
    { action: "pause" },
    { action: "pause", client_key: "   " },
    { action: "pause", client_key: "x".repeat(181) },
    { action: "start", client_key: "k", part_id: "not-a-uuid" },
    { action: "pause", client_key: "k", expected_version: -1 },
    { action: "pause", client_key: "k", minutes: 5 },
    null,
  ]) {
    const { client, touched } = untouchable();
    const e = await refusal(() => W.writeQuietTimer(client, USER, PROJECT, body));
    assert.equal(e.status, 400, `${JSON.stringify(body)}: ${e.message}`);
    assert.deepEqual(touched, []);
  }
});

await test("S2A app 4 the row gauge takes more than 0 and at most 1000, or null; anything else is 400 without touching the database", async () => {
  assert.equal(typeof W.writeRowGauge, "function", "writeRowGauge exists");
  for (const body of [{}, { rows_per_inch: 0 }, { rows_per_inch: 1001 }, { rows_per_inch: -2 }, { rows_per_inch: "4.7" }, { rows_per_inch: Number.NaN }, { rows_per_inch: 4.7, extra: 1 }]) {
    const { client, touched } = untouchable();
    const e = await refusal(() => W.writeRowGauge(client, USER, PROJECT, body));
    assert.equal(e.status, 400, `${JSON.stringify(body)}: ${e.message}`);
    assert.deepEqual(touched, []);
  }
});

await test("S2A app 5 the routes /api/craft/[id]/quiet-timer and /api/craft/[id]/row-gauge exist (POST)", () => {
  assert.equal(typeof quietRoute.POST, "function");
  assert.equal(typeof gaugeRoute.POST, "function");
});


// ══ Part B: the counter ══════════════════════════════════════════════════════
registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (url.startsWith("file:") && url.endsWith("/components/ui/Modal.tsx")) {
    return { format: "module", shortCircuit: true, source: `import { jsx, jsxs } from "react/jsx-runtime";
export function Modal({ open, title, children }) { return open ? jsxs("div", { role: "dialog", "aria-modal": "true", "aria-label": title, children: [jsx("h2", { children: title }), children] }) : null; }` };
  }
  if (url.startsWith("file:") && url.endsWith(".tsx")) {
    const fileName = fileURLToPath(url);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
} });
const V = await soft("../src/lib/craft/counter-view.ts"), Q = await soft("../src/lib/craft/quiet-timer.ts"), L = await soft("../src/lib/craft/last-change.ts"), N = await soft("../src/lib/craft/needles.ts");
const { buildCraftView, buildCraftProjectList } = await import("../src/lib/craft.ts");
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const { CraftCounter } = await soft("../src/components/craft/CraftCounter.tsx");
const Chrome = await soft("../src/components/craft/CraftChrome.tsx");
const src = (path) => { try { return readFileSync(new URL(`../${path}`, import.meta.url), "utf8"); } catch { return ""; } };
const render = (view, props = {}) => renderToStaticMarkup(createElement(CraftScreen, { view, ...props }));
const read = (input) => counter(render(buildCraftView(input)));
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
const DONE_AT = "2026-12-10T23:00:00Z", NOW = "2026-12-19T18:00:00Z";

/**
 * One piece from its sections, as the loader reads them. A section = { name, rows: [words], ticked } (listed) or
 * { name, measured: { text, estimate, repeat }, done, reached, room } (measured: only its finished rounds are saved).
 */
function piece(id, name, sections, { word = "round", stitches = 36, sort = 0, ...part } = {}) {
  let row = 0;
  const items = [], segments = [];
  sections.forEach((s, i) => {
    const sid = `${id}-${s.name}`, from = row + 1, size = s.measured ? s.room ?? 60 : s.rows.length;
    const add = (n, words, done) => items.push({ id: `${sid}:${n}`, craft_part_id: id, craft_row: from + n - 1, task_id: sid, text: `${word === "round" ? "Rnd" : "Row"} ${n} · ${words}`, is_done: done, completed_at: done ? DONE_AT : null, sort_order: n });
    if (s.measured) for (let n = 1; n <= s.done; n++) add(n, s.words ?? "knit", true);
    else s.rows.forEach((words, k) => add(k + 1, words, k < (s.ticked ?? 0)));
    segments.push({ id: sid, part_id: id, task_id: sid, name: s.name, from_row: from, to_row: from + size - 1, sort_order: i, close_check: false, kind: s.measured ? "measured" : "fixed", match_segment_id: s.match ?? null,
      ...(s.measured ? { measure_text: s.measured.text, estimate_repeats: s.measured.estimate ?? null, repeat_rows: s.measured.repeat ?? 1, reached_at: s.reached ? "2026-12-19T17:00:00Z" : null, reached_count: s.reached ? Math.floor(s.done / (s.measured.repeat ?? 1)) : null } : {}) });
    row += size;
  });
  return { part: { id, name, total_rows: row, row_word: word, sort_order: sort, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: stitches, row_numbering: "straight", ...part }, items, segments };
}
function project(pieces, { name = "Winter mittens", active = pieces[0].part.id, gear = null, craft = "knit", ...rest } = {}) {
  return { project: { id: "project", name }, craft_project: { craft, gear, active_part_id: active }, parts: pieces.map((p) => p.part), items: pieces.flatMap((p) => p.items), segments: pieces.flatMap((p) => p.segments),
    task_titles: pieces.flatMap((p) => p.segments.map((s) => ({ id: s.task_id, title: s.name }))), plain_items: [], sessions: [], session_items: [], sitting_details: [], timer: null, server_now: NOW, ...rest };
}
/** craft_sections' answer for one section (084), with what the counter reads. */
const facts = (segment, done, extra = {}) => ({ segment_id: segment.id, section_key: `s:${segment.id}`, task_id: segment.id, name: segment.name, kind: segment.kind, open: segment.kind === "measured", row_word: "round", rows: done, done,
  repeats: done, repeat_rows: 1, row_in_repeat: 1, line: null, flat: false, side: null, stitches: null, start_stitches: null, shaping: null, measure: null, reached_at: null, reached_count: null, past_estimate: false, match: null, current: true,
  sort_order: segment.sort_order, from_row: segment.from_row, to_row: segment.to_row, numbering: "counted", ...extra });
const withFacts = (input, partId, segment, done, extra) => ({ ...input, sections: { part_id: partId, open: true, position: { part_id: partId, current_row: segment.from_row + done, finished: false, section_key: `s:${segment.id}`, segment_id: segment.id, kind: segment.kind, done, virtual: segment.kind === "measured" }, sections: [facts(segment, done, extra)] } });

const THUMB_GAP = "hand 3 in above the thumb gap";
const HAND = (done, extra = {}) => ({ name: "Hand", measured: { text: THUMB_GAP, estimate: 26 }, done, ...extra });
const TOP = range(6, () => "k1, ssk, knit to last 3, k2tog, k1");
const mitten1 = (hand, top = 0) => piece("m1", "Mitten 1", [{ name: "Cuff", rows: range(10, () => "k1, p1 rib"), ticked: 10 }, hand, { name: "Top decreases", rows: TOP, ticked: top }]);
const mitten2 = (hand = HAND(0)) => piece("m2", "Mitten 2", [{ name: "Cuff", rows: range(10, () => "k1, p1 rib"), ticked: 10 }, hand, { name: "Top decreases", rows: TOP }], { sort: 1 });
const hat = (ticked) => project([piece("h", "Ember hat", [{ name: "Ribbed brim", rows: range(8, () => "knit 1, purl 1 around"), ticked: 8 },
  { name: "Body", rows: range(24, (n) => (n === 1 ? "Switch to 4 mm needles. Knit every stitch" : "knit every stitch")), ticked }, { name: "Crown", rows: range(6, () => "decrease at each marker") }], { stitches: 84 })], { name: "Ember hat", gear: "3.5 mm and 4 mm needles" });

await test("S2B 1 a measured section (counter.png): Repeats completed 20, no bar and no total, 'Measure 3 in / Above the thumb gap' with Mark reached, Next round, − and + on; it never asks to move on at the estimate", () => {
  const c = read(project([mitten1(HAND(20)), mitten2()], { gear: "3.5 mm needles" }));
  assert.deepEqual([c.project, c.part, c.section], ["Winter mittens", "Mitten 1", "Hand"]);
  assert.deepEqual([c.eyebrow, c.number, c.of, c.bar], ["Repeats completed", "20", null, null]);
  assert.deepEqual(c.meta, ["36 stitches", "3.5 mm needles"]);
  assert.deepEqual(c.cue, { kind: "measure", title: "Measure 3 in", text: "Above the thumb gap", button: "Mark reached" });
  assert.deepEqual([c.primary, c.primaryOff, c.minusOff, c.plusOff], ["Next round", false, false, false]);
  const past = read(project([mitten1(HAND(27)), mitten2()]));
  assert.deepEqual([past.number, past.of, past.primary, past.cue.button], ["27", "past the estimate", "Next round", "Mark reached"]);
  const zero = read(project([mitten1(HAND(0)), mitten2()]));
  assert.deepEqual([zero.number, zero.minusOff, zero.plusOff], ["0", true, false], "− is off at 0 repeats");
});

await test("S2B 2 the first round after Mark reached (reached.png): Round 1 of 6 with the bar at 0, 'Hand complete · 20 repeats' and Match Mitten 2; matched it offers Undo match; from round 2 on the cue is Up next", () => {
  const base = project([mitten1(HAND(20, { reached: true })), mitten2()], { gear: "3.5 mm needles" });
  const c = read(base);
  assert.deepEqual([c.section, c.eyebrow, c.number, c.of, c.bar], ["Top decreases", "Round", "1", "of 6 rounds", "0"]);
  assert.deepEqual(c.cue, { kind: "complete", title: "Hand complete · 20 repeats", text: "Use this count on Mitten 2?", button: "Match Mitten 2" });
  assert.deepEqual([c.minusOff, c.plusOff, c.primary], [true, false, "Next round"], "− is off at round 1: it never reaches back into the Hand");
  const matched = read(project([mitten1(HAND(20, { reached: true })), mitten2(HAND(0, { match: "m1-Hand" }))]));
  assert.deepEqual(matched.cue, { kind: "complete", title: "Hand complete · 20 repeats", text: "Mitten 2 will use this as a guide.", button: "Undo match" });
  const later = read(project([mitten1(HAND(20, { reached: true }), 1), mitten2()]));
  assert.deepEqual([later.number, later.cue], ["2", { kind: "next", title: "Up next", text: "4 more rounds after this one.", button: null }]);
  // No other open Hand, or one already matched to something else: nothing to match.
  assert.equal(read(project([mitten1(HAND(20, { reached: true }))])).cue.button, null);
  assert.equal(read(project([mitten1(HAND(20, { reached: true })), mitten2(HAND(0, { match: "elsewhere" }))])).cue.button, null);
  assert.equal(read(project([mitten1(HAND(20, { reached: true })), mitten2(HAND(18, { reached: true }))])).cue.button, null);
});

await test("S2B 3 Match on the other piece: its measuring cue says 'Mitten 1 reached at 20'; its own count is untouched", () => {
  const two = mitten2(HAND(0, { match: "m1-Hand" })), hand = two.segments[1];
  const c = read(withFacts(project([mitten1(HAND(20, { reached: true })), two], { active: "m2" }), "m2", hand, 0, { measure: { text: THUMB_GAP, amount: 3, unit: "in", estimate: 26, so_far: null }, match: { name: "Hand", part_name: "Mitten 1", reached_count: 20 } }));
  assert.deepEqual([c.part, c.number, c.cue.title, c.cue.text], ["Mitten 2", "0", "Measure 3 in", "Above the thumb gap · Mitten 1 reached at 20"]);
});

await test("S2B 4 a listed round (fixed.png): its number of its section, the bar, the needle change on the cue before the next section, the needles beside the stitches; the last round reads Finish round with + off", () => {
  const c = read(hat(2));
  assert.deepEqual([c.eyebrow, c.number, c.of, c.bar, c.instruction, c.meta], ["Round", "3", "of 24 rounds", "8.3", "Knit every stitch", ["84 stitches", "4 mm needles"]]);
  assert.deepEqual(c.cue, { kind: "next", title: "Up next", text: "21 more rounds after this one.", button: null });
  const last = read(hat(23));
  assert.deepEqual([last.number, last.primary, last.plusOff, last.minusOff, last.cue.title, last.cue.text], ["24", "Finish round", true, false, "Next · Crown", "Decrease at each marker"]);
  // The brim's last round names the change its next section starts with.
  const brim = hat(0); brim.items.find((item) => item.id === "h-Ribbed brim:8").is_done = false;
  const b = read(brim);
  assert.deepEqual([b.number, b.primary, b.cue.title, b.cue.text], ["8", "Finish round", "Next · Body", "Switch to 4 mm needles."]);
});

await test("S2B 5 flat rows (flat.png): Row 28 · Wrong side of 40 rows; a measured repeat of 2 rows at 37 and 1 reads 'Row 2 of 2 · Wrong side' under 37; in the round no side is shown", () => {
  const scarf = piece("s", "Moss scarf", [{ name: "Border", rows: range(8, () => "knit across"), ticked: 8 }, { name: "Seed stitch", rows: range(40, () => "Knit 1, purl 1 to the last stitch. Knit 1"), ticked: 27 }], { word: "row", stitches: 29 });
  const seed = scarf.segments[1];
  const c = read(withFacts(project([scarf], { name: "Moss scarf", gear: "5 mm needles" }), "s", seed, 27, { kind: "fixed", open: false, row_word: "row", flat: true, side: "ws" }));
  assert.deepEqual([c.eyebrow, c.number, c.of, c.primary], ["Row · Wrong side", "28", "of 40 rows", "Next row"]);
  assert.deepEqual([c.instruction, c.meta], ["Knit 1, purl 1 to the last stitch. Knit 1", ["29 stitches", "5 mm needles"]]);
  const open = piece("s", "Moss scarf", [{ name: "Seed stitch", measured: { text: "scarf 60 in from the start", repeat: 2 }, done: 75, room: 200 }], { word: "row", stitches: 29 });
  const m = read(withFacts(project([open], { name: "Moss scarf" }), "s", open.segments[0], 75, { row_word: "row", flat: true, side: "ws", repeats: 37, repeat_rows: 2, row_in_repeat: 2, line: { line: 2, of: 2, words: "purl 1, knit 1 across", stitch_type: null, stitch_change: 0 } }));
  assert.deepEqual([m.eyebrow, m.number, m.of, m.instruction], ["Repeats completed", "37", "Row 2 of 2 · Wrong side", "Purl 1, knit 1 across"]);
  assert.doesNotMatch(render(buildCraftView(hat(2))), /(Right|Wrong) side/);
});

await test("S2B 6 'about N in so far' only with a row gauge; a cm section in cm; nothing at 0", () => {
  const p = piece("sl", "Sleeve", [{ name: "Sleeve", measured: { text: "sleeve 18 in from the cuff", estimate: 72 }, done: 31, room: 120 }]);
  const cue = (done, measure) => read(withFacts(project([p], { name: "Sleeve" }), "sl", p.segments[0], done, { measure: { text: "sleeve 18 in from the cuff", amount: 18, unit: "in", estimate: 72, so_far: null, ...measure } })).cue.text;
  assert.equal(cue(31, {}), "From the cuff");
  assert.equal(cue(31, { so_far: 4.4286 }), "From the cuff · about 4.4 in so far");
  assert.equal(cue(31, { so_far: 4.4286, unit: "cm" }), "From the cuff · about 11.2 cm so far");
  assert.equal(V.soFarText({ done: 0, measure: { text: "x", amount: 1, unit: "in", estimate: null, so_far: 0 } }), null);
});

await test("S2B 7 a check due before this round is the cue (Done); a quarter row reads '½ of this row done'; a long instruction drops a size", () => {
  const input = hat(2);
  input.plain_items = [{ id: "marker", task_id: "h-Body", text: "Check: marker still at the start?", is_done: false, sort_order: 2.5 }];
  const c = read(input);
  assert.deepEqual([c.cue.kind, c.cue.title, c.cue.button], ["check", "Before this round", "Done"]);
  const q = piece("q", "Blanket", [{ name: "Rows", rows: range(6, () => "sc across"), ticked: 2 }], { word: "row", quarters: true, quarter: 2, quarter_row: 3 });
  assert.equal(read(project([q])).of, "of 6 rows · ½ of this row done");
  const long = hat(2); long.items.find((item) => item.id === "h-Body:3").text = `Rnd 3 · ${"knit to the marker, slip it, ".repeat(3)}`;
  assert.match(render(buildCraftView(long)), /<h1 class="ck-instruction" data-long="">/);
  assert.doesNotMatch(render(buildCraftView(hat(2))), /data-long/);
});

await test("S2B 8 finished: ✓, 'Section complete.', Undo finish, − and + off; reached at 0 says nothing was knitted and ⋯ has no Undo rounds…, Fix count… or Ripped back…", () => {
  const done = project([mitten1(HAND(20, { reached: true }), 6)]);
  const c = read(done);
  assert.deepEqual([c.eyebrow, c.number, c.instruction, c.of, c.meta], ["Finished", "✓", "Section complete.", null, []]);
  assert.deepEqual([c.cue.title, c.primary, c.primaryOff, c.minusOff, c.plusOff], ["All sections complete.", "Undo finish", false, true, true]);
  assert.ok(menuLines(render(buildCraftView(done))).includes("Fix count…"));
  const zero = project([piece("c", "Cowl", [{ name: "Body", measured: { text: "cowl 8 in" }, done: 0, reached: true }])], { counter_changes: [{ id: "chg", kind: "mark_reached", part_id: "c", section_name: "Body", section_key: "s:c-Body", created_at: NOW, count: 0, check_text: null }] });
  assert.equal(read(zero).cue.title, "Marked reached · nothing was knitted.");
  const lines = menuLines(render(buildCraftView(zero)));
  for (const label of ["Undo rounds…", "Fix count…", "Ripped back…"]) assert.equal(lines.includes(label), false, label);
});

await test("S2B 9 the big button has one line: no 'round 20 → 21' under it, and the screen never sends the retired part-wide fix or 074's timer", () => {
  const html = render(buildCraftView(project([mitten1(HAND(20)), mitten2()])));
  const button = html.match(/<button type="button" class="ck-primary"[\s\S]*?<\/button>/)?.[0] ?? assert.fail("no big button");
  assert.doesNotMatch(button, /<small|→/);
  const all = ["CraftScreen", "CraftCounter", "CraftChrome", "CraftDetails", "CraftSheets", "CraftScreenMenu", "CraftPace", "CraftPage"].map((name) => src(`src/components/craft/${name}.tsx`));
  assert.ok(all.every((text) => text.length > 0), "every file of the screen is read");
  const code = all.join("\n") + src("src/lib/craft/quiet-timer.ts");
  assert.doesNotMatch(code, /["'`/]timer["'`]\s*,\s*\{/, "no send(\"timer\", …)");
  assert.doesNotMatch(code, /\/timer[`"']/);
  assert.doesNotMatch(code, /mode:\s*["']fix["']/);
});

await test("S2B 10 the ⋯ menu in the brief's order, then slice 1's lines, Reset and Remove", () => {
  const view = buildCraftView(project([mitten1(HAND(20)), mitten2()]));
  const lines = menuLines(render({ ...view, conversions_open: 1, can_remove: true, ravelry: { available: true, connected: true, links: [], yarns: [] } }));
  assert.deepEqual(lines, ["Fix count…", "Ripped back…", "Undo last change…", "Undo rounds…", "Add a note…", "Yarn & tools", "Ravelry…", "Keep screen awake", "Projects", "Parts…", "Open project page",
    "Convert this project…", "Switch back to listed rounds…", "Check round labels…", "Reset craft screen…", "Remove from craft screen"]);
  assert.equal(menuLines(render(view)).includes("Ravelry…"), false, "no Ravelry line without Ravelry");
});

await test("S2B 11 offline (rule 14): 'Offline · not saved', and Next, −, + and the cue are off; they are on again with the connection; an unanswered tap offers Retry", () => {
  const view = buildCraftView(project([mitten1(HAND(20)), mitten2()]));
  const on = Object.fromEntries(["projects", "parts", "timer", "awake", "cue", "next", "undo", "count", "note", "pattern", "ravelry"].map((key) => [key, () => {}]));
  const draw = (props) => counter(`${renderToStaticMarkup(createElement(CraftCounter, { model: V.counterModel(view), view, offset: 0, carry: 0, busy: null, offline: false, hidden: false, notice: null, onDismiss() {}, onRetry: null, awake: false, ravelry: false, notes: [], undoFinish: true, on, ...props }))}<aside class="ck-pane ck-right"`);
  const off = draw({ offline: true });
  assert.match(off.footnote, /^Offline · not saved/);
  assert.deepEqual([off.primaryOff, off.minusOff, off.plusOff, off.number], [true, true, true, "20"]);
  const back = draw({});
  assert.deepEqual([back.primaryOff, back.minusOff, back.plusOff], [false, false, false]);
  assert.match(back.footnote, /Ready when you are/);
  assert.match(draw({ onRetry() {} }).footnote, /Not saved\. The connection dropped\.Retry/);
  assert.deepEqual([draw({ busy: "next" }).primaryOff, draw({ busy: "next" }).plusOff], [true, true], "one write at a time");
  assert.match(draw({ notice: { id: 1, text: "Count adjusted", button: { label: "Undo", onClick() {} } } }).footnote, /^Count adjustedUndo$/, "a message takes the footnote's place");
});

await test("S2B 12 the footnote's last tap and the timer's clock: today's saved time plus the running sitting, so a pause keeps the number", () => {
  const at = (s) => V.lastTapText(new Date(Date.parse(NOW) - s * 1000).toISOString(), Date.parse(NOW));
  assert.deepEqual([V.lastTapText(null, 0), at(2), at(12), at(200), at(7300), at(200_000)], ["Ready when you are", "Just tapped", "Last tap · 12s ago", "Last tap · 3m ago", "Last tap · 2h ago", "Last tap · 2d ago"]);
  assert.deepEqual([0, 1118, 3725].map(V.dayClockText), ["00:00", "18:38", "1:02:05"]);
  // 18 minutes saved, 2 min 20 s running → 20:20; the pause saves 2 minutes, and the clock still reads 20:20.
  const shown = V.dayClockSeconds(18, 140);
  assert.equal(V.dayClockText(shown), "20:20");
  assert.equal(V.dayClockText(V.dayClockSeconds(20, 0, V.carryAfter(shown, 20))), "20:20");
  assert.equal(V.carryAfter(shown, 10), 0, "ten minutes less is not a rounding: the saved time is shown");
  const timer = { id: "t", project_id: "project", part_id: "m1", running_since: "2026-12-19T17:40:00Z", paused_at: null, banked_seconds: 0, adjust_seconds: 0, version: 3, first_started_at: "2026-12-19T17:40:00Z", from_row: 30, from_quarter: 0, started_date: "2026-12-19", updated_at: "2026-12-19T17:40:00Z", created_at: "2026-12-19T17:40:00Z" };
  const c = read(project([mitten1(HAND(20)), mitten2()], { timer, sessions: [{ id: "x", session_date: "2026-12-19", created_at: "2026-12-19T15:00:00Z", started_at: null, minutes: 18, note: null, exclude_from_stats: false }] }));
  assert.deepEqual([c.clock, c.timer], ["38:00", "Pause timer"]);
});

// ── The quiet timer: what may be sent again (085: a call that saved nothing is only known by the timer's state) ──────
/** A made-up server: `answers` in order ("drop" = no answer came back, though the call may have arrived). */
function fakeTimer(answers) {
  const sent = []; let n = 0;
  const post = async (body) => { sent.push({ ...body }); const a = answers.shift() ?? { ok: true, status: 200 }; await a.wait; return a === "drop" ? { ok: false, status: null } : a; };
  return { sent, quiet: Q.createQuietTimer(post, () => `key-${++n}`) };
}
await test("S2B 13 quiet timer: a pause that got no answer is never sent after a newer start; the retry of the latest call has the same key and body", async () => {
  const { sent, quiet } = fakeTimer(["drop", { ok: true, status: 200 }]);
  const lost = await quiet.pause("m1", 7);
  assert.deepEqual([lost.state, quiet.waiting()], ["unanswered", "pause"]);
  await quiet.start("m1"); // The newer tap: the old pause is dropped for good.
  assert.equal(quiet.retry(), null);
  await quiet.settle("m1");
  assert.deepEqual(sent.map((b) => [b.action, b.client_key]), [["pause", "key-1"], ["start", "key-2"], ["settle", "key-3"]]);
  const again = fakeTimer(["drop", { ok: false, status: 503 }, { ok: true, status: 200 }]);
  await again.quiet.pause("m1", 7);
  assert.equal((await again.quiet.retry()).state, "unanswered", "a failing server may be asked again");
  assert.equal((await again.quiet.retry()).state, "answered");
  assert.equal(again.quiet.retry(), null, "answered: never again");
  assert.deepEqual(again.sent, [0, 1, 2].map(() => ({ action: "pause", client_key: "key-1", part_id: "m1", expected_version: 7 })), "the same call, byte for byte");
});
await test("S2B 14 quiet timer: a pause still waiting its turn when a start is tapped is not sent at all; a refusal (409, 400) is an answer; 'busy' is not", async () => {
  let let1; const wait = new Promise((done) => { let1 = done; });
  const { sent, quiet } = fakeTimer([{ ok: true, status: 200, wait }, { ok: true, status: 200 }]);
  const first = quiet.start("m1"); await Promise.resolve(); await Promise.resolve(); // on its way
  const queued = quiet.pause("m1", 1), last = quiet.start("m1");
  let1();
  assert.deepEqual([(await first).state, (await queued).state, (await last).state], ["answered", "superseded", "answered"]);
  assert.deepEqual(sent.map((b) => b.action), ["start", "start"]);
  assert.deepEqual([{ ok: false, status: 409, reason: "stale" }, { ok: false, status: 400 }, { ok: false, status: 409, reason: "busy" }, { ok: false, status: 500 }, { ok: false, status: null }, { ok: true, status: 200 }].map(Q.quietUnanswered), [false, false, true, true, true, false]);
});
await test("S2B 15 quiet timer: coming back to the page sends an unanswered tap first (the same key), else settles; a settle never outranks a tap on its way; pause names the version on the screen", async () => {
  const back = fakeTimer(["drop", { ok: true, status: 200 }]);
  await back.quiet.start("m1");
  const out = await back.quiet.settle("m1");
  assert.deepEqual([out.state, out.action], ["answered", "start"]);
  assert.deepEqual(back.sent.map((b) => [b.action, b.client_key]), [["start", "key-1"], ["start", "key-1"]]);
  let go; const wait = new Promise((done) => { go = done; });
  const busy = fakeTimer([{ ok: true, status: 200, wait }]);
  const tap = busy.quiet.pause("m1", 4); await Promise.resolve(); await Promise.resolve();
  assert.equal((await busy.quiet.settle("m1")).state, "superseded");
  go(); assert.equal((await tap).state, "answered");
  assert.deepEqual(busy.sent, [{ action: "pause", client_key: "key-1", part_id: "m1", expected_version: 4 }]);
  const s = src("src/components/craft/CraftScreen.tsx");
  assert.match(s, /quiet\.pause\(part\?\.id \?\? null, timer\.version\)/);
  assert.match(s, /setTimeout\(\(\) => \{ void settle\(\); \}, 0\)/, "settles on load");
  assert.match(s, /visibilityState === "visible"\) \{ void settle\(\); start\(\); \}/, "and when it is visible again");
});

// ── Undo last change ─────────────────────────────────────────────────────────
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const place = (key, done, kind = "measured", extra = {}) => ({ part_id: "m1", section_key: key, done, kind, finished: false, repeat_rows: 1, ...extra });
const change = (n, kind, extra = {}) => ({ id: uid(n), kind, part_id: "m1", segment_id: "m1-Hand", section_name: "Hand", created_at: `2026-12-19T17:${String(n).padStart(2, "0")}:00Z`, undone_at: null, client_key: `tap-${n}`, ticked_ids: [], details: {}, ...extra });
const next = (n, from, to, item) => change(n, "next", { ticked_ids: [item], details: { reply: { previous_position: place("s:m1-Hand", from), position: place("s:m1-Hand", to) } } });
const lastOf = (changes, hand = HAND(20)) => buildCraftView(project([mitten1(hand), mitten2()], { recent_changes: changes })).last_change;
await test("S2B 16 Undo last change… names the newest change still in effect and uses its own undo: a Next or a correction goes back by a correction from the place on the screen", () => {
  const n = lastOf([next(1, 18, 19, "m1-Hand:19"), next(2, 19, 20, "m1-Hand:20")]);
  assert.deepEqual([n.title, n.text, n.undo], ["Next round", "Hand · 19 → 20 repeats", { via: "row", body: { part_id: "m1", mode: "correct", to_row: 19, position: { section_key: "s:m1-Hand", done: 20 } } }]);
  const minus = lastOf([next(1, 20, 21, "m1-Hand:21"), change(2, "minus", { details: { reply: { previous_position: place("s:m1-Hand", 21), position: place("s:m1-Hand", 20) } } })]);
  assert.deepEqual([minus.title, minus.text, minus.undo.body.to_row], ["Count adjusted", "Hand · 21 → 20 repeats", 21]);
  assert.equal(lastOf([change(3, "fix", { details: { reply: { previous_position: place("s:m1-Hand", 8), position: place("s:m1-Hand", 20) } } })]).title, "Fix count");
  assert.equal(lastOf([]), null);
  assert.match(render(buildCraftView(project([mitten1(HAND(20)), mitten2()], { recent_changes: [next(2, 19, 20, "m1-Hand:20")] }))), /<span>Undo last change…<small>Next round · Hand · 19 → 20 repeats<\/small><\/span>/);
  assert.match(render(buildCraftView(project([mitten1(HAND(20))]))), /disabled=""[^>]*>(?:<svg[\s\S]*?<\/svg>)?<span>Undo last change…<\/span>/, "off with nothing to take back");
});
await test("S2B 17 Undo last change… pressed again goes one further back (an undo's key names what it took back); a piece that has moved on is never offered", () => {
  const undo2 = change(3, "minus", { client_key: L.undoKey(uid(2)), details: { reply: { previous_position: place("s:m1-Hand", 20), position: place("s:m1-Hand", 19) } } });
  assert.equal(L.undoneBy(undo2.client_key), uid(2));
  const once = lastOf([next(1, 18, 19, "m1-Hand:19"), next(2, 19, 20, "m1-Hand:20"), undo2], HAND(19));
  assert.deepEqual([once.id, once.text, once.undo.body.to_row], [uid(1), "Hand · 18 → 19 repeats", 18], "the undo itself and the change it took back are both passed over");
  assert.equal(lastOf([next(2, 19, 20, "m1-Hand:20")], HAND(17)), null, "ripped back since: its rounds are gone");
  assert.equal(lastOf([next(2, 19, 20, "m1-Hand:20")], HAND(25)), null, "the count has moved on another way");
});
await test("S2B 18 Undo last change… for the others: Mark reached, a Next that finished a section, Match, Switch back, added rounds, Add back", () => {
  const reached = [mitten1(HAND(20, { reached: true })), mitten2(HAND(0, { match: "m1-Hand" }))];
  const at = (c, pieces = reached) => buildCraftView(project(pieces, { recent_changes: [c] })).last_change;
  assert.deepEqual([at(change(1, "mark_reached", { details: { count: 20 } })).text, at(change(1, "mark_reached", { details: { count: 20 } })).undo], ["Hand reached at 20 repeats", { via: "reached", change_id: uid(1) }]);
  const m = at(change(2, "match", { part_id: "m2", segment_id: "m2-Hand", details: { match_segment_id: "m1-Hand", match_part_id: "m1" } }));
  assert.deepEqual([m.text, m.undo], ["Mitten 2 · Hand uses Mitten 1's count as a guide", { via: "match", segment_id: "m2-Hand" }]);
  assert.equal(at(change(2, "match", { part_id: "m2", segment_id: "m2-Hand", details: { match_segment_id: "m1-Hand" } }), [mitten1(HAND(20, { reached: true })), mitten2()]), null, "already unmatched");
  assert.deepEqual([at(change(3, "switch_back")).undo.via, at(change(4, "raise", { details: { added: [41, 42] } })).text, at(change(5, "add_back", { details: { cut_minutes: 220 } })).text], ["switch-back", "2 rounds added to Mitten 1", "3 h 40 min added back to a sitting"]);
  const hatView = hat(0); hatView.items.find((item) => item.id === "h-Body:1").is_done = false;
  hatView.recent_changes = [change(6, "next", { part_id: "h", segment_id: "h-Ribbed brim", section_name: "Ribbed brim", ticked_ids: ["h-Ribbed brim:8"], details: { reply: { previous_position: place("s:h-Ribbed brim", 7, "fixed", { part_id: "h" }), position: place("s:h-Body", 0, "fixed", { part_id: "h" }) } } })];
  const crossed = buildCraftView(hatView).last_change;
  assert.deepEqual([crossed.text, crossed.undo], ["Ribbed brim · finished", { via: "row", body: { part_id: "h", mode: "undo_one", to_row: 8, expected_row: 9 } }]);
});

await test("S2B 19 − and + send one correction with a one-time key and the place on the screen, never a sitting; the toast's Undo is that change's own", () => {
  const s = src("src/components/craft/CraftScreen.tsx");
  const set = s.slice(s.indexOf("function setCount("), s.indexOf("const openUndo"));
  assert.match(set, /act\("count", "row", \{ part_id: part\.id, mode: "correct", client_key: key, position: view\.place, to_row: to \}/);
  assert.match(set, /say\("Count adjusted", undoOf\(reply, key\)\)/);
  assert.match(s, /return change && change\.client_key === key \?/, "never another screen's change");
  const m = V.counterModel(buildCraftView(project([mitten1(HAND(20)), mitten2()])));
  assert.deepEqual([m.minus, m.plus], [19, 21]);
});

await test("S2B 20 Projects: every project with its section and place, the shown one marked; the others are links to their own counter; no native select", () => {
  const list = (pieces, id, name) => { const p = project(pieces); return { craft_projects: [{ project_id: id, craft: "knit", active_part_id: p.craft_project.active_part_id }], projects: [{ id, name }], parts: p.parts.map((x) => ({ ...x, project_id: id })), items: p.items, segments: p.segments }; };
  const all = [list([mitten1(HAND(20)), mitten2()], "a", "Winter mittens"), list([piece("h", "Hat", [{ name: "Body", rows: range(24, () => "knit"), ticked: 2 }])], "b", "Ember hat"), list([piece("c", "Cowl", [{ name: "Body", rows: range(3, () => "knit"), ticked: 3 }])], "c", "Cowl")]
    .flatMap((input) => buildCraftProjectList(input));
  assert.deepEqual(all.map((p) => [p.name, p.section, p.place]), [["Winter mittens", "Hand", "20 repeats completed"], ["Ember hat", "Body", "Round 3 of 24"], ["Cowl", null, "Finished"]]);
  const html = renderToStaticMarkup(createElement(Chrome.ProjectsDialog, { projects: all, currentId: "a", currentName: "Winter mittens", onClose() {} }));
  assert.match(html, /<h2[^>]*>Your projects<\/h2>/);
  assert.match(html, /<button type="button" class="ck-line" aria-current="page">[\s\S]*?Winter mittens<small>Hand · 20 repeats completed<\/small>/);
  assert.match(html, /href="\/craft\/b"[\s\S]*?Ember hat<small>Body · Round 3 of 24<\/small>/);
  assert.match(html, /href="\/craft\/c"[\s\S]*?Cowl<small>Finished<\/small>/);
  assert.doesNotMatch(render(buildCraftView(hat(2))), /<select/);
});

await test("S2B 21 the page's own header: Baseline links to Today, Counter | Pace, Projects, the theme, ⋯; Pace shows today's Pace content and the counter keeps the pattern beside it", () => {
  const view = buildCraftView(project([mitten1(HAND(20)), mitten2()]));
  const html = render(view), head = html.match(/<header class="ck-header">[\s\S]*?<\/header>/)?.[0] ?? assert.fail("no header");
  assert.match(head, /<a[^>]*href="\/"[^>]*>|<a href="\/"/);
  const order = ["aria-label=\"Baseline: back to Today\"", "Counter</button>", "Pace</button>", "aria-label=\"Projects\"", "Change theme", "Craft screen menu"].map((needle) => head.indexOf(needle));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), JSON.stringify(order));
  assert.match(rightPane(html), /<h2>Parts<\/h2>/);
  const pace = render(view, { mode: "pace" });
  assert.match(pace, /data-view="pace"/);
  assert.match(pace, /Log sitting…/);
  assert.doesNotMatch(pace, /ck-actions/);
  assert.match(src("src/app/craft/[projectId]/page.tsx"), /<CraftPage projectId=\{projectId\} view=\{\(await searchParams\)\.view\} \/>/);
  assert.match(src("src/components/craft/CraftPage.tsx"), /mode=\{shown === "pace" \? "pace" : "counter"\}/);
  assert.match(src("src/components/craft/CraftChrome.tsx"), /document\.cookie = themeCookieString\(preference\)/);
});

await test("S2B 22 the needles beside the stitches come from the pattern's own words and the needles line, never a guess", () => {
  assert.deepEqual(["Switch to 4 mm needles. Knit", "change to US 7", "Switch to the larger needles", "switch to colour B", "knit to 4 mm before the end", null].map(N.needleChangeIn), [{ size: "4 mm" }, { size: "US 7" }, { size: null }, null, null, null]);
  const at = (row, changes, gear) => N.needlesNow(changes, gear, "knit", { part_id: "h", row });
  const body = [{ part_id: "h", row: 9, size: "4 mm" }];
  assert.deepEqual([at(3, body, "3.5 mm and 4 mm needles"), at(9, body, "3.5 mm and 4 mm needles"), at(20, body, null), at(3, body, null), at(3, [], "US 7 circular, 32 in")], ["3.5 mm and 4 mm needles", "4 mm needles", "4 mm needles", null, "US 7 needles"]);
  assert.equal(at(9, [{ part_id: "h", row: 5, size: null }], "4 mm needles, larger 4.5"), "4 mm needles, larger 4.5", "'the larger needles': the line as typed");
  assert.deepEqual([N.switchText("4 mm", "knit"), N.switchText("5 mm", "crochet")], ["Switch to 4 mm needles.", "Switch to the 5 mm hook."]);
});

await test("S2B 23 what a toast says when a section ends: where the knitting goes next, never 'Next' within a section", () => {
  const view = (input) => buildCraftView(input);
  assert.equal(V.arrivalText(view(project([mitten1(HAND(20, { reached: true })), mitten2()])), "m1"), "Top decreases · Round 1");
  assert.equal(V.arrivalText(view(project([mitten1(HAND(0)), mitten2()])), "m1"), "Hand · Start measuring");
  assert.equal(V.arrivalText(view(project([mitten1(HAND(20, { reached: true }), 6), mitten2()], { active: "m2" })), "m1"), "Mitten 2 · Hand · Start measuring");
  assert.equal(V.arrivalText(view(project([mitten1(HAND(20, { reached: true }), 6)])), "m1"), "Last section complete");
  assert.deepEqual([V.noticeMs("Count adjusted", true), V.noticeMs("Match removed", false)], [8500, 2600]);
});

console.log(`\nCraft slice 2 app: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
