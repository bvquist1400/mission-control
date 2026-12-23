#!/usr/bin/env node
// Craft slice 1 Part B (084), offline: the view's open-until-reached rule (a measured section is never finished), the
// screen's words for a measured section (repeats completed, the line in the repeat, the next shaping, past the estimate),
// Fix count by section, the ⋯ menu (Change total gone; Convert and Switch back there), Row done's one-time key and place,
// Ravelry under 100 while a section is open, and the Clay-only CSS. No network, no database: the database half is
// test-craft-slice1-app-db.mjs. 084's new module loads softly, so on b07837d each test fails on its own.
import { counter, menuLines } from "./fixtures/craft/counter-html.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildCraftView, buildCraftProjectList } from "../src/lib/craft.ts";
import { ravelryProgress } from "../src/lib/ravelry/progress.ts";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e.message); }
}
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
const M = await import("../src/lib/craft/measured.ts").catch((e) => { console.error(`(not loaded: measured.ts: ${e.message.split("\n")[0]})`); return {}; });
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const Sheets = await import("../src/components/craft/CraftSheets.tsx");
const src = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const render = (view) => renderToStaticMarkup(createElement(CraftScreen, { view }));


/**
 * Mitten 1 after Convert: Cuff 1–10 and Thumb gusset 11–27 ticked; Hand 28–48 measured (estimate 21), `handTicked`
 * rounds saved and ticked (no unticked one: the place is the next free number); Top decreases 49–54.
 */
function converted({ handTicked = 15, reached = false, repeatRows = 1, estimate = 21 } = {}) {
  const items = [];
  const row = (r, task, text, done) => items.push({ id: `r${r}`, craft_part_id: "m1", craft_row: r, task_id: task, text, is_done: done, completed_at: done ? "2026-12-10T23:00:00Z" : null, units: 36 });
  for (let r = 1; r <= 10; r++) row(r, "cuff", `Rnd ${r} · k1, p1 rib`, true);
  for (let r = 11; r <= 27; r++) row(r, "gus", `Rnd ${r - 10} · gusset`, true);
  for (let n = 1; n <= handTicked; n++) row(27 + n, "hand", `Rnd ${n} · knit`, true);
  for (let r = 49; r <= 54; r++) row(r, "top", `Rnd ${r - 48} · k2tog around the markers`, false);
  const seg = (id, name, from_row, to_row, sort_order, extra = {}) => ({ id, part_id: "m1", task_id: id, name, from_row, to_row, sort_order, close_check: false, kind: "fixed", ...extra });
  return {
    project: { id: "project", name: "Fake Mittens" },
    craft_project: { craft: "knit", gear: null, active_part_id: "m1" },
    parts: [{ id: "m1", name: "Mitten 1", total_rows: 54, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 36, row_numbering: "straight" }],
    items, segments: [seg("cuff", "Cuff", 1, 10, 0), seg("gus", "Thumb gusset", 11, 27, 1),
      seg("hand", "Hand", 28, 48, 2, { kind: "measured", reached_at: reached ? "2026-12-19T17:00:00Z" : null, reached_count: reached ? handTicked : null, estimate_repeats: estimate, repeat_rows: repeatRows, measure_text: "hand 3 in above the thumb gap" }),
      seg("top", "Top decreases", 49, 54, 3)],
    plain_items: [{ id: "check", task_id: "hand", text: "Check: hand 3 in above the thumb gap?", is_done: reached, sort_order: 100 }],
    task_titles: [["cuff", "Mitten 1 · Cuff"], ["gus", "Mitten 1 · Thumb gusset"], ["hand", "Mitten 1 · Hand"], ["top", "Mitten 1 · Top decreases"]].map(([id, title]) => ({ id, title })),
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-19T18:00:00Z",
  };
}
/**
 * A hat with nothing left but its open measured body (everything saved is ticked). As Convert leaves it, the section
 * keeps room for its next round (its range and the total run one past its last saved round).
 */
function hat({ reached = false } = {}) {
  const v = converted({ handTicked: 21, reached });
  v.items = v.items.filter((item) => item.task_id !== "top");
  v.segments = v.segments.filter((segment) => segment.id !== "top").map((segment) => (segment.id === "hand" ? { ...segment, to_row: 49 } : segment));
  v.parts[0].total_rows = 49;
  return v;
}

await test("Open until reached (view): a measured section with every saved round ticked is current at its next free number, never finished; Parts and the project list say so", () => {
  const v = buildCraftView(hat());
  assert.deepEqual([v.active_part.finished, v.active_part.current_row, v.active_part.virtual], [false, 49, true]);
  assert.equal(v.active_part.row_label, "Hand · Repeats completed 21");
  assert.deepEqual(v.active_part.measure && [v.active_part.measure.repeats, v.active_part.measure.past_estimate], [21, true]);
  assert.deepEqual(v.place, { section_key: "s:hand", done: 21 });
  assert.equal(v.parts[0].finished, false);
  assert.deepEqual(v.active_part.open_sections.map((s) => [s.name, s.left, s.unsaved]), [["Hand", 1, 1]], "at least 1 round left");
  const list = buildCraftProjectList({ craft_projects: [{ project_id: "project", craft: "knit", active_part_id: "m1" }], projects: [{ id: "project", name: "Fake Mittens" }],
    parts: hat().parts.map((part) => ({ ...part, project_id: "project" })), items: hat().items, segments: hat().segments });
  assert.equal(list[0].progress, "Hand · repeats completed 21");
  // Reached: finished.
  const done = buildCraftView(hat({ reached: true }));
  assert.equal(done.parts[0].finished, true);
});

await test("Open until reached (the measuring step): while the section is open its step is the Mark reached cue, never a card to tick by hand (no 'After the last round', no Check: in Next rows); a note step on the same task still shows", () => {
  const input = hat();
  input.plain_items = [{ id: "check", task_id: "hand", text: "Check: hand 3 in above the thumb gap?", is_done: false, sort_order: 100 },
    { id: "note", task_id: "hand", text: "Thumb: put 13 sts on waste yarn", is_done: false, sort_order: 101 }];
  const v = buildCraftView(input);
  assert.deepEqual(v.checks.map((check) => check.id), ["note"], JSON.stringify(v.checks));
  assert.equal([...v.after_last_checks, ...v.due_checks, ...v.earlier_checks, ...v.upcoming_checks].some((check) => check.id === "check"), false);
  const html = text(render(v));
  assert.doesNotMatch(html, /Check: hand 3 in/);
  assert.match(html, /Measure 3 in Above the thumb gap/);
  // A listed (pre-084) section keeps its step as before.
  const listed = hat();
  listed.segments = listed.segments.map((segment) => (segment.id === "hand" ? { ...segment, kind: "fixed", estimate_repeats: null } : segment));
  listed.plain_items = input.plain_items;
  assert.deepEqual(buildCraftView(listed).checks.map((check) => check.id).sort(), ["check", "note"]);
  assert.equal(M.isMeasureStepText("Check: hand 3 in above the thumb gap?"), true);
  assert.equal(M.isMeasureStepText("Thumb: put 13 sts on waste yarn"), false);
  assert.equal(M.isMeasureStepText("Change to 4 mm needles"), false);
});

await test("Open until reached (Pace, shared time): with a measured section still open, the shared finish date reads 'At least' too; unchanged otherwise", async () => {
  const shared = await import("../src/lib/craft/shared.ts");
  const time = { counted: 2, today: "2026-12-01", projects: [{ project_id: "p", needed: 5, state: "fits", finish: "2026-12-22", due: "2026-12-30" }] };
  const facts = [{ key: "finish", label: "Finish", strong: "At least Fri, Dec 18", small: "Open until it measures." }];
  const [open, openShared] = shared.finishFactWithShared(facts, time, "p", true);
  assert.equal(open.strong, "At least Fri, Dec 18 at this project's pace");
  assert.deepEqual([open.small, openShared.label, openShared.strong], ["Open until it measures.", "With time shared", "At least Tue, Dec 22"]);
  const listed = shared.finishFactWithShared([{ ...facts[0], strong: "About Fri, Dec 18", small: "" }], time, "p")[1];
  assert.equal(listed.strong, "About Tue, Dec 22");
  const src = readFileSync(new URL("../src/components/craft/CraftPace.tsx", import.meta.url), "utf8");
  assert.match(src, /open = Boolean\(estimate\.until_measures\?\.length\);[\s\S]*finishFactWithShared\(sheet\.facts, shared, projectId, open\)/);
});

await test("Open until reached (Ravelry): the open section's round still to come keeps the % under 100 and Finished off; reached, it is 100", () => {
  const open = ravelryProgress(buildCraftView(hat()));
  assert.equal(open.all_finished, false);
  assert.equal(open.percent, 97, "48 rounds of 49 (36 sts each)");
  assert.equal(ravelryProgress(buildCraftView(hat({ reached: true }))).percent, 100);
});

await test("A reached measured section's rows are never current, and the next section's own number follows", () => {
  const v = buildCraftView(converted({ reached: true }));
  assert.deepEqual([v.active_part.current_row, v.active_part.section.name, v.active_part.section.n, v.active_part.measure], [49, "Top decreases", 1, null]);
  assert.equal(v.active_part.row_label, "Top decreases · Round 1 of 6");
});

await test("Today's screen, measured: 'Repeats completed' and the count, no 'of'; the measuring cue with Mark reached; nothing upcoming from the next section", () => {
  const c = counter(render(buildCraftView(converted())));
  assert.deepEqual([c.eyebrow, c.number, c.of, c.bar], ["Repeats completed", "15", null, null]);
  assert.deepEqual(c.cue, { kind: "measure", title: "Measure 3 in", text: "Above the thumb gap", button: "Mark reached" });
  assert.doesNotMatch(JSON.stringify(c), /Top decreases/, "the next section isn't shown as upcoming");
  assert.deepEqual([c.primary, c.minusOff, c.plusOff], ["Next round", false, false]);
});

await test("The line in the repeat and the next shaping show only when the section has them (exact words)", () => {
  const facts = { name: "Sleeve", row_word: "round", repeat_rows: 2, line: { of: 2, line: 2, words: "purl" }, side: "ws",
    shaping: { done: 3, total: 10, current: false, next_in: 5, remaining: 7, next_round: 32, next_words: "dec 1 each side", next_change: -2, next_number: 4, final_stitches: 40 }, stitches: 54 };
  assert.equal(M.lineInRepeatText(facts, "row"), "Row 2 of 2");
  assert.equal(M.lineInRepeatText({ ...facts, repeat_rows: 1 }, "row"), null);
  assert.equal(M.sideText("ws"), "Wrong side");
  assert.equal(M.shapingText(facts, "round"), "Next decrease on round 32 (in 5) · Decrease 4 of 10 · 54 stitches");
  assert.equal(M.shapingText({ ...facts, shaping: { ...facts.shaping, current: true } }, "round"), "Round 32 · Decrease round · Decrease 4 of 10 · 54 → 52 stitches");
  assert.equal(M.shapingText({ ...facts, shaping: null }, "round"), null);
  // On the screen: a 2-round repeat on its 2nd round, flat, shaping.
  const input = converted({ handTicked: 15, repeatRows: 2 });
  input.sections = { part_id: "m1", open: true, position: { part_id: "m1", current_row: 43, section_key: "s:hand", done: 15, kind: "measured", virtual: true }, sections: [{ segment_id: "hand", section_key: "s:hand", ...facts, name: "Hand", kind: "measured", open: true }] };
  const v = buildCraftView(input);
  const c = counter(render(v));
  // Slice 2: the line, the side and the shaping are one line under the count; the stitches are with the needles.
  assert.equal(c.of, "Round 2 of 2 · Wrong side · Next decrease on round 32 (in 5) · Decrease 4 of 10");
  assert.equal(c.instruction, "Purl");
  assert.deepEqual(c.meta, ["54 stitches"]);
  const plain = JSON.stringify(counter(render(buildCraftView(converted()))));
  assert.doesNotMatch(plain, /of 2|decrease/i);
});

await test("Fix count is by section: its sentence names the section only, and the sheet keeps the counting-fix line", () => {
  assert.equal(M.fixCountSectionText("Hand", "measured", "round", 20, 35, 1), "Hand: 20 → 35 repeats. Other sections keep their numbering.");
  assert.equal(M.fixCountSectionText("Hand", "measured", "round", 15, 15, 1), "Hand stays at 15 repeats. Nothing to change.");
  const v = buildCraftView(converted());
  const html = text(renderToStaticMarkup(createElement(Sheets.FixCountSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }) })));
  assert.match(html, /A counting fix: nothing was ripped out, so speed is untouched\. Now on Hand · Repeats completed 15\./);
  assert.match(html, /Only Hand changes\. Other sections keep their numbering\./);
  assert.match(html, /Repeats completed in Hand/);
  assert.match(src("src/components/craft/CraftSheets.tsx"), /send\("row", \{ part_id: part\.id, mode: "correct", client_key: key, position: place, to_row: value \}\)/);
});

await test("Row done sends Next with a one-time key and the screen's place; Undo in a measured section is a correction by one", () => {
  const s = src("src/components/craft/CraftScreen.tsx");
  assert.match(s, /key = newIdempotencyKey\(\);[\s\S]{0,500}\{ part_id: partId, mode: "next", client_key: key, position: view\.place \}/);
  // Slice 2: the correction an Undo sends comes from the logged change (lib/craft/last-change.ts); its behaviour is in test:craft-slice2-app.
  assert.match(s, /request\.body\.mode === "correct" \? \{ \.\.\.request\.body, client_key: undoKey\(changeId\) \}/);
  assert.match(s, /ignored === "too_soon"/);
});

await test("The ⋯ menu: Change total is gone (Parts keeps the raise); Convert this project… is there, Switch back while a section is converted, and Undo added rounds… after a raise", () => {
  const view = buildCraftView(converted());
  const lines = (extra = {}) => menuLines(render({ ...view, ...extra }));
  assert.equal(lines().some((label) => /Change total/.test(label)), false);
  assert.ok(lines().includes("Convert this project…"));
  assert.equal(lines({ conversions_open: 0 }).includes("Switch back to listed rounds…"), false);
  assert.ok(lines({ conversions_open: 1 }).includes("Switch back to listed rounds…"));
  assert.equal(lines().includes("Undo added rounds…"), false);
  assert.ok(lines({ counter_undo: { ...view.counter_undo, raise: { id: "r", kind: "raise", part_id: "m1", created_at: "2026-12-19T17:00:00Z" } } }).includes("Undo added rounds…"));
  assert.match(src("src/components/craft/CraftSheets.tsx"), /Change total…/, "the Parts list keeps its Change total…");
});

await test("Refusals read in plain words (knitted since uses the server's own sentence)", () => {
  assert.equal(M.counterRefusalText({ reason: "knitted_since", message: "You've knitted 3 rounds of Top decreases since. Undo those first." }, "round", "reached"), "You've knitted 3 rounds of Top decreases since. Undo those first.");
  for (const reason of ["later_change", "ticked", "sat", "edited", "changed_since", "already_undone"]) assert.ok(M.counterRefusalText({ reason }, "round", "raise").length > 10, reason);
});

// ── Fix round 1, text that printed over other text (items 9–13): each fails on 1d90dd5 ──────────────────────────────────
/** Mitten 1 listed (not converted), on the Hand's last round: the next rows belong to Top decreases. */
function lastOfHand() {
  const v = converted({ handTicked: 20 });
  v.segments = v.segments.map((segment) => (segment.id === "hand" ? { ...segment, kind: "fixed", reached_at: null, reached_count: null, estimate_repeats: null, measure_text: null } : segment));
  v.items.push({ id: "r48", craft_part_id: "m1", craft_row: 48, task_id: "hand", text: "Rnd 21 · knit", is_done: false, completed_at: null, units: 36 });
  v.plain_items = [];
  return v;
}
const clay = () => src("src/components/craft/craft-clay.css");
/** The last rule in craft-clay.css (the one that wins) for a selector, as text. */
const lastRule = (css, selector) => {
  const at = css.lastIndexOf(selector);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

await test("S1R1 B9 a row of the next section names it on its own line above the row; the row's column says only \"Round 1\"", () => {
  const html = render(buildCraftView(lastOfHand()));
  const list = html.match(/<ol class="craft-next">([\s\S]*?)<\/ol>/)?.[0] ?? "";
  assert.match(list, /<li class="craft-next-row" data-section-start=""><b class="craft-then-sec">Top decreases<\/b><span>round 1<\/span><p>/);
  assert.match(list, /<\/li><li class="craft-next-row"><span>round 2<\/span><p>/, "the name shows once, above the section's first row");
  assert.doesNotMatch(list, /<span>[^<]*Top decreases[^<]*<\/span>/, "the section name is not in the short label column");
  const css = clay();
  assert.match(lastRule(css, ".craft-inside .craft-next li.craft-next-row {"), /grid-template-columns:\s*minmax\(64px,\s*max-content\)\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.craft-next-row > \.craft-then-sec\s*\{[^}]*grid-column:\s*1 \/ -1;[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere/);
});

await test("S1R1 B10 the way to Parts sits in the piece's own line (not over the name or the stitch count)", () => {
  const html = render(buildCraftView({ ...converted(), parts: [...converted().parts, { ...converted().parts[0], id: "m2", name: "Mitten 2", sort_order: 1 }] }));
  assert.match(html, /<div class="ck-section"><button type="button" aria-label="Mitten 1: pieces">Mitten 1<\/button>/, "the piece's name is the button");
  assert.ok(menuLines(html).includes("Pieces…"), "and the ⋯ menu has it");
});

await test("S1R1 B11 the Measure cue wraps: Mark reached drops under the words when the column is narrow", () => {
  const css = src("src/components/craft/craft-counter.css");
  const narrow = css.slice(css.indexOf("@media (max-width: 850px)"), css.indexOf("@media (min-width: 600px) and (max-width: 1050px)"));
  assert.match(narrow, /\.ck-cue \{[^}]*flex-wrap:\s*wrap/);
  assert.match(narrow, /\.ck-cue p \{ flex-basis: 100%; \}/);
  assert.match(css, /\.ck-cue b \{[^}]*overflow-wrap: anywhere;/);
});

await test("S1R1 B12 a long section name in Undo rows… and Ripped back wraps inside the sheet", () => {
  assert.match(lastRule(clay(), ".craft-choices label > span {"), /white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere/);
  assert.match(lastRule(clay(), ".craft-choices label {"), /flex-shrink:\s*0/, "a wrapped choice is never squeezed over the next one");
  assert.match(lastRule(clay(), ".craft-rowpick > label {"), /flex-wrap:\s*wrap/, "Ripped back's long hint drops under its label");
});

await test("S1R1 B13 Convert's two-line section name is the first line inside its box, so the box's border never crosses it", () => {
  assert.match(lastRule(clay(), ".craft-relabel-sec legend {"), /float:\s*left;\s*width:\s*100%/);
});

await test("CSS: the new pieces are in Clay's own files with Clay's tokens only", () => {
  const css = src("src/components/craft/craft-clay.css");
  for (const cls of ["craft-reach-ask", "craft-convert-move"]) assert.match(css, new RegExp(`\\.${cls}`));
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
  assert.deepEqual([...new Set([...css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]).filter((t) => !/^--(clay|font)-/.test(t)))], []);
  // Slice 2: the counter's own file; the app palette's names are only set there (to Clay's) for the older pieces inside it.
  const counterCss = src("src/components/craft/craft-counter.css");
  assert.doesNotMatch(counterCss, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
  assert.deepEqual([...new Set([...counterCss.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]).filter((t) => !/^--(clay|font|ck)-/.test(t)))], []);
  const paceCss = src("src/components/craft/craft-pace.css");
  assert.doesNotMatch(paceCss, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(|!important/i);
  assert.deepEqual([...new Set([...paceCss.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]).filter((t) => !/^--(clay|ck)-/.test(t)))], ["--tone"]);
  for (const size of paceCss.matchAll(/font(?:-size)?:[^;]*?(\d+)px/g)) assert.ok(Number(size[1]) >= 12, `type floor: ${size[0]}`);
});


// ── Polish round 2 (S1R2) ───────────────────────────────────────────────────────────────────────────────────────
/** The sleeve of rule 1b's table (60 sts, decrease rounds 8 16 24 32 40 48 then 54 60 66 72, −2 each) after `done` rounds, as craft_sections reads it. */
function sleeveFacts(done) {
  const rounds = [8, 16, 24, 32, 40, 48, 54, 60, 66, 72];
  const before = rounds.filter((r) => r <= done).length, next = rounds.find((r) => r > done) ?? null;
  const facts = { segment_id: "sl", section_key: "s:sl", name: "Sleeve", kind: "measured", open: true, row_word: "round", repeat_rows: 1, row_in_repeat: 1, repeats: done, done,
    line: { line: 1, of: 1, words: "Knit around", stitch_type: null, stitch_change: 0 }, side: null, stitches: 60 - 2 * before, start_stitches: 60,
    shaping: { done: before, total: 10, remaining: 10 - before, next_round: next, next_in: next === null ? null : next - done, next_number: next === null ? null : before + 1, current: next === done + 1,
      next_words: next === null ? null : "k1, k2tog, knit to last 3, ssk, k1", next_change: next === null ? null : -2, final_stitches: 40 },
    measure: { text: "sleeve 18 in from the cuff", amount: 18, unit: "in", estimate: 72, so_far: null }, reached_at: null, reached_count: null, past_estimate: done >= 72, match: null,
    current: true, sort_order: 1, from_row: 5, to_row: 124, numbering: "counted", flat: false, side_start: null, rows: done };
  return facts;
}
function sleeveView(done) {
  const facts = sleeveFacts(done);
  const items = [];
  for (let r = 1; r <= 4; r++) items.push({ id: `c${r}`, craft_part_id: "sl", craft_row: r, task_id: "cuff", text: `Rnd ${r} · k2, p2`, is_done: true, completed_at: "2026-12-10T23:00:00Z", units: 60 });
  for (let n = 1; n <= done; n++) items.push({ id: `s${n}`, craft_part_id: "sl", craft_row: 4 + n, task_id: "sleeve", text: `Rnd ${n} · knit`, is_done: true, completed_at: "2026-12-10T23:00:00Z", units: 60 });
  const seg = (id, name, from_row, to_row, sort_order, extra = {}) => ({ id, part_id: "sl", task_id: id, name, from_row, to_row, sort_order, close_check: false, kind: "fixed", ...extra });
  return buildCraftView({
    project: { id: "project", name: "Fake Sleeve" }, craft_project: { craft: "knit", gear: null, active_part_id: "sl" },
    parts: [{ id: "sl", name: "Fake Sleeve", total_rows: 124, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 60, row_numbering: "straight" }],
    items, segments: [seg("cuff", "Cuff", 1, 4, 0), seg("sl", "Sleeve", 5, 124, 1, { kind: "measured", estimate_repeats: 72, repeat_rows: 1, measure_text: "sleeve 18 in from the cuff" })],
    plain_items: [{ id: "check", task_id: "sleeve", text: "Check: sleeve 18 in from the cuff?", is_done: false, sort_order: 100 }],
    task_titles: [{ id: "cuff", title: "Fake Sleeve · Cuff" }, { id: "sleeve", title: "Fake Sleeve · Sleeve" }],
    sections: { part_id: "sl", open: true, position: { part_id: "sl", current_row: 5 + done, section_key: "s:sl", done, kind: "measured", virtual: true }, sections: [facts] },
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-19T18:00:00Z",
  });
}

await test("S1R2 8 (Astra) the sleeve's table on the counter: 0, 27, 31 (decrease due: its instruction, 54 → 52), 32 (ordinary again, next decrease on round 40), 72 and 75; the stitch count shows once", () => {
  const at = (done) => counter(render(sleeveView(done)));
  const row = (done) => { const c = at(done); return [c.number, c.instruction, c.of, c.meta[0]]; };
  assert.deepEqual(row(0), ["0", "Knit around", "Next decrease on round 8 (in 8) · Decrease 1 of 10", "60 stitches"]);
  assert.deepEqual(row(27), ["27", "Knit around", "Next decrease on round 32 (in 5) · Decrease 4 of 10", "54 stitches"]);
  assert.deepEqual(row(31), ["31", "K1, k2tog, knit to last 3, ssk, k1", "Decrease round · Decrease 4 of 10", "54 → 52 stitches"]);
  assert.deepEqual(row(32), ["32", "Knit around", "Next decrease on round 40 (in 8) · Decrease 5 of 10", "52 stitches"]);
  assert.match(at(72).of, /Shaping done · 10 of 10/);
  assert.deepEqual([at(72).meta[0], at(72).cue.title, at(72).instruction], ["40 stitches", "Measure 18 in", "Knit around"]);
  assert.deepEqual([at(75).eyebrow, at(75).number, at(75).cue.title, at(75).cue.button], ["Repeats completed", "75", "Measure 18 in", "Mark reached"]);
  for (const done of [0, 27, 31, 32, 72]) assert.equal((JSON.stringify(at(done)).match(/\bstitches\b/g) ?? []).length, 1, `${done} done: one count`);
  // The words alone.
  const f31 = sleeveFacts(31);
  assert.equal(M.shapingText(f31, "round"), "Round 32 · Decrease round · Decrease 4 of 10 · 54 → 52 stitches");
});

await test("S1R2 2 (Astra must-fix) a one-section piece reached at 0 stays: finished, never hidden, and ⋯ has Undo Mark reached…", () => {
  const input = {
    project: { id: "project", name: "Fake Cowl" }, craft_project: { craft: "knit", gear: null, active_part_id: "c1" },
    parts: [{ id: "c1", name: "Cowl", total_rows: 8, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 64, row_numbering: "straight" }],
    items: [], segments: [{ id: "body", part_id: "c1", task_id: "body", name: "Body", from_row: 1, to_row: 8, sort_order: 0, close_check: false, kind: "measured",
      reached_at: "2026-12-19T17:00:00Z", reached_count: 0, estimate_repeats: 8, repeat_rows: 1, measure_text: "cowl 8 in" }],
    plain_items: [{ id: "check", task_id: "body", text: "Check: cowl 8 in?", is_done: true, sort_order: 100 }], task_titles: [{ id: "body", title: "Cowl · Body" }],
    counter_changes: [{ id: "chg", kind: "mark_reached", part_id: "c1", section_name: "Body", section_key: "s:body", created_at: "2026-12-19T17:00:00Z", count: 0, check_text: "Check: cowl 8 in?" }],
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-19T18:00:00Z",
  };
  const v = buildCraftView(input);
  assert.equal(v.parts.length, 1, "the sole piece stays");
  assert.equal(v.hidden_parts, 0);
  assert.equal(v.active_part.finished, true);
  assert.equal(v.counter_undo.mark_reached?.id, "chg");
  const html = render(v);
  assert.doesNotMatch(text(html), /No parts yet|so it is hidden/);
  assert.match(text(html), /Finished/);
  assert.doesNotMatch(text(html), /All rows ticked · 0 of 0/, "no '0 of 0 rounds ticked' line for a piece with nothing saved");
  assert.ok(menuLines(html).includes("Undo Mark reached…"));
  // Slice 2 (carried from slice 1): nothing was knitted, so there is nothing to undo, fix or rip back.
  for (const label of ["Undo rounds…", "Fix count…", "Ripped back…"]) assert.equal(menuLines(html).includes(label), false, label);
  assert.deepEqual([counter(html).cue.title, counter(html).primary, counter(html).primaryOff], ["Marked reached · nothing was knitted.", "Undo finish", false]);
  // A piece with no rows and nothing reached or open is still hidden (S4's hidden empty piece).
  const empty = buildCraftView({ ...input, segments: [{ ...input.segments[0], kind: "fixed", reached_at: null }], counter_changes: [] });
  assert.equal(empty.parts.length, 0);
  assert.equal(empty.hidden_parts, 1);
});

await test("S1R2 3 (Fable P3-C) each row in Undo rows… and Ripped back uses its own section's word (a sock's leg is rounds, its heel rows)", () => {
  const v = buildCraftView(sockInput());
  assert.equal(v.active_part.row_word, "row");
  const undo = text(renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }) })));
  assert.match(undo, /Leg · Round 4/);
  assert.match(undo, /Heel flap · Row 1/);
  assert.doesNotMatch(undo, /Leg · Row \d/);
  assert.match(undo, /takes off Leg rounds 3–4 and Heel flap row 1/);
  const rip = text(renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }), initialMode: "rip", initialTo: 4 })));
  assert.match(rip, /Takes off Leg round 4 and Heel flap row 1\b/);
  assert.match(rip, /Leg · Round 4 next\./);
});
/** A sock in rounds with a flat heel flap in rows: Leg 1–4 (rounds, ticked), Heel flap 5–8 (rows, 1 ticked), Foot 9–11 (rounds). */
function sockInput() {
  const items = [];
  const add = (r, task, text, done) => items.push({ id: `r${r}`, craft_part_id: "sk", craft_row: r, task_id: task, text, is_done: done, completed_at: done ? "2026-12-10T23:00:00Z" : null, units: 64 });
  for (let r = 1; r <= 4; r++) add(r, "leg", `Rnd ${r} · k2, p2`, true);
  for (let r = 5; r <= 8; r++) add(r, "heel", `Row ${r - 4} · sl1, knit to end`, r === 5);
  for (let r = 9; r <= 11; r++) add(r, "foot", `Rnd ${r - 8} · knit`, false);
  const seg = (id, name, from_row, to_row, sort_order, extra = {}) => ({ id, part_id: "sk", task_id: id, name, from_row, to_row, sort_order, close_check: false, kind: "fixed", ...extra });
  return {
    project: { id: "project", name: "Fake Sock" }, craft_project: { craft: "knit", gear: null, active_part_id: "sk" },
    parts: [{ id: "sk", name: "Fake Sock", total_rows: 11, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 64, row_numbering: "straight" }],
    items, segments: [seg("leg", "Leg", 1, 4, 0), seg("heel", "Heel flap", 5, 8, 1, { row_word: "row", flat: true }), seg("foot", "Foot", 9, 11, 2)],
    plain_items: [], task_titles: [{ id: "leg", title: "Sock · Leg" }, { id: "heel", title: "Sock · Heel flap" }, { id: "foot", title: "Sock · Foot" }],
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-19T18:00:00Z",
  };
}

const LONG = "Decreases, repeats 28 to 37, worked over the next forty rows, border kept";
await test("S1R2 7 (Astra) a long section name is given once in Undo rows… and Ripped back; the choices say 'Round N' and Ripped back's selector keeps Round N visible", () => {
  const input = converted({ handTicked: 15 });
  input.segments = input.segments.map((segment) => (segment.id === "hand" ? { ...segment, name: LONG } : segment));
  const v = buildCraftView(input);
  const sheet = (props) => renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }), ...props }));
  const undo = text(sheet({}));
  assert.equal(undo.split(LONG).length - 1, 1, `the name once in Undo rows: ${undo.slice(0, 600)}`);
  assert.match(undo, /Round 15/);
  assert.match(undo, /takes off rounds? 1[45]/);
  const ripHtml = sheet({ initialMode: "rip", initialTo: 41 });
  const rip = text(ripHtml);
  assert.equal(rip.split(LONG).length - 1, 1, "Ripped back: the summary names it once");
  assert.equal(ripHtml.split(`<optgroup label="${LONG}">`).length - 1, 1, "and the selector's group label");
  assert.match(ripHtml, /<optgroup label="Decreases[^"]*">\s*<option[^>]*>Round 1<\/option>/, "the selector's options are 'Round N' under the section's name");
  assert.doesNotMatch(ripHtml, /<option[^>]*>Decreases/, "no option repeats the name");
  assert.match(rip, new RegExp(`Takes off ${LONG} rounds 14–15\\b`));
  assert.match(rip, /Round 14 next\./);
  // A short name still reads as before.
  const short = buildCraftView(converted({ handTicked: 15 }));
  const shortUndo = text(renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view: short, part: short.active_part, send: async () => ({ ok: true }) })));
  assert.match(shortUndo, /Hand · Round 15/);
  assert.match(shortUndo, /takes off Hand rounds 14–15/);
});

await test("S1R2 10 (Astra) a message never covers the instruction: it takes the footnote's own place, inside the counter's foot", () => {
  const s = src("src/components/craft/CraftCounter.tsx");
  const foot = s.slice(s.indexOf('<div className="ck-footnote">'));
  assert.match(foot, /className="ck-announce"/);
  assert.equal(s.slice(0, s.indexOf('<div className="ck-footnote">')).includes("ck-announce"), false);
  const css = src("src/components/craft/craft-counter.css");
  assert.doesNotMatch(css.match(/\.ck-announce \{[^}]*\}/)[0], /position/, "in the flow, never floating");
});

console.log(`\nCraft slice 1 app: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
