// Craft slice 4, fix round 5 (Astra's design check): Mark reached is never in a due step's card, the preview names the
// measurement on both sides, "As written" has its own line, and what must stay together on a line does. Offline, made up.
//     npm run test:craft-edit
import { test, summary, assert } from "./fixtures/craft/kinds-harness.mjs";
import { onCounter, screenHtml, wordsOf } from "./fixtures/craft/kinds-screen.mjs";
import { counter, rightPane } from "./fixtures/craft/counter-html.mjs";
import { measuredView, piece, section } from "./fixtures/craft/kinds-made.mjs";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { counterModel } = await import("../src/lib/craft/counter-view.ts");
const { patternModel } = await import("../src/lib/craft/pattern-view.ts");
const { wordsToSave } = await import("../src/lib/craft/measure-words.ts");
const { EditSection } = await import("../src/components/craft/CraftEdit.tsx");
const { CraftSetupOffer } = await import("../src/components/craft/CraftSetupOffer.tsx");
const css = (name) => readFileSync(new URL(`../src/components/craft/${name}.css`, import.meta.url), "utf8");

const AT = "2026-12-20T18:00:00Z";
/** A heel flap, its last step "Turn heel", then a Foot that measures; the counter at the Foot's first round. */
function foot(text, amount = null, unit = null, { due = true, two = false } = {}) {
  const pieces = [...(two ? [piece("Sock 1", 60, "round")] : []), piece("Sock 2", 60, "round")];
  const view = measuredView({ pieces, active: "Sock 2",
    sections: [...(two ? [section("Sock 1", "Heel flap", 1, 3), section("Sock 1", "Foot", 4, 40, { kind: "measured", reached_at: AT, reached_count: 37, measure_text: text })] : []),
      section("Sock 2", "Heel flap", 1, 3), section("Sock 2", "Foot", 4, 4, { kind: "measured", measure_text: text, measure_amount: amount, measure_unit: unit })],
    done: { "Sock 1": 40, "Sock 2": 3 }, plain: due ? [{ after: ["Sock 2", 3], text: "Turn heel and pick up gusset stitches" }] : [] });
  if (view.current_facts?.measure) Object.assign(view.current_facts.measure, { amount, unit });
  return view;
}
/** A listed section that ends in a measuring step (083's cue), with or without a step due. */
function listed(text, said, due = true) {
  const view = measuredView({ pieces: [piece("Mitts", 6, "round")], sections: [section("Mitts", "Cuff", 1, 3), section("Mitts", "Hand", 4, 6)], done: { Mitts: 3 }, plain: due ? [{ after: ["Mitts", 3], text: "Switch to 4 mm needles" }] : [] });
  return { ...view, reach: { status: "ok", part_id: view.active_part.id, offered: true, section: { name: "Hand" }, check: { id: "m", text, done: false, ...(said ? { said } : {}) } } };
}
/** The step's card in the markup, by itself. */
const card = (html) => html.match(/<div class="ck-cue"[\s\S]*?<div class="ck-actions">/)[0];
const buttonsIn = (html) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => wordsOf(m[1]));

// ── 1 · Mark reached leaves the step's card ──────────────────────────────────
await test("R5.1 · a step due before a measured section: its card has Done alone; Mark reached is in its own row, with what it ends and at what length", () => {
  const view = foot("Check: foot 8 in from back of heel?", 8, "in"), html = screenHtml(view), c = counter(html);
  assert.deepEqual(buttonsIn(card(html)), ["Done"]);
  assert.deepEqual([c.cue.title, c.cue.text, c.cue.also], ["Before this round", "Turn heel and pick up gusset stitches", undefined]);
  assert.deepEqual(c.measure, { text: "Foot · 8 in from back of heel", written: null, buttons: ["Mark reached"] });
  assert.equal(counterModel(view).measure.action.does, "reached");
  assert.equal(buttonsIn(html).filter((label) => label === "Mark reached").length, 1, "once on the counter");
});
await test("R5.1 · the row says the saved length, and unclear words stay beside it as written", () => {
  assert.equal(onCounter(foot("Check: foot 8 in from back of heel?", 10, "in")).measure.text, "Foot · 10 in from back of heel");
  assert.equal(onCounter(foot("Check: foot 8 in from back of heel?", 20, "cm")).measure.text, "Foot · 20 cm from back of heel");
  const words = "Leave an 8-inch tail, work until foot is long enough", c = onCounter(foot(words, 10, "in"));
  assert.deepEqual([c.measure.text, c.measure.written], ["Foot · 10 in", `As written: ${words}`]);
  assert.equal(onCounter(foot(null)).measure.text, "Foot · until it measures");
});
await test("R5.1 · Match goes with Mark reached, never in the step's card", () => {
  const html = screenHtml(foot("Check: foot 8 in from back of heel?", 8, "in", { two: true })), c = counter(html);
  assert.deepEqual([buttonsIn(card(html)), c.measure.buttons], [["Done"], ["Match Sock 1", "Mark reached"]]);
});
await test("R5.1 · a listed section that ends in a measuring step is the same, and its Mark reached still opens the preview", () => {
  const view = listed("Check: hand 3 in above the thumb gap?"), html = screenHtml(view), c = counter(html);
  assert.deepEqual([buttonsIn(card(html)), c.measure], [["Done"], { text: "Hand · 3 in above the thumb gap", written: null, buttons: ["Mark reached"] }]);
  assert.equal(counterModel(view).measure.action.does, "reach");
  const said = { text: "Check: hand 4 in above the thumb gap?", target: "4 in", rest: "above the thumb gap", written: null };
  assert.equal(onCounter(listed("Check: hand 4 in above the thumb gap?", said)).measure.text, "Hand · 4 in above the thumb gap");
});
await test("R5.1 · with nothing due the measuring cue is as it was, and there is no second row", () => {
  const c = onCounter(foot("Check: foot 8 in from back of heel?", 8, "in", { due: false, two: true }));
  assert.deepEqual([c.cue.kind, c.cue.title, c.cue.button, c.cue.also, c.measure], ["measure", "Measure 8 in", "Mark reached", "Match Sock 1", undefined]);
  assert.deepEqual([onCounter(listed("Check: hand 3 in above the thumb gap?", null, false)).cue.button, onCounter(listed("Check: hand 3 in above the thumb gap?", null, false)).measure], ["Mark reached", undefined]);
});

// ── 2 · The preview names the measurement ────────────────────────────────────
const structure = (over = {}) => ({ row_word: "round", flat: false, start_side: null, kind: "measured", measure_text: "foot 8 in from back of heel", measure_amount: 8, measure_unit: "in", estimate_repeats: null, repeat_rows: 1,
  start_stitches: 60, lines: [{ words: "Knit", stitch_type: null, stitch_change: 0 }], steps: [], ...over });
const FP = "0".repeat(64);
const readOf = (s) => ({ segment_id: "seg", part_id: "part", part_name: "Sock", name: "Foot", structure: s, fingerprint: FP, facts: { done: 4, rows: 4, reached_at: null, reached_count: null }, part_stitches: 60, carried_side: null });
const draw = (before, props) => wordsOf(renderToStaticMarkup(createElement(EditSection, { segmentId: "seg", projectId: "p", projectName: "Made-up", partCount: 1, send: async () => ({ ok: true }), onClose() {}, onSaved() {}, ...props, initial: { read: readOf(before), ...props.initial } })));
const preview = (before, changes, undo = false) => {
  const words = draw(before, { ...(undo ? { undo: { segmentId: "seg", before: { ...before, ...changes }, fingerprint: FP, done: 4 } } : {}), initial: { draft: { ...before, ...changes }, view: { name: "preview" } } });
  return { words, counter: /On the counter .*?Length (.*?) (?:Pattern changes|Nothing changes|You haven)/.exec(words)?.[1], pattern: /Pattern changes (.*?) Nothing changes/.exec(words)?.[1] };
};
/** The counter's cue once `s` is saved. */
const cueAfter = (s) => onCounter(foot(s.measure_text, s.measure_amount, s.measure_unit, { due: false })).cue.title;

await test("R5.2 · 8 in to 10 in: “Measure 8 in → Measure 10 in” on the counter, Length 8 in → 10 in, and the finished rounds line stays", () => {
  const p = preview(structure(), { measure_amount: 10 });
  assert.equal(p.counter, "Measure 8 in → Measure 10 in");
  assert.equal(p.pattern, "Length 8 in → 10 in");
  assert.match(p.words, /All 4 rounds you finished stay counted\./);
});
await test("R5.2 · in to cm and back keep each side's own unit; a unit alone is never “10 → 10” or “10 → 25”", () => {
  const cm = preview(structure({ measure_amount: 10, measure_text: "foot 10 in from back of heel" }), { measure_amount: 25, measure_unit: "cm" });
  assert.deepEqual([cm.counter, cm.pattern], ["Measure 10 in → Measure 25 cm", "Length 10 in → 25 cm"]);
  const back = preview(structure({ measure_amount: 25, measure_unit: "cm", measure_text: "foot 25 cm from back of heel" }), { measure_amount: 10, measure_unit: "in" });
  assert.deepEqual([back.counter, back.pattern], ["Measure 25 cm → Measure 10 in", "Length 25 cm → 10 in"]);
  const unit = preview(structure(), { measure_unit: "cm" });
  assert.deepEqual([unit.counter, unit.pattern], ["Measure 8 in → Measure 8 cm", "Length 8 in → 8 cm"]);
});
await test("R5.2 · no length before, the length removed, and nothing about the length changed", () => {
  const added = preview(structure({ measure_text: null, measure_amount: null, measure_unit: null }), { measure_amount: 10, measure_unit: "in" });
  assert.deepEqual([added.counter, added.pattern], ["Measure → Measure 10 in", "Length Not given → 10 in"]);
  const removed = preview(structure({ measure_text: null }), { measure_amount: null });
  assert.deepEqual([removed.counter, removed.pattern], ["Measure 8 in → Measure", "Length 8 in → Not given"]);
  // The words name a length of their own: with none saved, the counter says that one.
  assert.equal(preview(structure({ measure_amount: 10 }), { measure_amount: null }).counter, "Measure 10 in → Measure 8 in");
  const other = preview(structure(), { estimate_repeats: 50 });
  assert.equal(other.counter, "Measure 8 in"); assert.doesNotMatch(other.pattern, /Length/);
});
await test("R5.2 · Undo's preview says the way back, and every side is what the counter shows", () => {
  const p = preview(structure({ measure_amount: 25, measure_unit: "cm" }), { measure_amount: 8, measure_unit: "in" }, true);
  assert.deepEqual([p.counter, p.pattern], ["Measure 25 cm → Measure 8 in", "Length 25 cm → 8 in"]);
  for (const [text, amount, changes] of [["foot 8 in from back of heel", 8, { measure_amount: 10 }], ["foot 8 in long", 8, { measure_amount: 10 }], ["foot 1/2 in long", 0.5, { measure_amount: 2 }], ["Leave an 8-inch tail, work until foot is long enough", 8, { measure_amount: 10 }],
    ["work until it is long enough", null, { measure_amount: 25, measure_unit: "cm" }]]) {
    const before = structure({ measure_text: text, measure_amount: amount, measure_unit: amount === null ? null : "in" }), draft = { ...before, ...changes }, saved = { ...draft, measure_text: wordsToSave(before, draft) };
    assert.equal(preview(before, changes).counter, `${cueAfter(before)} → ${cueAfter(saved)}`, text);
    assert.equal(preview(saved, before, true).counter, `${cueAfter(saved)} → ${cueAfter(before)}`, `${text}, undone`);
  }
});
await test("R5.2 · changed on another screen: the lengths there have their units too, and a changed unit is one Length", () => {
  const base = readOf(structure()), saved = readOf(structure({ measure_amount: 20, measure_unit: "cm" }));
  const words = draw(saved.structure, { initial: { draft: structure({ measure_amount: 10 }), view: { name: "changed", base, saved } } });
  assert.match(words, /Length Before 8 in Saved now 20 cm Your draft 10 in/); assert.doesNotMatch(words, / Unit /);
});

// ── 3 · The offer after Create ───────────────────────────────────────────────
await test("R5.3 · the offer has the New pattern header with a way back, on both of its steps", () => {
  const lines = ["K1, p1", "P1, k1"].map((words) => ({ words, stitch_type: null, stitch_change: 0 }));
  const plan = { unchanged: [], completed: [], offered: true, sections: [{ key: "k", part_id: "p", segment_id: null, name: "Seed stitch", part_name: "Scarf", row_word: "row", offered: true, first_row: 1, last_row: 4, section_first_row: 1, suggested_first_row: 1,
    knitted: 0, partway: false, removed: [], removed_est: 0, estimate: 2, words: "p1, k1", summary: "Seed stitch: knit until it measures.", fingerprint: "a".repeat(64), check: { text: "Check: scarf 60 in long?" }, repeat: { lines, rows: 4 } }] };
  const html = (step) => renderToStaticMarkup(createElement(CraftSetupOffer, { projectId: "p", projectName: "Made-up scarf", plan, onDone() {}, initialStep: step }));
  assert.match(html("ask"), /<header[^>]*><a[^>]*aria-label="Back to project"[^>]*>[\s\S]*?<p>New pattern<\/p><\/header>/);
  assert.match(html("preview"), /<header[^>]*><button[^>]*aria-label="Back"[^>]*>[\s\S]*?<p>New pattern<\/p><\/header>/);
});

// ── 4 · A finger's size ──────────────────────────────────────────────────────
await test("R5.4 · every button and link of the Ravelry dialogs, Close too, and of the pause message is 44 px both ways, whatever the pointer", () => {
  assert.match(css("craft"), /\.rv-sheet :is\(button, a\), \[role="dialog"\]:has\(\.rv-sheet\) button \{ min-width: 44px; min-height: 44px; \}/);
  assert.match(css("craft-counter"), /\.ck-left \.ck-announce button, \.ck-announce a \{[^}]*min-width: 44px; min-height: 44px;/);
});

// ── 5 · Pattern ──────────────────────────────────────────────────────────────
await test("R5.5 · Pattern: “As written” is a line of its own, its words letter for letter", () => {
  const words = "Leave an 8-inch tail, work until foot is long enough", view = foot(words, 10, "in", { due: false });
  const now = patternModel(view).sections.find((entry) => entry.state === "now");
  assert.deepEqual(now.text.slice(-2), ["Go until it measures 10 in.", `As written: ${words}`]);
  const lines = [...rightPane(screenHtml(view)).matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
  assert.ok(lines.includes("Go until it measures 10 in."), lines.join(" | ")); assert.ok(lines.includes(`As written: ${words}`), lines.join(" | "));
  const clear = patternModel(foot("foot 8 in from back of heel", 10, "in", { due: false })).sections.find((entry) => entry.state === "now");
  assert.equal(clear.text.at(-1), "Go until it measures 10 in from back of heel.");
});

// ── 6 · What stays together (Pace's words: test:craft-estimate) ──────────────
await test("R5.6 · “8-inch” is one piece on the counter and in Pattern; the needles' icon is one piece with their size", () => {
  const html = screenHtml({ ...foot("Leave an 8-inch tail, or a 2-1/2-inch one, until foot is long enough", 10, "in", { due: false }), needles: "US 8 / 5.0 mm · 18 sts × 24 rows = 4 in stockinette" });
  const whole = [...html.matchAll(/<i class="ck-keep">([\s\S]*?)<\/i>/g)].map((m) => m[1]);
  assert.equal(whole.filter((piece) => piece === "8-inch").length, 2); assert.equal(whole.filter((piece) => piece === "2-1/2-inch").length, 2);
  assert.ok(whole.some((piece) => /^<svg[\s\S]*<\/svg>US 8 \/ 5\.0 mm$/.test(piece)), whole.join(" | "));
  assert.match(css("craft-counter"), /\.ck-keep \{[^}]*white-space: nowrap;/);
  assert.deepEqual(counter(html).meta.at(-1), "US 8 / 5.0 mm · 18 sts × 24 rows = 4 in stockinette", "the words are the same");
});

summary("Craft edit, fix round 5");
