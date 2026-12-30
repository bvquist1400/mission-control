#!/usr/bin/env node
// Craft slice 4, Part 1, over a disposable LOCAL stack: the five kinds of project (and test copies of Brent's mittens and
// Christmas Tree Blanket) made the way a person makes them, then used through the app's own routes and screen. Expected
// values are worked out by hand from ship/craft-rules-draft.md and the slice 4 brief; none is read back from the app.
// Each test makes its own user and project, so no failure or hang carries into the next one.
// A FINDING is a rule the app does not meet yet (see scripts/fixtures/craft/kinds-harness.mjs); it is printed apart.
//
//   CRAFT_TEST_SUPABASE_URL=… CRAFT_TEST_ANON_KEY=… CRAFT_TEST_SERVICE_ROLE_KEY=… CRAFT_TEST_DB_CONTAINER=supabase_db_mc-pace \
//     npm run test:craft-kinds-db          (CRAFT_KINDS_ONLY='Scarf|F4' runs some; CRAFT_KINDS_STRICT=1 fails on findings)
import { test, summary, assert } from "./fixtures/craft/kinds-harness.mjs";
import * as K from "./fixtures/craft/kinds.mjs";
import * as A from "./fixtures/craft/kinds-app.mjs";
import { onCounter, menuOf, screenHtml, wordsOf } from "./fixtures/craft/kinds-screen.mjs";
import { rightPane } from "./fixtures/craft/counter-html.mjs";

/** Where the counter says you are. */
const place = (view) => { const c = onCounter(view); return { part: c.part, section: c.section, eyebrow: c.eyebrow, number: c.number, of: c.of }; };
const at = (part, section, eyebrow, number, of) => ({ part, section, eyebrow, number: String(number), of });
const here = (view, expected, label) => assert.deepEqual(place(view), expected, label);
const side = (row) => (row % 2 ? "Right side" : "Wrong side");
const made = async (desc) => { const p = await A.typeProject(await A.person(), desc); await A.setUp(p); return p; };
const sizes = async (p, ...rows) => { let v; for (const n of rows) v = await A.correctTo(p, n); return v; };
const reachedOk = async (p, confirm) => {
  const reply = await A.markReached(p, confirm);
  assert.equal(reply.status, 200, JSON.stringify(reply.body).slice(0, 300));
  assert.equal(reply.body.result.status, "ok", JSON.stringify(reply.body.result).slice(0, 300));
  return reply.body.result;
};

// ── The five kinds (and the two copies), each made as far as a person gets ───
/** Seed stitch as the rules have it: Convert from the ⋯ menu, its preview's two lines as offered and "About how many repeats?" answered 40. */
async function scarf(options = {}) {
  const p = await made(K.scarf(options));
  await A.convert(p, "Seed stitch", { estimate: "40" });
  return p;
}
async function sweater() {
  const p = await made(K.sweater());
  await A.convert(p, "Sleeve");
  for (const s of (await A.segments(p)).filter((entry) => entry.kind === "measured")) {
    await A.assistantSection(p, s.id, { steps: K.SLEEVE_STEPS, start_stitches: 60, estimate_repeats: K.SLEEVE_ESTIMATE });
  }
  await A.rowGauge(p, 4.7);
  return p;
}
async function socks() { const p = await made(K.socks()); await A.convert(p, "Foot"); return p; }
async function mittens() {
  const p = await made(K.mittens());
  const hands = (await A.convertPreview(p)).sections.filter((s) => s.offered);
  await A.posted(p, "convert", { action: "commit", choices: hands.map((s) => ({ part_id: s.part_id, key: s.key, fingerprint: s.fingerprint })) });
  return p;
}
const blanket = async () => { const d = K.treeBlanket(), p = await made(d); A.likeTheLiveBlanket(p, d.bands.map((b) => b.title)); return p; };

const seedAt = (done, startsOn = 1) => at("Scarf", "Seed stitch", "Repeats completed", Math.floor(done / 2), `Row ${(done % 2) + 1} of 2 · ${side(done + startsOn)}`);
const heelAt = (done) => at("Sock 1", "Heel flap", `Row · ${side(done + 1)}`, done + 1, "of 24 rows");
const sleeveAt = (done, of) => at("Left sleeve", "Sleeve", "Repeats completed", done, of);
const waffleAt = (done) => at("Blanket", "Waffle", `Row · ${side(done + 2)}`, done + 2, "of 7 rows");
const hatAt = (done) => at("Hat", "Body", "Round", done + 1, "of 24 rounds");
const cuffAt = (done) => at("Mitten 1", "Mitten 1 · Cuff: cast on + rnds 1–31", "Round", done + 1, "of 31 rounds");
const bandAt = (done) => at("Body", "Waffle 1", `Row · ${side(done + 2)}`, done + 2, "of 14 rows");

/**
 * One kind at a chosen place (`done` rows of the section). `at(d)` is what the counter must say with d rows done.
 * `left` = rows Pace still counts there; `percent` = Ravelry's, by hand: rows (or stitches) done over all of them,
 * an open measured section counted to its estimate, rounded down.
 */
const KINDS = [
  { kind: "Scarf", done: 74, left: 14, percent: 85, // 8 + 74 of 8 + 80 + 8 = 82 of 96
    start: async () => { const p = await scarf(); await sizes(p, 8, 74); return p; }, at: (d) => seedAt(d) },
  { kind: "Sock", done: 4, left: 92, percent: 13, // a sock is 4+6+24+8+1+10 = 53; 14 of 106
    start: async () => { const p = await socks(); await sizes(p, 4, 6, 4); return p; }, at: heelAt },
  { kind: "Sweater", done: 26, left: 164, percent: 13, // body 12 + sleeves 84 and 84 + yoke 10 = 190; 26 done
    start: async () => { const p = await sweater(); await A.pickPart(p, "Left sleeve"); await sizes(p, 26); return p; },
    at: (d) => sleeveAt(d, `Next decrease on round 32 (in ${32 - d}) · Decrease 4 of 10`) },
  { kind: "Crochet blanket", done: 2, left: 10, percent: 23, // 3 of 13 rows of 195 stitches
    start: async () => { const p = await made(K.crochet()); await sizes(p, 1, 2); return p; }, at: waffleAt },
  { kind: "Plain hat", done: 11, left: 19, percent: 50, // 8 + 11 of 38
    start: async () => { const p = await made(K.hat()); await sizes(p, 8, 11); return p; }, at: hatAt },
  { kind: "Mittens copy", done: 14, left: 184, percent: null, // by stitches, which change round by round: only bounded below
    start: mittens, at: cuffAt },
  { kind: "Blanket copy", done: 4, left: 138, percent: 3, // 5 of 143 rows of 195 stitches
    start: async () => { const p = await blanket(); await sizes(p, 1, 4); return p; }, at: bandAt },
];

for (const k of KINDS) {
  const d = k.done;
  await test(`${k.kind} · Next, − and +, and a reload`, async () => {
    const p = await k.start();
    here(await A.load(p), k.at(d), "where it starts");
    here(await A.next(p), k.at(d + 1), "after Next");
    here(await A.button(p, "minus"), k.at(d), "after −");
    here(await A.button(p, "plus"), k.at(d + 1), "after +");
    here(await A.load(p), k.at(d + 1), "after a reload");
  });
  await test(`${k.kind} · Fix count, and Undo last change takes back a Fix count and a Next`, async () => {
    const p = await k.start();
    here(await A.correctTo(p, d + 2), k.at(d + 2), "after Fix count");
    here(await A.undoLast(p), k.at(d), "after undoing the Fix count");
    here(await A.next(p), k.at(d + 1), "after Next");
    here(await A.undoLast(p), k.at(d), "after undoing the Next");
    here(await A.load(p), k.at(d), "after a reload");
  });
  await test(`${k.kind} · Undo rows…`, async () => {
    const p = await k.start();
    await A.nexts(p, 2);
    here(await A.undoRows(p, 2), k.at(d), "two rows back");
    here(await A.load(p), k.at(d), "after a reload");
  });
  await test(`${k.kind} · Ripped back`, async () => {
    const p = await k.start();
    await A.nexts(p, 2);
    const { view, plan } = await A.ripBack(p, 2);
    assert.equal(plan.ripped.length, 2, "two rows pulled out");
    here(view, k.at(d), "after Ripped back");
    here(await A.next(p), k.at(d + 1), "and knitting on");
  });
  await test(`${k.kind} · the timer, Adjust time on the running and the saved sitting, Pace's day`, async () => {
    const p = await k.start();
    let v = await A.load(p);
    await A.quiet(p, "start", { part_id: v.active_part.id });
    A.beganAgo(p, 20);
    await A.nexts(p, 2);
    await A.adjustTimer(p, 5);
    v = await A.load(p);
    await A.quiet(p, "pause", { part_id: v.active_part.id });
    let [sitting, ...more] = A.sittingsOf(p);
    assert.deepEqual([more.length, sitting.minutes, sitting.rows, sitting.ended_by], [0, 25, 2, "pause"], "one sitting: 20 minutes, plus 5");
    const saved = await A.adjustSaved(p, -1);
    assert.equal(saved.status, 200, JSON.stringify(saved.body).slice(0, 300));
    [sitting] = A.sittingsOf(p);
    assert.equal(sitting.minutes, 24);
    const estimate = await A.pace(p);
    assert.deepEqual(estimate.sitting_days.map((day) => day.minutes), [24], "Pace has today's 24 minutes");
    here(await A.load(p), k.at(d + 2), "after a reload");
  });
  await test(`${k.kind} · Pace's rows left and Ravelry's percent`, async () => {
    const p = await k.start();
    const view = await A.load(p), estimate = await A.pace(p);
    assert.equal(estimate.rows_left, k.left, "rows Pace still counts");
    if (k.percent !== null) { assert.equal(A.percent(view), k.percent, "Ravelry's percent"); return; }
    const before = A.percent(view);
    assert.ok(before > 0 && before < 20, `early in a pair of mittens: ${before}%`);
    assert.ok(A.percent(await A.correctTo(p, d + 10)) > before, "goes up with knitting");
  });
}

// ── Scarf ────────────────────────────────────────────────────────────────────
await test("Scarf · leaving mid-repeat and coming back reads “Repeats completed 37 · Row 2 of 2 · Wrong side”", async () => {
  const p = await scarf();
  await sizes(p, 8, 73);
  await A.nexts(p, 2);
  const v = await A.load(p);
  here(v, at("Scarf", "Seed stitch", "Repeats completed", 37, "Row 2 of 2 · Wrong side"));
  assert.equal(onCounter(v).instruction, "P1, k1 to end");
});
await test("Scarf · the side carries over from the border (7 rows of border start the seed stitch on the wrong side)", async () => {
  const p = await scarf({ firstBorder: 7 });
  here(await sizes(p, 7), seedAt(0, 0), "first row of seed stitch");
  here(await sizes(p, 75), seedAt(75, 0), "75 rows in");
});
await test("Scarf · Mark reached at 37 repeats and 1 row; the last border starts at Row 1; Undo brings the seed stitch back", async () => {
  const p = await scarf();
  await sizes(p, 8, 75);
  const result = await reachedOk(p);
  assert.equal(result.message, "Seed stitch reached at 37 repeats and 1 row");
  here(await A.load(p), at("Scarf", "Last border", "Row · Wrong side", 1, "of 8 rows"), "75 rows of seed stitch, so the border starts on the wrong side");
  assert.equal((await A.undoReached(p, result.change_id)).status, 200);
  here(await A.load(p), seedAt(75), "after Undo");
});
await test("Scarf · Fix count and Undo never renumber either border", async () => {
  const p = await scarf();
  await sizes(p, 8, 75);
  await reachedOk(p);
  here(await sizes(p, 3), at("Scarf", "Last border", "Row · Right side", 4, "of 8 rows"));
  here(await A.undoLast(p), at("Scarf", "Last border", "Row · Wrong side", 1, "of 8 rows"));
  const borders = (await A.segments(p)).filter((s) => s.kind === "fixed");
  assert.deepEqual(borders.map((s) => [s.name, s.to_row - s.from_row + 1]), [["Border", 8], ["Last border", 8]], "8 rows each");
  const { data, error } = await p.who.client.from("task_checklist_items").select("task_id, text").in("task_id", [p.tasks[0], p.tasks[2]]);
  assert.equal(error, null);
  for (const [task, first] of [[p.tasks[0], ["Cast on 30"]], [p.tasks[2], []]]) {
    assert.deepEqual(data.filter((i) => i.task_id === task).map((i) => i.text).sort(), [...first, ...K.range(8, (n) => `Row ${n} · knit`)].sort(), "every border row keeps its words and number");
  }
});
await test("Scarf · the forecast counts the 75 rows, not 74: about 5 more rows of an 80-row estimate", async () => {
  const p = await scarf();
  await sizes(p, 8, 75);
  const estimate = await A.pace(p);
  assert.equal(estimate.rows_left, 13);
  assert.deepEqual(estimate.until_measures, ["Seed stitch: about 5 more rows, until it measures"]);
});
await test("F1 · Scarf · after Mark reached the pattern pane and Undo last change say 37 repeats and 1 row", async () => {
  const p = await scarf();
  await sizes(p, 8, 75);
  await reachedOk(p);
  const v = await A.load(p);
  assert.match(wordsOf(rightPane(screenHtml(v))), /37 repeats and 1 row worked/);
  assert.equal(v.last_change.text, "Seed stitch reached at 37 repeats and 1 row");
});
await test("F2 · Scarf · a knitter alone can make the 2-row seed stitch repeat (Convert from the ⋯ menu)", async () => {
  const p = await made(K.scarf());
  await A.convert(p, "Seed stitch");
  let v = await sizes(p, 8);
  const read = [];
  for (let i = 0; i < 3; i++) { read.push(onCounter(v).instruction); v = await A.next(p, v); }
  assert.equal(read.join(" / "), "K1, p1 to end / P1, k1 to end / K1, p1 to end");
});

// ── Edit section and Convert's lines (slice 4 step B) ────────────────────────
/** Change a section as the editor does, holding its preview of the counter to the server's own facts after Save. */
async function editAsScreen(p, segmentId, change, label) {
  const read = (await A.posted(p, "section", { action: "read", segment_id: segmentId })).result;
  const draft = A.settled(change(read.structure));
  const said = A.previewFacts(draft, read.facts.done, { carried: read.carried_side, partStitches: read.part_stitches, reached: Boolean(read.facts.reached_at) });
  await A.assistantSection(p, segmentId, A.changesBetween(read.structure, draft));
  const after = (await A.posted(p, "section", { action: "read", segment_id: segmentId })).result;
  const f = after.facts;
  assert.deepEqual(
    { done: said.done, repeats: said.repeats, row: said.line, words: said.words, side: said.side, stitches: said.stitches, past: said.past_estimate,
      shaping: said.shaping && [said.shaping.done, said.shaping.total, said.shaping.next?.round ?? null, said.shaping.due, said.shaping.final] },
    { done: f.done, repeats: f.repeats, row: f.row_in_repeat, words: f.line?.words ?? null, side: f.side, stitches: f.stitches, past: f.past_estimate,
      shaping: f.shaping && [f.shaping.done, f.shaping.total, f.shaping.next_round, f.shaping.current, f.shaping.final_stitches] }, label);
  assert.deepEqual(after.structure, draft, `${label}: saved as previewed`);
  return after;
}
await test("Edit section · Scarf · what the preview says the counter will show is what it shows after Save", async () => {
  const p = await scarf();
  await sizes(p, 8, 21);
  const seed = (await A.segments(p)).find((s) => s.kind === "measured");
  await editAsScreen(p, seed.id, (s) => ({ ...s, lines: [...s.lines, { words: "Knit", stitch_type: "knit", stitch_change: 1 }] }), "a third row that adds a stitch");
  await editAsScreen(p, seed.id, (s) => ({ ...s, lines: [s.lines[0]], estimate_repeats: 3 }), "one row, an estimate already passed");
  await editAsScreen(p, seed.id, (s) => ({ ...s, start_side: null, start_stitches: 31 }), "carry on from the border's side");
  await editAsScreen(p, seed.id, (s) => ({ ...s, start_side: "ws" }), "starting on the wrong side");
});
await test("Edit section · Sweater sleeve · shaping typed by hand, with a first round of its own, shows as previewed", async () => {
  const p = await sweater();
  const sleeve = (await A.segments(p)).find((s) => s.kind === "measured" && s.part === "Left sleeve");
  await A.nexts(p, 1);
  await editAsScreen(p, sleeve.id, (s) => ({ ...s, steps: [{ every_rows: 8, times: 2, first_at: 1, words: "Decrease", stitch_change: -2 }, { every_rows: 6, times: 3, first_at: null, words: null, stitch_change: -2 }] }), "first decrease on round 1");
});
await test("F2 · Convert writes the lines with the conversion or not at all", async () => {
  const p = await made(K.scarf());
  const offered = (await A.convertPreview(p)).sections.find((s) => s.name === "Seed stitch");
  assert.equal(offered.repeat.lines.length, 2);
  const choice = { ...A.convertChoice(offered), lines: [{ words: "ok", stitch_type: "Not A Slug", stitch_change: 0 }] };
  const before = JSON.stringify(await A.segments(p));
  const direct = await p.who.client.rpc("craft_convert_lines", { p_user_id: p.who.id, p_project_id: p.id, p_choices: [choice] });
  assert.ok(direct.error, `the database refuses it: ${JSON.stringify(direct.data)?.slice(0, 200)}`);
  assert.equal(JSON.stringify(await A.segments(p)), before, "nothing was converted");
  const stale = await A.post(p, "convert", { action: "commit", choices: [{ ...A.convertChoice(offered), fingerprint: "0".repeat(64) }] });
  assert.equal(stale.status, 409);
  assert.equal(JSON.stringify(await A.segments(p)), before);
});
await test("F2 · Switch back after a 2-row repeat lists both rows' words in turn", async () => {
  const desc = K.scarf();
  desc.tasks[1].items = [...Array.from({ length: 6 }, (_, i) => `Row ${i + 1} · ${K.SEED_LINES[i % 2].words}`), desc.tasks[1].items.at(-1)];
  const p = await made(desc);
  await A.convert(p, "Seed stitch");
  assert.equal((await A.segments(p)).find((s) => s.kind === "measured").repeat_rows, 2);
  await sizes(p, 8, 1);
  const plan = (await A.posted(p, "switch-back", { action: "preview" })).result;
  await A.posted(p, "switch-back", { action: "commit", fingerprint: plan.fingerprint });
  let v = await A.load(p);
  const read = [];
  for (let i = 0; i < 3; i++) { read.push(onCounter(v).instruction); v = await A.next(p, v); }
  assert.equal(read.join(" / "), "P1, k1 to end / K1, p1 to end / P1, k1 to end");
});

// ── Sock ─────────────────────────────────────────────────────────────────────
await test("Sock · one piece per sock", async () => {
  const p = await socks();
  assert.deepEqual((await A.load(p)).parts.map((part) => part.name), ["Sock 1", "Sock 2"]);
});
await test("Sock · “Heel flap · Row 5 of 24 · Right side”, then rounds again", async () => {
  const p = await socks();
  here(await sizes(p, 4, 6, 4), at("Sock 1", "Heel flap", "Row · Right side", 5, "of 24 rows"));
  here(await sizes(p, 24), at("Sock 1", "Gusset", "Round", 1, "of 8 rounds"));
});
await test("Sock · Mark reached on the foot moves to the toe; Undo brings the foot back", async () => {
  const p = await socks();
  await sizes(p, 4, 6, 24, 8);
  await A.nexts(p, 4);
  const result = await reachedOk(p);
  here(await A.load(p), at("Sock 1", "Toe", "Round", 1, "of 10 rounds"));
  assert.equal((await A.undoReached(p, result.change_id)).status, 200);
  const v = await A.load(p);
  assert.deepEqual([onCounter(v).section, onCounter(v).number], ["Foot", "4"]);
});
await test("Sock · Match on sock 2 only shows sock 1's count, never counts it", async () => {
  const p = await socks();
  await sizes(p, 4, 6, 24, 8);
  await A.nexts(p, 4);
  await reachedOk(p);
  let v = await A.load(p);
  assert.deepEqual(v.match_offer?.targets.map((t) => t.part_name), ["Sock 2"], "offered");
  const matched = await A.post(p, "match", { action: "match", segment_id: v.match_offer.targets[0].segment_id, match_segment_id: v.match_offer.segment_id });
  assert.equal(matched.status, 200, JSON.stringify(matched.body).slice(0, 300));
  await A.pickPart(p, "Sock 2");
  v = await sizes(p, 4, 6, 24, 8);
  assert.deepEqual([onCounter(v).part, onCounter(v).section, onCounter(v).number], ["Sock 2", "Foot", "0"], "nothing counted on sock 2");
  assert.match(wordsOf(screenHtml(v)), /Sock 1 reached at 4\b/);
  v = await A.next(p, v);
  assert.equal(onCounter(v).number, "1", "its own count starts at 1");
});

// ── Sweater ──────────────────────────────────────────────────────────────────
await test("Sweater · the sleeve table of rule 1b (0, 27, 31, 32, 48, 54, 70, 72 and 75 rounds done)", async () => {
  const p = await sweater();
  let v = await A.pickPart(p, "Left sleeve");
  const reads = (view, done, of, stitches) => {
    here(view, sleeveAt(done, of), `${done} done`);
    assert.deepEqual(onCounter(view).meta, [stitches], `stitches at ${done}`);
  };
  reads(v, 0, "Next decrease on round 8 (in 8) · Decrease 1 of 10", "60 stitches");
  reads(await sizes(p, 27), 27, "Next decrease on round 32 (in 5) · Decrease 4 of 10", "54 stitches");
  v = await sizes(p, 31);
  reads(v, 31, "Decrease round · Decrease 4 of 10", "54 → 52 stitches");
  assert.equal(onCounter(v).instruction, "K1, k2tog, knit to last 3, ssk, k1");
  reads(await A.next(p, v), 32, "Next decrease on round 40 (in 8) · Decrease 5 of 10", "52 stitches");
  reads(await sizes(p, 48), 48, "Next decrease on round 54 (in 6) · Decrease 7 of 10", "48 stitches");
  reads(await sizes(p, 54), 54, "Next decrease on round 60 (in 6) · Decrease 8 of 10", "46 stitches");
  reads(await sizes(p, 70), 70, "Next decrease on round 72 (in 2) · Decrease 10 of 10", "42 stitches");
  reads(await sizes(p, 72), 72, "Shaping done · 10 of 10", "40 stitches");
  v = await sizes(p, 75);
  reads(v, 75, "Shaping done · 10 of 10", "40 stitches");
  assert.equal(onCounter(v).cue.title, "Measure 18 in long");
  assert.match(onCounter(v).cue.text, /about 16 in so far/);
  assert.equal(onCounter(v).cue.button, "Mark reached");
});
await test("Sweater · pause the body, knit a sleeve, come back to the same round", async () => {
  const p = await sweater();
  await A.nexts(p, 3);
  await A.pickPart(p, "Left sleeve");
  await A.nexts(p, 2);
  here(await A.pickPart(p, "Body"), at("Body", null, "Round", 4, "of 12 rounds"));
  assert.equal(onCounter(await A.pickPart(p, "Left sleeve")).number, "2", "the sleeve kept its place too");
});
await test("Sweater · Mark reached at 70 asks once, and Undo brings the sleeve back", async () => {
  const p = await sweater();
  await A.pickPart(p, "Left sleeve");
  await sizes(p, 70);
  const first = await A.markReached(p);
  assert.equal(first.body.result?.status, "needs_confirm", JSON.stringify(first.body).slice(0, 300));
  assert.equal(first.body.result.message, "One decrease remaining. Your sleeve has 42 stitches. The pattern finishes with 40.");
  assert.equal((await A.segments(p)).find((s) => s.part === "Left sleeve").reached_count, null, "nothing saved before the answer");
  const result = await reachedOk(p, true);
  assert.equal((await A.segments(p)).find((s) => s.part === "Left sleeve").reached_count, 70);
  assert.equal((await A.undoReached(p, result.change_id)).status, 200);
  const v = await A.pickPart(p, "Left sleeve");
  assert.equal(onCounter(v).number, "70");
});
await test("Sweater · with the shaping done, Mark reached takes one tap", async () => {
  const p = await sweater();
  await A.pickPart(p, "Left sleeve");
  await sizes(p, 72);
  await reachedOk(p);
});
const oneSleeveReached = async () => {
  const p = await sweater();
  await A.pickPart(p, "Left sleeve");
  await sizes(p, 72);
  await reachedOk(p);
  return p;
};
await test("F3 · Sweater · after the first sleeve, Match is offered on the second sleeve's own section; Match and Undo match work from there", async () => {
  const p = await oneSleeveReached();
  let v = await A.pickPart(p, "Right sleeve");
  assert.deepEqual(v.match_offer?.targets.map((t) => t.part_name), ["Right sleeve"]);
  // Its "Cast on 60" is asked about first (fix round 1); done, the cue is the measurement's.
  await A.posted(p, "check", { item_ids: [v.due_checks[0].id] });
  v = await A.load(p);
  assert.deepEqual([onCounter(v).cue.button, onCounter(v).cue.also], ["Mark reached", "Match Left sleeve"]);
  await A.posted(p, "match", { action: "match", segment_id: v.match_offer.targets[0].segment_id, match_segment_id: v.match_offer.segment_id });
  v = await A.load(p);
  assert.deepEqual([onCounter(v).cue.button, onCounter(v).cue.also, onCounter(v).number], ["Mark reached", "Undo match", "0"]);
  await A.posted(p, "match", { action: "unmatch", segment_id: v.match_offer.matched[0].segment_id });
  assert.equal(onCounter(await A.load(p)).cue.also, "Match Left sleeve", "offered again");
});
await test("Sweater · the match route accepts the two sleeves and the second shows the guide (so F3 is app only)", async () => {
  const p = await oneSleeveReached();
  const [left, right] = (await A.segments(p)).filter((s) => s.kind === "measured");
  const reply = await A.post(p, "match", { action: "match", segment_id: right.id, match_segment_id: left.id });
  assert.deepEqual([reply.status, reply.body.result?.status], [200, "ok"], JSON.stringify(reply.body).slice(0, 300));
  const v = await A.pickPart(p, "Right sleeve");
  assert.match(wordsOf(screenHtml(v)), /Left sleeve reached at 72\b/);
  assert.equal(onCounter(v).number, "0", "nothing counted");
});

// ── Crochet blanket ──────────────────────────────────────────────────────────
await test("Crochet blanket · a chain start is a step before Row 1, at 195 stitches", async () => {
  const p = await made(K.crochet());
  const c = onCounter(await A.load(p));
  assert.deepEqual([c.cue.title, c.cue.text, c.cue.button, c.instruction, c.meta], ["Before this row", "Chain 196", "Done", "Row 1: sc in the 2nd chain from the hook and across", ["195 stitches"]]);
});
/** A crochet blanket with one 195-stitch row knitted in 25 minutes. */
const slowRow = async () => {
  const p = await made(K.crochet());
  await sizes(p, 1);
  await A.sit(p, 1, 25);
  return p;
};
await test("Crochet blanket · the break time is 60 minutes, and longer once a row takes 25: never cut before 75", async () => {
  const p = await made(K.crochet());
  await sizes(p, 1);
  assert.equal(await A.breakNow(p), 60);
  await A.sit(p, 1, 25);
  const minutes = await A.breakNow(p);
  assert.ok(minutes >= 75, `${minutes} minutes`);
});
await test("F8 · Crochet blanket · three times a 25-minute row is 75 minutes, not 76", async () => {
  assert.equal(await A.breakNow(await slowRow()), 75);
});
await test("Crochet blanket · speed by stitch: a 195-stitch row in 20 minutes is 6.15 seconds a stitch", async () => {
  const p = await made(K.crochet());
  await sizes(p, 1);
  await A.sit(p, 1, 20);
  const speeds = (await A.pace(p)).speeds;
  assert.deepEqual(speeds.map((s) => [s.unit, s.seconds_per_unit.toFixed(2)]), [["stitch", "6.15"]]);
});
/** One row in 5 minutes, then left running: the timer ends the sitting 60 minutes after that tap. */
async function cutSitting() {
  const p = await made(K.crochet());
  const v = await sizes(p, 1);
  await A.quiet(p, "start", { part_id: v.active_part.id });
  A.beganAgo(p, 5);
  await A.next(p);
  A.left(p, 70);
  await A.quiet(p, "settle", { part_id: v.active_part.id });
  assert.equal(A.sittingsOf(p)[0].ended_by, "break", "the timer cut the sitting");
  return p;
}
await test("F4 · Crochet blanket · the break time does not grow from the wait before the timer stopped", async () => {
  assert.equal(await A.breakNow(await cutSitting()), 60, "one row in 5 minutes is not a slow row");
});
await test("F4 · Crochet blanket · after Add back the whole sitting counts towards the usual row", async () => {
  const p = await cutSitting();
  const cut = A.sittingsOf(p)[0];
  await A.posted(p, "add-back", { action: "add", session_id: cut.id });
  const all = A.sittingsOf(p)[0].minutes;
  assert.equal(all, cut.minutes + cut.cut, "Add back returns the cut minutes");
  assert.equal(await A.breakNow(p), 3 * all);
});
/** A half of the row on the needles, logged the way Log sitting… does it. */
const logHalf = (p, view) => A.post(p, "sittings", { part_id: view.active_part.id, use_timer: false, from_row: view.active_part.current_row - 1, to_row: view.active_part.current_row - 1,
  to_quarter: 2, expected_row: view.active_part.current_row, minutes: 12, idempotency_key: A.Actions.newIdempotencyKey(), in_progress: true });
/** The made-up blanket's waffle band just finished (the foundation's count confirmed), with a half row then logged on the next one. */
async function bandEnd(p) {
  await sizes(p, 1);
  assert.equal(onCounter(await A.load(p)).cue.text, "Count is 195? Confirm to close it.", "the foundation asks too: its checklist has a count step");
  A.tickBandCheck(p, "Foundation");
  let v = await sizes(p, 5);
  v = await A.next(p, v);
  const cue = onCounter(v).cue;
  const half = await logHalf(p, v);
  return { cue, half: half.status, v: await A.load(p) };
}
await test("F5 · Crochet blanket · a new one has “½ of this row done” and “Count is 195?”", async () => {
  const p = await made(K.crochet());
  const { cue, half, v } = await bandEnd(p);
  assert.deepEqual([cue.title, cue.text, half], ["Waffle is finished", "Count is 195? Confirm to close it.", 201]);
  assert.match(onCounter(v).of, /½ of this row done/);
});
await test("F5 · Knitting is as before: no half row, no count question", async () => {
  const p = await made(K.hat());
  const v = await A.load(p);
  assert.equal(v.active_part.quarters, false);
  assert.ok((await A.segments(p)).every((s) => !s.close_check));
});
const resetReply = async (p) => {
  const preview = await A.resetPreview(p);
  return { preview, commit: preview.body.fingerprint ? await A.resetCommit(p, preview.body) : null };
};
await test("F5 · a new crochet project can still be removed: the two switches the app set don't count as your work", async () => {
  const p = await made(K.crochet());
  assert.deepEqual((await A.load(p)).remove_blockers, []);
  const reply = await A.remove(p);
  assert.equal(reply.status, 200, JSON.stringify(reply.body).slice(0, 300));
});
await test("F5 · a new crochet project can still be reset, and keeps its half row and count question after", async () => {
  const p = await made(K.crochet());
  const { preview, commit } = await resetReply(p);
  assert.deepEqual(preview.body.blockers ?? [], [], JSON.stringify(preview.body).slice(0, 300));
  assert.equal(commit.status, 200, JSON.stringify(commit.body).slice(0, 300));
  const { half, cue } = await bandEnd(p);
  assert.deepEqual([cue.text, half], ["Count is 195? Confirm to close it.", 201]);
});
await test("F5 · once a half row or a confirmed count is in it, Remove stays refused, as for the live blanket", async () => {
  const half = await made(K.crochet());
  await sizes(half, 1);
  assert.equal((await logHalf(half, await A.load(half))).status, 201);
  assert.match((await A.remove(half)).body.error ?? "removed", /quarter rows/);
  const checked = await made(K.crochet());
  await A.next(checked, await sizes(checked, 1, 5));
  A.tickBandCheck(checked, "Waffle");
  const reply = await A.remove(checked);
  assert.match(reply.body.error ?? `removed (${reply.status})`, /count checks/);
});

await test("Words · Pace says rows or rounds by the section a sock is in", async () => {
  const p = await socks();
  assert.equal((await A.pace(p)).row_word, "round", "the cuff");
  let v = await A.load(p);
  for (let n = 0; n < 10; n++) v = await A.next(p, v);
  assert.equal(onCounter(v).section, "Heel flap", JSON.stringify(onCounter(v)).slice(0, 200));
  assert.equal((await A.pace(p)).row_word, "row", "the heel flap is worked flat");
});

// ── Plain hat ────────────────────────────────────────────────────────────────
const MEASURING = /measur|mark reached|ruler|go until|in so far/i;
await test("Plain hat · the counter, the ⋯ menu and Pace say nothing about measuring; Convert offers nothing", async () => {
  const p = await made(K.hat());
  const v = await sizes(p, 8, 11);
  const c = onCounter(v);
  assert.doesNotMatch(JSON.stringify([c, menuOf(v)]), MEASURING);
  assert.equal((await A.pace(p)).until_measures?.length ?? 0, 0);
  assert.equal((await A.convertPreview(p)).sections.filter((s) => s.offered).length, 0);
});
await test("Plain hat · the needle change is said on the round before it", async () => {
  const p = await made(K.hat());
  const c = onCounter(await sizes(p, 7));
  assert.deepEqual([c.number, c.of, c.cue.title, c.cue.text], ["8", "of 8 rounds", "Next · Body", "Switch to 4 mm needles."]);
});
await test("F6 · Plain hat · no pane says anything about measuring", async () => {
  const p = await made(K.hat());
  const words = wordsOf(screenHtml(await sizes(p, 8, 11)));
  assert.equal(words.match(/[^.]*(?:measur|mark reached|ruler)[^.]*\./i)?.[0].trim() ?? "nothing", "nothing");
});

// ── No Mark reached where nothing is measured ────────────────────────────────
for (const [kind, desc] of [["Crochet blanket", K.crochet], ["Plain hat", K.hat], ["Blanket copy", K.treeBlanket]]) {
  await test(`${kind} · no Mark reached: not on the screen, and the route refuses it`, async () => {
    const p = await made(desc());
    const v = await A.load(p);
    assert.doesNotMatch(wordsOf(screenHtml(v)), /Mark reached/);
    const segment = (await A.segments(p))[0];
    const reply = await A.post(p, "reached", { action: "mark", part_id: v.active_part.id, segment_id: segment.id });
    assert.deepEqual([reply.status, reply.body.reason ?? reply.body.result?.reason], [409, "not_measured"], JSON.stringify(reply.body).slice(0, 300));
  });
}

// ── Test copy: mittens ───────────────────────────────────────────────────────
await test("Mittens copy · sets up as two mittens of 99 rounds, on Round 15 of the cuff; Convert takes both 28-round hands", async () => {
  const p = await made(K.mittens());
  const v = await A.load(p);
  here(v, cuffAt(14));
  assert.deepEqual(v.parts.map((part) => [part.name, part.total_rows]), [["Mitten 1", 99], ["Mitten 2", 99]]);
  const offered = (await A.convertPreview(p)).sections.filter((s) => s.offered);
  assert.deepEqual(offered.map((s) => [s.part_name, s.estimate]), [["Mitten 1", 28], ["Mitten 2", 28]]);
});
const handReached = async () => {
  const p = await mittens();
  await sizes(p, 31, 17);
  await A.nexts(p, 3);
  const result = await reachedOk(p);
  return { p, result };
};
await test("Mittens copy · Mark reached on the hand moves to the top decreases; Undo brings the hand back", async () => {
  const { p, result } = await handReached();
  let c = onCounter(await A.load(p));
  assert.deepEqual([c.section, c.number, c.of], ["Mitten 1 · Top decreases: rnds 1–8", "1", "of 8 rounds"]);
  assert.equal((await A.undoReached(p, result.change_id)).status, 200);
  c = onCounter(await A.load(p));
  assert.deepEqual([c.section, c.eyebrow, c.number], ["Mitten 1 · Hand: rnds 18–45 (to 4 in)", "Repeats completed", "3"]);
});
await test("F7 · Mittens copy · Match is offered for mitten 2's hand, on mitten 1's and again on mitten 2's own", async () => {
  const { p } = await handReached();
  let v = await A.load(p);
  assert.deepEqual(v.match_offer?.targets.map((t) => t.part_name), ["Mitten 2"]);
  v = await A.pickPart(p, "Mitten 2");
  await sizes(p, 31, 8);
  v = await A.load(p);
  assert.equal(onCounter(v).cue?.also ?? "nothing", "nothing", "not while the thumb gap is on the needles");
  await sizes(p, 17);
  assert.equal(onCounter(await A.load(p)).cue.also, "Match Mitten 1");
});
await test("F7 · Mittens copy · the match route takes the two hands, whose titles differ only by the mitten's name", async () => {
  const { p } = await handReached();
  const [one, two] = (await A.segments(p)).filter((s) => s.kind === "measured");
  const reply = await A.post(p, "match", { action: "match", segment_id: two.id, match_segment_id: one.id });
  assert.equal(reply.body.result?.status, "ok", JSON.stringify(reply.body).slice(0, 300));
  await A.pickPart(p, "Mitten 2");
  await sizes(p, 31, 1);
  assert.match(wordsOf(screenHtml(await A.load(p))), /Mitten 1 reached at 3\b/);
});

// ── Test copy: Christmas Tree Blanket ────────────────────────────────────────
await test("Blanket copy · 143 rows of 195 stitches in one piece", async () => {
  const p = await made(K.treeBlanket());
  const v = await A.load(p);
  assert.deepEqual(v.parts.map((part) => [part.name, part.total_rows]), [["Body", 143]]);
  assert.deepEqual(onCounter(v).meta, ["195 stitches"]);
});
await test("Blanket copy · “½ of this row done” and “Count is 195?” stay; confirming closes the band", async () => {
  const p = await blanket();
  let v = await sizes(p, 1, 12);
  v = await A.next(p, v);
  let c = onCounter(v);
  assert.deepEqual([c.cue.title, c.cue.text], ["Waffle 1 is finished", "Count is 195? Confirm to close it."]);
  assert.equal((await logHalf(p, v)).status, 201);
  v = await A.load(p);
  assert.match(onCounter(v).of, /½ of this row done/);
  await A.posted(p, "row", { part_id: v.active_part.id, mode: "close", segment_id: v.pending_checks[0].segment_id });
  c = onCounter(await A.load(p));
  assert.notEqual(c.cue.title, "Waffle 1 is finished");
  assert.match(c.of, /½ of this row done/);
});

// ── Fix round 1: a pattern written once, and the steps before a measured section ─────────────────
/** A cuff written once ("Rnd 1 · knit" and "work until 7 in"), a step after it, and a short top. */
const writtenOnce = () => ({ name: "Made-up short cuff", tags: ["knitting"], sections: ["1. Cuff"], tasks: [
  { section: 0, title: "Cuff", items: ["Cast on 60", "Rnd 1 · knit", "Check: work until 7 in?", "Weave in the ends"] },
  { section: 0, title: "Top", items: K.range(4, (n) => `Rnd ${n} · purl`) },
] });
const onceConverted = async () => { const p = await made(writtenOnce()); await A.convert(p, "Cuff"); return p; };
const cuff = async (p) => (await A.segments(p)).find((s) => s.kind === "measured");
/** Everything the screen says, and Pace's words for this project. */
const said = async (p, v) => ({ screen: wordsOf(screenHtml(v)), pace: await A.pace(p) });
const paceWords = (estimate) => JSON.stringify([estimate.today_line ?? null, estimate.sheet?.tiles, estimate.sheet?.facts, estimate.sheet?.warn, estimate.until_measures, estimate.chip]);
const noGuess = async (p, v, label) => {
  const { screen, pace } = await said(p, v);
  assert.doesNotMatch(screen, /past the estimate|\b0 left\b|About \d+ rounds/i, `${label}: the screen`);
  assert.doesNotMatch(paceWords(pace), /past the estimate|\b0 (?:rounds? )?left\b/i, `${label}: Pace`);
  assert.equal(pace.until_measures?.length, 1, `${label}: Pace says it is open`);
  assert.match(pace.until_measures[0], /until it measures/i, label);
  assert.doesNotMatch(JSON.stringify(pace.sheet.facts.find((fact) => fact.key === "finish")), /"About /, `${label}: no finish date as if known`);
};

await test("Written once · Convert saves no estimate, and nothing says it is nearly done, at the start or after 5 repeats", async () => {
  const p = await onceConverted();
  assert.equal((await cuff(p)).estimate, null, "no estimate is saved");
  let v = await A.load(p);
  assert.equal(v.active_part.measure.past_estimate, false);
  await noGuess(p, v, "right after Convert");
  for (let i = 0; i < 5; i++) v = await A.next(p, v);
  assert.equal(onCounter(v).number, "5");
  assert.equal(v.active_part.measure.past_estimate, false);
  await noGuess(p, v, "after 5 repeats");
});

await test("A due step before a measured section · “Cast on 60” has Done alone, Mark reached its own row; then the measure cue", async () => {
  const p = await onceConverted();
  let v = await A.load(p);
  let c = onCounter(v);
  assert.deepEqual([c.cue, c.measure], [{ kind: "check", title: "Before this round", text: "Cast on 60", button: "Done" }, { text: "Cuff · 7 in", written: null, buttons: ["Mark reached"] }]);
  assert.deepEqual(v.due_checks.map((check) => [check.text, check.n]), [["Cast on 60", 1]], "only the step before it: not the measuring step, not the one after");
  assert.match(wordsOf(rightPane(screenHtml(v))), /Before Round 1: Cast on 60/);
  // Only a step the screen can show before a round is taken: not the measuring step, not another task's, not another project's.
  const elsewhere = await onceConverted();
  const other = (await A.load(elsewhere)).due_checks[0].id;
  assert.equal((await A.post(p, "check", { item_ids: [other] })).status, 409, "another project's step");
  await A.posted(p, "check", { item_ids: [v.due_checks[0].id] });
  v = await A.load(p);
  c = onCounter(v);
  assert.deepEqual([c.cue.title, c.cue.button, c.measure, v.due_checks.length], ["Measure 7 in", "Mark reached", undefined, 0]);
  v = await A.next(p, v);
  assert.deepEqual([onCounter(v).number, onCounter(v).cue.button], ["1", "Mark reached"], "the step after the measuring step is not due here");
});

await test("A due step before a measured section · Next and Undo work; a step passed is an earlier step and Mark reached stays", async () => {
  const p = await onceConverted();
  let v = await A.load(p);
  v = await A.next(p, v);
  assert.deepEqual([onCounter(v).number, onCounter(v).cue.button, v.due_checks.length], ["1", "Mark reached", 0]);
  assert.deepEqual(v.earlier_checks.map((check) => [check.text, check.n]), [["Cast on 60", 1]]);
  v = await A.next(p, v);
  assert.equal(onCounter(v).cue.button, "Mark reached", "an old step never hides it");
  v = await A.undoLast(p);
  v = await A.undoLast(p);
  assert.deepEqual([onCounter(v).number, onCounter(v).cue.button, onCounter(v).measure.buttons], ["0", "Done", ["Mark reached"]], "back at the start it is due again");
});

await test("A due step before a measured section · Mark reached works while it is due; the step is kept, not lost", async () => {
  const p = await onceConverted();
  await reachedOk(p);
  let v = await A.load(p);
  assert.equal(v.active_part.measure ?? null, null, "moved on to the top");
  assert.equal(onCounter(v).section, "Top");
  assert.deepEqual(v.due_checks.map((check) => check.text).filter((text) => text === "Cast on 60"), [], "not asked again before the top");
  assert.deepEqual(v.earlier_checks.map((check) => check.text), ["Cast on 60"], "kept with the earlier steps");
  assert.match(wordsOf(screenHtml(v)), /1 earlier step not done/);
  // And it can still be ticked there: its task holds no round.
  await A.posted(p, "check", { item_ids: [v.earlier_checks[0].id] });
  assert.deepEqual((await A.load(p)).earlier_checks, []);
});

await test("A due step before a measured section · the second sleeve's “Cast on 60” shows with Mark reached and Match, and Match works", async () => {
  const p = await oneSleeveReached();
  let v = await A.pickPart(p, "Right sleeve");
  let c = onCounter(v);
  assert.deepEqual([c.cue.text, c.cue.button, c.cue.also, c.measure.buttons], ["Cast on 60", "Done", undefined, ["Match Left sleeve", "Mark reached"]]);
  await A.posted(p, "match", { action: "match", segment_id: v.match_offer.targets[0].segment_id, match_segment_id: v.match_offer.segment_id });
  v = await A.load(p);
  assert.deepEqual([onCounter(v).cue.button, onCounter(v).measure.buttons], ["Done", ["Undo match", "Mark reached"]]);
  await A.posted(p, "match", { action: "unmatch", segment_id: v.match_offer.matched[0].segment_id });
  await A.posted(p, "check", { item_ids: [v.due_checks[0].id] });
  c = onCounter(await A.load(p));
  assert.deepEqual([c.cue.button, c.cue.also, c.measure], ["Mark reached", "Match Left sleeve", undefined]);
});

A.dropPeople();
process.exit(summary("test:craft-kinds-db"));
