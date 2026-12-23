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
import { onCounter, screenHtml, wordsOf, menuOf } from "./fixtures/craft/kinds-screen.mjs";
import { measuredView, piece, section, scanStrings } from "./fixtures/craft/kinds-made.mjs";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

const { planCraftSetup } = await import("../src/lib/craft/setup.ts");
const { buildCraftView } = await import("../src/lib/craft.ts");
const { openSectionsOf, isMeasureStepText } = await import("../src/lib/craft/measured.ts");
const { ravelryProgress } = await import("../src/lib/ravelry/progress.ts");
const { patternModel } = await import("../src/lib/craft/pattern-view.ts");
const { counterModel } = await import("../src/lib/craft/counter-view.ts");
const { lastChangeOf } = await import("../src/lib/craft/last-change.ts");
const { reachedRepeatsText } = await import("../src/lib/craft/measured.ts");
const { gearChangeSummary } = await import("../src/lib/craft/gear.ts");
const { ConvertSheet, SwitchBackSheet } = await import("../src/components/craft/CraftSheets.tsx");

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

// ── Step A: what Part 1 found, and the words (rule 11) ───────────────────────
const sheetWords = (component, props) => wordsOf(renderToStaticMarkup(createElement(component, { send: async () => ({ ok: true, status: 200, body: null, error: null }), onClose: () => {}, onConverted: () => {}, onSwitched: () => {}, ...props })));
/** A seed stitch section reached at 75 rows of its 2-row repeat, with the counter on the next border's first row. */
const reachedSeed = () => measuredView({ pieces: [piece("Scarf", 91)], sections: [section("Scarf", "Seed stitch", 9, 83, { kind: "measured", reached_at: "2026-12-19T17:00:00Z", reached_count: 75, repeat_rows: 2 }), section("Scarf", "Last border", 84, 91)], done: { Scarf: 83 } });
await test("F1 · after Mark reached on a 2-row repeat the counter and Pattern say 37 repeats and 1 row, not 75", () => {
  const view = reachedSeed();
  assert.equal(counterModel(view).cue.title, "Seed stitch complete · 37 repeats and 1 row");
  assert.deepEqual(patternModel(view).sections.find((s) => s.name === "Seed stitch").small, ["37 repeats and 1 row worked"]);
  assert.equal(reachedRepeatsText("Seed stitch", 75, 2, "row"), "Seed stitch reached at 37 repeats and 1 row");
  assert.equal(reachedRepeatsText("Hand", 20, 1, "round"), "Hand reached at 20 repeats");
});
await test("F1 · Undo last change says 37 repeats and 1 row", () => {
  const change = { id: "c1", kind: "mark_reached", part_id: "p", segment_id: "g", section_name: "Seed stitch", correction: true, client_key: null, ticked_ids: null, details: { count: 75, repeats: 37, row_in_repeat: 1 }, created_at: "2026-12-19T17:00:00Z", undone_at: null };
  const last = lastChangeOf([change], { parts: [{ id: "p", name: "Scarf", row_word: "row", current_row: 84, finished: false, section: null, place: null }], active_part_id: "p", items: [], segments: [{ id: "g", name: "Seed stitch", part_id: "p" }], sessions: [] });
  assert.equal(last.text, "Seed stitch reached at 37 repeats and 1 row");
});
/** Two sleeves of one 2-row repeat: the left reached at 75 rows, the right open, the counter on the right. */
const sleeves = ({ matched = false, extra = [], doneRight = 4 } = {}) => measuredView({
  pieces: [piece("Left sleeve", 90, "round"), piece("Right sleeve", 90, "round"), ...extra.map((name) => piece(name, 90, "round"))], active: "Right sleeve",
  sections: [section("Left sleeve", "Sleeve", 1, 75, { kind: "measured", reached_at: "2026-12-19T17:00:00Z", reached_count: 75, repeat_rows: 2 }),
    section("Right sleeve", "Sleeve", 1, 90, { kind: "measured", repeat_rows: 2, measure_text: "Check: sleeve 18 in long?", ...(matched ? { match: "Left sleeve" } : {}) }),
    ...extra.map((name) => section(name, "Sleeve", 1, 40, { kind: "measured", reached_at: "2026-12-19T17:00:00Z", reached_count: 40, repeat_rows: 2 }))],
  done: { "Left sleeve": 75, "Right sleeve": doneRight, ...Object.fromEntries(extra.map((name) => [name, 40])) },
});
await test("F3 · on the second sleeve's open section the first sleeve's count is offered, beside Mark reached", () => {
  const view = sleeves();
  assert.deepEqual(view.match_offer?.targets.map((t) => t.part_name), ["Right sleeve"]);
  const c = onCounter(view);
  assert.deepEqual([c.cue.title, c.cue.button, c.cue.also], ["Measure 18 in long", "Mark reached", "Match Left sleeve"]);
});
await test("F3 · once matched it says where the first got to, in repeats, and can be taken off", () => {
  const c = onCounter(sleeves({ matched: true }));
  assert.match(c.cue.text, /Left sleeve reached at 37 repeats and 1 round$/);
  assert.equal(c.cue.also, "Undo match");
});
await test("F3 · two reached sleeves to choose from is a guess: nothing is offered", () => {
  assert.equal(sleeves({ extra: ["Third sleeve"] }).match_offer, null);
});
/** The mittens as set up: section names are the whole task titles, each with its mitten's name. */
const mittenHands = ({ second = [] } = {}) => measuredView({ pieces: [piece("Mitten 1", 40, "round"), piece("Mitten 2", 40, "round")],
  sections: [section("Mitten 1", "Mitten 1 · Hand: rnds 18–45 (to 4 in)", 1, 20, { kind: "measured", reached_at: "2026-12-19T17:00:00Z", reached_count: 20 }), section("Mitten 1", "Mitten 1 · Top decreases", 21, 28),
    section("Mitten 2", "Mitten 2 · Hand: rnds 18–45 (to 4 in)", 1, 20, { kind: "measured" }), ...second.map((name, i) => section("Mitten 2", name, 21 + i, 21 + i, { kind: "measured" }))],
  done: { "Mitten 1": 20 } });
await test("F7 · sections that differ only by their own piece's name are the same section", () => {
  assert.deepEqual(mittenHands().match_offer?.targets.map((t) => t.part_name), ["Mitten 2"]);
});
await test("F7 · two candidates on a piece is a guess: nothing is offered there", () => {
  assert.deepEqual(mittenHands({ second: ["Hand: rnds 18–45 (to 4 in)"] }).match_offer?.targets ?? [], []);
});
const MEASURING = /measur|mark reached|ruler|go until|in so far/i;
await test("F6 · a project with nothing measured never talks about measuring (every pane, and Convert's sheet)", () => {
  const view = drawn(K.hat(), 19).view;
  assert.doesNotMatch(wordsOf(screenHtml(view)), MEASURING);
  const sheet = sheetWords(ConvertSheet, { initialPlan: { offered: false, sections: [], unchanged: [{ part_name: "Hat", name: "Brim", why: "no_measure" }] } });
  assert.match(sheet, /Nothing here can be converted\./);
  assert.doesNotMatch(sheet, MEASURING);
});
await test("Words · crochet says Hook, never needles: the screen, its ⋯ menu and what a gear change will do", () => {
  const view = { ...drawn(K.crochet(), 3).view, gear: "Hook 5 mm", needles: "Hook 5 mm" };
  const words = `${wordsOf(screenHtml(view))} ${menuOf(view).join(" ")} ${wordsOf(screenHtml({ ...view, gear: null, needles: null }))}`;
  assert.doesNotMatch(words, /needle/i);
  assert.match(words, /No hook line yet/);
  assert.equal(gearChangeSummary({ kind: "needles", needles: "5 mm" }, { gear: null, yarns: [] }, "crochet"), "Sets the hook line to “5 mm”.");
  assert.equal(gearChangeSummary({ kind: "needles", needles: "5 mm" }, { gear: null, yarns: [] }, "knit"), "Sets the needles line to “5 mm”.");
});
await test("Words · no retired word, “(est.)” or “Check:” in what the counter and its sheets can say", () => {
  // Kept, each with why. "tasks": the Remove dialog names where the checklist lives in Baseline (the project page's tasks).
  // "sitting"/"ticks": Pace's own sheets (Log sitting…, Add rows…) and their preview lines; Pace calls them sittings.
  // "part of row 63": a portion of a row, not a piece.
  const PACE = ["LogSittingSheet", "AddRowsForm", "AddRowsSheet", "logForm", "sittingSummary", "sittingRowsAddedText", "sittingCountText", "addRowsRefusal", "addRowsSummary"];
  const found = scanStrings(/\b(parts?|ticked|ticks?|unticks?|unticked|units?|bands?|sittings?|tasks?)\b|\(est\.\)|\bCheck:/i).filter((hit) => !(
    /The checklist items stay on their tasks/.test(hit.text)
    || (PACE.includes(hit.fn) && !/\b(parts|units?|bands?|tasks?)\b|\bthis part\b|\(est\.\)|Check:/i.test(hit.text))
    || /(^|, )part of( (a )?)?$/i.test(hit.text)
    // Adjust time names Pace's own button; "Part of this piece was deleted" is a portion.
    || /Use Log sitting… in Pace/.test(hit.text) || /^Part of this piece/.test(hit.text)));
  assert.deepEqual(found.map((hit) => `${hit.at}: ${hit.text}`), []);
});
await test("Words · “Check:” and “(est.)” from the pattern's own words are not shown on the counter", () => {
  const view = measuredView({ pieces: [piece("Hat", 10, "round")], sections: [section("Hat", "Crown", 1, 10)], done: { Hat: 2 }, words: (row) => (row === 3 ? "Rnd 3 (est.) · knit around" : `Rnd ${row} · knit`),
    plain: [{ after: ["Hat", 2], text: "Check: count 40 stitches" }] });
  const c = onCounter(view);
  assert.deepEqual([c.instruction, c.cue.text], ["Knit around", "Count 40 stitches"]);
});
await test("Words · a measuring step like “scarf 60 in long?” never leaves “Long” on its own", () => {
  const view = measuredView({ pieces: [piece("Scarf", 90)], sections: [section("Scarf", "Seed stitch", 1, 90, { kind: "measured", measure_text: "Check: scarf 60 in long?" })], done: { Scarf: 3 } });
  const c = onCounter(view);
  assert.deepEqual([c.cue.title, c.cue.text], ["Measure 60 in long", null]);
});
await test("Words · Convert's preview says “Mitten 1” once per section, and no “Check:” or “marked est.”", () => {
  const sheet = sheetWords(ConvertSheet, { initialPlan: { offered: true, unchanged: [], sections: [{ key: "s:1", part_id: "p1", part_name: "Mitten 1", segment_id: "1", name: "Mitten 1 · Hand: rnds 18–45 (to 4 in)", row_word: "round", offered: true, reason: null, first_row: 32, section_first_row: 32, last_row: 59, split: false, knitted: 3, estimate: 28, words: "knit", fingerprint: "x", removed: [{ n: 4, est: true }],
    summary: "Mitten 1 · Mitten 1 · Hand: rnds 18–45 (to 4 in): 3 rounds knitted become 3 repeats completed. Rounds 4–28 (20 plain, 5 marked est.) are no longer listed; their words are kept. 'Check: hand 3 in above the thumb gap?' becomes the measurement." }] } });
  assert.equal(sheet.match(/Mitten 1/g).length, 1, sheet);
  assert.doesNotMatch(sheet, /Check:|est\./);
});
await test("Words · Switch back names a reached section's count in repeats and rows", () => {
  const sheet = sheetWords(SwitchBackSheet, { initialPlan: { offered: true, reason: null, fingerprint: "x", sections: [], completed: [{ name: "Seed stitch", part_name: "Scarf", reached_count: 75, repeat_rows: 2, row_word: "row" }] } });
  assert.match(sheet, /Seed stitch \(reached at 37 repeats and 1 row\)/);
});
await test("Words · a saved session and a rip in a sock's heel say rows, while the counter is on rounds", () => {
  const view = measuredView({ pieces: [piece("Sock 1", 53, "round")], sections: [section("Sock 1", "Heel flap", 11, 34, { row_word: "row" }), section("Sock 1", "Gusset", 35, 42)], done: { "Sock 1": 34 },
    sessions: [{ id: "w1", rows: ["Sock 1", [12, 13]] }], frogs: [{ piece: "Sock 1", from: 12, to: 13 }], notes: [{ piece: "Sock 1", row: 12, text: "picked up 2" }] });
  assert.equal(view.active_part.row_word, "round");
  assert.deepEqual(view.recent_sittings[0].rows.map((r) => r.row_word), ["row", "row"]);
  assert.equal(view.frogs[0].row_word, "row");
  assert.match(wordsOf(screenHtml(view)), /Row 12 · /);
});

// ── Ravelry: Send within one tap (slice 4; nothing is sent without the Send sheet's own tap) ──
const RAV = await import("../src/components/craft/CraftRavelry.tsx");
const { CraftCounter } = await import("../src/components/craft/CraftCounter.tsx");
const link = (part_id = null, title = "Scarf") => ({ part_id, project: { link_id: "l1", title, url: "https://www.ravelry.com/projects/x/scarf", ravelry_id: 1, permalink: "scarf" }, pattern: null });
const ravelry = (extra = {}) => ({ available: true, links: [link()], yarns: [], ...extra });
const ravView = (extra = {}) => ({ ...measuredView({ pieces: [piece("Sleeve 1", 10), piece("Sleeve 2", 10)], sections: [section("Sleeve 1", "Ribbing", 1, 10), section("Sleeve 2", "Ribbing", 1, 10)], done: { "Sleeve 1": 4 } }), ravelry: ravelry(extra) });
const cardSheet = (state, lastSend = null) => {
  const view = ravView();
  return renderToStaticMarkup(createElement(RAV.RavelryCardSheet, { state, view, link: state.links[0] ?? null, lastSend, onSend: () => {}, onImportAgain: () => {}, onUnlink: () => {}, onLink: () => {}, onClose: () => {} }));
};
const sheetStart = (html) => html.slice(html.indexOf("rv-sheet")).replace(/^rv-sheet">/, "");

await test("Ravelry · the Ravelry sheet starts with the line that holds Send; not set up, not linked and “same as here” read as in Yarn & tools", () => {
  const linked = sheetStart(cardSheet(ravelry()));
  assert.match(linked, /^<p class="rv-line" data-linked="">/);
  const line = linked.slice(0, linked.indexOf("</p>"));
  assert.match(line, /<span class="rv-pct">20%<\/span> here<\/span><button type="button" class="rv-go">Send<\/button>/);
  assert.doesNotMatch(line, /Pattern &amp; yarn/, "the sheet is already Pattern & yarn");
  const same = sheetStart(cardSheet(ravelry(), { percent: 20, at: Date.now(), part_id: null }));
  assert.match(same.slice(0, same.indexOf("</p>")), /same as here/);
  assert.doesNotMatch(same.slice(0, same.indexOf("</p>")), />Send</);
  assert.match(sheetStart(cardSheet(ravelry({ available: false }))), /^<p class="rv-line" data-linked="">.*isn&#x27;t set up/);
  const none = sheetStart(cardSheet(ravelry({ links: [] })));
  assert.match(none, /^<p class="rv-line"><b>Ravelry<\/b><span>not linked<\/span><button type="button" class="rv-go">Link project<\/button><\/p>/);
  assert.equal(none.match(/Link project/g).length, 1, "offered once");
});

await test("Ravelry · the pause message offers Send only when linked, set up, with a percent that differs from the last one sent, online and answered", () => {
  const view = ravView(), base = { view, lastSend: null, offline: false, away: false, unanswered: false };
  const offer = (more = {}) => RAV.pauseSendOffer({ ...base, ...more });
  assert.deepEqual(offer(), { part_id: null, percent: 20 });
  assert.equal(offer({ offline: true }), null);
  assert.equal(offer({ unanswered: true }), null);
  assert.equal(offer({ away: true }), null, "Pace shows another project");
  assert.equal(offer({ view: { ...view, ravelry: ravelry({ links: [] }) } }), null);
  assert.equal(offer({ view: { ...view, ravelry: ravelry({ available: false }) } }), null);
  assert.equal(offer({ view: { ...view, ravelry: null } }), null);
  assert.equal(offer({ view: { ...view, parts: [] } }), null, "no percent");
  assert.equal(offer({ lastSend: { percent: 20, at: 1, part_id: null } }), null, "Ravelry has it");
  assert.deepEqual(offer({ lastSend: { percent: 15, at: 1, part_id: null } }), { part_id: null, percent: 20 });
  assert.deepEqual(offer({ lastSend: { percent: 20, at: 1, part_id: "part-9" } }), { part_id: null, percent: 20 }, "another piece's send");
  // A piece's own link: the piece on the screen (Sleeve 1, 4 of 10).
  const own = { ...view, ravelry: ravelry({ links: [link("part-0", "Sleeve 1"), link("part-1", "Sleeve 2")] }) };
  assert.deepEqual(offer({ view: own }), { part_id: "part-0", percent: 40 });
  // 100% of the rows is sent as 99 unless he picks Finished (the send sheet's rule).
  const done = measuredView({ pieces: [piece("Scarf", 4)], sections: [section("Scarf", "Body", 1, 4)], done: { Scarf: 4 } });
  assert.deepEqual(offer({ view: { ...done, ravelry: ravelry() } }), { part_id: null, percent: 99 });
});

await test("Ravelry · Send sits beside Adjust, never in place of it, and only the message of a saved timer session of this project carries it", () => {
  const view = ravView();
  const html = renderToStaticMarkup(createElement(CraftCounter, { model: counterModel(view), view, offset: 0, carry: 0, busy: null, offline: false, hidden: false, day: null, dayPlace: null, awake: false, ravelry: true, notes: 0, undoFinish: false, patternRef: null,
    notice: { id: 1, text: "18 min saved", button: { label: "Adjust", onClick: () => {} }, also: { label: "Send 40% to Ravelry", onClick: () => {} } }, onDismiss: () => {}, onRetry: null, on: new Proxy({}, { get: () => () => {} }) }));
  assert.match(html, /<span>18 min saved<\/span><button type="button">Adjust<\/button><button type="button">Send 40% to Ravelry<\/button>/);
  const screen = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  assert.equal(screen.match(/offerSend: true/g)?.length, 1, "one place sets it");
  assert.match(screen, /const adjust = saved \? \{ offerSend: true, button: \{ label: "Adjust"/);
  // Under a minute there is no saved session, and a session saved for another project returns before this line.
  assert.match(screen, /say\(savedElsewhereText\(saved, other\)\); return; \}[\s\S]{0,200}const adjust = saved \?/);
  assert.match(screen, /say\("Under a minute, so nothing was saved\."\)/);
  assert.match(screen, /pauseSendOffer\(\{ view, lastSend, offline, away, unanswered: quiet\.waiting\(\) !== null \|\| busy === "timer" \}\)/);
  assert.match(screen, /notice\.also && <button type="button" onClick=\{notice\.also\.onClick\}>\{notice\.also\.label\}<\/button>/, "Pace's line too");
  assert.equal(screen.match(/setRavelrySheet\("send"\)/g)?.length, 4, "every way in only opens the Send sheet");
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
