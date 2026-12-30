// Craft slice 4 step B: Edit section, the repeat's lines in Convert's preview (F2) and the offer after Create.
// Offline: the pure module, the screens as a person reads them, and the route over a made-up client.
//     npm run test:craft-edit
import { test, summary, assert } from "./fixtures/craft/kinds-harness.mjs";
import { wordsOf } from "./fixtures/craft/kinds-screen.mjs";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const E = await import("../src/lib/craft/section-edit.ts");
const { ConvertSheet, convertSentence } = await import("../src/components/craft/CraftSheets.tsx");
const { EditSection } = await import("../src/components/craft/CraftEdit.tsx");
const { CraftSetupOffer, offerQuestion, offeredSections } = await import("../src/components/craft/CraftSetupOffer.tsx");
const { writeConvert } = await import("../src/lib/craft/write-service.ts");
const M = await import("../src/lib/craft/measured.ts");

const line = (words, extra = {}) => ({ words, stitch_type: null, stitch_change: 0, ...extra });
const SEED = [line("K1, p1 to end"), line("P1, k1 to end")];
const rows = (...words) => words.map((text, i) => ({ row: i + 1, text: `Row ${i + 1} · ${text}` }));
const structure = (over = {}) => ({ row_word: "row", flat: true, start_side: "rs", kind: "measured", measure_text: "scarf 60 in long", measure_amount: 60, measure_unit: "in",
  estimate_repeats: 40, repeat_rows: 2, start_stitches: 30, lines: SEED, steps: [], ...over });

// ── The repeat a list makes ──────────────────────────────────────────────────
await test("F2 · two different rows are a repeat of 2, not the last row's words", () => {
  assert.deepEqual(E.suggestRepeat(rows("k1, p1 to end", "p1, k1 to end"), 2), { first_row: 1, lines: 2 });
  assert.equal(E.periodOf(["Row 1 · k1, p1 to end", "Row 2 · p1, k1 to end", "Row 3 · k1, p1 to end"]), 2);
});
await test("the longest tail that repeats is the repeat; a long list with none keeps one row; a run of the same words stays one row", () => {
  assert.deepEqual(E.suggestRepeat(rows("knit 2", "purl", "knit", "purl", "knit", "purl"), 6), { first_row: 2, lines: 2 });
  assert.deepEqual(E.suggestRepeat(rows(...Array.from({ length: 12 }, (_, i) => `step ${i}`)), 12), { first_row: 12, lines: 1 });
  assert.deepEqual(E.suggestRepeat(rows("edge", "knit", "knit", "knit"), 2), { first_row: 2, lines: 1 });
});

// ── What the counter will show ───────────────────────────────────────────────
await test("preview: 20 rows of a 1-row repeat are 10 repeats of 2; the line, side and stitches follow", () => {
  const before = structure({ lines: [line("Knit")], repeat_rows: 1 }), after = structure();
  const at = (s) => E.previewFacts(s, 20, { carried: "rs", partStitches: null });
  assert.equal(at(before).repeats, 20);
  assert.deepEqual([at(after).repeats, at(after).line, at(after).of, at(after).side, at(after).stitches, at(after).instruction], [10, 1, 2, "rs", 30, "K1, p1 to end"]);
  assert.equal(E.previewFacts(after, 21, { carried: "rs", partStitches: null }).instruction, "P1, k1 to end");
});
await test("preview: shaping counts from the end of the step before, and a first round of its own", () => {
  const steps = [{ every_rows: 8, times: 6, first_at: null, words: "Decrease", stitch_change: -2 }, { every_rows: 6, times: 4, first_at: 4, words: null, stitch_change: -2 }];
  assert.deepEqual(E.shapingRounds(steps).map((r) => r.round), [8, 16, 24, 32, 40, 48, 52, 58, 64, 70]);
  const facts = E.previewFacts(structure({ row_word: "round", flat: false, lines: [line("Knit")], repeat_rows: 1, start_stitches: 60, steps }), 47, { carried: null, partStitches: null });
  assert.deepEqual([facts.stitches, facts.shaping.done, facts.shaping.due, facts.shaping.final, facts.instruction, facts.side], [50, 5, true, 40, "Decrease", null]);
});
await test("a field both screens changed is his to choose; one only the other screen changed takes the saved value", () => {
  const before = structure(), saved = structure({ measure_amount: 61, estimate_repeats: 41 }), draft = structure({ measure_amount: 62 });
  const r = E.rebase(before, saved, draft);
  assert.deepEqual([r.changed, r.clashes], [["measure_amount", "estimate_repeats"], ["measure_amount"]]);
  assert.deepEqual([r.merged(true).measure_amount, r.merged(true).estimate_repeats, r.merged(false).measure_amount], [62, 41, 60 + 1]);
});
await test("changes are only what differs; a problem in the draft is said in plain words", () => {
  assert.deepEqual(E.changesBetween(structure(), structure({ estimate_repeats: 50 })), { estimate_repeats: 50 });
  assert.deepEqual(E.changesBetween(structure(), structure()), {});
  assert.equal(E.draftProblem(structure({ lines: [line(" ")] }), "row"), "Each row of the repeat needs its words.");
  assert.equal(E.draftProblem(structure({ estimate_repeats: Number.NaN }), "row"), "About how many repeats: a whole number up to 2,000, or leave it empty.");
});

// ── Convert's preview (F2) ───────────────────────────────────────────────────
const section = (over = {}) => ({ key: "t:11111111-1111-4111-8111-111111111111", part_id: "22222222-2222-4222-8222-222222222222", segment_id: null, name: "Seed stitch", part_name: "Scarf", row_word: "row",
  offered: true, first_row: 9, last_row: 10, section_first_row: 9, suggested_first_row: 10, knitted: 0, partway: false, removed: [], removed_est: 0, estimate: 2, words: "p1, k1 to end",
  summary: "Seed stitch: knit until it measures. 0 repeats so far.", fingerprint: "a".repeat(64), check: { text: "Check: scarf 60 in long?" }, repeat: { lines: SEED, rows: 2 }, ...over });
const plan = (s) => ({ sections: [s], unchanged: [], completed: [], offered: true });

await test("F2 · Convert sends both lines and an estimate; a one-row repeat left as it is sends neither", () => {
  assert.deepEqual(E.convertChoice(section()), { part_id: section().part_id, key: section().key, fingerprint: section().fingerprint, first_row: 9, lines: SEED, estimate_repeats: null });
  const one = section({ first_row: 10, suggested_first_row: 10, repeat: { lines: [line("p1, k1 to end")], rows: 3 } });
  assert.deepEqual(E.convertChoice(one), { part_id: one.part_id, key: one.key, fingerprint: one.fingerprint });
  // Listed once, the database's own conversion would save "about 1": it is told there is no estimate instead.
  const once = section({ first_row: 10, suggested_first_row: 10, repeat: { lines: [line("p1, k1 to end")], rows: 1 } });
  assert.deepEqual([E.convertChoice(once).estimate_repeats, E.convertChoice(once).lines.length], [null, 1]);
  assert.equal(E.convertChoice(one, { estimate: "40" }).estimate_repeats, 40);
  assert.equal(E.convertChoice(one, { lines: [line("knit")] }).lines[0].words, "knit");
  assert.equal(E.convertProblem(section(), { lines: [] }), "The repeat needs at least one row.");
});
await test("F2 · the sheet shows every line of the repeat and asks about how many repeats, before anything is converted", () => {
  const words = wordsOf(renderToStaticMarkup(createElement(ConvertSheet, { send: async () => ({ ok: false }), onClose() {}, onConverted() {}, initialPlan: plan(section()) })));
  assert.match(words, /The repeat 2 rows 1 K1, p1 to end .* 2 P1, k1 to end /);
  assert.match(words, /About how many repeats\?/);
  assert.equal(convertSentence(section({ knitted: 12 }), 2), "12 rows knitted are 6 repeats. “scarf 60 in long” becomes the measurement.");
  assert.equal(convertSentence(section({ knitted: 13, partway: true }), 2), "13 rows knitted are 6 repeats and 1 row. The row you're partway through stays the current one. “scarf 60 in long” becomes the measurement.");
});

// ── The route ────────────────────────────────────────────────────────────────
function fakeClient(calls, reply) {
  const craft = { select: () => craft, eq: () => craft, single: async () => ({ data: { project_id: "p" }, error: null }) };
  return { from: () => craft, rpc: async (name, args) => { calls.push({ name, args }); return reply; } };
}
const USER = "00000000-0000-4000-8000-000000000001", PROJECT = "00000000-0000-4000-8000-000000000002";
const commit = async (choice, reply) => {
  const calls = [];
  try { await writeConvert(fakeClient(calls, reply), USER, PROJECT, { action: "commit", choices: [choice] }); return { calls }; }
  catch (error) { return { calls, error }; }
};
await test("new app without 087: a choice with lines is refused whole, in plain words; without lines it still converts through craft_convert", async () => {
  const gone = await commit(E.convertChoice(section()), { data: null, error: { code: "PGRST202", message: "Could not find the function" } });
  assert.deepEqual(gone.calls.map((c) => c.name), ["craft_convert_lines"]);
  assert.deepEqual([gone.error.status, gone.error.message], [409, "Not converted: saving the repeat’s lines isn’t available yet. Nothing was changed; try again later."]);
  const plain = await commit(E.convertChoice(section({ first_row: 10, repeat: { lines: [line("p1")], rows: 5 } })), { data: null, error: { code: "PGRST202", message: "x" } });
  assert.deepEqual(plain.calls.map((c) => c.name), ["craft_convert"]);
});
await test("the route refuses lines and estimates the section tool would not take", async () => {
  for (const [bad, said] of [[{ lines: [] }, /lines must be a list/], [{ lines: [{ words: "  " }] }, /needs words/], [{ lines: [{ words: "k", stitch_change: 1001 }] }, /stitch_change/], [{ lines: [{ words: "k", colour: "red" }] }, /Unknown fields/], [{ estimate_repeats: 2001 }, /estimate_repeats/]]) {
    const out = await commit({ ...E.convertChoice(section()), ...bad }, { data: { status: "ok" }, error: null });
    assert.equal(out.calls.length, 0);
    assert.match(out.error.message, said);
  }
});

// ── Edit section, as a person reads it ───────────────────────────────────────
const read = (over = {}, facts = {}, extra = {}) => ({ segment_id: "s", part_id: "p", part_name: "Scarf", name: "Seed stitch", structure: structure(over), fingerprint: "a".repeat(64),
  facts: { done: 20, rows: 20, reached_at: null, reached_count: null, ...facts }, part_stitches: 30, carried_side: "rs", ...extra });
const editor = (initial, props = {}) => renderToStaticMarkup(createElement(EditSection, { segmentId: "s", projectId: "p", projectName: "Made-up scarf", partCount: 1, send: async () => ({ ok: false }), onClose() {}, onSaved() {}, initial, ...props }));

await test("the editor: how it's worked, the measurement, the repeat line by line; Preview before anything is saved", () => {
  const words = wordsOf(editor({ read: read() }));
  assert.match(words, /Edit section Made-up scarf Seed stitch Rows · Flat · Right side 30 stitches at the start Until it measures 60 in scarf 60 in long · About 40 repeats The repeat 2 rows 1 K1, p1 to end Same stitch count 2 P1, k1 to end/);
  assert.match(words, /Shaping Cancel Preview$/);
});
await test("shaping comes first when there is any", () => {
  const words = wordsOf(editor({ read: read({ steps: [{ every_rows: 8, times: 6, first_at: null, words: "Decrease", stitch_change: -2 }] }) }));
  assert.ok(words.indexOf("Every 8 rows · 6 times") > 0 && words.indexOf("Every 8 rows · 6 times") < words.indexOf("Until it measures"), words);
  assert.match(words, /2 fewer stitches/);
});
await test("the preview says what the counter shows now and will show, before Save", () => {
  const before = read({ lines: [line("Knit")], repeat_rows: 1 });
  const html = editor({ read: before, draft: structure(), view: { name: "preview" } });
  const words = wordsOf(html);
  assert.match(words, /Repeats completed 20 becomes 10 The repeat is now 2 rows long\. All 20 rows you finished stay counted\./);
  assert.match(words, /On the counter Next Row 1 of 1 → Row 1 of 2 Side Right side Stitches 30 Instruction K1, p1 to end/);
  assert.match(words, /Pattern changes Row 1 Knit · Same stitch count → K1, p1 to end · Same stitch count Row 2 None → P1, k1 to end · Same stitch count/);
  assert.match(words, /Nothing changes until you save\. Back to edit Save$/);
  assert.doesNotMatch(wordsOf(editor({ read: before, view: { name: "preview" } })), /→/);
});
await test("a section marked reached: only the words, and it says why", () => {
  const words = wordsOf(editor({ read: read({}, { done: 75, reached_at: "2026-12-20T00:00:00Z", reached_count: 75 }) }));
  assert.match(words, /Reached at 37 repeats and 1 row You can correct the words\. Your count and the shape of this section stay as they are\. Where to measure Row 1 instructions/);
  assert.doesNotMatch(words, /About how many|Stitches at the start|Add row|Shaping/);
});
await test("a section that lists its rounds: fixed length, the project page for single rounds, and Convert", () => {
  const words = wordsOf(editor({ read: read({ row_word: "round", flat: false, kind: "fixed", lines: [], repeat_rows: 1, measure_amount: null, measure_text: null, measure_unit: null }, { done: 3, rows: 24 }), canConvert: true }, { onConvert() {} }));
  assert.match(words, /Rounds · In the round 30 stitches at the start Fixed length Seed stitch 24 rounds Edit individual rounds on the project page\. View listed rounds Count repeats instead \(Convert\)/);
  assert.doesNotMatch(words, /Until it measures|The repeat/);
});
await test("changed on another screen: Before, Saved now and Your draft for every field that differs, and a way to take the saved ones", () => {
  const base = read(), saved = read({ measure_amount: 61, estimate_repeats: 44 });
  const words = wordsOf(editor({ read: saved, draft: structure({ measure_amount: 62 }), view: { name: "changed", base, saved } }));
  assert.match(words, /This section changed .* Length Before 60 in Saved now 61 in Your draft 62 in About how many repeats Before About 40 repeats Saved now About 44 repeats Your draft About 40 repeats/);
  assert.match(words, /Use saved Preview mine$/);
});

// ── After Create ─────────────────────────────────────────────────────────────
await test("Part 3: after Create the section that measures is asked about, with Yes and Keep the list", () => {
  const made = plan(section());
  assert.equal(offerQuestion(offeredSections(made)), "Seed stitch goes until 60 in. Count repeats instead of listing rows?");
  const words = wordsOf(renderToStaticMarkup(createElement(CraftSetupOffer, { projectId: "p", projectName: "Made-up scarf", plan: made, onDone() {} })));
  assert.match(words, /You’ll see the two rows to repeat/);
  assert.match(words, /You can preview the change first\. Keep the list Yes$/);
  const shown = wordsOf(renderToStaticMarkup(createElement(CraftSetupOffer, { projectId: "p", projectName: "Made-up scarf", plan: made, onDone() {}, initialStep: "preview" })));
  assert.match(shown, /Check the repeat Nothing changes until you tap Convert\. .*K1, p1 to end.*About how many repeats\?.*Keep the list Convert$/);
  assert.equal(renderToStaticMarkup(createElement(CraftSetupOffer, { projectId: "p", projectName: "x", plan: { sections: [] }, onDone() {} })), "");
});

await test("the repeat's estimate and line fields are not laid out like Convert's checkbox rows", () => {
  const css = readFileSync(new URL("../src/components/craft/craft-edit.css", import.meta.url), "utf8");
  // .craft-relabel-sec label and label > input give a 24px checkbox column and a 22px box; the fields must win over both.
  assert.match(css, /\.craft-relabel-sec \.ce-convert label\.ce-field \{[^}]*display: block;/);
  assert.match(css, /\.craft-relabel-sec \.ce-convert label\.ce-field > input \{[^}]*width: 100%;/);
});

await test("Undo after Save returns to where the edit started, not to the pane the editor itself opened", () => {
  const screen = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  // The message's button is made while the editor is open (the pane is up then), so it must carry the first answer.
  assert.match(screen, /onClick: \(\) => editSection\(segmentId, saved, back\)/);
  assert.match(screen, /const back = Boolean\(editing\?\.back\);/);
});

await test("on two screens the setup question and its preview keep to the left one, never across the fold", () => {
  const css = readFileSync(new URL("../src/components/craft/craft-setup.css", import.meta.url), "utf8");
  assert.match(css, /@media \(horizontal-viewport-segments: 2\) \{\s*\.craft-screen\.craft-setup \{[^}]*margin: 0;[^}]*padding-right: calc\(100vw - env\(viewport-segment-width 0 0, 50vw\)/, "the paper runs under both screens, the words stay on the left one");
});

// ── Fix round 1 ──────────────────────────────────────────────────────────────
const listed = (count, lines) => section({ repeat: { lines, rows: count } });
await test("R1.1 · a list that holds the repeat only once gives no estimate; a real list keeps its count", () => {
  const knit = [line("Knit")];
  assert.equal(E.convertEstimate(listed(1, knit)), null, "Round 1: knit, then “work until 7 in”");
  assert.equal(E.convertEstimate(listed(2, SEED)), null, "a 2-row repeat written once");
  assert.equal(E.convertEstimate(listed(1, SEED)), null);
  assert.equal(E.convertEstimate(listed(30, knit)), 30);
  assert.equal(E.convertEstimate(listed(4, SEED)), 2);
  assert.equal(E.convertEstimate(listed(2, knit)), 2);
  assert.equal(E.convertEstimate(listed(30, knit), { lines: SEED }), 15, "follows the lines he changes");
  assert.equal(E.convertEstimate(listed(1, knit), { estimate: "40" }), 40, "his own number is kept");
  assert.equal(E.convertChoice(listed(1, knit)).estimate_repeats, null, "saved as no estimate, not as the listed 1");
  assert.equal(E.convertProblem(listed(1, knit)), null);
});
await test("R1.1 · the preview leaves the field empty and says so, only when the repeat is listed once", () => {
  const show = (s) => renderToStaticMarkup(createElement(ConvertSheet, { send: async () => ({ ok: false }), onClose() {}, onConverted() {}, initialPlan: plan(s) }));
  const once = show(listed(1, [line("Knit")])), list = show(listed(30, [line("Knit")]));
  const field = (html) => html.match(/About how many repeats\?<input[^>]*value="([^"]*)"/)?.[1];
  assert.equal(field(once), "");
  assert.match(wordsOf(once), /Leave it empty if you don’t know\./);
  assert.equal(field(list), "30");
  assert.doesNotMatch(wordsOf(list), /Leave it empty/);
});
const summaryText = (n) => `Scarf · Seed stitch: ${n} rounds knitted become ${n} repeats completed. Rounds 1–2 (2 plain, 0 marked est.) are no longer listed; their words are kept. 'Check: work until 7 in?' becomes the measurement.`;
await test("R1.3 · a preview with nothing knitted says “Nothing knitted yet.”, never “0 rounds knitted become…”", () => {
  const words = convertSentence(section({ knitted: 0, summary: summaryText(0) }), 1);
  assert.match(words, /^Nothing knitted yet\. Rounds 1–2 /);
  assert.doesNotMatch(words, /\b0 rounds? knitted|\b0 repeats/);
  assert.match(convertSentence(section({ knitted: 5, summary: summaryText(5) }), 1), /^5 rounds knitted become 5 repeats completed\./);
  assert.match(convertSentence(section({ knitted: 10, summary: summaryText(10) }), 1), /^10 rounds knitted become/, "10 is not 0");
  // Switch back's preview is the same kind of sentence.
  const back = (n) => M.planSentence(`Scarf · Seed stitch: ${n} rows knitted stay as they are. No rows are listed again (past the estimate).`, "Scarf", "Seed stitch");
  assert.equal(back(0), "Nothing knitted yet. No rows are listed again (past the estimate).");
  assert.match(back(20), /^20 rows knitted stay as they are\./);
});
await test("R1.3 · setup leaves the stitch total out when there are no counts", async () => {
  const { stitchFacts } = await import("../src/components/craft/CraftSetupScreen.tsx");
  const part = (stitches) => ({ stitches: { rows_filled: 0, cast_ons_filled: 0, total_stitches: 0, ...stitches } });
  assert.equal(stitchFacts(part({})), "Stitch counts: nothing to fill");
  assert.doesNotMatch(stitchFacts(part({})), /0 stitches/);
  assert.match(stitchFacts(part({ total_stitches: 1200 })), /^Stitch counts: nothing to fill · 1,200 stitches in all$/);
  assert.match(stitchFacts(part({ rows_filled: 3, total_stitches: 180 })), /· 180 stitches in all$/);
});

// ── Which steps come before a measured section ───────────────────────────────
const C = await import("../src/lib/craft.ts");
const part = { id: "p1", name: "Sleeve", row_word: "round", sort_order: 0, total_rows: 30 };
const row = (n, task_id, sort_order) => ({ id: `r${n}`, task_id, craft_part_id: "p1", craft_row: n, sort_order, is_done: true });
const plainStep = (id, task_id, sort_order, text) => ({ id, task_id, sort_order, text, is_done: false });
const seg = (id, from_row, to_row, extra = {}) => ({ id, part_id: "p1", task_id: "t", from_row, to_row, kind: "measured", reached_at: null, ...extra });
const placedAt = (rows, plain, segments) => {
  const places = M.measuredPlaces(rows, plain, segments);
  return C.placeChecks([part], rows, plain.filter((item) => !places.hidden.has(item.id)), segments, places)
    .map((check) => [check.text, check.row, check.after_last]);
};
const CHECK = plainStep("c", "t", 2, "Check: sleeve 18 in long?"), CAST = plainStep("a", "t", 1, "Cast on 60");
await test("R1.2 · a step before a measured section is due at its first round, saved rounds or not", () => {
  assert.deepEqual(placedAt([], [CAST, CHECK], [seg("m", 1, 1)]), [["Cast on 60", 1, false]], "no round saved yet");
  // A counted round is saved in front of the task's plain steps; the step still comes before round 1.
  assert.deepEqual(placedAt([row(1, "t", 0), row(2, "t", 1)], [{ ...CAST, sort_order: 2 }, { ...CHECK, sort_order: 3 }], [seg("m", 1, 3)]), [["Cast on 60", 1, false]]);
  assert.deepEqual(placedAt([], [CAST, CHECK], [seg("m", 7, 7)]), [["Cast on 60", 7, false]], "after other sections of the piece");
  assert.deepEqual(placedAt([row(1, "t", 0), row(2, "t", 1)], [{ ...CAST, sort_order: 2 }, { ...CHECK, sort_order: 3, is_done: true }], [seg("m", 1, 3, { reached_at: "2026-12-01T00:00:00Z" })]),
    [["Cast on 60", 1, false]], "marked reached: it does not move on to the next section");
});
await test("R1.2 · a step after the measuring step, or before other listed rows, keeps its own place", () => {
  assert.deepEqual(placedAt([], [CHECK, plainStep("w", "t", 3, "Weave in the ends")], [seg("m", 1, 1)]), []);
  // Listed rounds 1–2, then the measured section on the same task.
  const listedRows = [row(1, "t", 1), row(2, "t", 2)];
  const plain = [plainStep("a", "t", 0, "Cast on 60"), plainStep("d", "t", 3, "Place a marker"), plainStep("c", "t", 4, "Check: sleeve 18 in long?")];
  assert.deepEqual(placedAt(listedRows, plain, [seg("m", 3, 3)]), [["Cast on 60", 1, false], ["Place a marker", 3, false]]);
  // Two measured sections on one task, nothing knitted: each step before its own.
  const two = [plainStep("a", "t", 0, "Cast on 60"), { ...plainStep("c1", "t", 1, "Check: cuff 2 in long?"), is_done: true }, plainStep("s", "t", 2, "Switch to US 7"), plainStep("c2", "t", 3, "Check: sleeve 18 in long?")];
  const segments = [seg("m1", 1, 1, { reached_at: "2026-12-01T00:00:00Z" }), seg("m2", 2, 2)];
  assert.deepEqual(placedAt([], two, segments), [["Cast on 60", 1, false], ["Switch to US 7", 2, false]]);
});

summary("Craft edit");
