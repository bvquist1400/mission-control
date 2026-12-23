// Craft slice 4, fix round 2: where a step lands next to a measured section, the saved length in every place the step's
// words are read, the editor's and the routes' guards, and the message after Save. Offline: the app's own view builder,
// the components' own handlers (drive.mjs) and the routes over a made-up client.
//     npm run test:craft-edit
import { test, summary, assert } from "./fixtures/craft/kinds-harness.mjs";
import { wordsOf } from "./fixtures/craft/kinds-screen.mjs";
import { drive, textOf } from "./fixtures/craft/drive.mjs";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const C = await import("../src/lib/craft.ts");
const K = await import("../src/lib/craft/counter-view.ts");
const P = await import("../src/lib/craft/pattern-view.ts");
const { EditSection } = await import("../src/components/craft/CraftEdit.tsx");
const { writeSection, writeCheck, writeReach } = await import("../src/lib/craft/write-service.ts");

// ── A made-up screen: one piece, its sections, rows and plain steps ──────────
const AT = "2026-12-20T18:00:00Z";
const step = (id, sort_order, text, is_done = false, task_id = "t") => ({ id, task_id, sort_order, text, is_done });
const row = (n, sort_order, extra = {}) => ({ id: `r${n}`, task_id: "t", craft_part_id: "p1", craft_row: n, sort_order, text: `Rnd ${n} · knit`, is_done: false, completed_at: null, unit_count: null, work_type: null, ...extra });
const done = (n, sort_order, extra = {}) => row(n, sort_order, { is_done: true, completed_at: AT, ...extra });
const seg = (id, from_row, to_row, extra = {}) => ({ id, part_id: "p1", task_id: "t", name: id, from_row, to_row, sort_order: from_row, close_check: false, kind: "measured",
  reached_at: null, reached_count: null, estimate_repeats: null, repeat_rows: 1, row_word: "round", measure_text: null, measure_amount: null, measure_unit: null, ...extra });
const fixed = (id, from_row, to_row, extra = {}) => seg(id, from_row, to_row, { kind: "fixed", ...extra });
const screen = ({ items = [], segments, plain, total = 30, ...rest }) => C.buildCraftView({
  project: { id: "project", name: "Made-up", tags: [] }, craft_project: { craft: "knit", gear: null, active_part_id: "p1" },
  parts: [{ id: "p1", name: "Sock", total_rows: total, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 60, row_numbering: "straight" }],
  items, segments, task_titles: [], plain_items: plain, sessions: [], session_items: [], sitting_details: [], timer: null, server_now: AT, ...rest });
/** Each step the screen can show: its words, the round it comes before, and whether it is after the last one. */
const placed = (input) => screen(input).checks.map((check) => [check.text, check.row, check.after_last]);

const CAST = step("a", 0, "Cast on 60");
// ── Points 1 and 7: where a step lands next to a measured section ────────────
await test("P1-fixtures · Codex's seven layouts: each step before its own section", () => {
  const cuff = step("m", 2, "Check: cuff 2 in long?");
  assert.deepEqual(placed({ plain: [CAST, cuff], segments: [seg("cuff", 1, 1)] }), [["Cast on 60", 1, false]], "one measured, no rows");
  assert.deepEqual(placed({ items: [done(1, 1), done(2, 2)], plain: [CAST, step("p", 3, "Place marker"), step("m", 4, "Check: leg 6 in long?")], segments: [fixed("rib", 1, 2), seg("leg", 3, 3)] }),
    [["Cast on 60", 1, false], ["Place marker", 3, false]], "listed then measured");
  // Codex P2-5: the listed cuff's own check is not the sleeve's measuring step.
  assert.deepEqual(placed({ items: [done(1, 1), done(2, 2), row(4, 7)], plain: [CAST, { ...cuff, sort_order: 3, is_done: true }, step("s", 4, "Switch to US 7"), step("m2", 6, "Check: sleeve 18 in long?")],
    segments: [fixed("cuff", 1, 2), seg("sleeve", 3, 3), fixed("finish", 4, 4)] }), [["Cast on 60", 1, false], ["Switch to US 7", 3, false]], "listed measuring section, then measured, then listed");
  assert.deepEqual(placed({ plain: [CAST, step("t", 2, "Try it on"), step("m", 3, "Check: cuff 2 in long?")], segments: [seg("cuff", 1, 1)] }),
    [["Cast on 60", 1, false], ["Try it on", 1, false]], "between converted rounds and the measuring step");
  assert.deepEqual(placed({ items: [done(2, 0), done(3, 1)], plain: [step("a", 2, "Cast on 60"), step("ma", 3, "Check: cuff 2 in long?", true), step("s", 4, "Switch to US 7"), step("mb", 5, "Check: sleeve 18 in long?")],
    segments: [seg("cuff", 1, 1, { reached_at: AT }), seg("sleeve", 2, 4)] }), [["Cast on 60", 1, false], ["Switch to US 7", 2, false]], "first reached, rounds counted in the second");
  assert.deepEqual(placed({ items: [done(1, 0)], plain: [step("a", 1, "Cast on 60"), step("ma", 2, "Check: cuff 2 in long?", true), step("s", 3, "Switch to US 7"), step("mb", 4, "Check: sleeve 18 in long?")],
    segments: [seg("cuff", 1, 2, { reached_at: AT }), seg("sleeve", 3, 3)] }), [["Cast on 60", 1, false], ["Switch to US 7", 3, false]], "rounds counted in the first");
  assert.deepEqual(placed({ items: [row(5, 8)], plain: [CAST, step("ma", 2, "Check: cuff 2 in long?"), step("s", 3, "Switch to US 7"), step("mb", 4, "Check: sleeve 18 in long?")],
    segments: [seg("cuff", 1, 1), seg("sleeve", 2, 2), fixed("finish", 5, 5)] }), [["Cast on 60", 1, false], ["Switch to US 7", 2, false]], "two open: both measuring steps hidden");
});
await test("P1-recorded · the check Convert recorded is the section's own, whatever its words became", () => {
  const plain = [CAST, step("m1", 1, "Check: fits the wrist?"), step("x", 2, "Check: 2 in of rib?"), step("y", 3, "Weave a marker in")];
  const input = { plain, segments: [seg("cuff", 1, 1)], measure_checks: [{ segment_id: "cuff", item_id: "x", text: "Check: 2 in of rib?" }] };
  assert.deepEqual(placed(input).filter(([text]) => !/fits/.test(text)), [["Cast on 60", 1, false]]);
  assert.equal(screen(input).checks.some((check) => check.text === "Check: 2 in of rib?"), false, "it is the Mark reached cue");
});

// Fable's sock: the heel flap's listed rows and "Turn heel" on the Heel task, a measured Foot with no round saved on the
// next, then a listed Toe.
const HEEL = "Turn heel and pick up gusset stitches";
const sock = (on, foot = []) => ({ total: 9,
  items: [...[1, 2, 3].map((n) => done(n, n, { task_id: "heel" })), ...foot, row(7, 1, { task_id: "toe" }), row(8, 2, { task_id: "toe" }), row(9, 3, { task_id: "toe" })],
  plain: [step("h", 4, HEEL, false, "heel"), step("f", 0, "Check: foot 7 in long?", false, on)],
  segments: [fixed("Heel flap", 1, 3, { task_id: "heel" }), seg("Foot", 4, 6, { task_id: on, measure_text: "foot 7 in long" }), fixed("Toe", 7, 9, { task_id: "toe" })] });
await test("P7 · “Turn heel” comes before the measured foot, not before the toe", () => {
  const view = screen(sock("foot"));
  assert.deepEqual(view.checks.map((check) => [check.text, check.row]), [[HEEL, 4]]);
  assert.deepEqual(view.due_checks.map((check) => check.text), [HEEL], "due now, at the foot's first round");
  assert.equal(K.counterModel(view).cue?.text, HEEL);
  const order = C.upcomingWithChecks(view.next_rows, [...view.due_checks, ...view.upcoming_checks], "p1", true);
  assert.deepEqual(order.map((entry) => (entry.kind === "check" ? entry.check.text : entry.row)), [HEEL, 7, 8, 9]);
});
await test("P7-same-task · and when the measured foot is on the heel's own task", () => {
  const input = sock("heel");
  input.plain = [step("h", 4, HEEL, false, "heel"), step("f", 5, "Check: foot 7 in long?", false, "heel")];
  assert.deepEqual(placed(input), [[HEEL, 4, false]]);
});
await test("P7-after · a step after the measured section waits for it, and comes due once it is reached", () => {
  // Nothing listed after the measured foot: "Weave in" is after it, never due before.
  const plain = [step("h", 4, HEEL), step("f", 5, "Check: foot 7 in long?"), step("w", 6, "Weave in the ends")];
  const items = [done(1, 1), done(2, 2), done(3, 3)];
  const open = screen({ total: 3, items, plain, segments: [fixed("heel", 1, 3), seg("foot", 4, 4)] });
  assert.deepEqual(open.checks.map((check) => [check.text, check.row]), [[HEEL, 4], ["Weave in the ends", 4]].slice(0, 1).concat([["Weave in the ends", 4]]));
  assert.equal(open.due_checks.some((check) => check.text === "Weave in the ends"), false, "not due while the foot is still being knitted");
  const reached = screen({ total: 3, items, plain: plain.map((s) => (s.id === "f" ? { ...s, is_done: true } : s)), segments: [fixed("heel", 1, 3), seg("foot", 4, 4, { reached_at: AT })] });
  assert.ok(reached.after_last_checks.some((check) => check.text === "Weave in the ends"), "due once reached");
});

await test("P7-open · rounds counted in the last, still open section don't make the step after it due", () => {
  const view = screen({ total: 4, items: [done(1, 1), done(2, 2), done(3, 3), done(4, 0)], plain: [step("f", 5, "Check: foot 7 in long?"), step("w", 6, "Weave in the ends")],
    segments: [fixed("heel", 1, 3), seg("foot", 4, 4)] });
  assert.deepEqual([view.after_last_checks, view.due_checks].flat().map((check) => check.text), []);
});

// ── Point 6: a changed length is said everywhere the words are read ──────────
const foot = (amount, unit, text = "Check: foot 8 in from back of heel?") => {
  const segment = seg("Foot", 1, 1, { measure_text: text.replace(/^Check: |\?$/g, ""), measure_amount: amount, measure_unit: unit });
  const facts = { part_id: "p1", position: { section_key: "s:Foot", done: 0, current_row: 1, finished: false }, open: true, sections: [{ section_key: "s:Foot", segment_id: "Foot", task_id: "t", name: "Foot", kind: "measured",
    row_word: "round", flat: false, side: null, rows: 1, done: 0, repeats: 0, repeat_rows: 1, row_in_repeat: 1, line: null, stitches: null, start_stitches: null, shaping: null,
    measure: { text: segment.measure_text, amount, unit, estimate: null, so_far: null }, reached_at: null, reached_count: null, open: true, past_estimate: false, match: null, current: true, sort_order: 1, from_row: 1, to_row: 1, numbering: "counted" }] };
  return screen({ total: 1, plain: [step("f", 0, text)], segments: [segment], sections: facts });
};
const said = (view) => ({ cue: `${K.counterModel(view).cue.title} · ${K.counterModel(view).cue.text ?? ""}`, pattern: P.patternModel(view).sections.flatMap((section) => section.text).join(" ") });
await test("P6 · 8 in changed to 10 in, or to 25 cm: the counter's cue and Pattern say the new length and keep the words", () => {
  for (const [amount, unit, shows] of [[10, "in", "10 in"], [25, "cm", "25 cm"]]) {
    const out = said(foot(amount, unit));
    assert.ok(out.cue.startsWith(`Measure ${shows} · `), out.cue);
    assert.match(out.cue, /from back of heel/i);
    assert.match(out.pattern, new RegExp(`Go until it measures ${shows} from back of heel\\.`));
    assert.doesNotMatch(`${out.cue} ${out.pattern}`, /8 in/);
  }
  assert.ok(said(foot(12, "in", "Check: long enough?")).cue.startsWith("Measure 12 in · "), "words with no number in them");
});
await test("P6-kept · no saved length, or the same one as the words: as written", () => {
  assert.ok(said(foot(null, null)).cue.startsWith("Measure 8 in · "));
  assert.ok(said(foot(8, "in")).cue.startsWith("Measure 8 in · "));
  assert.ok(said(foot(2.5, "in", "Check: cuff 2 1/2 in long?")).cue.startsWith("Measure 2 1/2 in long"));
  assert.ok(said(foot(2, "in", "Check: cuff 2 1/2 in long?")).cue.startsWith("Measure 2 1/2 in long"), "Convert read the 2; nothing was changed");
});

// Readers of the step's words that are not the measured cue: a switched-back list, Undo Mark reached, the reach preview.
await test("P6-listed · a section switched back to listed rounds says the saved length on the step and on Undo Mark reached", () => {
  const input = { total: 2, items: [done(1, 0), row(2, 1)], plain: [step("f", 2, "Check: foot 8 in from back of heel?")],
    segments: [fixed("Foot", 1, 2, { measure_text: "foot 8 in from back of heel", measure_amount: 10, measure_unit: "in" })],
    measure_checks: [{ segment_id: "Foot", item_id: "f", text: "Check: foot 8 in from back of heel?" }],
    counter_changes: [{ id: "c", kind: "mark_reached", part_id: "p1", section_key: "s:Foot", check_text: "Check: foot 8 in from back of heel?", created_at: AT }] };
  const view = screen(input);
  assert.deepEqual(view.checks.map((check) => check.text), ["Check: foot 10 in from back of heel?"]);
  assert.equal(view.counter_undo.mark_reached.check_text, "Check: foot 10 in from back of heel?");
  // A line edited on the project page since says its own number.
  assert.deepEqual(screen({ ...input, plain: [step("f", 2, "Check: foot 9 in now?")] }).checks.map((check) => check.text), ["Check: foot 9 in now?"]);
});
/** A client whose tables answer by name; every call is kept. */
function fakeClient(tables, rpcs, calls = []) {
  const from = (table) => {
    const query = { table, filters: {}, op: "select" };
    const chain = new Proxy({}, { get(_, name) {
      if (name === "then") return (resolve, reject) => Promise.resolve().then(() => { calls.push(query); return tables(query); }).then(resolve, reject);
      if (name === "single" || name === "maybeSingle") return () => Promise.resolve().then(() => { calls.push(query); const out = tables(query); return { ...out, data: Array.isArray(out.data) ? out.data[0] ?? null : out.data }; });
      return (...args) => {
        if (name === "update" || name === "insert" || name === "delete") { query.op = name; query.values = args[0]; }
        else if (name === "eq" || name === "in" || name === "is") query.filters[`${name}:${args[0]}`] = args[1];
        return chain;
      };
    } });
    return chain;
  };
  return { from, rpc: async (name, args) => { calls.push({ rpc: name, args }); return rpcs(name, args); }, calls };
}
const USER = "00000000-0000-4000-8000-000000000001", PROJECT = "00000000-0000-4000-8000-000000000002", PART = "00000000-0000-4000-8000-000000000003", SEG = "00000000-0000-4000-8000-000000000004", ITEM = "00000000-0000-4000-8000-000000000005";
await test("P6-preview · Mark reached's preview names the step with the saved length", async () => {
  const client = fakeClient(({ table }) => ({ data: table === "craft_segments" ? [{ id: SEG, measure_text: "foot 8 in", measure_amount: 10, measure_unit: "in" }]
    : table === "craft_conversions" ? [{ segment_id: SEG, check_item: { id: ITEM, text: "Check: foot 8 in?" } }] : [{ id: PART, project_id: PROJECT }], error: null }),
  () => ({ data: { offered: true, part_id: PART, section: { segment_id: SEG, name: "Foot" }, check: { id: ITEM, text: "Check: foot 8 in?" } }, error: null }));
  const out = await writeReach(client, USER, PROJECT, { action: "preview", part_id: PART });
  assert.equal(out.result.check.text, "Check: foot 10 in?");
});

// ── Point 2: Undo only for what this Save wrote ──────────────────────────────
const structure = (over = {}) => ({ row_word: "round", flat: false, start_side: null, kind: "measured", measure_text: "from cast on", measure_amount: 7, measure_unit: "in", estimate_repeats: null, repeat_rows: 1,
  start_stitches: 60, lines: [{ words: "Knit", stitch_type: null, stitch_change: 0 }], steps: [], ...over });
const read = (s, fingerprint, doneCount = 0, reached = null) => ({ segment_id: "section", part_id: "piece", part_name: "Sleeve", name: "Cuff", structure: structuredClone(s), fingerprint,
  facts: { done: doneCount, rows: doneCount, reached_at: reached, reached_count: reached ? doneCount : null }, part_stitches: 60, carried_side: null });
const editor = (props) => drive("src/components/craft/CraftEdit.tsx", "EditSection", { segmentId: "section", projectId: "project", projectName: "Synthetic", partCount: 1, onClose() {}, onSaved() {}, ...props });
const mine = structure({ measure_amount: 8 });
const saveThen = async (afterRead) => {
  let token = "not called";
  const h = editor({ initial: { read: read(structure(), "base"), draft: mine, view: { name: "preview" } }, onSaved: (value) => { token = value; },
    send: async (_, body) => (body.action === "commit" ? { ok: true, status: 200, body: { result: { after: mine, facts: { done: 0 } } } } : { ok: true, status: 200, body: { result: afterRead } }) });
  h.click("Save"); await h.flush();
  return token;
};
await test("P2 · another screen's edit between Save and the read after it is never taken for ours: saved, without Undo", async () => {
  assert.equal(await saveThen(read(structure({ measure_amount: 8, measure_text: "another screen's words" }), "theirs")), null);
  assert.equal(await saveThen(read(mine, "counted", 1)), null, "a round counted in that moment");
});
await test("P2-own · what Save wrote and nothing else: Undo is offered", async () => {
  assert.deepEqual(await saveThen(read(mine, "ours")), { segmentId: "section", before: structure(), fingerprint: "ours", done: 0 });
});

// ── Point 3: a draft made before "reached" can't save numbers ────────────────
const draft = structure({ measure_amount: 8, measure_text: "from the cuff edge", repeat_rows: 2, lines: [{ words: "K2", stitch_type: null, stitch_change: 0 }, { words: "Purl", stitch_type: null, stitch_change: 0 }] });
await test("P3 · reached while the preview was open: the draft keeps only its words, says what was left out, and saves only words", async () => {
  const reached = read(structure(), "reached", 4, AT);
  const commits = [];
  const h = editor({ initial: { read: read(structure(), "fresh", 4), draft, view: { name: "preview" } }, send: async (_, body) => {
    if (body.action === "commit") { commits.push(body); return commits.length === 1 ? { ok: false, status: 409, body: { reason: "stale" } } : { ok: true, status: 200, body: { result: {} } }; }
    return { ok: true, status: 200, body: { result: body.action === "read" ? reached : { fingerprint: "reached" } } };
  } });
  h.click("Save"); await h.flush();
  assert.match(h.text + wordsOfTree(h.tree), /marked reached/);
  assert.match(h.text + wordsOfTree(h.tree), /Not kept: .*length/i);
  // Whichever view it lands on, on to the preview and Save.
  h.click(h.button("Preview mine") ? "Preview mine" : "Preview"); await h.flush();
  h.click("Save"); await h.flush();
  const changes = commits.at(-1).changes;
  assert.deepEqual(Object.keys(changes).sort(), ["lines", "measure_text"]);
  assert.deepEqual(changes.lines, [{ words: "K2", stitch_type: null, stitch_change: 0 }]);
});
/** The words of a driven tree, the nested components' string props too (the error line, headings). */
function wordsOfTree(node, out = []) {
  if (typeof node === "string" || typeof node === "number") out.push(String(node));
  else if (Array.isArray(node)) node.forEach((child) => wordsOfTree(child, out));
  else if (node?.props) for (const value of Object.values(node.props)) wordsOfTree(value, out);
  return out.join(" ");
}
await test("P3-preview · a reached section read with a draft that changes numbers is refused at Preview and at Save", async () => {
  for (const view of [{ name: "edit" }, { name: "preview" }]) {
    const sent = [];
    const h = editor({ initial: { read: read(structure(), "reached", 4, AT), draft, view }, send: async (_, body) => { sent.push(body); return { ok: true, status: 200, body: { result: { fingerprint: "reached" } } }; } });
    h.click(view.name === "edit" ? "Preview" : "Save"); await h.flush();
    assert.deepEqual(sent, [], "nothing sent with numbers in it");
    assert.match(wordsOfTree(h.tree), /only its words can change/);
  }
});

// ── Point 4: a round counted while a preview is open ─────────────────────────
await test("P4-editor · Save and Undo send the count their preview was drawn from", async () => {
  const sent = [];
  const send = async (_, body) => { sent.push(body); return { ok: true, status: 200, body: { result: body.action === "read" ? read(mine, "base", 5) : body.action === "preview" ? { fingerprint: "base" } : {} } }; };
  const h = editor({ initial: { read: read(structure(), "base", 4), draft: mine, view: { name: "preview" } }, send });
  h.click("Save"); await h.flush();
  assert.equal(sent.find((body) => body.action === "commit").done, 4);
  sent.length = 0;
  const u = editor({ undo: { segmentId: "section", before: structure(), fingerprint: "base", done: 5 }, send });
  await u.flush(); u.click("Undo changes"); await u.flush();
  assert.equal(sent.find((body) => body.action === "commit").done, 5);
});
await test("P4-route · the commit reads the count again and refuses when a round was counted since the preview", async () => {
  const run = async (now, sent) => {
    const client = fakeClient(() => ({ data: { id: SEG, part_id: PART, project_id: PROJECT }, error: null }),
      (name, args) => ({ data: args.p_action === "read" ? { status: "ok", facts: { done: now } } : { status: "ok" }, error: null }));
    try { await writeSection(client, USER, PROJECT, { action: "commit", segment_id: SEG, changes: { measure_amount: 8 }, fingerprint: "a".repeat(64), done: sent }); return { client }; }
    catch (error) { return { client, error }; }
  };
  const commits = (client) => client.calls.filter((call) => call.args?.p_action === "commit").length;
  const stale = await run(5, 4);
  assert.deepEqual([stale.error?.status, stale.error?.reason, commits(stale.client)], [409, "stale", 0]);
  assert.match(stale.error.message, /count changed/);
  const same = await run(4, 4);
  assert.equal(commits(same.client), 1);
});

// ── Point 5: the app-side tick ───────────────────────────────────────────────
const OTHER = "00000000-0000-4000-8000-000000000006";
function ticking({ items, checkTask = false, rows = [] }) {
  return fakeClient(({ table, op, filters }) => {
    if (table === "craft_projects") return { data: { project_id: PROJECT }, error: null };
    if (table === "craft_parts") return { data: [{ id: PART }], error: null };
    if (table === "craft_segments") return { data: filters["eq:close_check"] ? (checkTask ? [{ task_id: "band" }] : []) : [{ task_id: "band" }], error: null };
    if (op === "update") return { data: (filters["in:id"] ?? []).map((id) => ({ id })), error: null };
    if (table === "task_checklist_items") return { data: filters["in:craft_part_id"] ? rows : items, error: null };
    return { data: null, error: { code: "TEST", message: "the screen is not read back in this test" } };
  }, (name, args) => ({ data: args.p_item_ids.some((id) => items.some((item) => item.id === id)) ? { status: "stale", not_checks: args.p_item_ids.filter((id) => items.some((item) => item.id === id)) } : { status: "ok", ticked: args.p_item_ids }, error: null }));
}
const tick = async (client, ids) => { try { await writeCheck(client, USER, PROJECT, { item_ids: ids }); } catch (error) { return error; } return null; };
const updates = (client) => client.calls.filter((call) => call.op === "update");
await test("P5 · a reserved “Count …” item on a count-check section is refused, and nothing is ticked", async () => {
  const client = ticking({ items: [{ id: ITEM, task_id: "band", text: "Count the stitches" }], checkTask: true });
  assert.ok(await tick(client, [ITEM, OTHER]), "the save is refused");
  assert.equal(updates(client).length, 0);
  assert.deepEqual(client.calls.filter((call) => call.rpc).map((call) => call.args.p_item_ids), [[ITEM, OTHER]], "the other ids were not saved on their own");
});
await test("P5-guard · the write itself takes only a plain step on the tasks it checked", async () => {
  const client = ticking({ items: [{ id: ITEM, task_id: "band", text: "Cast on 60" }] });
  // The view read after the write is not part of this test.
  await tick(client, [ITEM]);
  const [update] = updates(client);
  assert.deepEqual([update.filters["is:craft_part_id"], update.filters["in:task_id"], update.filters["in:id"]], [null, ["band"], [ITEM]]);
});

// ── Point 8: Save from Pattern on a phone ────────────────────────────────────
globalThis.Element ??= class Element {};
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
/** A tap on something that does something (or not), as the screen's capture handler sees it. */
const tapOn = ({ does = true, notice = false } = {}) => ({ target: Object.assign(new globalThis.Element(), { closest: (selector) => {
  if (selector === ".ck-announce") return notice ? {} : null;
  return does ? { closest: (inner) => (inner === ".ck-announce" && notice ? {} : null) } : null;
} }) });
const named = (screenTree, name) => screenTree.find((node) => typeof node.type === "function" && node.type.name === name)[0];
function savedFromPattern() {
  const view = screen({ items: [row(1, 1)], plain: [], segments: [fixed("Cuff", 1, 1)] });
  const h = drive("src/components/craft/CraftScreen.tsx", "CraftScreen", { view }, { effects: false });
  const details = () => named(h, "CraftDetails"), counter = () => named(h, "CraftCounter");
  details().props.on.editSection("Cuff"); h.paint();
  details().props.editing.props.onSaved({ segmentId: "Cuff", before: structure(), fingerprint: "f", done: 0 }); h.paint();
  const main = () => h.tree;
  return { h, details, counter, main, tap: (event) => { main().props.onClickCapture?.(event); h.paint(); } };
}
await test("P8 · “Section saved · Undo” is said on the Pattern pane too, and stays until the next tap that does something", () => {
  const s = savedFromPattern();
  const notice = s.details().props.notice;
  assert.deepEqual([notice?.text, notice?.button?.label, notice?.sticky], ["Section saved", "Undo", true]);
  assert.equal(s.counter().props.notice.text, "Section saved");
  s.tap(tapOn({ does: false }));
  s.tap(tapOn({ notice: true }));
  assert.equal(s.details().props.notice?.text, "Section saved", "scrolling, reading and its own buttons leave it");
  s.tap(tapOn());
  assert.deepEqual([s.details().props.notice, s.counter().props.notice], [null, null]);
});
const { CraftDetails } = await import("../src/components/craft/CraftDetails.tsx");
const details = (view, extra = {}) => renderToStaticMarkup(createElement(CraftDetails, { view, busy: null, hidden: false, tab: "pattern", on: { close() {}, tab() {}, checks() {}, addNote() {}, deleteNote() {}, editSection() {} },
  ravelryLink: null, ravelryOpen: false, lastSend: null, offline: false, send: async () => ({ ok: false }), ...extra }));
await test("P8-pane · the pane's copy has Undo and Dismiss, and two screens side by side don't show it twice", () => {
  const view = screen({ items: [row(1, 1)], plain: [], segments: [fixed("Cuff", 1, 1)] });
  const html = details(view, { notice: { id: 1, text: "Section saved", sticky: true, button: { label: "Undo", onClick() {} } }, onDismiss() {} });
  assert.match(html, /<div class="ck-announce ck-pane-note" role="status"><span>Section saved<\/span><button type="button">Undo<\/button><button type="button" aria-label="Dismiss">/);
  const css = readFileSync(new URL("../src/components/craft/craft-counter.css", import.meta.url), "utf8");
  const { CRAFT_TWO_COLUMN_QUERY } = { CRAFT_TWO_COLUMN_QUERY: "(min-width: 600px), (horizontal-viewport-segments: 2)" };
  assert.ok(css.includes(`@media ${CRAFT_TWO_COLUMN_QUERY} { .ck-pane-note { display: none; } }`));
});

// ── Point 9 ──────────────────────────────────────────────────────────────────
const listedRead = (doneCount, rows) => ({ ...read(structure({ kind: "fixed", lines: [], measure_text: null, measure_amount: null, measure_unit: null }), "base"), facts: { done: doneCount, rows, reached_at: null, reached_count: null } });
await test("P9a · “Count repeats instead (Convert)” only on a listed section Convert can take", async () => {
  for (const offered of [false, true]) {
    const sent = [];
    const h = editor({ segmentId: "section", onConvert() {}, send: async (kind, body) => { sent.push([kind, body.action]); return { ok: true, status: 200, body: { result: kind === "convert" ? { sections: [{ segment_id: "section", offered }, { segment_id: "other", offered: true }] } : listedRead(3, 24) } }; } });
    await h.flush();
    assert.equal(h.find((node) => node.type === "button" && /Count repeats instead/.test(textOf(node.props.children))).length, offered ? 1 : 0, `offered ${offered}`);
    assert.ok(sent.some(([kind]) => kind === "convert"));
  }
});
const ssr = (initial, props = {}) => wordsOf(renderToStaticMarkup(createElement(EditSection, { segmentId: "section", projectId: "p", projectName: "Made-up", partCount: 1, send: async () => ({ ok: false }), onClose() {}, onSaved() {}, initial, ...props })));
await test("P9b · the preview's sentences: one round stays, and an Undo preview names its own button", () => {
  const one = ssr({ read: read(structure(), "base", 1), draft: mine, view: { name: "preview" } });
  assert.match(one, /The 1 round you finished stays counted\./);
  assert.doesNotMatch(one, /All 1 round/);
  const undo = ssr({ read: read(mine, "base", 2), draft: structure(), view: { name: "preview" } }, { undo: { segmentId: "section", before: structure(), fingerprint: "base", done: 2 } });
  assert.match(undo, /Nothing changes until you tap Undo changes\./);
  assert.doesNotMatch(undo, /until you save/);
  const html = details(screen({ items: [row(1, 1)], plain: [], segments: [fixed("Cuff", 1, 1)] }));
  assert.match(html, /aria-label="Edit section: Cuff"/);
  assert.doesNotMatch(html, />: Cuff</);
});
await test("P9c · a due step of another piece says its piece in the cue", () => {
  const view = C.buildCraftView({ project: { id: "project", name: "Made-up", tags: [] }, craft_project: { craft: "knit", gear: null, active_part_id: "p2" },
    parts: ["p1", "p2"].map((id, i) => ({ id, name: ["Left sleeve", "Right sleeve"][i], total_rows: 2, row_word: "round", sort_order: i, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 40, row_numbering: "straight" })),
    items: [done(1, 1), done(2, 2), row(1, 4, { id: "x1", craft_part_id: "p2" })], segments: [], task_titles: [], plain_items: [step("b", 3, "Bind off")], sessions: [], session_items: [], sitting_details: [], timer: null, server_now: AT });
  assert.deepEqual(view.due_checks.map((check) => check.other_part), [true]);
  assert.equal(K.counterModel(view).cue.text, "Bind off (Left sleeve)");
});
await test("P9-next-piece · the next piece's step before its measured start is coming up near the end of this one", () => {
  const view = C.buildCraftView({ project: { id: "project", name: "Made-up", tags: [] }, craft_project: { craft: "knit", gear: null, active_part_id: "p1" },
    parts: ["p1", "p2"].map((id, i) => ({ id, name: ["Body", "Sleeve"][i], total_rows: 2, row_word: "round", sort_order: i, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 40, row_numbering: "straight" })),
    items: [row(1, 1), row(2, 2)], segments: [seg("arm", 1, 1, { part_id: "p2", task_id: "s" })], task_titles: [], plain_items: [step("c", 0, "Cast on 40", false, "s"), step("m", 1, "Check: sleeve 18 in long?", false, "s")],
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: AT });
  assert.ok(view.upcoming_checks.some((check) => check.text === "Cast on 40"));
});
await test("P9d · setup's Create button and back link are at least 44 px", () => {
  const css = readFileSync(new URL("../src/components/craft/craft-setup.css", import.meta.url), "utf8");
  assert.match(css, /\.craft-setup \.craft-header a, \.craft-setup \.craft-setup-section :is\(button, a\) \{[^}]*min-height: 44px; min-width: 44px;/);
});
await test("P-setup · nothing left to offer (converted on another screen) goes on to the counter", () => {
  let went = 0;
  drive("src/components/craft/CraftSetupOffer.tsx", "CraftSetupOffer", { projectId: "p", projectName: "x", plan: { sections: [] }, onDone() { went += 1; } });
  assert.equal(went, 1);
});

summary("Craft edit, fix round 2");
