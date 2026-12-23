#!/usr/bin/env node
// Craft slice 2, offline (no database).
// Part A: the write service refuses the retired part-wide Fix count and bad quiet-timer / row-gauge bodies before it
// reads anything; the two new routes are wired. A client that throws on any use proves nothing was read or written.
// Part B: the counter as a person reads it (every eyebrow, number, "of" line, cue and button), the quiet timer's rules
// for sending again, Undo last change, the ⋯ menu's order, Projects, Match and offline. The new modules load softly, so
// on 532c4a9 (Part A only) each Part B test fails on its own. The routes and the database are test-craft-slice2-app-db.mjs.
// Part C: the right pane's tabs, Pace's Add back, Log sitting on measured sections and the task panel (S2C, on 14b8630 each fails).
// Before the reviews: Not yet on a step due before this round counts nothing (S2N, on 9257e1f each fails).
// Fix round 1: taps a settle can't drop, minutes before a pause, switching projects, plain fabric only, one instruction for both panes, a due step before Match (S2R, on f73ddff each fails).
// Small round 2: finished projects under Finished, Mark reached's refusal in words that work (S2T, on 00c780b each fails).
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
  long.items.find((item) => item.id === "h-Body:3").text = `Rnd 3 · ${"knit to the marker, slip it, ".repeat(5)}`;
  assert.match(render(buildCraftView(long)), /<h1 class="ck-instruction" data-long="very">/, "over 110 characters the number gives it room");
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
  const all = ["CraftScreen", "CraftCounter", "CraftChrome", "CraftDetails", "CraftSheets", "CraftScreenMenu", "CraftPace", "CraftPacePage", "CraftBreakTime", "CraftPage"].map((name) => src(`src/components/craft/${name}.tsx`));
  assert.ok(all.every((text) => text.length > 0), "every file of the screen is read");
  const code = all.join("\n") + src("src/lib/craft/quiet-timer.ts");
  assert.doesNotMatch(code, /["'`/]timer["'`]\s*,\s*\{/, "no send(\"timer\", …)");
  assert.doesNotMatch(code, /\/timer[`"']/);
  assert.deepEqual([...code.matchAll(/send\("timer", ([^)]*\))/g)].map((m) => m[1]), ["timerAdjustBody(target.timer, delta)"], "074's timer route: Adjust time only");
  assert.doesNotMatch(code, /mode:\s*["']fix["']/);
});

await test("S2B 10 the ⋯ menu in the brief's order, then slice 1's lines, Reset and Remove", () => {
  const view = buildCraftView(project([mitten1(HAND(20)), mitten2()]));
  const lines = menuLines(render({ ...view, conversions_open: 1, can_remove: true, ravelry: { available: true, connected: true, links: [], yarns: [] } }));
  assert.deepEqual(lines, ["Fix count…", "Ripped back…", "Undo last change…", "Undo rounds…", "Adjust time…", "Timer break time…", "Add a note…", "Yarn & tools", "Ravelry…", "Keep screen awake", "Projects", "Pieces…", "Open project page",
    "Edit section…",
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
  assert.match(s, /setTimeout\(\(\) => \{[^}]*void settle\(\);\n    \}, 0\)/, "settles on load");
  assert.match(s, /visibilityState === "visible"\) \{ void settle\(\); start\(\); setLooks/, "and when it is visible again");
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
  assert.deepEqual([at(change(3, "switch_back")).undo.via, at(change(4, "raise", { details: { added: [41, 42] } })).text, at(change(5, "add_back", { details: { cut_minutes: 220 } })).text], ["switch-back", "2 rounds added to Mitten 1", "3 h 40 min added back to a session"]);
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

/** Your projects with nothing being opened. */
const STILL = { busy: null, failed: null, onLink() {}, retry() {}, onAnyway() {}, cancel() {} };
await test("S2B 20 Projects: every project with its section and place, the shown one marked; the others are links to their own counter; no native select", () => {
  const list = (pieces, id, name) => { const p = project(pieces); return { craft_projects: [{ project_id: id, craft: "knit", active_part_id: p.craft_project.active_part_id }], projects: [{ id, name }], parts: p.parts.map((x) => ({ ...x, project_id: id })), items: p.items, segments: p.segments }; };
  const all = [list([mitten1(HAND(20)), mitten2()], "a", "Winter mittens"), list([piece("h", "Hat", [{ name: "Body", rows: range(24, () => "knit"), ticked: 2 }])], "b", "Ember hat"), list([piece("c", "Cowl", [{ name: "Body", rows: range(3, () => "knit"), ticked: 3 }])], "c", "Cowl")]
    .flatMap((input) => buildCraftProjectList(input));
  assert.deepEqual(all.map((p) => [p.name, p.section, p.place]), [["Winter mittens", "Hand", "20 repeats completed"], ["Ember hat", "Body", "Round 3 of 24"], ["Cowl", null, "Finished"]]);
  const html = renderToStaticMarkup(createElement(Chrome.ProjectsDialog, { projects: all, currentId: "a", currentName: "Winter mittens", change: STILL, unsaved: "", onClose() {} }));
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
  assert.match(rightPane(html), /<h2>Mitten 1<\/h2>/); // Part C: the pattern pane's tabs, the piece's name first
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

// ══ Part C: the right pane, Pace and the task panel ══════════════════════════
const PV = await soft("../src/lib/craft/pattern-view.ts"), Craft = await import("../src/lib/craft.ts");
const PacePage = await soft("../src/components/craft/CraftPacePage.tsx"), Tools = await soft("../src/components/craft/CraftYarnTools.tsx"), Sheets = await import("../src/components/craft/CraftSheets.tsx");
const TaskCraft = await soft("../src/components/tasks/panel/TaskCraft.tsx"), { ChecklistSection } = await import("../src/components/tasks/ChecklistSection.tsx");
const html = (component, props) => { assert.equal(typeof component, "function", "the component exists"); return renderToStaticMarkup(createElement(component, props)); };
const words = (markup) => markup.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** One tab's panel, and its sections as a person reads them. */
const panel = (view, tab) => { const pane = rightPane(render(view)); const at = pane.indexOf(`data-tab="${tab}"`); assert.ok(at > 0, `the ${tab} tab is there`); const next = pane.indexOf('<div class="ck-panel"', at); return pane.slice(at, next < 0 ? undefined : next); };
const secs = (view) => [...panel(view, "pattern").matchAll(/<details class="ck-sec" data-state="(\w+)"( open="")?>([\s\S]*?)<\/details>/g)].map((m) => ({ state: m[1], open: Boolean(m[2]), name: words(m[3].match(/<span class="ck-sec-name">([^<]*)/)[1]), now: /class="ck-tag">Now</.test(m[3]),
  text: [...m[3].matchAll(/<p>([\s\S]*?)<\/p>/g)].map((p) => words(p[1])).slice(0, m[3].includes("craft-next") ? 0 : undefined), small: [...m[3].matchAll(/<small>([\s\S]*?)<\/small>/g)].map((p) => words(p[1])), body: m[3] }));
const send = async () => ({ ok: true, status: 200, body: null, error: null });

await test("S2C 1 the right pane is three tabs, all mounted, Pattern first, with the phone's × ; Bands, 'Coming up' and the Parts list are gone from it and Parts keeps 'Work on this piece' and 'Change total…'", () => {
  const view = buildCraftView(project([mitten1(HAND(20)), mitten2()])), pane = rightPane(render(view));
  const nav = pane.match(/<nav class="ck-tabs"[\s\S]*?<\/nav>/)?.[0] ?? assert.fail("no tabs");
  assert.deepEqual([...nav.matchAll(/aria-pressed="(true|false)">([\s\S]*?)<\/button>/g)].map((m) => [words(m[2]), m[1]]), [["Pattern", "true"], ["Notes", "false"], ["Yarn & tools", "false"]]);
  assert.match(nav, /aria-label="Back to counter"/);
  assert.deepEqual([...pane.matchAll(/<div class="ck-panel" data-tab="(\w+)"( hidden="")?>/g)].map((m) => [m[1], Boolean(m[2])]), [["pattern", false], ["notes", true], ["gear", true]]);
  assert.doesNotMatch(pane, /<h2>(Bands|Parts|Next rows)<\/h2>|Coming up|craft-strip/);
  const parts = html(Sheets.PartsSheet, { open: true, onClose() {}, view, send, onChangeTotal() {} });
  assert.match(parts, /aria-label="Work on this piece: Mitten 2"/);
  assert.match(parts, /aria-label="Change total: Mitten 1"/);
  assert.match(src("src/components/craft/CraftScreen.tsx"), /label: "Pieces…"/);
});

await test("S2C 2 Pattern (counter.png): 'Mitten 1', 'Section 2 of 3', done ✓ / now ● / later ○ with only the current one open; the measured section says to go by length, with the estimate and, only with a row gauge, about how long it is", () => {
  const m = mitten1(HAND(20)), base = project([m, mitten2()]), view = buildCraftView(base);
  assert.match(panel(view, "pattern"), /<h2>Mitten 1<\/h2><small>Section 2 of 3<\/small>/);
  const list = secs(view);
  assert.deepEqual(list.map((x) => [x.name, x.state, x.open, x.now]), [["Cuff", "done", false, false], ["Hand", "now", true, true], ["Top decreases", "later", false, false]]);
  assert.deepEqual(list[1].text, ["Go until it measures 3 in above the thumb gap."]);
  assert.deepEqual(list[1].small, ["About 26 rounds at your gauge. Go by length."]);
  assert.deepEqual([list[0].text, list[0].small], [["K1, p1 rib"], ["10 rounds worked"]]);
  assert.deepEqual([list[2].text, list[2].small], [["K1, ssk, knit to last 3, k2tog, k1"], ["6 rounds"]]);
  const measure = (so_far) => buildCraftView(withFacts(base, "m1", m.segments[1], 20, { measure: { text: THUMB_GAP, amount: 3, unit: "in", estimate: 26, so_far } }));
  assert.deepEqual(secs(measure(null))[1].small, ["About 26 rounds at your gauge. Go by length."], "no gauge: nothing is estimated from length");
  assert.match(secs(measure(2.9))[1].small.join(" | "), /^About 26 rounds at your gauge\. Go by length\. \| About 2\.9 in so far at your row gauge\.$/);
});

await test("S2C 3 a reached section reads '20 repeats worked · Match on Mitten 2'; the piece that uses it says 'Mitten 1 reached at 20.'", () => {
  const two = mitten2(HAND(0, { match: "m1-Hand" })), base = [mitten1(HAND(20, { reached: true })), two];
  assert.deepEqual(secs(buildCraftView(project(base)))[1].small, ["20 repeats worked · Match on Mitten 2"]);
  assert.deepEqual(secs(buildCraftView(project([base[0], mitten2()])))[1].small, ["20 repeats worked"]);
  const on2 = secs(buildCraftView(withFacts(project(base, { active: "m2" }), "m2", two.segments[1], 0, { match: { name: "Hand", part_name: "Mitten 1", reached_count: 20 } })));
  assert.ok(on2[1].small.includes("Mitten 1 reached at 20."), JSON.stringify(on2[1].small));
});

await test("S2C 4 a listed section holds its next rows with their section numbers; the hidden-pieces line and earlier steps lead the tab; a finished piece reads Finished with every section done; all finished lists the pieces", () => {
  const at = secs(buildCraftView(hat(2)));
  assert.deepEqual(at.map((x) => x.state), ["done", "now", "later"]);
  assert.match(at[1].body, /<h3 class="ck-next-head">Next rounds<\/h3><ol class="craft-next"><li class="craft-next-row"><span>round 3<\/span><p>knit every stitch<\/p><\/li>/);
  assert.deepEqual(at[1].small, ["Round 3 of 24"]);
  // A later listed section names each run of rounds with its own words.
  assert.deepEqual(PV.patternModel(buildCraftView((() => { const h = hat(0); h.items.forEach((item) => { if (item.craft_row > 5) item.is_done = false; }); return h; })())).sections[1].text, ["Round 1 · Switch to 4 mm needles. Knit every stitch", "Rounds 2–24 · Knit every stitch"]);
  const hidden = render({ ...buildCraftView(hat(2)), hidden_parts: 2 });
  assert.match(rightPane(hidden), /<p class="craft-menu-note" role="note">[^<]*2[^<]*<\/p>[\s\S]*<div class="ck-secs">/);
  const done = hat(24); done.items.forEach((item) => { item.is_done = true; item.completed_at = DONE_AT; }); done.craft_project.active_part_id = "h";
  assert.match(panel(buildCraftView(done), "pattern"), /<small>Finished<\/small>/);
  assert.ok(secs(buildCraftView(done)).every((x) => x.state === "done"));
  const all = structuredClone(done); all.craft_project.active_part_id = null;
  assert.match(words(panel(buildCraftView(all), "pattern")), /Ember hat All pieces finished\. Ember hat$/);
  const steps = hat(2); steps.plain_items = [{ id: "s1", task_id: "h-Ribbed brim", text: "Join the second skein", is_done: false, sort_order: 3 }];
  const pane = panel(buildCraftView(steps), "pattern");
  assert.ok(pane.indexOf("craft-earlier") > 0 && pane.indexOf("craft-earlier") < pane.indexOf("ck-secs"), "earlier steps before the sections");
});

await test("S2C 5 the textile band: mittens, scarf or hat by the project's name, else the yarn line and stars alone; decoration, dimmed in dark by the page's own theme", () => {
  assert.deepEqual(["Winter mittens", "Mittens 2", "Moss scarf", "Two scarves", "Ember hat", "Beanie", "Chatter blanket", "Raglan sweater"].map(PV.textileFor), ["mittens", "mittens", "scarf", "scarf", "hat", "hat", null, null]);
  const art = (name) => rightPane(render(buildCraftView(project([mitten1(HAND(20))], { name })))).match(/<div class="ck-textile" data-art="(\w+)" aria-hidden="true">/)?.[1];
  assert.deepEqual([art("Winter mittens"), art("Raglan sweater")], ["mittens", "yarn"]);
  const css = src("src/components/craft/craft-counter.css");
  assert.match(css, /\.ck-textile::after \{[^}]*light-dark\(transparent,/);
  assert.doesNotMatch(css + src("src/components/craft/CraftTextile.tsx") + src("src/components/craft/CraftDetails.tsx"), /prefers-color-scheme/);
});

await test("S2C 6 Notes: the list, its labels and Delete as before, 'Add note', and what to keep there when it is empty", () => {
  const with1 = project([mitten1(HAND(20))], { notes: [{ id: "n1", part_id: "m1", row: 3, text: "looser cast-on", session_id: null, created_at: "2026-12-18T17:00:00Z" }] });
  const notes = panel(buildCraftView(with1), "notes");
  assert.match(notes, /<h2>My notes<\/h2><button type="button" class="ck-outline">/);
  assert.match(words(notes), /Add note Whole-piece history: a note's row counts from the piece's first row, not from its section\. Round 3 · 2026-12-18 looser cast-on Delete/);
  assert.match(notes, /aria-label="Delete note: looser cast-on"/);
  assert.match(words(panel(buildCraftView(project([mitten1(HAND(20))])), "notes")), /Keep a note with the round you're working on\./);
});

await test("S2C 7 Yarn & tools: yarn, needles, row gauge, pattern and Ravelry each on their own; the row gauge is typed, with Ravelry's gauge beside it as a hint; no field shows until Edit", () => {
  const yarn = { id: "y1", part_id: null, name: "Shetland DK", color: "Plum", weight: "DK", yards_per_skein: 120, skeins_on_hand: 2, yards_needed: 200, from_ravelry: false };
  const link = { part_id: null, project: { title: "Mittens", url: "https://www.ravelry.com/projects/x/y", ravelry_id: 1 }, pattern: { name: "Star Mittens", designer: "A. Knitter" } };
  const base = buildCraftView(project([mitten1(HAND(20))], { gear: "US 4 dpns · 24 sts × 28 rows = 4 in stockinette" }));
  const show = (view) => panel(view, "gear");
  const page = show({ ...base, ravelry: { available: true, links: [link], yarns: [yarn] } });
  assert.deepEqual([...page.matchAll(/<section class="ck-tool" aria-label="([^"]*)"/g)].map((m) => m[1]), ["Yarn", "Needles", "Row gauge", "Pattern", "Ravelry"]);
  assert.match(page, /aria-label="Edit yarn Shetland DK"/); assert.match(page, />Add yarn</); assert.match(page, /aria-label="Edit the needles line"/);
  assert.match(words(page), /Row gauge Not set\. Add Ravelry's gauge: 24 sts × 28 rows = 4 in stockinette/);
  assert.match(words(page), /Pattern Star Mittens A\. Knitter/); assert.match(words(page), /Ravelry details/);
  assert.doesNotMatch(page, /<input/);
  assert.match(words(show({ ...base, row_gauge: 7 })), /Row gauge 7 rows per inch Edit/);
  const form = html(Tools.RowGauge, { value: 7, hint: null, fromRavelry: false, offline: false, onSave: async () => null, startOpen: true });
  assert.match(form, /<label for="ck-row-gauge">Rows per inch<\/label><input[^>]*inputMode="decimal"[^>]*value="7"/i);
  assert.deepEqual([...form.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]), ["Save", "Cancel", "Clear"]);
  assert.deepEqual(["7", " 7.5 ", "4,7", ".5"].map((t) => PV.parseRowGauge(t).value), [7, 7.5, 4.7, 0.5]);
  for (const bad of ["", "seven", "0", "1001", "-3", "7 rows"]) assert.ok(PV.parseRowGauge(bad).error, bad);
  assert.equal(PV.gaugeInGear("US 7 · pattern needs 437–722 yd"), null);
  assert.match(src("src/components/craft/CraftScreen.tsx"), /label: "Yarn & tools", icon: "needle", onSelect: \(\) => showTab\("gear", true\)/);
});

const sat = (id, minutes, detail = null) => [{ id, session_date: "2026-12-18", created_at: "2026-12-18T21:00:00Z", minutes, note: null, exclude_from_stats: false }, detail && { session_id: id, part_id: "m1", ...detail }];
const cutView = (minutes, cut, added_back = []) => { const [session, detail] = sat("s1", minutes, { ended_by: "break", cut_minutes: cut }); return buildCraftView(project([mitten1(HAND(20))], { sessions: [session], sitting_details: [detail], added_back })); };
/** The Pace page with one project's details, as the screen draws it. */
const pacePage = (view, props = {}) => html(PacePage.CraftPacePage, { openId: "project", pace: { reply: null, old: true, failed: false }, places: [], shown: { id: "project", view, failed: false }, runningId: null, change: { busy: null, failed: null, retry() {}, onAnyway() {}, onLink() {} }, unsaved: "", locked: false, busy: null, breakTime: null,
  on: { show() {}, resume() {}, again() {}, log() {}, addBack() {}, undoAddBack() {}, adjust() {}, remove() {} }, ...props });
const cutLine = (view, props = {}) => { const m = pacePage(view, props).match(/<p class="ck-cut">([\s\S]*?)<\/p>/)?.[1] ?? null; return m; };
await test("S2C 8 Pace: 'Ended by the timer · Add back 3 h 40 min'; once added, '… added back · Undo' while its minutes stand; never over 24 hours; nothing on other sittings; off while offline", () => {
  const offer = cutLine(cutView(60, 220));
  // Every sitting's line ends with Adjust time and Delete.
  assert.equal(words(offer), "Ended by the timer Add back 3 h 40 min Adjust time Delete");
  assert.match(offer, /<button type="button">Add back 3 h 40 min<\/button>/);
  assert.match(cutLine(cutView(60, 220), { locked: true }), /<button type="button" disabled="">Add back/);
  const added = cutLine(cutView(280, 220, [{ change_id: "c1", session_id: "s1", minutes_after: 280 }]));
  assert.equal(words(added), "Ended by the timer · 3 h 40 min added back Undo Adjust time Delete");
  assert.doesNotMatch(cutLine(cutView(300, 220, [{ change_id: "c1", session_id: "s1", minutes_after: 280 }])), />Undo</, "edited since: the server would refuse this Undo");
  assert.equal(words(cutLine(cutView(900, 600))), "Ended by the timer · 10 h can't be added back: the sitting would be over 24 hours Adjust time Delete");
  assert.equal(cutLine(cutView(840, 600)) === null, false); assert.match(cutLine(cutView(840, 600)), /Add back 10 h/, "24 hours exactly is allowed");
  const [session, detail] = sat("s1", 60, { ended_by: "pause", cut_minutes: null });
  assert.equal(words(cutLine(buildCraftView(project([mitten1(HAND(20))], { sessions: [session], sitting_details: [detail] })))), "Adjust time Delete");
  const screen = src("src/components/craft/CraftScreen.tsx");
  assert.match(screen, /act\(label, "add-back", \{ action: "add", session_id: sitting\.id \}/);
  assert.match(screen, /act\(label, "add-back", \{ action: "undo", change_id: changeId \}/);
  assert.match(src("src/lib/craft/write-service.ts"), /too_long: "[^"]+", changed_since: "[^"]+"/);
});

await test("S2C 9 Log sitting while a measured section is open: only its finished rounds, never Top decreases' round 1, not even as 'Partway through'; corrected rounds are left out of what it says it saves", () => {
  const input = project([mitten1(HAND(20)), mitten2()]);
  input.items.forEach((item) => { if (item.id.startsWith("m1-Hand")) item.completed_at = "2026-12-19T16:00:00Z"; });
  const log = (data) => html(Sheets.LogSittingSheet, { open: true, onClose() {}, view: buildCraftView(data), part: buildCraftView(data).active_part, send, onSaved() {} });
  const page = log(input), options = [...page.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
  assert.ok(options.length > 0);
  assert.ok(!options.some((o) => /Top decreases/.test(o)) && !/Top decreases/.test(page), "the next section is never offered");
  assert.doesNotMatch(page, /Partway through/);
  assert.match(words(page), /Saves Hand rounds 1–20/);
  const corrected = { ...input, corrected_ids: range(5, (n) => `m1-Hand:${n + 15}`) };
  assert.match(words(log(corrected)), /Saves Hand rounds 1–15/);
  assert.match(words(log(corrected)), /15 rounds this sitting/);
  assert.doesNotMatch(words(log(corrected)), /already in an earlier sitting/);
  // After Mark reached the numbers jump: "last full round" is a round that exists, never a bare "Round 70".
  const after = log(project([mitten1(HAND(20, { reached: true })), mitten2()]));
  assert.doesNotMatch(after, /<option[^>]*>Round \d+<\/option>/);
  assert.match(after, /Partway through Top decreases round 1/, "with no measured section open the next round is offered, as before");
});

await test("S2C 10 the task panel: 'Winter mittens · Hand · Repeats completed 20' and Resume knitting to the project; none for a plain task; an open measuring step reads 'Mark reached on the counter' with no tick box", () => {
  const input = project([mitten1(HAND(20)), mitten2()]);
  const resume = Craft.craftResumeOf?.(input) ?? assert.fail("craftResumeOf exists");
  assert.deepEqual(resume, { project_id: "project", craft: "knit", line: "Winter mittens · Hand · Repeats completed 20" });
  const ready = (craft) => ({ status: "ready", craft });
  const line = html(TaskCraft.TaskCraftLine, { state: ready({ resume, measure_step_ids: [] }) });
  assert.match(line, /<p>Winter mittens · Hand · Repeats completed 20<\/p><a[^>]*href="\/craft\/project"[^>]*>Resume knitting<\/a>/);
  for (const state of [ready({ resume: null, measure_step_ids: [] }), { status: "loading" }, { status: "failed" }]) assert.equal(html(TaskCraft.TaskCraftLine, { state }), "");
  const items = [{ id: "a", text: "Rnd 1 · knit", is_done: true, sort_order: 1 }, { id: "b", text: "Check: hand 3 in above the thumb gap?", is_done: false, sort_order: 2 }, { id: "c", text: "Weave in ends", is_done: false, sort_order: 3 }];
  const list = (state) => html(ChecklistSection, { checklist: items, onToggle() {}, onAdd() {}, onUpdate() {}, onDelete() {}, onCraftRetry() {}, craftStep: (item) => TaskCraft.craftStepState(state, item) }).match(/<li[\s\S]*?<\/li>/g);
  const open = list(ready({ resume, measure_step_ids: ["b"] }));
  assert.deepEqual(open.map((li) => /type="checkbox"/.test(li)), [true, false, true]);
  assert.match(words(open[1]), /Check: hand 3 in above the thumb gap\? Mark reached on the counter/);
  assert.match(list({ status: "loading" })[1], /type="checkbox"[^>]*disabled=""/, "while it loads the box can't be tapped");
  assert.equal(/disabled=""/.test(list({ status: "loading" })[2]), false);
  // Slice 3 (Fable's finding 3): a failed read can't tell, so the step isn't ticked here; it says why and offers Try again. Other lines are free.
  const failed = list({ status: "failed" });
  assert.deepEqual(failed.map((li) => /disabled=""/.test(li)), [false, true, false]);
  assert.match(words(failed[1]), /The counter didn't load, so this can't be ticked here yet\. Try again/);
  assert.match(src("src/components/tasks/panel/TaskPanelBody.tsx"), /onCraftRetry=\{reloadCraft\}/);
  assert.match(src("src/components/tasks/panel/TaskPanelBody.tsx"), /<TaskCraftLine state=\{craft\} \/>/);
});

// ── Not yet (Brent, 12/21) ───────────────────────────────────────────────────
const First = await soft("../src/lib/craft/check-first.ts");
/** Mitten 2's cuff as it was: 17 rib rounds, the step, then 2 plain rounds; standing on round 18. */
const CUFF_STEP = "Check: cuff 2.5 in from cast-on? Then switch to US 7";
const cuff = ({ rib = range(17, (n) => (n > 14 ? "(est.) k1, p1 rib" : "k1, p1 rib")), steps = [CUFF_STEP], ticked = rib.length, word = "round", name = "Mitten 2", after = ["knit (US 7)", "knit (US 7)"], craft = "knit" } = {}) => {
  const input = project([piece("m2", name, [{ name: "Cuff", rows: [...rib, ...after], ticked }], { word })], { craft });
  input.plain_items = steps.map((text, i) => ({ id: `step-${i + 1}`, task_id: "m2-Cuff", text, is_done: false, sort_order: rib.length + 0.5 + i / 10 }));
  return input;
};
const sheet = (input) => { const view = buildCraftView(input); assert.ok(view.due_checks.length, "a step is due"); return html(Sheets.CheckFirstSheet, { view, checks: view.due_checks /* 9257e1f's prop, so it fails there on its words */, onClose() {}, onYes: async () => null, onNotYet() {}, onAnyway() {} }); };

await test("S2N 1 Not yet sends nothing and leaves the count and the step; 'Count … anyway' sends one Next and never the step; Yes sends the step, then the round, and stops if the step isn't saved", async () => {
  const s = src("src/components/craft/CraftScreen.tsx"), sheets = src("src/components/craft/CraftSheets.tsx");
  assert.doesNotMatch(s, /onNotYet=\{[^}]*nextRowNow/, "Not yet never sends a Next");
  assert.match(s, /onClose=\{close\} onYes=\{\(\) => checkFirst\(\)\.yes\(\)\} onNotYet=\{\(\) => checkFirst\(\)\.notYet\(\)\} onAnyway=\{\(\) => checkFirst\(\)\.anyway\(\)\}/);
  assert.match(sheets, /onClick=\{onNotYet\}[^>]*>Not yet<\/Button>/);
  assert.match(sheets, /onClick=\{onAnyway\}[^>]*>\{words\.anyway\}<\/Button>/);
  const press = async (button, reply = { ok: true }) => {
    const log = [];
    const actions = First.checkFirstActions({ checkIds: ["step-1"], close: () => log.push("close"), next: () => log.push("next"), tickChecks: async (ids) => { log.push(["check", ids]); return reply; } });
    return [await actions[button](), log];
  };
  assert.deepEqual((await press("notYet"))[1], ["close"]);
  assert.deepEqual((await press("anyway"))[1], ["close", "next"]);
  assert.deepEqual(await press("yes"), [null, [["check", ["step-1"]], "close", "next"]]);
  assert.deepEqual(await press("yes", { ok: false, error: "Offline" }), ["Offline", [["check", ["step-1"]]]], "the sheet stays open with the reason");
  // With nothing sent, the same view stands: round 18, the step still the cue.
  const c = read(cuff());
  assert.deepEqual([c.number, c.cue.kind, c.cue.text, c.cue.button], ["18", "check", "Cuff 2.5 in from cast-on? Then switch to US 7", "Done"]);
});

await test("S2N 2 the words on Brent's cuff: keep going with k1, p1 rib, the extra rounds aren't counted, and 'Count round 18 anyway' set apart from Yes and Not yet", () => {
  const out = sheet(cuff()), t = words(out);
  assert.match(t, /Yes marks the step done, then round 18\. Not yet counts nothing\. Keep going with k1, p1 rib until it's done; the extra rounds aren't counted\./);
  assert.match(out, />Not yet<\/button><button type="submit"[^>]*>Yes, done<\/button><\/div><div class="craft-anyway"><button type="button"[^>]*>Count round 18 anyway<\/button><small>The step moves to your earlier steps\.<\/small>/);
  assert.doesNotMatch(t, /Not yet ticks/);
  const two = words(sheet(cuff({ steps: [CUFF_STEP, "Check: rib 2 in wide"] })));
  assert.match(two, /Done them\? Yes marks the steps done, then round 18\. Not yet counts nothing\. Keep going with k1, p1 rib until they're done; the extra rounds aren't counted\./);
  assert.match(two, /The steps move to your earlier steps\./);
});

await test("S2N 3 the general line when no stitch plainly carries on: no earlier round in the section, rows that take turns, a shaping round, a step that isn't a length; rows and crochet read as rows, with the section's own number", () => {
  const GENERAL = (word) => new RegExp(`Not yet counts nothing\\. Extra ${word}s you work first aren't counted\\.`);
  // The step comes before the section's first round: the brim's rib is another section's.
  const first = hat(0); first.plain_items = [{ id: "s", task_id: "h-Body", text: "Check: brim 2 in from cast-on?", is_done: false, sort_order: 0.5 }];
  const brim = words(sheet(first));
  assert.match(brim, GENERAL("round"));
  assert.match(brim, /Yes marks the step done, then round 1\..*Count round 1 anyway/, "the Body's round 1, not the piece's round 9");
  // Flat: right and wrong side take turns.
  const flat = (rib) => words(sheet(cuff({ rib, word: "row", name: "Scarf", after: ["knit"], steps: ["Check: 4 in from cast-on?"] })));
  const turns = flat(range(6, (n) => (n % 2 ? "knit" : "purl")));
  assert.match(turns, GENERAL("row"));
  assert.match(turns, /then row 7\..*Count row 7 anyway/);
  assert.match(flat(range(6, () => "Knit every stitch")), /Keep going with knit every stitch until it's done; the extra rows aren't counted\./);
  assert.match(flat(["knit"]), GENERAL("row"), "one row alone can't say what the other side does");
  assert.match(words(sheet(cuff({ rib: range(4, () => "sc in each st across"), word: "row", name: "Blanket", craft: "crochet", after: ["sc in each st across"], steps: ["Check: 2 in tall?"] }))), /Keep going with sc in each st across until it's done; the extra rows aren't counted\. .*Count row 5 anyway/);
  // Never told to go on decreasing, or to knit on past a stitch count.
  assert.match(words(sheet(cuff({ rib: range(4, () => "k1, ssk, knit to last 3, k2tog, k1") }))), GENERAL("round"));
  assert.match(words(sheet(cuff({ steps: ["Check: 48 sts, 13 between BOR and marker"] }))), GENERAL("round"));
  assert.match(words(sheet(cuff({ steps: ["Check: gauge 20 sts = 4 in?"] }))), GENERAL("round"));
});

// ── Fix round 1 (after both reviews of f73ddff) ──────────────────────────────
const held = () => { let go; const wait = new Promise((done) => { go = done; }); return { answer: { ok: true, status: 200, wait }, go: () => go() }; };
const actionsOf = (sent) => sent.map((b) => b.action);

await test("S2R 1 a tap is never dropped by a settle: Pause or Start queued behind a settle that is still out is sent, whatever settles come after; a later tap still wins; an unanswered Pause goes again as the same call", async () => {
  for (const tap of ["pause", "start"]) {
    const out = held(), { sent, quiet } = fakeTimer([out.answer]);
    const load = quiet.settle(null); await Promise.resolve(); await Promise.resolve(); // on its way
    const tapped = tap === "pause" ? quiet.pause("m1", 3) : quiet.start("m1");
    const back = quiet.settle(null); // hide and return, while the tap waits its turn
    const again = quiet.settle(null);
    out.go();
    assert.deepEqual([(await load).state, (await tapped).state, (await back).state, (await again).state], ["answered", "answered", "superseded", "superseded"], tap);
    assert.deepEqual(actionsOf(sent), ["settle", tap], "the tap was sent, and no settle after it");
    await quiet.settle(null);
    assert.deepEqual(actionsOf(sent), ["settle", tap, "settle"], "settling works again after the tap's answer");
  }
  const out = held(), later = fakeTimer([out.answer]);
  const load = later.quiet.settle(null); await Promise.resolve(); await Promise.resolve();
  const pause = later.quiet.pause("m1", 3), start = later.quiet.start("m1"), settle = later.quiet.settle(null);
  out.go(); await load;
  assert.deepEqual([(await pause).state, (await start).state, (await settle).state], ["superseded", "answered", "superseded"], "Pause then Start: the later tap wins");
  assert.deepEqual(actionsOf(later.sent), ["settle", "start"]);
  const slow = held(), lost = fakeTimer(["drop", slow.answer]);
  assert.equal((await lost.quiet.pause("m1", 3)).state, "unanswered");
  const first = lost.quiet.settle(null), second = lost.quiet.settle(null);
  assert.equal(lost.quiet.retry(), null, "it is already going again");
  slow.go();
  assert.deepEqual([(await first).action, (await first).state, (await second).state], ["pause", "answered", "superseded"]);
  assert.deepEqual(lost.sent.map((b) => [b.action, b.client_key]), [["pause", "key-1"], ["pause", "key-1"]], "the same call, the same key, once");
  assert.equal(lost.quiet.waiting(), null);
});

const P = await import("../src/lib/pace.ts"), CE = await import("../src/lib/craft/estimate.ts");
await test("S2R 2 the minutes before a pause count toward their round's speed (12 min + 1 min = 780 s a round) with no units of their own; several pauses add up; without a finished round there is no speed", () => {
  const session = (id, minutes, items, round = null) => ({ id, minutes, item_ids: items, in_progress_item_ids: [], ...(round ? { partway_round_ids: [round] } : {}), session_date: "2026-12-21", task_id: null, extra_units: null, extra_work_type: null, exclude_from_stats: false });
  const entries = [{ item_id: "r21", work_type: "knit", scope: "main", units: 1 }];
  const speed = (sessions) => { const [s] = P.computeMeasuredSpeeds(P.allocateSessions(sessions, [], entries, new Map())); return s ? [s.seconds_per_unit, s.units, s.minutes] : null; };
  assert.deepEqual(speed([session("a", 12, [], "r21"), session("b", 1, ["r21"])]), [780, 1, 13]);
  assert.deepEqual(speed([session("a", 12, [], "r21"), session("b", 5, [], "r21"), session("c", 1, ["r21"])]), [1080, 1, 18]);
  assert.equal(speed([session("a", 12, [])]), null);
  assert.deepEqual(speed([session("a", 12, []), session("b", 1, ["r21"])]), [60, 1, 1], "a sitting that names no round is time only");
});

await test("S2R 3 today's target holds: a round paused yesterday and finished today adds its minutes to today's speed, not to this morning's; that sitting no longer asks for its rows", () => {
  const rows = range(6, (n) => ({ id: `r${n}`, task_id: "t", text: `Rnd ${n} · knit`, is_done: n < 5, sort_order: n, unit_count: 10, work_type: "knit", completed_at: n < 4 ? "2026-12-19T18:00:00Z" : n === 4 ? "2026-12-21T18:00:00Z" : null, craft_part_id: "p", craft_row: n }));
  const session = (id, date, minutes, items, round) => ({ id, minutes, item_ids: items, in_progress_item_ids: [], ...(round ? { partway_round_ids: [round] } : {}), session_date: date, task_id: "t", extra_units: null, extra_work_type: null, exclude_from_stats: false, ended_at: `${date}T18:00:00Z` });
  const estimate = (round) => CE.buildCraftEstimate({ parts: [{ id: "p", name: "Hat", sort_order: 0, total_rows: 6, row_word: "round" }], active_part_id: "p",
    rows: rows.map((r) => ({ item_id: r.id, part_id: "p", row: r.craft_row, is_done: r.is_done, completed_at: r.completed_at })),
    pace: { project: { unit_label: "stitches", target_date: "2026-12-22", pace_settings: null }, sections: [], items: rows, today: "2026-12-21",
      tasks: [{ id: "t", title: "Body", status: "In Progress", section_id: null, is_sample: false, estimated_minutes: null, unit_count: null, work_type: "knit" }],
      sessions: [session("a", "2026-12-19", 30, ["r1", "r2", "r3"]), session("b", "2026-12-20", 40, [], round), session("c", "2026-12-21", 5, ["r4"])] } });
  const plain = estimate(null), counted = estimate("r4");
  assert.deepEqual(counted.today_target, plain.today_target, "this morning's target");
  assert.deepEqual([plain, counted].map((e) => e.sittings_without_rows.map((s) => s.id)), [["b"], []]);
  assert.notDeepEqual(plain.sheet.facts, counted.sheet.facts, "today's speed has the 40 minutes");
});

const Sw = await soft("../src/lib/craft/project-switch.ts");
await test("S2R 4 choosing another project: one call to that project, before it opens; a double tap is one call; no answer stays and says so, and Retry or choosing it again sends the same call; a load or return never sends one", async () => {
  const saved = (minutes, ended_by = "switch") => ({ ok: true, status: 200, body: { result: { saved: { minutes, ended_by, project_id: "mittens", project_name: "Winter mittens" } } } });
  const make = (answers) => { const sent = []; let n = 0; const quiet = Q.createQuietTimer(async (body, to) => { sent.push([body.action, body.client_key, to]); const a = answers.shift() ?? { ok: true, status: 200, body: { result: { saved: null } } }; await a.wait; return a === "drop" ? { ok: false, status: null } : a; }, () => `key-${++n}`); return { sent, quiet, chooser: Sw.createProjectSwitch(quiet) }; };
  const one = make([saved(12)]);
  const [first, second] = await Promise.all([one.chooser.choose("hat"), one.chooser.choose("hat")]);
  assert.deepEqual([first.does, first.saved.minutes, second.does], ["go", 12, "stay"]);
  assert.deepEqual(one.sent, [["switch", "key-1", "hat"]]);
  const none = make([]);
  assert.deepEqual(await none.chooser.choose("hat"), { does: "go", saved: null }, "no timer running: it opens and says nothing");
  const lost = make(["drop", { ok: false, status: 503 }, saved(12)]);
  assert.equal((await lost.chooser.choose("hat")).does, "failed");
  assert.deepEqual([lost.quiet.switching(), lost.quiet.waiting()], ["hat", null]);
  assert.equal((await lost.quiet.settle(null)).state, "superseded", "a return to the page doesn't switch by itself");
  assert.equal((await lost.chooser.choose("hat")).does, "failed");
  assert.deepEqual([(await lost.chooser.choose("hat")).saved.minutes, lost.quiet.switching()], [12, null]);
  assert.deepEqual(lost.sent, [["switch", "key-1", "hat"], ["switch", "key-1", "hat"], ["switch", "key-1", "hat"]], "one key, so one sitting");
  const stayed = make(["drop"]);
  await stayed.chooser.choose("hat"); stayed.quiet.forgetSwitch();
  await stayed.quiet.settle(null);
  assert.deepEqual(stayed.sent.map((s) => s[0]), ["switch", "settle"], "closing the list drops the choice for good");
  assert.equal(Sw.savedElsewhereText(saved(12).body.result.saved), "12 min saved on Winter mittens.");
  assert.equal(Sw.savedElsewhereText(saved(45, "break").body.result.saved), "Winter mittens timer ended at your break time · 45 min saved. Add back is in Pace.");
  Sw.leaveNote("hat", "12 min saved on Winter mittens.", 1000);
  assert.deepEqual([Sw.takeNote("scarf", 1000), Sw.takeNote("hat", 1000), Sw.takeNote("hat", 1000)], [null, "12 min saved on Winter mittens.", null], "said once, on the project it was left for");
  const s = src("src/components/craft/CraftScreen.tsx");
  assert.doesNotMatch(s, /switchTo/, "the screen itself never switches: only the links do");
  assert.match(src("src/components/tasks/panel/TaskCraft.tsx"), /onClick=\{\(event\) => change\.onLink\(event, resume\.project_id\)\}/);
});

await test("S2R 5 the list says when the sitting got no answer, with Retry and a way on; another project's running timer is one quiet line with Pause where 'Last tap' is, and none when it is paused or here", () => {
  const projects = [{ id: "a", name: "Winter mittens", craft: "knit", progress: null }, { id: "b", name: "Ember hat", craft: "knit", progress: null }];
  const dialog = (change) => html(Chrome.ProjectsDialog, { projects, currentId: "a", currentName: "Winter mittens", change: { ...STILL, ...change }, unsaved: Sw.switchUnsavedText("Winter mittens"), onClose() {} });
  assert.match(words(dialog({ failed: "b" })), /No answer\. The Winter mittens timer may not be saved yet\. ?Retry ?Open Ember hat anyway/);
  assert.match(dialog({ failed: "b" }), /role="alert"/);
  assert.doesNotMatch(words(dialog({})), /No answer|Retry|anyway/);
  assert.match(dialog({ busy: "b" }), /<a[^>]*aria-busy="true"[^>]*href="\/craft\/b"|<a[^>]*href="\/craft\/b"[^>]*aria-busy="true"/);
  assert.equal(Sw.switchUnsavedText(null), "No answer. A running timer may not be saved yet.");
  const timer = (running) => ({ user_id: "u", project_id: "mittens", part_id: null, sitting_started_at: "2026-12-19T17:40:00Z", running_since: running ? "2026-12-19T17:40:00Z" : null, paused_at: null, banked_seconds: 60, adjust_seconds: 0, start_row: 1, start_quarter: 0, version: 4, last_done_seconds: null });
  const line = (extra) => render(buildCraftView({ ...hat(2), ...extra })).match(/<div class="ck-elsewhere"[\s\S]*?<\/div>/)?.[0] ?? null;
  const other = { timer: timer(true), timer_project: { id: "mittens", name: "Winter mittens" } };
  assert.match(words(line(other)), /^Winter mittens timer is running ?Pause$/);
  assert.match(render(buildCraftView({ ...hat(2), ...other })).match(/<div class="ck-footnote">[\s\S]*/)[0], /class="ck-elsewhere"/, "in the footnote, so it takes no room from the count");
  assert.match(line(other), /<button type="button" aria-label="Pause the Winter mittens timer">Pause<\/button>/);
  assert.equal(line({ timer: timer(false), timer_project: other.timer_project }), null);
  assert.equal(line({ timer: { ...timer(true), project_id: "project" } }), null);
  assert.match(src("src/components/craft/CraftScreen.tsx"), /quiet\.pause\(null, elsewhere\.version, elsewhere\.project_id\)/, "for the timer version on the screen, sent to its own project");
});

await test("S2R 6 'Keep going with …' only for plain fabric: Fable's nine all get the general line; Brent's cuff still says k1, p1 rib", () => {
  const GENERAL = /Not yet counts nothing\. Extra (?:round|row)s you work first aren't counted\./;
  const says = (input) => words(sheet(input));
  const twice = (text) => range(2, () => text);
  const nine = [twice("k to marker, cdd, k to end"), twice("knit to 3 before gap, w&t"), ["pick up 12 sts along the gap"], twice("k1, m1p, k to end"), twice("2 sc in each st around"),
    twice("BO 4, k to end"), ["k1, pm, k to end"], ["purl", "purl", "knit", "knit"]];
  for (const rib of nine) assert.match(says(cuff({ rib, steps: ["Check: 3 in from cast-on?"] })), GENERAL, rib.join(" / "));
  assert.match(says(cuff({ steps: ["Check: move to the 16 in circular needle"] })), GENERAL, "a needle's length is not a length to reach");
  assert.match(says(cuff({ steps: ["Move to the 16 in circular needle"] })), GENERAL);
  for (const plain of ["k1, p1 rib", "K2, P2 ribbing", "knit 1, purl 1 around", "2x2 rib", "rib", "work in rib", "knit", "Knit every stitch", "purl all sts", "knit around", "garter stitch", "stockinette", "sc in each st across", "hdc in each stitch around", "dc around"]) {
    assert.match(says(cuff({ rib: twice(plain) })), new RegExp(`Keep going with ${plain.charAt(0).toLowerCase()}${plain.slice(1)} until it's done`, "i"), plain);
  }
  for (const not of ["k2, p1", "k3tog", "knit 4", "knit to end of needle", "sc 6", "knit, then join", "chart A", "rib 5, turn", "purl 2 together", "2x1 rib, cable"]) assert.match(says(cuff({ rib: twice(not) })), GENERAL, not);
  assert.match(says(cuff()), /Keep going with k1, p1 rib until it's done; the extra rounds aren't counted\./);
  assert.match(says(cuff({ rib: ["join, k1, p1 rib", ...range(4, () => "k1, p1 rib")] })), /Keep going with k1, p1 rib/, "a first round that joins doesn't hide the rib");
});

await test("S2R 7 the Pattern pane says what the counter says: rounds 31, 32 (the decrease, with its stitch change) and 33; a decrease on row 2 of a repeat of 4; an increase; no shaping; a listed round with shaping", () => {
  const PAIRED = "knit to 3 before the marker, k2tog, k1, slip marker, k1, ssk, knit to end";
  const at = (done, extra) => {
    const one = piece("sl", "Sleeve", [{ name: "Sleeve", measured: { text: "sleeve 17 in from the cuff", estimate: 72 }, done, room: 120 }], { stitches: 60 });
    const view = buildCraftView(withFacts(project([one], { name: "Sleeve" }), "sl", one.segments[0], done, { line: { line: 1, of: 1, words: "knit, slipping the marker", stitch_type: null, stitch_change: 0 }, ...extra }));
    const now = secs(view).find((x) => x.now);
    return { counter: counter(render(view)), text: now.text, small: now.small };
  };
  const shape = (round, next, extra = {}) => ({ done: 3, total: 10, remaining: 7, next_round: next, next_in: next - round, next_number: 4, next_change: -2, next_words: PAIRED, current: next === round, final_stitches: 40, ...extra });
  const said = [31, 32, 33].map((round) => at(round - 1, { stitches: round === 33 ? 52 : 54, shaping: round === 33 ? shape(33, 40, { done: 4, remaining: 6, next_number: 5 }) : shape(round, 32) }));
  assert.deepEqual(said.map((x) => x.counter.instruction), ["Knit, slipping the marker", "Knit to 3 before the marker, k2tog, k1, slip marker, k1, ssk, knit to end", "Knit, slipping the marker"]);
  for (const x of said) assert.equal(x.text[0], x.counter.instruction);
  assert.match(said[1].small.join(" | "), /Round 32 · Decrease round · Decrease 4 of 10 · 54 → 52 stitches/);
  assert.equal(said[1].counter.meta[0], "54 → 52 stitches");
  const four = at(1, { repeat_rows: 4, row_in_repeat: 2, line: { line: 2, of: 4, words: "purl", stitch_type: null, stitch_change: 0 }, stitches: 54, shaping: shape(2, 2) });
  assert.deepEqual([four.counter.instruction, four.text[0]], [`K${PAIRED.slice(1)}`, `Round 2 of 4 · K${PAIRED.slice(1)}`]);
  const more = at(7, { stitches: 40, shaping: shape(8, 8, { next_change: 2, next_words: "k1, m1l, knit to last st, m1r, k1" }) });
  assert.deepEqual([more.counter.instruction, more.text[0]], ["K1, m1l, knit to last st, m1r, k1", "K1, m1l, knit to last st, m1r, k1"]);
  assert.match(more.small.join(" | "), /Increase round · Increase 4 of 10 · 40 → 42 stitches/);
  const plain = at(7, {});
  assert.deepEqual([plain.counter.instruction, plain.text[0]], ["Knit, slipping the marker", "Knit, slipping the marker"]);
  // A listed section with shaping: the round in "Next rounds" too, and no "knit" above it.
  const listed = hat(2), body = listed.segments.find((x) => x.id === "h-Body");
  const view = buildCraftView(withFacts(listed, "h", body, 2, { kind: "fixed", open: false, stitches: 84, shaping: shape(3, 3) })), now = secs(view).find((x) => x.now);
  assert.equal(counter(render(view)).instruction, `K${PAIRED.slice(1)}`);
  assert.match(words(now.body), new RegExp(`round 3 ${PAIRED} round 4 knit every stitch`, "i"));
});

await test("S2R 8 a step due before round 1 comes before Match: its words and Done, one at a time, then Match (or Undo match) while still on round 1; with none due Match shows at once", () => {
  const THUMB = "Thumb: put 13 sts on waste yarn";
  const step = (id, text, order, done) => ({ id, task_id: "m1-Hand", text, is_done: done, sort_order: order });
  const cue = (steps, two = mitten2()) => read(project([mitten1(HAND(20, { reached: true })), two].filter(Boolean), { plain_items: steps })).cue;
  const MATCH = { kind: "complete", title: "Hand complete · 20 repeats", text: "Use this count on Mitten 2?", button: "Match Mitten 2" };
  assert.deepEqual(cue([step("a", THUMB, 100, false)]), { kind: "check", title: "Before round 1", text: THUMB, button: "Done" });
  assert.deepEqual(cue([step("a", THUMB, 100, true)]), MATCH);
  assert.deepEqual(cue([]), MATCH, "no step: at once, as today");
  assert.deepEqual([[false, false], [true, false], [true, true]].map(([a, b]) => cue([step("a", THUMB, 100, a), step("b", "Weave in the thumb tail", 101, b)])).map((x) => [x.title, x.text, x.button]),
    [["Before round 1 · 1 of 2", THUMB, "Done"], ["Before round 1", "Weave in the thumb tail", "Done"], [MATCH.title, MATCH.text, MATCH.button]]);
  const toast = (done) => V.arrivalText(buildCraftView(project([mitten1(HAND(20, { reached: true })), mitten2()], { plain_items: [step("a", THUMB, 100, done)] })), "m1");
  assert.deepEqual([toast(false), toast(true)], ["Hand complete · Top decreases · Round 1", "Top decreases · Round 1"], "the toast names what was finished while the step holds the cue");
  const matched = mitten2(HAND(0, { match: "m1-Hand" }));
  assert.deepEqual([cue([step("a", THUMB, 100, false)], matched).button, cue([step("a", THUMB, 100, true)], matched).button], ["Done", "Undo match"]);
  assert.deepEqual([cue([step("a", THUMB, 100, false)], null).button, cue([step("a", THUMB, 100, true)], null)], ["Done", { ...MATCH, text: "5 more rounds after this one.", button: null }], "no other mitten to match");
});

// ── Small round 2: finished projects in the list, and Mark reached's refusal ─────
await test("S2T 1 finished = stage Done or Cancelled, or every piece finished; On Hold, no pieces, an open measured section and one finished piece of two stay with the rest", () => {
  const one = (id, stage, pieces, active) => { const p = project(pieces.length ? pieces : [hatPiece(id, 0)], active ? { active } : {}); return { craft_projects: [{ project_id: id, craft: "knit", active_part_id: active ?? null }], projects: [{ id, name: id, ...(stage ? { stage } : {}) }], parts: pieces.length ? p.parts.map((x) => ({ ...x, project_id: id })) : [], items: p.items, segments: p.segments }; };
  const hatPiece = (id, ticked) => piece(`${id}-p`, "Hat", [{ name: "Body", rows: range(4, () => "knit"), ticked }]), second = (id) => piece(`${id}-q`, "Pompom", [{ name: "Top", rows: range(2, () => "knit") }], { sort: 1 });
  const finished = (...args) => { const [option] = buildCraftProjectList(one("x", ...args)); return [option.finished ?? null, option.place]; };
  assert.deepEqual(finished("Done", [hatPiece("x", 1)]), ["Finished", "Round 2 of 4"], "whatever its count says");
  assert.deepEqual(finished("Cancelled", [hatPiece("x", 1)])[0], "Cancelled");
  assert.deepEqual(finished("Cancelled", [hatPiece("x", 4)])[0], "Cancelled");
  for (const stage of ["On Hold", "Planned", "Ready", "In Progress", "Blocked", "Review", "Proposed", null]) assert.equal(finished(stage, [hatPiece("x", 1)])[0], null, String(stage));
  assert.deepEqual(finished("Planned", [hatPiece("x", 4)]), ["Finished", "Finished"], "every piece finished");
  const [two] = buildCraftProjectList(one("x", "Planned", [hatPiece("x", 4), second("x")], "x-p"));
  assert.equal(two.finished, undefined, "the active piece is finished, the other isn't");
  assert.equal(finished("Planned", [piece("x-p", "Cowl", [{ name: "Body", measured: { text: "cowl 8 in", estimate: 5 }, done: 9 }])])[0], null, "past the estimate, still open");
  assert.equal(finished("Planned", [])[0], null, "no pieces yet");
  assert.equal(finished("Done", [])[0], "Finished");
});

await test("S2T 2 Your projects: Finished is one closed row under the list, with its number, a real button; the shown project is always in the main list, once; Cancelled and Finished are the second lines; links stay links", () => {
  const p = (id, finished = null, place = "Round 5 of 24") => ({ id, name: `Project ${id}`, craft: "knit", progress: "round 5 of 24", section: "Body", place, ...(finished ? { finished } : {}) });
  const show = (projects, currentId = "a", change = STILL) => html(Chrome.ProjectsDialog, { projects, currentId, currentName: `Project ${currentId}`, change, unsaved: "No answer.", onClose() {} });
  const split = (markup) => { const at = markup.indexOf('<div class="ck-lines ck-over">'); return at < 0 ? [markup, null] : [markup.slice(0, at), markup.slice(at)]; };
  const names = (markup) => [...markup.matchAll(/Project (\w+)<small>([^<]*)/g)].map((m) => [m[1], m[2]]);
  const [main, over] = split(show([p("a"), p("b", "Finished"), p("c"), p("d", "Cancelled")]));
  assert.deepEqual(names(main), [["a", "Body · Round 5 of 24"], ["c", "Body · Round 5 of 24"]], "today's order and look");
  assert.deepEqual(names(over), [["b", "Finished"], ["d", "Cancelled"]], "never a round");
  const row = over.match(/<button type="button" class="ck-line" aria-expanded="false" aria-controls="([^"]+)">([\s\S]*?)<\/button><div id="([^"]+)" hidden="">/);
  assert.ok(row, over.slice(0, 500));
  assert.deepEqual([row[1] === row[3], words(row[2])], [true, "Finished 2 projects"]);
  assert.match(over, /<a class="ck-line" href="\/craft\/b"|<a[^>]*href="\/craft\/b"[^>]*class="ck-line"/);
  assert.match(words(split(show([p("a"), p("b", "Finished")]))[1]), /^Finished 1 project /);
  assert.equal(split(show([p("a"), p("c")]))[1], null, "none finished: no row");
  const [shown, rest] = split(show([p("a"), p("b", "Finished"), p("c", "Finished")], "b"));
  assert.deepEqual([names(shown).map(([id]) => id), names(rest).map(([id]) => id)], [["a", "b"], ["c"]]);
  assert.match(shown, /aria-current="page"[\s\S]*?Project b/);
  const [only, others] = split(show([p("a", "Finished"), p("b", "Finished")], "a"));
  assert.deepEqual([names(only).map(([id]) => id), names(others).map(([id]) => id)], [["a"], ["b"]], "every project finished: the shown one stays in the list");
  assert.equal(split(show([p("a", "Finished")]))[1], null, "the only one is on the screen");
  const failed = show([p("a"), p("b", "Finished")], "a", { ...STILL, failed: "b" });
  assert.match(words(failed), /No answer\. ?Retry ?Open Project b anyway/);
  const chrome = src("src/components/craft/CraftChrome.tsx");
  assert.match(chrome, /const \[open, setOpen\] = useState\(false\)/, "closed each time the dialog opens");
  assert.match(src("src/components/craft/CraftScreen.tsx"), /\{sheet === "projects" && <ProjectsDialog/, "a new dialog each time");
});

const M = await import("../src/lib/craft/measured.ts");
await test("S2T 3 Mark reached refused for a round in a saved session: the brief's words for one counted round; several, a gap, none counted, one left partway, rows, and a piece that moved each say what is true", () => {
  const says = ({ current = 21, held = [[21, "linked"]], n = (row) => row, word = "round", from = 1, part = "p", message } = {}) => {
    const last = Math.max(current, ...held.map(([row]) => row));
    const row_states = Array.from({ length: last }, (_, i) => i + 1).map((row) => ({ row, done: row < current, linked: held.some(([r, how]) => r === row && how === "linked"), in_progress: held.some(([r, how]) => r === row && how === "partway") }));
    return M.inSittingText({ active_part: { id: "p", current_row: current }, row_numbers: Object.fromEntries(row_states.map((s) => [s.row, { n: n(s.row) }])), row_states, segments: [{ id: "s", from_row: from, to_row: 100 }] }, { part_id: part, segment_id: "s", message }, word);
  };
  assert.equal(says(), "Not marked: round 21 was counted in a saved session, then taken off. If you knitted it, tap Next, then Mark reached. If not: Ripped back in the ⋯ menu, Rip back, tap + once, then Mark reached. Nothing was changed.");
  assert.match(says({ current: 48, held: [[48, "linked"]], from: 28, n: (row) => row - 27 }), /^Not marked: round 21 was counted/, "the section's own number");
  assert.match(says({ word: "row" }), /^Not marked: row 21 was counted/);
  assert.equal(says({ held: [[21, "linked"], [22, "linked"]] }), "Not marked: rounds 21–22 were counted in a saved session, then taken off. If you knitted that far, tap Next 2 times, then Mark reached. If not: tap + once, then Ripped back in the ⋯ menu from round 21, Rip back, then Mark reached. Nothing was changed.");
  assert.match(says({ current: 19, held: [[21, "linked"]] }), /^Not marked: round 21 was counted .* tap Next 3 times, .* If not: tap \+ 2 times, then Ripped back in the ⋯ menu from round 19, Rip back/);
  assert.equal(says({ current: 1, held: [[1, "linked"]] }), "Not marked: round 1 was counted in a saved session, then taken off. If you knitted it, tap Next, then Mark reached. Nothing was changed.", "none counted: Ripped back would take a round of the section before");
  assert.equal(says({ held: [[21, "partway"]] }), "Not marked: round 21 isn't finished but is in a saved session. When you've knitted it, tap Next, then Mark reached. Nothing was changed.", "never counted, so it doesn't say so");
  assert.match(says({ held: [[21, "partway"], [22, "linked"]] }), /^Not marked: rounds 21–22 aren't finished but are in a saved session\. When you've knitted them, tap Next 2 times/);
  assert.equal(says({ part: "other", message: "Not marked: Hand Round 21 isn't ticked but is in a saved session. Use Fix count" }), "Not marked: round 21 isn't done but is in a saved session. Tap Next until it is counted, then Mark reached. Nothing was changed.");
  assert.match(says({ part: "other" }), /^Not marked: a round isn't done/);
  for (const reason of ["already_reached", "not_measured", "check_changed", "knitted_since"]) assert.doesNotMatch(M.counterRefusalText({ reason }, "round", "reached"), /Ripped back/);
});

const A = await import("../src/lib/craft/actions.ts"), { RIP_CHOICES } = await import("../src/lib/craft.ts");
await test("S2U 1 the refusal's 'If not' only where Ripped back gets there: not for a round that is also partway (its link, or only the sitting's details), and only while the picker, after the + taps, still holds the named round (40, not 41)", () => {
  const says = (flags, current = 21) => {
    const row_states = Array.from({ length: Math.max(...Object.keys(flags).map(Number)) }, (_, i) => ({ row: i + 1, done: i + 1 < current, linked: false, in_progress: false, ...flags[i + 1] }));
    return M.inSittingText({ active_part: { id: "p", current_row: current }, row_numbers: Object.fromEntries(row_states.map((s) => [s.row, { n: s.row }])), row_states, segments: [{ id: "s", from_row: 1, to_row: 200 }] }, { part_id: "p", segment_id: "s" }, "round");
  };
  const counted = "Not marked: round 21 was counted in a saved session, then taken off. If you knitted it, tap Next, then Mark reached. Nothing was changed.";
  assert.equal(says({ 21: { linked: true, in_progress: true } }), counted);
  assert.equal(says({ 21: { linked: true, kept_partway: true } }), counted);
  assert.equal(says({ 21: { kept_partway: true } }), "Not marked: round 21 isn't finished but is in a saved session. When you've knitted it, tap Next, then Mark reached. Nothing was changed.");
  assert.equal(says({ 21: { linked: true }, 22: { linked: true, in_progress: true } }), "Not marked: rounds 21–22 were counted in a saved session, then taken off. If you knitted that far, tap Next 2 times, then Mark reached. Nothing was changed.");
  assert.match(says({ 20: { kept_partway: true }, 21: { linked: true } }), /If not: Ripped back/, "a round that is counted again isn't in the way");
  // What the words name, against the sheet's own list once + has been tapped that often.
  for (const last of [22, 60, 61, 62, 63, 100]) {
    const text = says({ [last]: { linked: true } }), then = Array.from({ length: last }, (_, i) => ({ row: i + 1, done: i + 1 < last, linked: false }));
    const offered = A.undoChoices(then, 200, RIP_CHOICES, 0, last).includes(21);
    assert.deepEqual([/If not: tap \+ .* from round 21, /.test(text), offered], [last <= 61, last <= 61], `last ${last}`);
  }
});

await test("S2U 2 the view knows a partway place left only in a sitting's details, for that piece and round; one still linked, and an older sitting without one, say nothing new", () => {
  const detail = (part_id, in_progress_row) => ({ session_id: `x${part_id}${in_progress_row}`, part_id, from_row: 1, to_row: 1, from_quarter: 0, to_quarter: 0, in_progress_row, adjust_minutes: 0 });
  const view = (extra) => buildCraftView({ ...project([mitten1(HAND(20)), mitten2()]), ...extra });
  const kept = (v) => v.row_states.filter((s) => s.kept_partway).map((s) => s.row);
  assert.deepEqual(kept(view({ sitting_details: [detail("m1", 30), detail("m2", 29), detail("m1", null), detail(null, 28)] })), [30]);
  assert.deepEqual(kept(view({})), []);
  const linked = view({ sitting_details: [detail("m1", 30)], session_items: [{ session_id: "xm130", checklist_item_id: "m1-Hand:20", in_progress: true }] });
  assert.deepEqual([kept(linked), linked.row_states.find((s) => s.row === 30).in_progress], [[], true]);
});

await test("S2U 3 Undo rounds… and Ripped back use the piece's real place: on an open measured section with a later round already ticked they offer, name and send this section's rounds; listed sections and the scarf give what they gave", () => {
  const sheet = (v, props = {}) => words(html(Sheets.UndoRowsSheet, { open: true, onClose() {}, view: v, part: v.active_part, send, ...props }));
  for (const top of [0, 1]) {
    const v = buildCraftView(project([mitten1(HAND(20), top), mitten2()])), part = v.active_part;
    assert.equal(part.current_row, 31, "the Hand is rounds 11 to 30, the next has no saved round");
    const undo = sheet(v, { initialTo: 29 }), rip = sheet(v, { initialMode: "rip", initialTo: 29 });
    assert.doesNotMatch(undo + rip, /Top decreases/, `${top} ticked in Top decreases`);
    assert.match(undo, /Takes off Hand rounds 19–20\. (Hand · )?[Rr]ound 19 next\./);
    assert.match(rip, /Takes off Hand rounds 19–20\. .*(Hand · )?[Rr]ound 19 next\./);
    const plan = A.frogPlan(v.row_states, part.total_rows, part.id, v.rip_sittings, 29, part.current_row), body = A.frogBody(part, plan, { note: "", key: "k", exclude: [] });
    assert.deepEqual([body.expected_row, body.from_row, body.to_row, plan.ripped], [31, 29, 30, [29, 30]]);
    const back = A.fixCountPlan(v.row_states, part.total_rows, 29, part.current_row);
    assert.deepEqual([back.untick, back.next], [[29, 30], 29]);
  }
  const scarf = piece("s", "Moss scarf", [{ name: "Border", rows: range(8, () => "knit across"), ticked: 8 }, { name: "Seed stitch", rows: range(40, () => "knit"), ticked: 27 }], { word: "row", stitches: 29 });
  for (const v of [buildCraftView(project([scarf])), buildCraftView(hat(5)), buildCraftView(hat(0))]) {
    const p = v.active_part, rows = v.row_states;
    assert.deepEqual(A.undoChoices(rows, p.total_rows, RIP_CHOICES, 0, p.current_row), A.undoChoices(rows, p.total_rows, RIP_CHOICES));
    for (const row of A.undoChoices(rows, p.total_rows)) {
      assert.deepEqual(A.fixCountPlan(rows, p.total_rows, row, p.current_row), A.fixCountPlan(rows, p.total_rows, row));
      assert.deepEqual(A.frogPlan(rows, p.total_rows, p.id, v.rip_sittings, row, p.current_row), A.frogPlan(rows, p.total_rows, p.id, v.rip_sittings, row));
    }
  }
  // Every call in the sheet passes the place (the sheet as opened, and the live piece after "Changed since").
  const code = src("src/components/craft/CraftSheets.tsx");
  for (const call of code.match(/\b(undoChoices|fixCountPlan|frogPlan)\([^\n]*?part\.total_rows[^\n]*/gi)) assert.match(call, /(part|livePart)\.current_row\)/);
});

await test("CT 1 (S2 round 4) the several-round recipe only when no round from the current one to the section's end is ticked or left partway; Next's number skips a ticked round; one round and the 40 stay", () => {
  const says = (flags, current = 21, to = 200) => {
    const row_states = Array.from({ length: Math.max(...Object.keys(flags).map(Number)) }, (_, i) => ({ row: i + 1, done: i + 1 < current, linked: false, in_progress: false, ...flags[i + 1] }));
    return M.inSittingText({ active_part: { id: "p", current_row: current }, row_numbers: Object.fromEntries(row_states.map((s) => [s.row, { n: s.row }])), row_states, segments: [{ id: "s", from_row: 1, to_row: to }] }, { part_id: "p", segment_id: "s" }, "round");
  };
  const codex = "Not marked: round 23 was counted in a saved session, then taken off. If you knitted that far, tap Next 2 times, then Mark reached. Nothing was changed.";
  assert.equal(says({ 22: { done: true, linked: true, in_progress: true }, 23: { linked: true } }), codex);
  assert.equal(says({ 22: { done: true, linked: true, kept_partway: true }, 23: { linked: true } }), codex);
  assert.equal(says({ 21: { linked: true }, 22: { linked: true }, 23: { done: true } }), "Not marked: rounds 21–22 were counted in a saved session, then taken off. If you knitted that far, tap Next 2 times, then Mark reached. Nothing was changed.");
  assert.match(says({ 21: { linked: true }, 22: { linked: true }, 23: { done: true } }, 21, 22), /If not: tap \+ once/, "a ticked round of the next section isn't in this one");
  for (const n of [2, 3]) assert.match(says(Object.fromEntries(range(n, (i) => [20 + i, { linked: true }]))), new RegExp(`tap Next ${n} times, .* If not: tap \\+ ${n === 2 ? "once" : "2 times"}, then Ripped back in the ⋯ menu from round 21,`));
  assert.match(says({ 21: { linked: true } }), /tap Next, .* If not: Ripped back in the ⋯ menu, Rip back, tap \+ once/);
});

// ══ Craft time: Adjust time ══════════════════════════════════════════════════
const Adj = await soft("../src/lib/craft/adjust-time.ts"), Parse = await import("../src/lib/work-sessions/parse.ts");
const { AdjustTimeSheet } = await soft("../src/components/craft/CraftAdjustTime.tsx");
const AT = Date.parse("2026-12-22T15:23:00Z"); // 10:23 AM ET
const running = (over = {}) => ({ kind: "timer", timer: { sitting_started_at: "2026-12-22T15:05:00Z", running_since: "2026-12-22T15:05:00Z", banked_seconds: 0, adjust_seconds: 0, version: 3, ...over } });
const stored = (over = {}) => ({ kind: "sitting", sitting: { id: "s1", date: "2026-12-22", minutes: 18, started_at: "2026-12-22T15:05:00Z", ended_at: "2026-12-22T15:23:00Z", updated_at: "2026-12-22T15:23:00.123456+00:00", ...over } });

await test("CT 2 a saved sitting's start: earlier only when the new time needs the room, the end stays; a break taken out keeps both; it keeps its day; no stored times stay none", () => {
  const start = (s, date, minutes) => Parse.startForMinutes(s, date, minutes);
  const s = { started_at: "2026-12-22T15:05:00Z", ended_at: "2026-12-22T15:23:00Z" };
  assert.equal(start(s, "2026-12-22", 23), "2026-12-22T15:00:00.000Z");
  assert.equal(start(s, "2026-12-22", 13), s.started_at, "taking off keeps start and end");
  assert.equal(start({ ...s, ended_at: "2026-12-22T15:35:00Z" }, "2026-12-22", 23), s.started_at, "18 of 30 min knitted: 5 more still fit");
  assert.equal(start(s, "2026-12-22", 18), s.started_at, "and back again");
  // 12:05 to 12:23 AM with 30 min: the start would be on the 21st, so it is left out and the day stays.
  const night = { started_at: "2026-12-22T05:05:00Z", ended_at: "2026-12-22T05:23:00Z" };
  assert.deepEqual([start(night, "2026-12-22", 23), start(night, "2026-12-22", 24)], ["2026-12-22T05:00:00.000Z", null]);
  // 11:50 PM to 12:20 AM belongs to the 21st and stays there.
  assert.equal(start({ started_at: "2026-12-22T04:50:00Z", ended_at: "2026-12-22T05:20:00Z" }, "2026-12-21", 40), "2026-12-22T04:40:00.000Z");
  assert.equal(start({ started_at: null, ended_at: null }, "2026-12-22", 90), null);
  assert.equal(start({ started_at: s.started_at, ended_at: null }, "2026-12-22", 90), s.started_at);
  assert.equal(start({ started_at: null, ended_at: s.ended_at }, "2026-12-22", 90), null);
});

await test("CT 3 the sheet's words, limits and labels: the running sitting and a saved one; never under 1 minute or over 24 hours; what moves is said", () => {
  assert.equal(Adj.targetText(running(), AT), "This session · started 10:05 AM · 18 min");
  assert.equal(Adj.targetText(running({ adjust_seconds: 300, version: 4 }), AT), "This session · started 10:00 AM · 23 min");
  assert.equal(Adj.targetText(stored(), AT), "Tue, Dec 22 · 10:05 to 10:23 AM · 18 min");
  assert.equal(Adj.targetText(stored({ started_at: "2026-12-22T16:50:00Z", ended_at: "2026-12-22T17:20:00Z", minutes: 30 }), AT), "Tue, Dec 22 · 11:50 AM to 12:20 PM · 30 min");
  assert.equal(Adj.targetText(stored({ started_at: null, ended_at: null, minutes: 95 }), AT), "Tue, Dec 22 · 1 h 35 min");
  assert.deepEqual(Adj.ADJUST_STEPS.map(Adj.stepLabel), ["Take off 5 minutes", "Take off 1 minute", "Add 1 minute", "Add 5 minutes"]);
  assert.deepEqual([-18, -17, 0, 1422, 1423].map((d) => Adj.canAdjust(stored(), d, AT)), [false, true, true, true, false]);
  assert.deepEqual([-18, -17, 1422, 1423].map((d) => Adj.canAdjust(running(), d, AT)), [false, true, true, false]);
  assert.deepEqual([-1, 0, 1].map((d) => Adj.canAdjust(running(), d, Date.parse("2026-12-22T15:05:30Z"))), [false, true, true], "30 seconds in");
  assert.deepEqual([Adj.movedText(stored(), 5), Adj.movedText(stored(), -5), Adj.movedText(running(), 5), Adj.movedText(running(), -5)], ["Starts at 10:00 AM", null, "Starts at 10:00 AM", null]);
  const night = { sitting_started_at: "2026-12-22T05:05:00Z", running_since: "2026-12-22T05:05:00Z" };
  assert.match(Adj.movedText(running(night), 10), /^Starts Mon, Dec 21 at 11:55 PM, so it is saved on that day$/);
  assert.equal(Adj.movedText(stored({ started_at: "2026-12-22T05:05:00Z", ended_at: "2026-12-22T05:23:00Z" }), 10), "Stays on Tue, Dec 22, with no start time");
  // Which one the counter's Adjust opens.
  const view = (timer, sittings) => ({ timer, today: { date: "2026-12-22" }, recent_sittings: sittings });
  const s = stored().sitting, old = { ...s, id: "s0", date: "2026-12-21" };
  assert.equal(Adj.adjustTargetOf(view(running().timer, [s])).kind, "timer");
  assert.equal(Adj.adjustTargetOf(view(null, [s, { ...s, id: "s9" }, old])).sitting.id, "s1", "the newest today");
  assert.equal(Adj.adjustTargetOf(view(null, [old])), null);
});

await test("CT 4 what comes back: saved; no answer can go again; a retry that finds its own change is saved, never added twice; another screen's change says so with the new time; ended or deleted since", () => {
  const reply = (status, body = {}) => ({ ok: status === 200, status, body, error: status === 200 ? null : "Not saved: words" });
  const out = (target, r, again = false, delta = 5) => Adj.adjustOutcome(target, delta, r, again);
  assert.deepEqual(Adj.timerAdjustBody(running().timer, -5), { action: "adjust", minutes: -5, expected_version: 3, sitting_started_at: "2026-12-22T15:05:00Z" });
  assert.deepEqual(Adj.sittingAdjustBody(stored().sitting, 5), { minutes: 23, expected_minutes: 18, expected_updated_at: "2026-12-22T15:23:00.123456+00:00" });
  for (const target of [running(), stored()]) {
    assert.equal(out(target, reply(200)).state, "saved");
    for (const r of [{ ok: false, status: null, body: null, error: null }, reply(503), reply(409, { reason: "busy" })]) assert.equal(out(target, r).state, "unanswered");
    assert.deepEqual(out(target, reply(400)), { state: "refused", closed: false, text: "Not saved: words" });
  }
  const stale = (over) => reply(409, { reason: "stale", result: { status: "stale", timer: { ...running().timer, ...over } } });
  assert.equal(out(running(), stale({ version: 4, adjust_seconds: 300 }), true).state, "saved", "the first one landed");
  assert.equal(out(running(), stale({ version: 4, adjust_seconds: 300 }), false).state, "changed", "another screen's, on the first try");
  for (const other of [{ version: 5, adjust_seconds: 300 }, { version: 4, adjust_seconds: 60 }, { version: 4, adjust_seconds: 300, sitting_started_at: "2026-12-22T15:10:00Z" }]) assert.equal(out(running(), stale(other), true).state, "changed");
  assert.match(Adj.changedText(out(running(), stale({ version: 4, adjust_seconds: 300 })).target, AT), /^This changed on another screen: it is 23 min now\. Nothing was saved\./);
  const ended = out(running(), reply(409, { reason: "none", result: { status: "none", timer: null } }));
  assert.deepEqual([ended.state, ended.closed], ["refused", true]); assert.match(ended.text, /ended since\. Nothing was changed/);
  const changed = out(stored(), reply(409, { details: { reason: "changed_since", session: { minutes: 25, session_date: "2026-12-22", started_at: null, ended_at: null, updated_at: "2026-12-22T16:00:00+00:00" } } }));
  assert.deepEqual([changed.state, changed.target.sitting.minutes, changed.target.sitting.id], ["changed", 25, "s1"]);
  assert.equal(changed.target.sitting.updated_at, "2026-12-22T16:00:00+00:00", "the next Save is checked against what the sheet shows now");
  assert.match(out(stored(), reply(404)).text, /deleted since/);
});

await test("CT 5 the timer's line: an adjust waits its turn, isn't sent while a tap is open, and never takes its place; after one with no answer the next pause names no version, and only that one", async () => {
  const ok = { ok: true, status: 200 }, order = [];
  let go; const wait = new Promise((done) => { go = done; });
  const a1 = fakeTimer([{ ...ok, wait }]);
  const settle = a1.quiet.settle("m1"); await Promise.resolve(); await Promise.resolve();
  const adjust = a1.quiet.adjust(async () => { order.push(a1.sent.length); return ok; });
  assert.deepEqual(order, []); go(); await settle; assert.equal((await adjust).ok, true); assert.deepEqual(order, [1], "after the settle, not over it");
  const b = fakeTimer(["drop", ok]); let sentB = 0;
  await b.quiet.pause("m1", 7);
  assert.equal(await b.quiet.adjust(async () => { sentB++; return ok; }), null);
  assert.deepEqual([sentB, b.quiet.waiting()], [0, "pause"], "the unanswered pause still stands"); assert.equal((await b.quiet.retry()).state, "answered");
  const c = fakeTimer([ok, ok, ok]);
  await c.quiet.adjust(async () => ({ ok: false, status: null })); await c.quiet.pause("m1", 7); await c.quiet.pause("m1", 9);
  assert.deepEqual(c.sent.map((s) => s.expected_version ?? null), [null, 9]);
  const d = fakeTimer([ok, ok]); let turn;
  const held = d.quiet.adjust(() => new Promise((done) => { turn = () => done(ok); })); const paused = d.quiet.pause("m1", 8);
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  if (turn) { assert.equal(d.sent.length, 0, "a pause never overtakes it"); turn(); await held; } else assert.equal(await held, null);
  await paused; assert.equal(d.sent.length, 1, "and is never lost");
});

await test("CT 6 on the screen: 'Time today · Adjust' under the pill, the pill as before; Adjust time… in ⋯; the sheet's four buttons with names, Save off until something changes; rounds with no time are named only while adding", () => {
  const view = buildCraftView(project([mitten1(HAND(20)), mitten2()])), page = render(view);
  assert.match(page, /<div class="ck-today"><span>Time today<\/span><button type="button" aria-label="Adjust time">Adjust<\/button><\/div>/);
  assert.match(page, /class="ck-clock"[^>]*aria-label="Start timer"/);
  const sheet = (target, rows = []) => html(AdjustTimeSheet, { target, serverNow: "2026-12-22T15:23:00Z", offset: 0, rows, today: "2026-12-22", word: "round", onRead: async () => null, onSave: async () => ({ state: "saved" }), onClose() {} });
  const s = sheet(stored());
  assert.match(words(s), /^Adjust time .*Tue, Dec 22 · 10:05 to 10:23 AM · 18 min 18 min No change yet −5 −1 \+1 \+5 Cancel Save$/);
  assert.deepEqual([...s.matchAll(/aria-label="((?:Add|Take off) [^"]*)"/g)].map((m) => m[1]), ["Take off 5 minutes", "Take off 1 minute", "Add 1 minute", "Add 5 minutes"]);
  assert.match(s, /<button type="button" class="ck-primary" disabled="">Save/);
  assert.match(sheet(stored({ minutes: 1 })), /aria-label="Take off 1 minute" disabled=""/);
  // A sitting saved a moment ago whose version isn't on the screen: nothing can be set or saved until it is read.
  const early = sheet(stored({ updated_at: null }));
  assert.match(words(early), /18 min Reading this time…/);
  assert.equal([...early.matchAll(/<button type="button" class="ck-(?:outline|primary)"[^>]*disabled=""/g)].length, 5, "the four steps and Save");
  const row = (n, over) => ({ row: n, done: true, linked: false, today: true, done_at: "2026-12-22T15:00:00Z", ...over });
  const rows = [row(1), row(2), row(3, { linked: true }), row(4, { corrected: true }), row(5, { done_at: "2026-12-21T15:00:00Z" }), row(6, { since_timer: true }), row(7, { done: false, done_at: null })];
  assert.deepEqual([Adj.rowsWithoutTime(running(), rows, "2026-12-22"), Adj.rowsWithoutTime(stored(), rows, "2026-12-22"), Adj.rowsWithoutTime(stored({ date: "2026-12-21" }), rows, "2026-12-22")], [2, 3, 1]);
  assert.doesNotMatch(words(sheet(running(), rows)), /timer off/);
  assert.match(Adj.withoutTimeText(2, "round"), /^2 rounds were counted with the timer off\..*Log sitting…/);
  const screen = src("src/components/craft/CraftScreen.tsx");
  assert.match(screen, /out\.action === "pause"\) say\(`\$\{minutesText\(saved\.minutes\)\} saved`, adjust\)/);
  assert.match(screen, /Add back is in Pace\.`, adjust\)/);
});

await test("CT 7 Undo last change…: an Add back whose sitting was adjusted since isn't offered, nor a Mark reached under it (084 refuses both); at its own minutes again it is", () => {
  const change = (id, kind, at, details) => ({ id, kind, part_id: "m1", segment_id: "m1-Hand", section_name: "Hand", created_at: at, undone_at: null, client_key: null, ticked_ids: [], details });
  const back = change("c2", "add_back", "2026-12-19T17:30:00Z", { session_id: "s1", minutes_after: 280, cut_minutes: 220 }), reach = change("c1", "mark_reached", "2026-12-19T17:00:00Z", { count: 20 });
  const last = (changes, minutes) => buildCraftView(project([mitten1(HAND(20, { reached: true }))], { recent_changes: changes, sessions: [{ id: "s1", session_date: "2026-12-19", created_at: NOW, minutes, note: null, exclude_from_stats: false }] })).last_change?.kind ?? null;
  assert.deepEqual([last([back, reach], 280), last([back, reach], 285), last([reach], 285)], ["add_back", null, "mark_reached"]);
});

await test("CT 8 today's line on the counter: its room is kept from the first paint when there is a due date, and nothing when there isn't; a button that opens Pace with one sentence, never announced; an older number is only a bridge (CT 11)", async () => {
  const { CraftCounter } = await import("../src/components/craft/CraftCounter.tsx");
  const dated = (target_date) => { const input = project([mitten1(HAND(20)), mitten2()]); return buildCraftView({ ...input, project: { ...input.project, target_date } }); };
  assert.match(render(dated("2026-12-25")), /<div class="ck-foot"><div class="ck-day"><\/div><div class="ck-cue"/, "being read: the room, no words");
  for (const none of [null, undefined]) assert.doesNotMatch(render(dated(none)), /ck-day/);
  const view = dated("2026-12-25"), noop = () => {}, on = new Proxy({}, { get: () => noop });
  const draw = (day) => html(CraftCounter, { model: V.counterModel(view), view, offset: 0, carry: 0, busy: null, offline: false, hidden: false, notice: null, day, dayPlace: true, onDismiss: noop, onRetry: null, awake: false, ravelry: false, notes: [], undoFinish: false, on }).match(/<div class="ck-day">[\s\S]*?<\/div>/)[0];
  assert.equal(draw({ text: "7 rounds to go today, about 35 min", bar: 0.36 }), '<div class="ck-day"><button type="button" aria-label="7 rounds to go today, about 35 min. Open Pace"><span>7 rounds to go today, about 35 min</span><i aria-hidden="true"><b style="width:36%"></b></i></button></div>');
  assert.doesNotMatch(draw({ text: "8 rounds left, 3 days past", bar: null }), /<i /);
  assert.doesNotMatch(draw({ text: "Done for today", bar: 1 }), /aria-live|role=/);
  const screen = src("src/components/craft/CraftScreen.tsx"), css = src("src/components/craft/craft-counter.css");
  assert.match(screen, /const dayLine = useTodayLine\(own, view\.today\.date, dayMark\(view\.parts\)\);/);
  assert.match(screen, /pace: \(\) => showMode\("pace"\)/);
  assert.match(css, /\.ck-day i b \{[^}]*background: var\(--clay-leaf\)/);
  assert.match(css, /\.ck-day button::after \{ content: ""; position: absolute; inset: -14px 0 -6px; \}/, "24 + 20 = 44 px");
});

// ══ Craft time, fix round 1 (Codex Astra on d06f0de) ═════════════════════════
await test("CT 9 (P2-1) the version the sheet opened with goes from the view to every Save and Retry; a note changed since is said, with the time as it is; the pause's Adjust takes it from the fresh view", () => {
  const [session, detail] = sat("s1", 20, { ended_by: "pause", cut_minutes: null }), at = "2026-12-18T21:00:00.654321+00:00";
  const sitting = buildCraftView(project([mitten1(HAND(20))], { sessions: [{ ...session, updated_at: at }], sitting_details: [detail] })).recent_sittings[0];
  assert.equal(sitting.updated_at, at);
  assert.deepEqual(Adj.sittingAdjustBody(sitting, 5), { minutes: 25, expected_minutes: 20, expected_updated_at: at });
  const target = { kind: "sitting", sitting };
  assert.equal(Adj.adjustOutcome(target, 5, { ok: false, status: null, body: null, error: null }, false).state, "unanswered", "the target stays, so the Retry sends the same version");
  const noted = Adj.adjustOutcome(target, 5, { ok: false, status: 409, error: null, body: { details: { reason: "changed_since", session: { minutes: 20, session_date: "2026-12-18", started_at: null, ended_at: null, updated_at: "2026-12-18T22:00:00+00:00" } } } }, false);
  assert.equal(Adj.changedText(noted.target, AT, target), "This changed on another screen: it is still 20 min. Nothing was saved. Set the time again.");
  const screen = src("src/components/craft/CraftScreen.tsx"), page = src("src/components/craft/CraftAdjustTime.tsx");
  assert.match(screen, /fresh\?\.recent_sittings\.find\(\(sitting\) => sitting\.id === saved\.session_id\)[\s\S]{0,200}updated_at: null/);
  assert.match(page, /const unread = target\.kind === "sitting" && target\.sitting\.updated_at === null/);
});

await test("CT 10 (P2-2) a 200 whose body breaks is no answer: the sheet offers Retry, the Retry finds its own change, and the next pause names no version, even after a settle whose words were lost too", async () => {
  const lost = async () => { const res = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"result":{"timer":')); }, pull(c) { c.error(new Error("the connection dropped")); } }), { status: 200 }); return { ok: res.ok, status: res.status, body: await res.json().catch(() => null), error: null }; };
  const read = (kind, reply) => (Adj.readAdjustReply ? Adj.readAdjustReply(kind, reply) : reply);
  const t = fakeTimer([{ ok: true, status: 200 }, { ok: true, status: 200 }]);
  const reply = await t.quiet.adjust(async () => read("timer", await lost()));
  assert.equal(Adj.adjustOutcome(running(), 5, reply, false).state, "unanswered");
  await t.quiet.pause("m1", 3);
  assert.deepEqual(t.sent.map((s) => s.expected_version ?? null), [null], "version 3 is behind: the change may have landed");
  assert.equal(Adj.adjustOutcome(stored(), 5, read("sitting", await lost()), false).state, "unanswered");
  // A whole answer counts; one without the timer, its view or the sitting doesn't, nor a refusal that can't be read.
  const full = { result: { status: "ok", timer: running().timer }, view: {} }, reply200 = (body) => ({ ok: true, status: 200, body, error: null });
  assert.equal(read("timer", reply200(full)).ok, true); assert.equal(read("sitting", reply200({ session: {}, forecast_line: "" })).ok, true);
  for (const body of [null, {}, { result: { timer: null }, view: {} }, { result: full.result }]) assert.deepEqual([read("timer", reply200(body)).ok, read("timer", reply200(body)).status], [false, null], JSON.stringify(body));
  assert.equal(read("sitting", { ok: false, status: 409, body: null, error: "x" }).status, null);
  assert.equal(read("sitting", { ok: false, status: 404, body: { error: "x" }, error: "x" }).status, 404);
  // The settle after it said yes but brought no timer: the version on the screen is still behind. One that did puts it right.
  for (const [body, want] of [[null, null], [{ view: {} }, 3]]) {
    const s = fakeTimer([Q.readQuietReply({ ok: true, status: 200, body }), { ok: true, status: 200 }]);
    await s.quiet.adjust(async () => ({ ok: false, status: null })); await s.quiet.settle("m1"); await s.quiet.pause("m1", 3);
    assert.equal(s.sent.at(-1).expected_version ?? null, want, `body ${JSON.stringify(body)}`);
  }
  const screen = src("src/components/craft/CraftScreen.tsx");
  assert.match(screen, /readAdjustReply\("timer", await send\("timer",/); assert.match(screen, /readAdjustReply\("sitting", await patchSitting\(/);
  assert.match(screen, /return readQuietReply\(\{ \.\.\.reply,/);
});

/** The two hooks behind today's line, run without React: one component, its state, effects and a clock of its own. */
registerHooks({
  resolve(specifier, context, next) { return specifier === "react" && context.parentURL?.includes("?hooks") ? { url: "data:text/javascript,export const useState=(i)=>globalThis.__hooks.useState(i);export const useEffect=(f,d)=>globalThis.__hooks.useEffect(f,d);", shortCircuit: true } : next(specifier, context); },
  load(url, context, next) {
    if (!url.includes("?hooks")) return next(url, context);
    const fileName = fileURLToPath(url.split("?")[0]);
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
  },
});
const Pace = await import("../src/components/craft/CraftPace.tsx?hooks"), Day = await soft("../src/components/craft/useTodayLine.ts?hooks"), TL = await import("../src/lib/craft/today-line.ts");
function counterLine() {
  const cells = [], effects = [], reads = [], timers = new Map(); let now = 0, ids = 0, i = 0, dirty = false, props = null, shown = null;
  const real = { fetch: globalThis.fetch, set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const hooks = {
    useState(init) { const at = i++; if (!(at in cells)) cells[at] = typeof init === "function" ? init() : init; return [cells[at], (v) => { const next = typeof v === "function" ? v(cells[at]) : v; if (!Object.is(next, cells[at])) { cells[at] = next; dirty = true; } }]; },
    useEffect(run, deps) { const at = i++, was = cells[at]; if (!was || deps.some((d, k) => !Object.is(d, was.deps[k]))) effects.push(() => { was?.stop?.(); cells[at] = { deps, stop: run() }; }); },
  };
  const inside = (fn) => { globalThis.__hooks = hooks; globalThis.fetch = () => new Promise((yes, no) => reads.push({ yes, no })); globalThis.setTimeout = (f, ms) => { timers.set(++ids, { at: now + ms, f }); return ids; }; globalThis.clearTimeout = (id) => timers.delete(id);
    try { return fn(); } finally { globalThis.fetch = real.fetch; globalThis.setTimeout = real.set; globalThis.clearTimeout = real.clear; } };
  const { useCraftPace: readPace } = Pace, { useTodayLine: lineOf } = Day;
  const paint = () => inside(() => { for (let n = 0; n < 20; n++) { i = 0; dirty = false; const pace = readPace("p", props.key);
    shown = lineOf ? lineOf(pace, "2026-12-22", props.mark) : pace.behind ? null : TL.todayLine(pace.estimate, "2026-12-22");
    if (dirty) continue; effects.splice(0).forEach((run) => run()); if (!dirty) return; } assert.fail("it never settles"); });
  const flush = async () => { for (let n = 0; n < 8; n++) await Promise.resolve(); paint(); };
  return {
    get text() { return shown?.text ?? null; }, get reads() { return reads.length; },
    at(key, done, more = {}) { props = { key, mark: { done, reached: 0, totals: "a:60", ...more } }; paint(); },
    async answers(toGo, n = reads.length - 1) { reads[n].yes({ ok: true, json: async () => ({ projects: [{ project_id: "p", estimate: { today: "2026-12-22", target_date: "2026-12-30", parts: [{}], rows_left: 30, rows_to_go_today: toGo, minutes_to_go_today: null, today_target: { rows: 10 }, row_word: "round", front: { line: "", bar: 1 } } }] }) }); await flush(); },
    async fails() { reads.at(-1).yes({ ok: false }); await flush(); },
    passes(ms) { now += ms; inside(() => { for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.f(); } }); paint(); },
  };
}
await test("CT 11 (P2-3) today's line is the current number, the last one for 1.5 seconds at most, or nothing; 'Done for today' goes at once after an Undo or a minus; after a failed read a later tap never brings it back", async () => {
  const to = (n) => `${n} rounds to go today`;
  // A read that never ends: 1.5 seconds, then the place is empty, and stays so through more taps until a number is in.
  const slow = counterLine(); slow.at("k0", 10); assert.equal(slow.text, null); await slow.answers(7); assert.equal(slow.text, to(7));
  slow.at("k1", 11); assert.equal(slow.text, to(7), "no blink on a Next"); slow.passes(1400); assert.equal(slow.text, to(7)); slow.passes(200); assert.equal(slow.text, null);
  slow.at("k2", 12); assert.equal(slow.text, null, "a later tap doesn't bring it back"); await slow.answers(5); assert.equal(slow.text, to(5));
  slow.at("k3", 13); assert.equal(slow.text, to(5), "and the next Next is as the first"); await slow.answers(4); assert.equal(slow.text, to(4)); slow.passes(5000); assert.equal(slow.text, to(4), "a current number stays");
  // A read that fails, then a tap.
  const bad = counterLine(); bad.at("k0", 10); await bad.answers(7); bad.at("k1", 11); await bad.fails(); assert.equal(bad.text, null);
  bad.at("k2", 12); assert.equal(bad.text, null); await bad.fails(); bad.at("k3", 13); assert.equal(bad.text, null); await bad.answers(4); assert.equal(bad.text, to(4));
  // Ten quick Nexts, 300 ms apart, no answer until the last: the 1.5 seconds are from the first, not from each.
  const quick = counterLine(); quick.at("k0", 10); await quick.answers(12); const seen = [];
  for (let n = 1; n <= 10; n++) { quick.at(`k${n}`, 10 + n); seen.push(quick.text); quick.passes(300); }
  assert.deepEqual(seen, [...Array(5).fill(to(12)), ...Array(5).fill(null)]);
  await quick.answers(9, 3); assert.equal(quick.text, null, "an answer for an older tap is dropped"); await quick.answers(2); assert.equal(quick.text, to(2));
  // Done for today: a Next keeps it, an Undo or a minus, a rip, Undo Mark reached or another total don't.
  const done = async () => { const line = counterLine(); line.at("k0", 20); await line.answers(0); assert.equal(line.text, "Done for today"); return line; };
  const on = await done(); on.at("k1", 21); assert.equal(on.text, "Done for today"); on.at("k2", 19); assert.equal(on.text, null, "at once"); on.at("k3", 22); assert.equal(on.text, null, "not back with the next tap");
  await on.answers(1); assert.equal(on.text, "1 round to go today");
  for (const [count, more] of [[19, {}], [20, { reached: -1 }], [20, { totals: "a:70" }]]) { const line = await done(); line.at("k1", count, more); assert.equal(line.text, null, JSON.stringify([count, more])); }
  const paused = await done(); paused.at("k1", 20); assert.equal(paused.text, "Done for today", "a pause takes nothing off");
  assert.deepEqual(TL.dayMark?.([{ id: "a", done_rows: 3, total_rows: 9, reached_sections: 1 }, { id: "b", done_rows: 4, total_rows: 5, reached_sections: 0 }]), { done: 7, reached: 1, totals: "a:9|b:5" });
});

await test("LW 1 a start, pause, settle or switch whose 200 lost its words is no answer: it stays open, Retry sends the same key and body, a load sends the tap and not a settle; a switch stays and says so", async () => {
  const lost = async () => { const res = new Response(new ReadableStream({ pull(c) { c.error(new Error("dropped")); } }), { status: 200 }); return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) }; };
  const read = async (reply) => (Q.readQuietReply ? Q.readQuietReply(await reply) : reply), whole = { ok: true, status: 200, body: { result: { status: "ok", saved: { minutes: 18, ended_by: "pause", project_id: "p" } }, view: {} } };
  for (const tap of ["start", "pause"]) {
    const t = fakeTimer([await read(lost()), await read(lost()), whole]);
    const out = await (tap === "pause" ? t.quiet.pause("m1", 7) : t.quiet.start("m1"));
    assert.deepEqual([out.state, out.reply.lost, t.quiet.waiting()], ["unanswered", true, tap]);
    const load = await t.quiet.settle("m1"); assert.deepEqual([load.state, load.action], ["unanswered", tap], "coming back to the page sends the tap again");
    const again = await t.quiet.retry(); assert.deepEqual([again.state, again.reply.body.result.saved.minutes], ["answered", 18]);
    assert.equal(new Set(t.sent.map((x) => JSON.stringify(x))).size, 1, "one key, one body"); assert.equal(t.sent.length, 3); assert.equal(t.quiet.retry(), null);
  }
  // A switch: the list stays with Retry or Open it anyway; the same project again sends the same call.
  const s = fakeTimer([await read(lost()), whole]), chooser = Sw.createProjectSwitch(s.quiet);
  assert.equal((await chooser.choose("hat")).does, "failed"); assert.equal((await chooser.choose("hat")).saved.minutes, 18); assert.equal(new Set(s.sent.map((x) => x.client_key)).size, 1);
  // Only a yes without the view: a refusal stays a refusal, a whole answer stays one.
  for (const [reply, ok, status] of [[whole, true, 200], [{ ok: true, status: 200, body: { result: {} } }, false, null], [{ ok: false, status: 409, body: null }, false, 409]]) { const r = Q.readQuietReply(reply); assert.deepEqual([r.ok, r.status], [ok, status]); }
  const screen = src("src/components/craft/CraftScreen.tsx");
  assert.match(screen, /"No answer, so the timer may not be saved yet\."/);
  assert.match(src("src/components/tasks/panel/TaskCraft.tsx"), /return readQuietReply\(/, "the task panel's Resume too");
});

// ── Slice 3 (Pace), the screen's side ───────────────────────────────────────
const Br = await soft("../src/lib/craft/break-time.ts"), BreakUi = await soft("../src/components/craft/CraftBreakTime.tsx"), Act = await import("../src/lib/craft/actions.ts");
await test("C3 ui 1 break time: 30, 45, 60, 90 or only when I pause, the craft's default named, one set elsewhere kept in the list; the longer line only when three times the usual round is longer", () => {
  const draw = (props) => html(BreakUi.BreakTime, { projectId: "p", craft: "knitting", minutes: null, partId: null, row: null, locked: false, onSet() {}, ...props });
  const knit = draw(), checked = (page) => words(page.match(/<label><input[^>]*checked=""[^>]*\/>([\s\S]*?)<\/label>/)[1]);
  assert.deepEqual([...knit.matchAll(/<label>[\s\S]*?<span>([^<]*)/g)].map((m) => m[1]), ["30 minutes", "45 minutes", "60 minutes", "90 minutes", "Only when I pause"]);
  assert.equal(checked(knit), "45 minutes The default for knitting"); assert.equal(checked(draw({ craft: "crochet" })), "60 minutes The default for crochet"); assert.equal(checked(draw({ minutes: 0 })), "Only when I pause");
  assert.match(draw({ minutes: 0 }), /The timer runs until you pause it\./); assert.match(knit, /The wait counts in your day, not in your pace\./);
  assert.equal(checked(draw({ minutes: 75 })), "75 minutes"); assert.match(draw({ locked: true }), /<fieldset class="pg-break" disabled="">/);
  assert.deepEqual([[126, 45], [45, 45], [30, 45], [126, 0]].map(([now, set]) => Br.longerText({ minutes_now: now }, set)), ["Slow rounds get longer: here it waits 2 h 06 min, three times your usual round.", null, null, null]);
});

await test("C3 ui 2 Delete asks first and says the rounds stay ticked; the button is off while a write is on its way or offline", () => {
  const sitting = { date: "2026-12-18", minutes: 25, note: null, rows: [{ row: 3, row_word: "round", part_name: "Hat" }, { row: 4, row_word: "round", part_name: "Hat" }], in_progress_rows: [] };
  const ask = (s) => words(html(PacePage.DeleteSitting, { sitting: s, onClose() {}, onDelete() {} }));
  assert.match(ask(sitting), /Delete this sitting\?.*25 min.*Hat: round 3 · Hat: round 4.*Its time comes off your day and your speed\. Its rounds stay ticked, so your count doesn't change\. This can't be undone\..*Keep it.*Delete sitting/);
  assert.doesNotMatch(ask({ ...sitting, rows: [] }), /stay ticked/);
  assert.match(cutLine(cutView(60, 220), { locked: true }), /disabled="" aria-label="Delete: /);
  const screen = src("src/components/craft/CraftScreen.tsx"); assert.match(screen, /fetch\(`\/api\/work-sessions\/\$\{sitting\.id\}`, \{ method: "DELETE" \}\)/);
  assert.match(screen, /status !== 200 && status !== 404/, "already gone is gone");
});

await test("C3 ui 3 a piece's name is said once; a listed 'Hand' beside a measured one says its rounds; the wake icon is a screen, not the theme's sun", () => {
  assert.deepEqual([["Mitten 2", "Mitten 2"], ["Mitten 2", "Mitten 2 rounds 9–10"], ["Mitten 2", "Cuff"], ["Mitten", "Mitten 2"], ["Hat", "Hatband"]].map((x) => Act.withPiece(...x)), ["Mitten 2", "Mitten 2 rounds 9–10", "Mitten 2 · Cuff", "Mitten 2", "Hat · Hatband"]);
  // The Pattern list: three listed rounds of the Hand (in no section of their own), then the measured Hand.
  const input = project([piece("m1", "Mitten 1", [{ name: "Start", rows: range(3, () => "knit"), ticked: 3 }, HAND(5), { name: "Top decreases", rows: TOP }])]);
  input.segments = input.segments.filter((segment) => segment.name !== "Start"); input.task_titles.push({ id: "m1-Start", title: "Hand" });
  assert.deepEqual(PV.patternModel(buildCraftView(input)).sections.map((section) => section.name), ["Hand · Rounds 1–3", "Hand", "Top decreases"]);
  const chrome = src("src/components/craft/CraftChrome.tsx"); assert.match(chrome, /awake: "M3 4h18v12H3z/);
  for (const file of ["CraftCounter", "CraftScreen"]) assert.doesNotMatch(src(`src/components/craft/${file}.tsx`).match(/.*[Kk]eep screen awake.*/)[0], /"sun"/, file);
});

await test("C3 ui 4 Log sitting, Parts and Not done yet are in Clay's frame; Pace has one copy: no sheet and no tabs", () => {
  const view = buildCraftView(project([mitten1(HAND(20)), mitten2()]));
  assert.match(html(Sheets.LogSittingSheet, { open: true, onClose() {}, view, part: view.active_part, send, onSaved() {} }), /class="craft-sheet craft-sheet-clay"/);
  assert.equal((src("src/components/craft/CraftSheets.tsx").match(/<ClaySheet /g) ?? []).length, 3);
  const screen = src("src/components/craft/CraftScreen.tsx"); assert.doesNotMatch(screen + src("src/components/craft/CraftPacePage.tsx"), /PaceSheet|All projects<|This project</);
  // Pace is read again after every write on the counter (the key has the count and the sittings), another project's, a look and the connection.
  assert.match(screen, /useAllPace\(inPace, `\$\{paceKey\}\|\$\{looks\}\|\$\{offline \? "offline" : ""\}`\)/);
  assert.match(screen, /const onOnline = \(\) => \{ void settle\(\); setLooks\(\(n\) => n \+ 1\); \};/, "and once the connection is back, even if no write noticed it was gone");
  for (const part of ["entry.done_rows", "entry.total_rows", "sitting.minutes", "sitting.rows.length", "w${writes}"]) assert.ok(screen.match(/const paceKey = \[[\s\S]*?\.join\("\|"\)/)[0].includes(part), part);
});

await test("C3 r1 ui Adjust time reads the sitting from the project it is on: the one whose details are open in Pace, the counter's for one saved there", () => {
  const screen = src("src/components/craft/CraftScreen.tsx"), read = screen.match(/async function readSitting\([\s\S]*?\n  \}\n/)[0];
  assert.match(read, /\{ id, date, project_id = projectId \}/); assert.match(read, /project_id=\$\{encodeURIComponent\(project_id\)\}/); assert.match(read, /\{ id, project_id, date: now\.session_date/, "and a second read asks there too");
  assert.match(screen, /adjust: \(sitting\) => \{ hush\(\); setAdjusting\(\{ kind: "sitting", sitting: \{ \.\.\.sitting, project_id: paceId \} \}\); \}/);
  assert.deepEqual(Adj.sittingAdjustBody({ id: "s", project_id: "p", date: "2026-12-22", minutes: 20, started_at: null, ended_at: null, updated_at: "v" }, 5), { minutes: 25, expected_minutes: 20, expected_updated_at: "v" }, "it is never sent as a change");
});

console.log(`\nCraft slice 2 app: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
