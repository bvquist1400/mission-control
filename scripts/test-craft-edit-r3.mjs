// Craft slice 4, fix round 3: after a section's length is edited, every place that shows the words says the new length and
// no other number in them changes. Offline: the route over a made-up section that keeps what is saved, the editor's own
// handlers (drive.mjs), and the app's own readers of what was saved.
//     npm run test:craft-edit
import { test, summary, assert } from "./fixtures/craft/kinds-harness.mjs";
import { wordsOf } from "./fixtures/craft/kinds-screen.mjs";
import { drive } from "./fixtures/craft/drive.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const C = await import("../src/lib/craft.ts");
const N = await import("../src/lib/craft/counter.ts");
const K = await import("../src/lib/craft/counter-view.ts");
const P = await import("../src/lib/craft/pattern-view.ts");
const { measuredPlaces } = await import("../src/lib/craft/measured.ts");
const { EditSection } = await import("../src/components/craft/CraftEdit.tsx");
const { writeSection, writeReach, writeSwitchBack } = await import("../src/lib/craft/write-service.ts");

const AT = "2026-12-20T18:00:00Z";
const USER = "00000000-0000-4000-8000-000000000001", PROJECT = "00000000-0000-4000-8000-000000000002", PART = "00000000-0000-4000-8000-000000000003", SEG = "00000000-0000-4000-8000-000000000004", ITEM = "00000000-0000-4000-8000-000000000005";
const structure = (over = {}) => ({ row_word: "round", flat: false, start_side: null, kind: "measured", measure_text: null, measure_amount: null, measure_unit: null, estimate_repeats: null, repeat_rows: 1,
  start_stitches: 60, lines: [{ words: "Knit", stitch_type: null, stitch_change: 0 }], steps: [], ...over });

/** One made-up section and the two database calls the routes make on it: what a commit is given is what is kept. */
function section(text, amount, unit) {
  const db = { now: structure({ measure_text: text, measure_amount: amount, measure_unit: unit }), version: 1, commits: [], line: `Check: ${text.replace(/\?$/, "")}?` };
  const print = () => String(db.version).padStart(64, "0");
  const facts = { done: 0, rows: 0, reached_at: null, reached_count: null };
  const client = {
    from: (table) => {
      const data = table === "craft_segments" ? [{ id: SEG, part_id: PART, task_id: "t", measure_text: db.now.measure_text, measure_amount: db.now.measure_amount, measure_unit: db.now.measure_unit, flat: false, start_side: null, repeat_rows: 1, from_row: 1, to_row: 1, sort_order: 1 }]
        : table === "craft_conversions" ? [{ segment_id: SEG, check_item: { id: ITEM, text: db.line } }] : [{ id: PART, part_id: PART, project_id: PROJECT, stitch_count: 60, row_word: "round" }];
      const chain = new Proxy({}, { get: (_, name) => name === "then" ? (resolve) => Promise.resolve({ data, error: null, count: 0 }).then(resolve)
        : name === "single" || name === "maybeSingle" ? async () => ({ data: data[0], error: null }) : () => chain });
      return chain;
    },
    rpc: async (name, args) => {
      if (name === "craft_reach_preview") return { data: { offered: true, part_id: PART, section: { segment_id: SEG, name: "Foot" }, check: { id: ITEM, text: db.line } }, error: null };
      if (name === "craft_switch_back_preview") return { data: { sections: [{ segment_id: SEG, check: { id: ITEM, text: db.line }, summary: `Sock · Foot: 0 rounds knitted stay as they are. '${db.line}' comes after them.` }] }, error: null };
      assert.equal(name, "craft_section_structure");
      const before = structuredClone(db.now);
      if (args.p_action === "read") return { data: { status: "ok", segment_id: SEG, part_id: PART, part_name: "Sock", name: "Foot", structure: before, facts, fingerprint: print() }, error: null };
      const after = { ...before, ...args.p_changes };
      if (args.p_action === "preview") return { data: { status: "ok", before, after, fingerprint: print() }, error: null };
      if (args.p_fingerprint !== print()) return { data: { status: "stale" }, error: null };
      db.now = after; db.version += 1; db.commits.push(args.p_changes);
      return { data: { status: "ok", before, after, facts }, error: null };
    },
  };
  const send = async (_, body) => {
    try { return { ok: true, status: 200, body: await writeSection(client, USER, PROJECT, body) }; }
    catch (error) { return { ok: false, status: error.status, error: error.message, body: { reason: error.reason } }; }
  };
  /** As an assistant saves it: preview, then the same changes. */
  const save = async (changes) => {
    const preview = await writeSection(client, USER, PROJECT, { action: "preview", segment_id: SEG, changes });
    const commit = await writeSection(client, USER, PROJECT, { action: "commit", segment_id: SEG, changes, fingerprint: preview.result.fingerprint });
    assert.deepEqual(commit.result.after, preview.result.after, "the commit writes what its preview showed");
  };
  const read = async () => (await writeSection(client, USER, PROJECT, { action: "read", segment_id: SEG })).result;
  return { db, client, send, save, read };
}
const editor = (props) => drive("src/components/craft/CraftEdit.tsx", "EditSection", { segmentId: SEG, projectId: PROJECT, projectName: "Made-up", partCount: 1, onClose() {}, onSaved() {}, ...props });
/** Edit section, Preview shown, Save; returns what Undo is given. */
async function editAndSave(s, changes) {
  let token;
  const read = await s.read();
  const h = editor({ initial: { read, draft: { ...read.structure, ...changes }, view: { name: "preview" } }, send: s.send, onSaved: (value) => { token = value; } });
  h.click("Save"); await h.flush();
  return token;
}
async function undo(s, token) {
  const h = editor({ undo: token, send: s.send });
  await h.flush();
  if (h.button("Undo changes")) { h.click("Undo changes"); await h.flush(); return true; }
  return false;
}

// ── Every reader of what is saved ────────────────────────────────────────────
const step = (text) => ({ id: ITEM, task_id: "t", sort_order: 5, text, is_done: false });
const seg = (now, extra = {}) => ({ id: SEG, part_id: PART, task_id: "t", name: "Foot", from_row: 1, to_row: 1, sort_order: 1, close_check: false, kind: "measured", reached_at: null, reached_count: null, estimate_repeats: null, repeat_rows: 1, row_word: "round",
  measure_text: now.measure_text, measure_amount: now.measure_amount, measure_unit: now.measure_unit, ...extra });
const screen = (rest) => C.buildCraftView({ project: { id: PROJECT, name: "Made-up", tags: [] }, craft_project: { craft: "knit", gear: null, active_part_id: PART },
  parts: [{ id: PART, name: "Sock", total_rows: 2, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 60, row_numbering: "straight" }],
  items: [], task_titles: [], sessions: [], session_items: [], sitting_details: [], timer: null, server_now: AT, ...rest });
const cueText = (view) => { const { title, text } = K.counterModel(view).cue; return [title, text].filter(Boolean).join(" · "); };
async function readers(s) {
  const now = s.db.now, line = s.db.line;
  const measure = { text: now.measure_text, amount: now.measure_amount, unit: now.measure_unit, estimate: null, so_far: null };
  const facts = { part_id: PART, position: { section_key: `s:${SEG}`, done: 0, current_row: 1, finished: false }, open: true, sections: [{ section_key: `s:${SEG}`, segment_id: SEG, task_id: "t", name: "Foot", kind: "measured",
    row_word: "round", flat: false, side: null, rows: 1, done: 0, repeats: 0, repeat_rows: 1, row_in_repeat: 1, line: null, stitches: null, start_stitches: null, shaping: null, measure, reached_at: null, reached_count: null,
    open: true, past_estimate: false, match: null, current: true, sort_order: 1, from_row: 1, to_row: 1, numbering: "counted" }] };
  const checks = [{ segment_id: SEG, item_id: ITEM, text: line }];
  const open = screen({ plain_items: [step(line)], segments: [seg(now)], sections: facts, measure_checks: checks });
  const rows = [1, 2].map((n) => ({ id: `r${n}`, task_id: "t", craft_part_id: PART, craft_row: n, sort_order: n, text: `Rnd ${n} · knit`, is_done: n === 1, completed_at: n === 1 ? AT : null, unit_count: null, work_type: null }));
  const listed = screen({ items: rows, plain_items: [step(line)], segments: [seg(now, { kind: "fixed", to_row: 2 })], measure_checks: checks,
    reach: { status: "ok", part_id: PART, offered: true, check: { id: ITEM, text: line, done: false }, section: { segment_id: SEG, name: "Foot" } },
    counter_changes: [{ id: "c", kind: "mark_reached", part_id: PART, section_key: `s:${SEG}`, check_text: line, created_at: AT }] });
  const row = wordsOf(renderToStaticMarkup(createElement(EditSection, { segmentId: SEG, projectId: PROJECT, projectName: "Made-up", partCount: 1, send: s.send, onClose() {}, onSaved() {}, initial: { read: await s.read() } })));
  const back = (await writeSwitchBack(s.client, USER, PROJECT, { action: "preview" })).result.sections[0];
  return {
    cue: cueText(open), pattern: P.patternModel(open).sections.flatMap((entry) => entry.text).join(" "),
    editor: /Until it measures (.*?) (?:No estimate|About)/.exec(row)?.[1] ?? row,
    reach: (await writeReach(s.client, USER, PROJECT, { action: "preview", part_id: PART })).result.check.text,
    switchBack: back.check.text, switchBackSummary: back.summary, listed: listed.checks[0].text, listedCue: cueText(listed), undoReached: listed.counter_undo.mark_reached.check_text,
  };
}
const LINES = ["reach", "switchBack", "listed", "undoReached"];
/** The words with the new length in them, everywhere; `short` is what the counter and Pattern say of it. */
function says(out, words, short) {
  assert.ok(out.cue.startsWith(`Measure ${short}`), out.cue);
  assert.ok(out.pattern.includes(`Go until it measures ${short}`), out.pattern);
  assert.ok(out.listedCue.startsWith(`Measure ${short}`), out.listedCue);
  assert.match(out.editor, new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
  for (const name of LINES) assert.equal(out[name], `Check: ${words}?`, name);
  assert.ok(out.switchBackSummary.includes(`'Check: ${words}?'`), out.switchBackSummary);
}
/** The saved length by itself and the words untouched, everywhere. */
function besideWords(out, length, words) {
  const both = `${length} (as written: ${words})`;
  assert.equal(out.cue, `Measure ${length} · As written: ${words}`);
  assert.equal(out.listedCue, `Measure ${length} · As written: ${words}`);
  assert.ok(out.pattern.includes(`Go until it measures ${length}. As written: ${words}`), out.pattern);
  assert.ok(out.editor.toLowerCase().includes(both.toLowerCase()), out.editor);
  for (const name of LINES) assert.equal(out[name], `Check: ${both}?`, name);
  assert.ok(out.switchBackSummary.includes(`'Check: ${both}?'`), out.switchBackSummary);
}

// ── Finding 1: only the section's own length changes ─────────────────────────
await test("R3.1 · a range with fractions is one length, replaced whole", async () => {
  for (const words of ["foot 2 1/2–3 1/2 in long", "foot 2½ to 3½ in long", "foot 2-1/2-inch long"]) {
    const s = section(words, 3.5, "in");
    await s.save({ measure_amount: 4 });
    says(await readers(s), "foot 4 in long", "4 in long");
  }
});
await test("R3.1 · “60 in pattern” is not a length: the stitches stay, the foot changes", async () => {
  const s = section("Work the 60 in pattern until foot 8 in long", 8, "in");
  await s.save({ measure_amount: 10 });
  says(await readers(s), "Work the 60 in pattern until foot 10 in long", "10 in long");
  await s.save({ measure_amount: 8 });
  says(await readers(s), "Work the 60 in pattern until foot 8 in long", "8 in long");
});
await test("R3.1 · a needle size, or any other length, makes the words unclear: the saved length is said beside them and they stay as written", async () => {
  for (const words of ["Use 4 mm needles until foot 8 in long", "Use a 16 in circular needle until long enough", "foot 8 in (20 cm) long", "Change to US 7, foot 8 in long", "cuff 2 in, then foot 8 in long", "foot 8 or 9 in long",
    "foot 8 and 1/2 in long", "dec every 2 in until it fits", "at 24 sts = 4 in, foot long", "foot eight inches long", "Work 8 in stockinette", "blocked to 8 x 10 in", "foot 8 (9, 10) in long", "cuff 2 in, then foot 8 in ribbing", "Work rounds 3 to 8 or 9 in long", "foot 2 in less than full length"]) {
    const s = section(words, null, null);
    await s.save({ measure_amount: 11, measure_unit: "in" });
    besideWords(await readers(s), "11 in", words);
  }
});
await test("R4 · a tail's, a cable's or a band's size is not the section's length: the saved length is said beside the words", async () => {
  for (const words of ["Leave an 8-inch tail, work until foot is long enough", "Work with a 16-inch cable until foot is long enough", "Leave a tail of 8 inches and work until long enough",
    "Leave a yarn tail 8 in long", "Join the 5 cm cord, work until long enough", "Work a chain 8 in long", "Knit a 2-in band until long enough", "Knit a 2 in. band until long enough", "Knit a 2 inch band until long enough", "Knit a 5 cm band until long enough"]) {
    const s = section(words, 9, "in");
    await s.save({ measure_amount: 10 });
    besideWords(await readers(s), "10 in", words);
  }
  assert.equal(N.lengthWords("foot 2-1/2 in long", 4, "in"), "foot 4 in long", "a hyphen inside the number is the number's");
});
await test("R3.1 · numbers that are plainly counts stay beside a length that changes", async () => {
  for (const [words, after] of [["60 stitches until foot 8 in long", "60 stitches until foot 10 in long"], ["k2, p2 rib until cuff 8 in long", "k2, p2 rib until cuff 10 in long"],
    ["Repeat rounds 1–4 until foot 8 in long", "Repeat rounds 1–4 until foot 10 in long"], ["2x2 rib until cuff 8 in long", "2x2 rib until cuff 10 in long"]]) {
    const s = section(words, 8, "in");
    await s.save({ measure_amount: 10 });
    says(await readers(s), after, "10 in long");
  }
});

// ── Finding 2: an edited length always shows ─────────────────────────────────
await test("R3.2 · “foot 1/2 in long” changed from 0.5 to 2 in says 2 in, saved by the assistant or in Edit section", async () => {
  for (const how of ["save", "editor"]) {
    const s = section("foot 1/2 in long", 0.5, "in");
    if (how === "save") await s.save({ measure_amount: 2 }); else await editAndSave(s, { measure_amount: 2 });
    says(await readers(s), "foot 2 in long", "2 in long");
    await s.save({ measure_amount: 0.5 });
    assert.equal(s.db.now.measure_text, "foot 1/2 in long", "his own words again");
    says(await readers(s), "foot 1/2 in long", "1/2 in long");
  }
});
await test("R3.2 · the same words read by Convert as 2 in and never edited stay “1/2 in”; so does “2 1/2 in”, also when something else is saved", async () => {
  for (const [words, short] of [["foot 1/2 in long", "1/2 in long"], ["foot 2 1/2 in long", "2 1/2 in long"]]) {
    const s = section(words, 2, "in");
    says(await readers(s), words, short);
    await s.save({ estimate_repeats: 30 });
    assert.deepEqual(s.db.commits.at(-1), { estimate_repeats: 30 });
    says(await readers(s), words, short);
    await s.save({ measure_text: `${words} ` });
    assert.equal(s.db.now.measure_text, `${words} `, "a typing mistake put right is not a new length");
  }
});
await test("R3.2 · Convert's misread length edited away and back by hand is an edit: it shows", async () => {
  const s = section("foot 2 1/2 in long", 2, "in");
  await s.save({ measure_amount: 3 });
  says(await readers(s), "foot 3 in long", "3 in long");
  await s.save({ measure_amount: 2 });
  says(await readers(s), "foot 2 in long", "2 in long");
});
await test("R3.2 · a length set to one of two in the words, or to a range's end, shows by itself", async () => {
  const s = section("cuff 2 in, then foot 8 in long", 8, "in");
  await s.save({ measure_amount: 2 });
  besideWords(await readers(s), "2 in", "cuff 2 in, then foot 8 in long");
  const range = section("foot 3–4 in long", 5, "in");
  await range.save({ measure_amount: 4 });
  says(await readers(range), "foot 4 in long", "4 in long");
});
await test("R3.2 · new words saved with or after the length: kept as typed, and the length still shows", async () => {
  const s = section("foot 8 in long", 8, "in");
  await s.save({ measure_amount: 10, measure_text: "foot 10 in from the heel" });
  assert.equal(s.db.now.measure_text, "foot 10 in from the heel");
  await s.save({ measure_amount: 2, measure_text: "heel 1/2 in deep" });
  let out = await readers(s);
  assert.ok(out.cue.startsWith("Measure 2 in"), out.cue);
  await s.save({ measure_text: "heel 1/2 in deep, unstretched" });
  out = await readers(s);
  assert.ok(out.cue.startsWith("Measure 2 in"), out.cue);
  assert.match(out.pattern, /2 in/);
});
await test("R3.2 · the assistant gives a length to a section that had none and no unit: it shows, with the words' own unit", async () => {
  const s = section("foot 20 cm long", null, null);
  await s.save({ measure_amount: 25 });
  says(await readers(s), "foot 25 cm long", "25 cm long");
  const plain = section("until it fits", null, null);
  await plain.save({ measure_amount: 10 });
  assert.ok((await readers(plain)).cue.startsWith("Measure 10 in"));
});
await test("R3.2 · the editor's row shows a new length before it is saved, and Where to measure keeps his own words", async () => {
  const s = section("foot 1/2 in long", 0.5, "in");
  const read = await s.read();
  const row = (props) => wordsOf(renderToStaticMarkup(createElement(EditSection, { segmentId: SEG, projectId: PROJECT, projectName: "Made-up", partCount: 1, send: s.send, onClose() {}, onSaved() {}, initial: props })));
  assert.match(row({ read, draft: { ...read.structure, measure_amount: 2 } }), /2 in foot 2 in long/i);
  await s.save({ measure_amount: 2 });
  const saved = await s.read();
  const html = renderToStaticMarkup(createElement(EditSection, { segmentId: SEG, projectId: PROJECT, projectName: "Made-up", partCount: 1, send: s.send, onClose() {}, onSaved() {}, initial: { read: saved, view: { name: "measure" } } }));
  assert.match(html, /value="foot 1\/2 in long"/);
});
await test("R3.2 · words too long to carry the length are refused in plain words, and nothing is saved", async () => {
  const s = section(`foot 1/2 in long ${"and then some ".repeat(20)}`.slice(0, 295), 0.5, "in");
  await assert.rejects(s.save({ measure_amount: 2 }), (error) => error.status === 400 && /too long/.test(error.message));
  assert.equal(s.db.commits.length, 0);
  await s.save({ measure_amount: 3 });
  assert.equal(s.db.now.measure_amount, 3);
});
await test("R3.2 · words as Convert saves them, with the step's “?”: the same", async () => {
  const s = section("foot 1/2 in long?", 2, "in");
  says(await readers(s), "foot 1/2 in long", "1/2 in long");
  await s.save({ measure_amount: 3 });
  says(await readers(s), "foot 3 in long", "3 in long");
  await s.save({ measure_amount: 2 });
  says(await readers(s), "foot 2 in long", "2 in long");
  const needles = section("Use 4 mm needles until foot 8 in long?", 8, "in");
  await needles.save({ measure_amount: 10 });
  besideWords(await readers(needles), "10 in", "Use 4 mm needles until foot 8 in long");
});
await test("R3.2 · a section measured without Convert still knows its own step once its length was set", async () => {
  const s = section("sleeve 1/2 in long?", 0.5, "in");
  await s.save({ measure_amount: 2 });
  const plain = [{ ...step("Check: cuff 2 in long?"), id: "other", sort_order: 1 }, step("Check: sleeve 1/2 in long?")];
  assert.equal(measuredPlaces([], plain, [seg(s.db.now)]).own.get(SEG), ITEM);
});

// ── Undo ─────────────────────────────────────────────────────────────────────
await test("R3.3 · Save, then Undo: words and length are exactly as before", async () => {
  for (const [words, amount, next] of [["foot 1/2 in long", 0.5, 2], ["foot 1/2 in long", 2, 0.5], ["foot 2 1/2 in long", 2, 2.5], ["foot 8 in long", 8, 10], ["cuff 2 in, then foot 8 in long", 2, 8], ["foot 8 in long", 10, 8]]) {
    const s = section(words, amount, "in");
    const before = structuredClone(s.db.now), shown = await readers(s);
    const token = await editAndSave(s, { measure_amount: next });
    assert.equal(s.db.now.measure_amount, next);
    assert.ok(token, "Undo is offered");
    assert.equal(await undo(s, token), true);
    assert.deepEqual(s.db.now, before, `${words}: ${amount} → ${next}`);
    assert.deepEqual(await readers(s), shown);
  }
});
await test("R3.3 · after another screen's edit: the draft goes on from it, Undo goes back to it, and a later edit there refuses Undo", async () => {
  const s = section("foot 1/2 in long", 0.5, "in");
  const old = await s.read();
  await s.save({ measure_amount: 3 });
  let token;
  const h = editor({ initial: { read: old, draft: { ...old.structure, measure_amount: 2 }, view: { name: "preview" } }, send: s.send, onSaved: (value) => { token = value; } });
  h.click("Save"); await h.flush();
  h.click("Preview mine"); await h.flush();
  const theirs = structuredClone(s.db.now);
  h.click("Save"); await h.flush();
  says(await readers(s), "foot 2 in long", "2 in long");
  assert.equal(await undo(s, token), true);
  assert.deepEqual(s.db.now, theirs);
  const again = await editAndSave(s, { measure_amount: 2 });
  await s.save({ measure_amount: 6 });
  assert.equal(await undo(s, again), false);
  assert.equal(s.db.now.measure_amount, 6);
});

// ── Kept as they are ─────────────────────────────────────────────────────────
await test("R3-kept · 8 in to 10 in and to 25 cm; no saved length; no words; no length in the words; the project page's line", async () => {
  for (const [changes, length] of [[{ measure_amount: 10 }, "10 in"], [{ measure_amount: 25, measure_unit: "cm" }, "25 cm"], [{ measure_unit: "cm" }, "8 cm"]]) {
    const s = section("foot 8 in from back of heel", 8, "in");
    await s.save(changes);
    assert.deepEqual(s.db.commits, [changes], "only what was changed is sent: the words stay his");
    says(await readers(s), `foot ${length} from back of heel`, length);
    assert.equal(s.db.line, "Check: foot 8 in from back of heel?");
  }
  assert.ok((await readers(section("foot 8 in from back of heel", null, null))).cue.startsWith("Measure 8 in"));
  assert.equal(N.lengthWords(null, 10, "in"), "10 in");
  assert.equal(N.lengthWords(null, null, null), null);
  assert.equal(N.lengthWords("Check: long enough?", 12, "in"), "12 in long enough");
  assert.equal(N.lengthWords("foot 8 in long", 8, "in"), "foot 8 in long");
});

summary("Craft edit, fix round 3");
