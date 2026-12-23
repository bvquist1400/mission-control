#!/usr/bin/env node
// Craft slice 4, Part 1, offline (no database): what of the five kinds can be proved without a server. The setup screen's
// plan for each kind as a person types it (the app's planCraftSetup), the counter drawn from that plan (buildCraftView and
// CraftScreen), the forecast's and Ravelry's arithmetic for a measured section, and the two suites' own harness: a hang
// or a failure never hides the next test. The actions (Next to Adjust time, Convert, Mark reached, Match, Pace) need the
// app's routes over a local stack: test:craft-kinds-db. Expected values are worked out by hand; none is read back.
//
//   npm run test:craft-kinds
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, summary, assert, within, Timeout } from "./fixtures/craft/kinds-harness.mjs";
import * as K from "./fixtures/craft/kinds.mjs";
import { snapshotOf } from "./fixtures/craft/s4-fixtures.mjs";
import { onCounter, screenHtml, wordsOf } from "./fixtures/craft/kinds-screen.mjs";

const { planCraftSetup } = await import("../src/lib/craft/setup.ts");
const { buildCraftView } = await import("../src/lib/craft.ts");
const { openSectionsOf, isMeasureStepText } = await import("../src/lib/craft/measured.ts");
const { ravelryProgress } = await import("../src/lib/ravelry/progress.ts");

/** A description (fixtures/craft/kinds.mjs) as the setup screen's snapshot. */
function snapshot(desc) {
  const flat = {
    project: { name: desc.name, tags: desc.tags }, sections: desc.sections.map((name, i) => ({ key: `s${i}`, name })),
    tasks: desc.tasks.map((t, i) => ({ key: `t${i}`, section: `s${t.section}`, title: t.title, unit_count: null, work_type: null, created: i, items: t.items.map((item) => (typeof item === "string" ? item : item.text)) })),
  };
  const out = snapshotOf(flat);
  const extras = desc.tasks.flatMap((t) => t.items);
  out.items.forEach((item, i) => {
    const e = typeof extras[i] === "string" ? {} : extras[i];
    Object.assign(item, { is_done: e.is_done ?? false, unit_count: e.unit_count === undefined ? null : String(e.unit_count), work_type: e.work_type ?? null });
  });
  return out;
}
const plan = (desc) => planCraftSetup(snapshot(desc));
const okPlan = (desc) => { const p = plan(desc); assert.equal(p.ok, true, p.stops.join(" / ")); return p; };
/** [part, rows, [section, from, to, word]…] */
const shape = (p) => p.parts.map((part) => [part.name, part.total_rows, part.segments.map((s) => [s.name, s.from_row, s.to_row, s.row_word])]);

/** The counter the screen draws for a set-up plan, with the first `done` rows of piece `active` ticked. */
function drawn(desc, done = 0, active = 0, partExtra = {}) {
  const snap = snapshot(desc), p = planCraftSetup(snap);
  assert.equal(p.ok, true, p.stops.join(" / "));
  const parts = p.parts.map((part, i) => ({ id: `p${i}`, name: part.name, total_rows: part.total_rows, row_word: part.row_word, sort_order: i, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: part.stitch_count, row_numbering: part.numbering, ...partExtra }));
  const segments = p.parts.flatMap((part, i) => part.segments.map((s, j) => ({ id: `g${i}-${j}`, part_id: `p${i}`, task_id: s.task_id, name: s.name, from_row: s.from_row, to_row: s.to_row, row_word: s.row_word, sort_order: s.sort_order, close_check: false, kind: "fixed", match_segment_id: null })));
  const linked = new Map(p.parts.flatMap((part, i) => part.rows.map((row) => [row.item_id, { craft_part_id: `p${i}`, craft_row: row.row }])));
  const items = snap.items.map((item) => {
    const link = linked.get(item.id);
    const is_done = item.is_done || (link ? link.craft_part_id === `p${active}` && link.craft_row <= done : false);
    return { ...item, craft_part_id: link?.craft_part_id ?? null, craft_row: link?.craft_row ?? null, is_done, completed_at: is_done ? "2026-12-10T23:00:00Z" : null };
  });
  const view = buildCraftView({
    project: { id: "project", name: desc.name, tags: desc.tags }, craft_project: { craft: desc.tags.includes("crochet") ? "crochet" : "knit", gear: null, active_part_id: `p${active}` },
    parts, items: items.filter((item) => item.craft_part_id), segments, task_titles: snap.tasks.map((t) => ({ id: t.id, title: t.title })),
    plain_items: items.filter((item) => !item.craft_part_id), sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-19T18:00:00Z",
  });
  return { view, counter: onCounter(view), words: wordsOf(screenHtml(view)) };
}

// ── The setup screen's plan, kind by kind ────────────────────────────────────
await test("Scarf · setup: one piece of rows; 8 border rows, the seed stitch's 2 listed rows, 8 more", () => {
  assert.deepEqual(shape(okPlan(K.scarf())), [["Scarf", 18, [["Border", 1, 8, "row"], ["Seed stitch", 9, 10, "row"], ["Last border", 11, 18, "row"]]]]);
});
await test("Sock · setup: one piece per sock, rounds and heel rows inside it", () => {
  const sock = (name) => [name, 53, [["Cuff", 1, 4, "round"], ["Leg", 5, 10, "round"], ["Heel flap", 11, 34, "row"], ["Gusset", 35, 42, "round"], ["Foot", 43, 43, "round"], ["Toe", 44, 53, "round"]]];
  assert.deepEqual(shape(okPlan(K.socks())), [sock("Sock 1"), sock("Sock 2")]);
});
await test("Sweater · setup: a body, two sleeves and a yoke, each its own piece", () => {
  assert.deepEqual(okPlan(K.sweater()).parts.map((p) => [p.name, p.total_rows]), [["Body", 12], ["Left sleeve", 1], ["Right sleeve", 1], ["Yoke", 10]]);
});
await test("Crochet blanket · setup: rows numbered as written, 195 stitches", () => {
  const p = okPlan(K.crochet());
  assert.deepEqual(shape(p), [["Blanket", 13, [["Foundation", 1, 1, "row"], ["Waffle", 2, 7, "row"], ["Tree", 8, 13, "row"]]]]);
  assert.equal(p.parts[0].stitch_count, 195);
});
await test("Plain hat · setup: one piece of 38 rounds", () => {
  assert.deepEqual(shape(okPlan(K.hat())), [["Hat", 38, [["Brim", 1, 8, "round"], ["Body", 9, 32, "round"], ["Crown", 33, 38, "round"]]]]);
});
await test("Mittens copy · setup: two mittens of 99 rounds, five sections each", () => {
  const p = okPlan(K.mittens());
  assert.deepEqual(p.parts.map((part) => [part.name, part.total_rows, part.segments.length]), [["Mitten 1", 99, 5], ["Mitten 2", 99, 5]]);
  assert.equal(p.parts[0].done_count, 14);
});
await test("Blanket copy · setup: 143 rows of 195 stitches in 11 sections", () => {
  const p = okPlan(K.treeBlanket());
  assert.deepEqual([p.parts.length, p.parts[0].total_rows, p.parts[0].segments.length, p.parts[0].stitch_count], [1, 143, 11, 195]);
});

// ── What someone typing by hand is told ──────────────────────────────────────
const typed = (items) => ({ name: "Made-up typed", tags: ["knitting"], sections: ["1. Scarf"], tasks: [{ section: 0, title: "Body", items }] });
await test("By hand · a range (“Rnds 1-8”) stops setup: nothing to count", () => {
  const p = plan(typed(["Cast on 30", "Rnds 1-8: k2, p2"]));
  assert.equal(p.ok, false);
  assert.match(p.stops.join(" "), /No checklist item starts with/);
  assert.deepEqual(p.near_misses.map((n) => n.text), ["Rnds 1-8: k2, p2"]);
});
await test("By hand · “Knit 8 rounds” or a measurement alone stops setup: rows must be listed one by one", () => {
  for (const items of [["Cast on 30", "Knit 8 rounds"], ["Work in seed stitch until the scarf measures 60 in"]]) assert.equal(plan(typed(items)).ok, false, items.join(" / "));
});
await test("By hand · Row and Rnd in one task stop setup", () => {
  assert.match(plan(typed(["Row 1: knit", "Rnd 2: knit"])).stops.join(" "), /mixes/);
});
await test("By hand · the Check step each kind uses is read as a measuring step", () => {
  for (const text of ["Check: scarf 60 in long?", "Check: foot 7 in from the heel?", "Check: sleeve 18 in long?"]) assert.equal(isMeasureStepText(text), true, text);
  for (const text of ["Count: 195 stitches", "Cast on 30", "Switch to 4 mm needles. Knit every stitch"]) assert.equal(isMeasureStepText(text), false, text);
});

// ── The counter, drawn from the plan ─────────────────────────────────────────
await test("Sock · counter: Row 5 of 24 in the heel flap, then rounds again", () => {
  const heel = drawn(K.socks(), 14).counter;
  assert.deepEqual([heel.part, heel.section, heel.number, heel.of], ["Sock 1", "Heel flap", "5", "of 24 rows"]);
  assert.match(heel.eyebrow, /^Row/);
  const gusset = drawn(K.socks(), 34).counter;
  assert.deepEqual([gusset.section, gusset.eyebrow, gusset.number, gusset.of], ["Gusset", "Round", "1", "of 8 rounds"]);
});
await test("Sweater · counter: the body's own round, the size as a step before it", () => {
  const c = drawn(K.sweater(), 3).counter;
  assert.deepEqual([c.part, c.eyebrow, c.number, c.of], ["Body", "Round", "4", "of 12 rounds"]);
});
await test("Crochet blanket · counter: the chain first; a half row reads on a piece with quarter rows", () => {
  const start = drawn(K.crochet()).counter;
  assert.deepEqual([start.cue.title, start.cue.text, start.meta], ["Before this row", "Chain 196", ["195 stitches"]]);
  assert.match(drawn(K.crochet(), 3, 0, { quarters: true, quarter: 2, quarter_row: 4 }).counter.of, /½ of this row done/);
});
await test("Plain hat · counter: Round 12 of 24, no Mark reached, no measuring words on it; the needle change said the round before", () => {
  const c = drawn(K.hat(), 19).counter;
  assert.deepEqual([c.eyebrow, c.number, c.of], ["Round", "12", "of 24 rounds"]);
  assert.doesNotMatch(JSON.stringify(c), /measur|mark reached|ruler|go until/i);
  const brim = drawn(K.hat(), 7).counter;
  assert.deepEqual([brim.cue.title, brim.cue.text], ["Next · Body", "Switch to 4 mm needles."]);
});

// ── Arithmetic a measured section rests on ───────────────────────────────────
const measured = (done, estimate, repeatRows) => openSectionsOf({ id: "p", total_rows: 200 },
  Array.from({ length: done }, (_, i) => ({ id: `r${i}`, craft_part_id: "p", craft_row: i + 1, is_done: true })),
  [{ id: "g", part_id: "p", task_id: "t", name: "Seed stitch", from_row: 1, to_row: 120, kind: "measured", reached_at: null, estimate_repeats: estimate, repeat_rows: repeatRows }])[0];
await test("Scarf · forecast: 75 rows of a 40-repeat, 2-row estimate leave 5, not 6", () => {
  const s = measured(75, 40, 2);
  assert.deepEqual([s.done, s.estimate, s.left, s.past_estimate], [75, 80, 5, false]);
});
await test("Scarf · past the estimate at least one more row is still counted", () => {
  const s = measured(80, 40, 2);
  assert.deepEqual([s.left, s.past_estimate], [1, true]);
});
await test("Scarf · Ravelry's percent: 83 of 96 rows is 86, and never 100 before Finished", () => {
  const row = (n, done) => ({ row: n, done, text: `Row ${n} · knit`, units: null });
  const view = { active_part: { id: "p" }, part_rows: {}, parts: [{ id: "p", name: "Scarf", total_rows: 91, finished: false, open_sections: [{ from_row: 9, to_row: 120, unsaved: 5 }] }], row_states: Array.from({ length: 91 }, (_, i) => row(i + 1, i < 83)) };
  assert.equal(ravelryProgress(view, null).percent, 86);
  assert.equal(ravelryProgress({ ...view, parts: [{ ...view.parts[0], open_sections: [] }], row_states: view.row_states.map((r) => ({ ...r, done: true })) }, null).percent, 99);
});

// ── The harness: one failure or hang must not hide another ───────────────────
await test("Harness · a call that hangs is cut at its limit, with its name", async () => {
  await assert.rejects(within("a stuck request", 20, new Promise(() => {})), (e) => e instanceof Timeout && /a stuck request/.test(e.message));
});
await test("Harness · after a hanging test and a failing test the next still runs, both are counted, and the run fails", () => {
  const harness = fileURLToPath(new URL("./fixtures/craft/kinds-harness.mjs", import.meta.url));
  const script = `const h = await import(${JSON.stringify(harness)});
await h.test("hangs", () => new Promise(() => {}), 30);
await h.test("fails", () => h.assert.equal(1, 2));
await h.test("runs anyway", () => {});
await h.finding("F0", "P3", "a known one", /1 !== 2/, () => h.assert.equal(1, 2));
await h.finding("F9", "P3", "one that now passes", /never/, () => {});
process.exit(h.summary("inner"));`;
  const env = { ...process.env, CRAFT_KINDS_ONLY: "", CRAFT_KINDS_STRICT: "" };
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 20_000, env });
  const out = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 1, out);
  for (const line of [/FAIL - hangs\n.*timed out after 30 ms/, /FAIL - fails/, /ok - runs anyway/, /FINDING F0 \(P3\)/, /this finding no longer reproduces/, /inner: 1 passed, 3 failed, 1 findings/]) assert.match(out, line);
});

process.exit(summary("test:craft-kinds"));
